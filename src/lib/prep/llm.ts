// Thin LLM wrapper around z-ai-web-dev-sdk with retry + JSON extraction.
// Backend-only — never import from client code.

import ZAI from "z-ai-web-dev-sdk";
import { readFile } from "fs/promises";
import { join } from "path";
import { cacheAside, getCache } from "../cache";
import { CacheKeys, CacheTTL } from "../cache-keys";

let zaiInstance: ZAI | null = null;

async function resolveConfig(): Promise<{ baseUrl: string; apiKey: string; chatId?: string; userId?: string; token?: string }> {
  if (process.env.ZAI_BASE_URL && process.env.ZAI_API_KEY) {
    return { baseUrl: process.env.ZAI_BASE_URL, apiKey: process.env.ZAI_API_KEY, chatId: process.env.ZAI_CHAT_ID, userId: process.env.ZAI_USER_ID, token: process.env.ZAI_TOKEN };
  }
  const os = await import("os");
  const candidates = [join(process.cwd(), ".z-ai-config"), join(os.homedir(), ".z-ai-config"), "/etc/.z-ai-config"];
  for (const p of candidates) {
    try { const raw = await readFile(p, "utf-8"); const cfg = JSON.parse(raw); if (cfg.baseUrl && cfg.apiKey) return cfg; } catch {}
  }
  throw new Error("ZAI config not found. Set ZAI_BASE_URL + ZAI_API_KEY env vars, or create .z-ai-config.");
}

async function getZai(): Promise<ZAI> {
  if (!zaiInstance) { const config = await resolveConfig(); zaiInstance = new (ZAI as unknown as new (config: unknown) => ZAI)(config); }
  return zaiInstance;
}

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string; }
export interface ChatOpts { temperature?: number; }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN_LLM_INTERVAL_MS = 2000;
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

export async function chat(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<string> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await paceLLM();
      const zai = await getZai();
      const completion = await zai.chat.completions.create({ messages: messages as never, thinking: { type: "disabled" }, max_tokens: 16000, ...(opts?.temperature !== undefined ? { temperature: opts.temperature } : {}) } as never);
      const content = completion.choices[0]?.message?.content;
      if (!content || content.trim().length === 0) throw new Error("Empty response from LLM");
      return content.trim();
    } catch (err) {
      lastError = err;
      if (attempt < retries) { const wait = isRateLimitError(err) ? 15000 * attempt : 1500 * attempt; await sleep(wait); }
    }
  }
  throw new Error(`LLM call failed after ${retries} attempts: ${(lastError as Error)?.message}`);
}

export async function chatJSON<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  let lastErr: unknown;
  let backoffMs = 20000;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const msgs = attempt === 0 ? messages : [...messages, { role: "assistant" as const, content: "(Your previous response was not valid JSON. Please respond with ONLY a single valid JSON object — no markdown, no prose, no code fences.)" }];
    let raw: string;
    try { raw = await chat(msgs, 2, opts); } catch (err) { lastErr = err; if (attempt < retries) { await sleep(isRateLimitError(err) ? backoffMs : 1000); backoffMs = Math.min(backoffMs * 2, 90000); } continue; }
    try { return extractJSON<T>(raw); } catch (err) { lastErr = err; if (attempt < retries) await sleep(1000); }
  }
  throw new Error(`chatJSON failed after ${retries + 1} parse attempts: ${(lastErr as Error)?.message ?? "unknown"}`);
}

export async function chatJSONCached<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  if (process.env.DISABLE_LLM_CACHE === "1") return chatJSON<T>(messages, retries, opts);
  const promptHash = hashMessages(messages);
  const cacheKey = CacheKeys.aiResult(promptHash);
  return cacheAside<T>(cacheKey, CacheTTL.aiResult, async () => { const result = await chatJSON<T>(messages, retries, opts); void getCache().incr("ai:calls").catch(() => {}); return result; });
}

function hashMessages(messages: ChatMessage[]): string {
  const crypto = require("crypto") as typeof import("crypto");
  const content = JSON.stringify(messages.map((m) => ({ role: m.role, content: m.content })));
  return crypto.createHash("sha256").update(content).digest("hex").slice(0, 32);
}

export function extractJSON<T = unknown>(raw: string): T {
  let s = raw.trim();
  const fenceMatch = s.match(/```(?:json)?\s*\n?([\s\S]*?)\n?```/i);
  if (fenceMatch) s = fenceMatch[1].trim();
  if (!s.startsWith("{") && !s.startsWith("[")) {
    const firstObj = s.indexOf("{"); const firstArr = s.indexOf("[");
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
    if (inString) { if (ch === "\n") { out += "\\n"; continue; } if (ch === "\r") { out += "\\r"; continue; } if (ch === "\t") { out += "\\t"; continue; } }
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

export function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }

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
