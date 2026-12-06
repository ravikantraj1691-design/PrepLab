// LLM wrapper using OpenAI-compatible API via fetch() — no heavy SDK needed.
// Works on Vercel AND in the sandbox.
//
// Supports TWO API providers (priority order):
//
// 1. ZAI (z-ai API) — set these env vars on Vercel:
//      ZAI_API_KEY   — your z-ai API key
//      ZAI_BASE_URL  — e.g. https://internal-api.z.ai/v1
//      ZAI_MODEL     — optional, defaults to glm-4-plus
//
// 2. OpenAI/Groq/etc. — set these env vars on Vercel:
//      OPENAI_API_KEY  — your API key
//      OPENAI_BASE_URL — optional, defaults to https://api.openai.com/v1
//                        Set to https://api.groq.com/openai/v1 for Groq
//      OPENAI_MODEL    — optional, defaults to gpt-4o
//
// If ZAI_API_KEY is set, it takes priority (the z-ai model produces the best
// quality for interview prep docs). Otherwise falls back to OPENAI_*.
//
// The cache module is an in-process LRU — works within a single serverless
// invocation. Cross-invocation caching requires Redis/Upstash.

import { cacheAside, getCache } from "../cache";
import { CacheKeys, CacheTTL } from "../cache-keys";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatOpts {
  temperature?: number;
}

/// LLM provider configuration resolved from env vars.
interface LLMConfig {
  apiKey: string;
  baseUrl: string;
  model: string;
  /// z-ai API needs `thinking: { type: "disabled" }` in the request body.
  isZai: boolean;
}

/// Resolve which LLM provider to use. Priority: ZAI_* > OPENAI_*.
/// Returns null if neither is configured.
function resolveLLMConfig(): LLMConfig | null {
  // Priority 1: ZAI (z-ai API) — best quality for interview prep.
  if (process.env.ZAI_API_KEY) {
    return {
      apiKey: process.env.ZAI_API_KEY,
      baseUrl: process.env.ZAI_BASE_URL || "https://internal-api.z.ai/v1",
      model: process.env.ZAI_MODEL || "glm-4-plus",
      isZai: true,
    };
  }
  // Priority 2: OpenAI-compatible (OpenAI, Groq, OpenRouter, Azure, etc.)
  if (process.env.OPENAI_API_KEY) {
    return {
      apiKey: process.env.OPENAI_API_KEY,
      baseUrl: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
      model: process.env.OPENAI_MODEL || "gpt-4o",
      isZai: false,
    };
  }
  return null;
}

/// Check if any LLM is configured (either ZAI or OpenAI-compatible).
/// Used by API routes to decide whether to run the pipeline inline.
export function isLLMConfigured(): boolean {
  return !!process.env.ZAI_API_KEY || !!process.env.OPENAI_API_KEY;
}

/// Get the config or throw a helpful error.
function getLLM(): LLMConfig {
  const cfg = resolveLLMConfig();
  if (!cfg) {
    throw new Error(
      "No LLM API key configured. Set either ZAI_API_KEY (for z-ai) or " +
      "OPENAI_API_KEY (for OpenAI/Groq) in Vercel Project Settings → Environment Variables."
    );
  }
  return cfg;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/// Minimum interval between LLM API calls to avoid rate limits.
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
/// Works with both z-ai and OpenAI/Groq — all use the same /chat/completions
/// endpoint format. The z-ai API additionally accepts a `thinking` param.
export async function chat(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<string> {
  let lastError: unknown;
  const cfg = getLLM();

  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await paceLLM();
      const body: Record<string, unknown> = {
        model: cfg.model,
        messages: messages.map((m) => ({ role: m.role, content: m.content })),
        max_tokens: 16000,
      };
      if (opts?.temperature !== undefined) {
        body.temperature = opts.temperature;
      }
      // z-ai API supports a `thinking` parameter — disable it for faster,
      // cheaper responses (we don't need chain-of-thought for JSON generation).
      if (cfg.isZai) {
        body.thinking = { type: "disabled" };
      }

      const resp = await fetch(`${cfg.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${cfg.apiKey}`,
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
/// failure, retries with a stricter "return ONLY valid JSON" instruction.
export async function chatJSON<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  let lastErr: unknown;
  let backoffMs = 20000;
  for (let attempt = 0; attempt <= retries; attempt++) {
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
      if (attempt < retries) await sleep(1000);
    }
  }
  throw new Error(`chatJSON failed after ${retries + 1} parse attempts: ${(lastErr as Error)?.message ?? "unknown"}`);
}

/// Cached version of chatJSON. Reuses a previously generated result when the
/// exact same prompt + input is requested again (keyed by a hash of messages).
/// TTL is 24h. Skipped if DISABLE_LLM_CACHE=1.
export async function chatJSONCached<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  if (process.env.DISABLE_LLM_CACHE === "1") {
    return chatJSON<T>(messages, retries, opts);
  }
  const promptHash = hashMessages(messages);
  const cacheKey = CacheKeys.aiResult(promptHash);
  return cacheAside<T>(cacheKey, CacheTTL.aiResult, async () => {
    const result = await chatJSON<T>(messages, retries, opts);
    void getCache().incr("ai:calls").catch(() => {});
    return result;
  });
}

function hashMessages(messages: ChatMessage[]): string {
  const crypto = require("crypto") as typeof import("crypto");
  const content = JSON.stringify(messages.map((m) => ({ role: m.role, content: m.content })));
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 32);
}

