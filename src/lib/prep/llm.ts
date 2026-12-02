// LLM wrapper — STUB for Vercel deployment.
// The real z-ai-web-dev-sdk is only available in the sandbox.
// On Vercel, the prep pipeline is never called (canRunPipelineLocally() returns false),
// so these stub functions are never invoked. They exist only to satisfy imports.
// The extractJSON function IS used (by the pipeline for JSON parsing), so it's kept.

export interface ChatMessage { role: "system" | "user" | "assistant"; content: string; }
export interface ChatOpts { temperature?: number; }

export async function chat(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<string> {
  throw new Error("LLM calls are only available in the sandbox environment.");
}

export async function chatJSON<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  throw new Error("LLM calls are only available in the sandbox environment.");
}

export async function chatJSONCached<T = unknown>(messages: ChatMessage[], retries = 3, opts?: ChatOpts): Promise<T> {
  throw new Error("LLM calls are only available in the sandbox environment.");
}

export function estimateTokens(text: string): number { return Math.ceil(text.length / 4); }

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
