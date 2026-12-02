// LLM wrapper using OpenAI-compatible API via fetch() — no heavy SDK needed.
// Works on Vercel AND in the sandbox.
//
// Configuration (env vars — set these in Vercel Project Settings → Environment Variables):
//   OPENAI_API_KEY  — REQUIRED. Your API key.
//   OPENAI_BASE_URL — Optional. Defaults to https://api.openai.com/v1
//                     Set to https://openrouter.ai/api/v1 for OpenRouter,
//                     or your Azure endpoint, etc.
//   OPENAI_MODEL    — Optional. Defaults to gpt-4o.
//                     Use gpt-4o-mini for cheaper/faster generation,
//                     gpt-4-turbo for legacy, o1-mini for reasoning, etc.
//
// The cache module is an in-process LRU — it works on Vercel within a single
// serverless invocation (same request/warm instance). Cross-invocation caching
// requires an external store (Redis/Upstash), but the in-process cache is still
// useful for the parallel pipeline steps that fire multiple LLM calls in one request.

import { cacheAside, getCache } from "../cache";
import { CacheKeys, CacheTTL } from "../cache-keys";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/// Optional per-call generation settings.
///   temperature: sampling temperature. Lower (0.1-0.2) for FACTUAL EXTRACTION
///     steps (resume/JD analysis) where fabrication is worst; moderate
///     (0.3-0.5) for question generation. Unset = API default.
export interface ChatOpts {
  temperature?: number;
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o";

/// Check if the LLM is configured and ready to use.
/// Returns true when OPENAI_API_KEY is set as an env var.
/// Used by the API routes to decide whether to run the pipeline inline
/// (Vercel with API key) or leave the doc in "pending" status.
export function isLLMConfigured(): boolean {
  return !!process.env.OPENAI_API_KEY;
}

function getBaseUrl(): string {
  return process.env.OPENAI_BASE_URL || DEFAULT_BASE_URL;
}

function getModel(): string {
  return process.env.OPENAI_MODEL || DEFAULT_MODEL;
}

function getApiKey(): string {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    throw new Error(
      "OPENAI_API_KEY env var is not set. Set it in Vercel Project Settings → Environment Variables. " +
      "Optionally set OPENAI_BASE_URL (for OpenRouter/Azure) and OPENAI_MODEL (default: gpt-4o)."
    );
  }
  return key;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/// Minimum interval between LLM API calls. External APIs rate-limit (429)
/// when the pipeline fires calls back-to-back (one per project/employer, plus
/// parallel steps), so every call is paced through here. 1s is conservative
/// enough for OpenAI's tier 1 limits; increase if you hit 429s frequently.
const MIN_LLM_INTERVAL_MS = 1000;
let lastLLMCallAt = 0;

async function paceLLM(): Promise<void> {
  const wait = lastLLMCallAt + MIN_LLM_INTERVAL_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastLLMCallAt = Date.now();
}

function isRateLimitError(err: unknown): boolean {
  const msg = (err as Error)?.message ?? "";
  return msg.includes("429") || /rate limit|too many requests/i.test(msg);
}

/// Call the LLM with messages via the OpenAI-compatible chat completions API.
/// Retries up to `retries` times with exponential backoff.
/// Returns the assistant's text response.
///
/// 429 handling: external API limiters are usually time-windowed, so retries
/// are patient — 15/30/45s waits — because giving up means the WHOLE prep doc
/// fails, and the user sees a cryptic generation error.
export async function chat(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<string> {
  let lastError: unknown;
  const apiKey = getApiKey();
  const baseUrl = getBaseUrl();
  const model = getModel();

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await paceLLM();
      const body: Record<string, unknown> = {
        model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        max_tokens: 16000,
      };
      if (opts?.temperature !== undefined) {
        body.temperature = opts.temperature;
      }

      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      });

      if (!resp.ok) {
        const errText = await resp.text().catch(() => "");
        const err = new Error(`API request failed with status ${resp.status}: ${errText.slice(0, 500)}`);
        (err as Error & { status?: number }).status = resp.status;
        throw err;
      }