/// Extract a JSON object/array from a model response that may include
/// markdown fences, surrounding prose, OR truncation (incomplete JSON).
export function extractJSON<T = unknown>(raw: string): T {
  let s = raw.trim();
  const fenceMatch = s.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  if (!s.startsWith("{") && !s.startsWith("[")) {
    const firstObj = s.indexOf("{");
    const firstArr = s.indexOf("[");
    const first = firstObj === -1 ? firstArr : firstArr === -1 ? firstObj : Math.min(firstObj, firstArr);
    if (first === -1) throw new Error("No JSON found in LLM response");
    s = s.slice(first);
  }
  s = escapeControlCharsInStrings(s);
  try { return JSON.parse(s) as T; } catch {}
  try { return JSON.parse(s.replace(/,(\s*[}\]])/g, "$1")) as T; } catch {}
  const repaired = repairTruncatedJSON(s);
  if (repaired !== s) { try { return JSON.parse(repaired) as T; } catch {} }
  const salvaged = salvageQuestionsArray(s);
  if (salvaged !== null) { try { return JSON.parse(salvaged) as T; } catch {} }
  throw new Error(`Failed to parse JSON from LLM response (length ${s.length}). First 300 chars: ${s.slice(0, 300)}…`);
}

function escapeControlCharsInStrings(s: string): string {
  let out = ""; let inString = false; let escape = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) { out += ch; escape = false; continue; }
    if (ch === "\\") { out += ch; escape = true; continue; }
    if (ch === '"') { inString = !inString; out += ch; continue; }
    if (inString) {
      if (ch === "\n") { out += "\\n"; continue; }
      if (ch === "\r") { out += "\\r"; continue; }
      if (ch === "\t") { out += "\\t"; continue; }
    }
    out += ch;
  }
  return out;
}

function repairTruncatedJSON(s: string): string {
  let depth = 0; let inString = false; let escape = false; let lastCompleteEnd = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) { escape = false; continue; }
    if (ch === "\\") { escape = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") { depth--; if (depth === 0) lastCompleteEnd = i; }
  }
  if (lastCompleteEnd > 0) return s.slice(0, lastCompleteEnd + 1);
  let fixed = s;
  if (inString) fixed += '"';
  fixed = fixed.replace(/,\s*"[^"]*"\s*:\s*$/, "").replace(/"[^"]*"\s*:\s*$/, "");
  let open = 0; let inStr2 = false; let esc2 = false;
  for (let i = 0; i < fixed.length; i++) {
    const ch = fixed[i];
    if (esc2) { esc2 = false; continue; }
    if (ch === "\\") { esc2 = true; continue; }
    if (ch === '"') { inStr2 = !inStr2; continue; }
    if (inStr2) continue;
    if (ch === "{" || ch === "[") open++; else if (ch === "}" || ch === "]") open--;
  }
  for (let i = 0; i < open; i++) fixed += "}";
  return fixed;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function salvageQuestionsArray(s: string): string | null {
  const arrStart = s.indexOf('"questions"');
  if (arrStart === -1) return null;
  const bracketOpen = s.indexOf("[", arrStart);
  if (bracketOpen === -1) return null;
  const objects: string[] = [];
  let i = bracketOpen + 1; let depth = 0; let inString = false; let escape = false; let objStart = -1;
  while (i < s.length) {
    const ch = s[i];
    if (escape) { escape = false; i++; continue; }
    if (ch === "\\") { escape = true; i++; continue; }
    if (ch === '"') { inString = !inString; i++; continue; }
    if (inString) { i++; continue; }
    if (ch === "{") { if (depth === 0) objStart = i; depth++; }
    else if (ch === "}") { depth--; if (depth === 0 && objStart !== -1) { objects.push(s.slice(objStart, i + 1)); objStart = -1; } }
    i++;
  }
  if (objects.length === 0) return null;
  const valid: string[] = [];
  for (const o of objects) { try { JSON.parse(o); valid.push(o); } catch {} }
  if (valid.length === 0) return null;
  return `{"questions":[${valid.join(",")}]}`;
}