      const data = (await resp.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content || content.trim().length === 0) {
        throw new Error("Empty response from LLM");
      }
      return content.trim();
    } catch (err) {
      lastError = err;
      console.error(`[prep/llm] attempt ${attempt}/${retries} failed:`, (err as Error)?.message);
      if (attempt < retries) {
        // Rate limits need much longer backoff than transient blips — the
        // limiter is time-windowed, so hammering again in 1.5s just burns
        // another attempt.
        const wait = isRateLimitError(err) ? 15000 * attempt : 1500 * attempt;
        console.error(`[prep/llm] waiting ${(wait / 1000).toFixed(0)}s before retry…`);
        await sleep(wait);
      }
    }
  }
  throw new Error(`LLM call failed after ${retries} attempts: ${(lastError as Error)?.message}`);
}

/// Call the LLM and parse the response as JSON. Strips markdown fences and
/// extracts the JSON object even if the model adds prose around it. On parse
/// failure, retries the LLM call with a stricter "return ONLY valid JSON"
/// instruction so a single malformed response doesn't fail the whole step.
export async function chatJSON<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  let lastErr: unknown;
  // Backoff between attempts. Rate-limit (429) failures need real waits —
  // the old code retried immediately 4 times, which burned every attempt
  // inside the limiter's window and failed the whole step.
  let backoffMs = 20000;
  for (let attempt = 0; attempt <= retries; attempt++) {
    // On retries after the first, append a stricter instruction nudging the
    // model toward pure JSON (no prose, no trailing commas, escape newlines).
    const msgs = attempt === 0
      ? messages
      : [
          ...messages,
          {
            role: "assistant" as const,
            content: "(Your previous response was not valid JSON. Please respond with ONLY a single valid JSON object — no markdown, no prose, no code fences. Escape all newlines inside strings as \\n, escape all quotes inside strings as \\\", and do not include trailing commas.)",
          },
        ];
    let raw: string;
    try {
      raw = await chat(msgs, 2, opts);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await sleep(isRateLimitError(err) ? backoffMs : 1000);
        backoffMs = Math.min(backoffMs * 2, 90000);
      }
      continue;
    }
    try {
      return extractJSON<T>(raw);
    } catch (err) {
      lastErr = err;
      console.error(`[prep/llm] chatJSON parse failed (attempt ${attempt + 1}/${retries + 1}):`, (err as Error)?.message?.slice(0, 120));
      // Brief pause before regenerating — also lets the pacer space out calls.
      if (attempt < retries) await sleep(1000);
    }
  }
  throw new Error(`chatJSON failed after ${retries + 1} parse attempts: ${(lastErr as Error)?.message ?? "unknown"}`);
}

/// Cached version of chatJSON. Reuses a previously generated result when the
/// exact same prompt + input is requested again (keyed by a hash of the
/// messages). TTL is 24h — identical inputs produce identical outputs, so
/// re-calling the LLM is wasteful. The cache is skipped if DISABLE_LLM_CACHE
/// is set (for testing or when fresh results are required).
///
/// IMPORTANT: only use this for DETERMINISTIC prompts (same input → same
/// expected output). Don't use for prompts that should vary (e.g. "generate
/// a random question").
export async function chatJSONCached<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  if (process.env.DISABLE_LLM_CACHE === "1") {
    return chatJSON<T>(messages, retries, opts);
  }
  const promptHash = hashMessages(messages);
  const cacheKey = CacheKeys.aiResult(promptHash);
  return cacheAside<T>(cacheKey, CacheTTL.aiResult, async () => {
    const result = await chatJSON<T>(messages, retries, opts);
    // Track cache misses for monitoring.
    void getCache().incr("ai:calls").catch(() => {});
    return result;
  });
}

/// Stable hash of a messages array (for cache keying). Uses Node's crypto
/// so it's deterministic across runs.
function hashMessages(messages: ChatMessage[]): string {
  const crypto = require("crypto") as typeof import("crypto");
  const content = JSON.stringify(messages.map((m) => ({ role: m.role, content: m.content })));
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 32);
}

/// Extract a JSON object/array from a model response that may include
/// markdown fences, surrounding prose, OR truncation (incomplete JSON).
export function extractJSON<T = unknown>(raw: string): T {
  let s = raw.trim();
  // Strip ```json ... ``` or ``` ... ``` fences.
  const fenceMatch = s.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  // If still not starting with { or [, find the first { or [ and last } or ].
  if (!s.startsWith("{") && !s.startsWith("[")) {
    const firstObj = s.indexOf("{");
    const firstArr = s.indexOf("[");
    const first = firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
    if (first === -1) throw new Error("No JSON found in LLM response");
    s = s.slice(first);
  }
  // Pre-cleanup: escape raw newlines/tabs that appear INSIDE string values.
  s = escapeControlCharsInStrings(s);
  // Try parsing as-is first.
  try {
    return JSON.parse(s) as T;
  } catch {
    // fall through to repair attempts.
  }
  // Attempt 1: remove trailing commas.
  try {
    return JSON.parse(s.replace(/,(\s*[}\]])/g, "$1")) as T;
  } catch {
    // fall through.
  }
  // Attempt 2: repair truncated JSON by closing open structures.
  const repaired = repairTruncatedJSON(s);
  if (repaired !== s) {
    try {
      return JSON.parse(repaired) as T;
    } catch {
      // fall through.
    }
  }
  // Attempt 3: salvage complete elements from a {"questions": [...]} structure.
  const salvaged = salvageQuestionsArray(s);
  if (salvaged !== null) {
    try {
      return JSON.parse(salvaged) as T;
    } catch {
      // fall through.
    }
  }
  throw new Error(
    `Failed to parse JSON from LLM response (length ${s.length}). ` +
      `First 300 chars: ${s.slice(0, 300)}…`
  );
}

/// Walk the JSON string and escape any literal newlines / tabs / carriage
/// returns that appear INSIDE string values (between unescaped quotes).
function escapeControlCharsInStrings(s: string): string {
  let out = "";
  let inString = false;
  let escape = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) {
      out += ch;
      escape = false;
      continue;
    }
    if (ch === "\\") {
      out += ch;
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (inString) {
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
    }
    out += ch;
  }
  return out;
}

/// Attempt to repair truncated JSON by counting open braces/brackets and
/// closing them. Also trims incomplete trailing string values.
function repairTruncatedJSON(s: string): string {
  let depth = 0;
  let inString = false;
  let escape = false;
  let lastCompleteEnd = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) lastCompleteEnd = i;
    }
  }
  if (lastCompleteEnd > 0) {
    return s.slice(0, lastCompleteEnd + 1);
  }
  let fixed = s;
  if (inString) {
    fixed += '"';
  }
  fixed = fixed.replace(/,\s*"[^"]*"\s*:\s*$/, "");
  fixed = fixed.replace(/"[^"]*"\s*:\s*$/, "");
  let open = 0;
  let inStr2 = false;
  let esc2 = false;
  for (let i = 0; i < fixed.length; i++) {
    const ch = fixed[i];
    if (esc2) { esc2 = false; continue; }
    if (ch === "\\") { esc2 = true; continue; }
    if (ch === '"') { inStr2 = !inStr2; continue; }
    if (inStr2) continue;
    if (ch === "{" || ch === "[") open++;
    else if (ch === "}" || ch === "]") open--;
  }
  for (let i = 0; i < open; i++) {
    fixed += "}";
  }
  return fixed;
}

/// Approximate token estimate (4 chars per token) — used for budget decisions.
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/// Salvage complete question objects from a malformed {"questions": [...]}
/// response. When the LLM produces a large array and the JSON is broken,
/// this scans for balanced {...} objects inside the array and returns a valid
/// {"questions": [...]} with whatever complete objects it found.
function salvageQuestionsArray(s: string): string | null {
  const arrStart = s.indexOf('"questions"');
  if (arrStart === -1) return null;
  const bracketOpen = s.indexOf("[", arrStart);
  if (bracketOpen === -1) return null;

  const objects: string[] = [];
  let i = bracketOpen + 1;
  let depth = 0;
  let inString = false;
  let escape = false;
  let objStart = -1;

  while (i < s.length) {
    const ch = s[i];
    if (escape) { escape = false; i++; continue; }
    if (ch === "\\") { escape = true; i++; continue; }
    if (ch === '"') { inString = !inString; i++; continue; }
    if (inString) { i++; continue; }
    if (ch === "{") {
      if (depth === 0) objStart = i;
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0 && objStart !== -1) {
        objects.push(s.slice(objStart, i + 1));
        objStart = -1;
      }
    }
    i++;
  }

  if (objects.length === 0) return null;
  const valid: string[] = [];
  for (const o of objects) {
    try { JSON.parse(o); valid.push(o); } catch { /* skip */ }
  }
  if (valid.length === 0) return null;
  return `{"questions":[${valid.join(",")}]}`;
}
