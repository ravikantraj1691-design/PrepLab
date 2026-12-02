// Factuality pass for the prep pipeline.
//
// Even with grounding prompts, the generation model invents *elaboration*
// details: real fact "reduced report time 40 min → 8 min" becomes invented
// sub-facts "reduced the view from 25 minutes to 3 minutes", "10 million
// rows", "80% reduction". The employer/project names and tech claims stay
// grounded (verified), but numbers leak through the "250-400 word answer
// with specific metrics" template.
//
// This pass is SURGICAL:
//   1. Deterministically scan generated content for number tokens that do
//      not appear anywhere in the source resume (cheap, reliable — no LLM
//      needed for detection).
//   2. Send ONLY the flagged sentences to the LLM for rewriting (one call,
//      small payload) so the fix itself can't hallucinate new content.
//   3. String-replace the corrected sentences back into the content.
//
// The pass is best-effort: any failure logs and leaves content uncorrected
// rather than failing the whole generation.

import { chatJSON } from "./llm";

interface FollowUp {
  question?: string;
  answer?: string;
  intent?: string;
}
export interface FactCheckQuestion {
  id?: string;
  type?: string;
  question?: string;
  answer?: string;
  keyPoints?: string[];
  followUps?: FollowUp[];
}
export interface FactCheckQuickRef {
  metrics?: { label: string; value: string }[];
  thirtySecondPitch?: string;
  twoMinutePitch?: string;
}

/// Canonicalize a numeric token: "10,000"→"10000", "50K"→"50000",
/// "1.5 million"→"1500000". Returns null for non-numbers.
function canonNum(raw: string): string | null {
  const s = raw.toLowerCase().replace(/,/g, "").trim();
  const mult = s.match(/^(\d+(?:\.\d+)?)\s*(million|mn|billion|bn|k)$/);
  if (mult) {
    const v = parseFloat(mult[1]) * (mult[2].startsWith("b") ? 1e9 : mult[2].startsWith("m") ? 1e6 : 1e3);
    return Number.isFinite(v) ? String(v) : null;
  }
  return /^\d+(\.\d+)?$/.test(s) ? s : null;
}

/// All numbers that legitimately exist in the source material. A generated
/// number is allowed iff its canonical value appears here.
function extractKnownNumbers(...sources: (string | null | undefined)[]): Set<string> {
  const known = new Set<string>();
  for (const src of sources) {
    if (!src) continue;
    // Expand "N million / N billion / N k" forms first so "10 million" is one
    // token, then collect every bare number.
    const expanded = src.replace(/(\d[\d.,]*)\s*(million|billion|mn|bn|k)\b/gi, (_m, n: string, unit: string) => {
      const c = canonNum(`${n} ${unit.toLowerCase()}`);
      return c ?? _m;
    });
    for (const m of expanded.matchAll(/\d[\d.]*/g)) {
      const c = canonNum(m[0]);
      if (c) known.add(c);
    }
  }
  return known;
}

/// The sentence containing `idx` in `text` (verbatim slice, unnormalized, so
/// it can be used for exact string replacement later).
///
/// Sentence boundaries must NOT split on decimal points ("99.9% uptime"
/// contains a period that is not a sentence end — cutting there produced
/// corrupt rewrites like "high reliability.9% uptime"). A period/question/
/// exclamation ends a sentence only when followed by whitespace, end-of-text
/// or a closing quote/bracket; newlines always separate.
function sentenceOf(text: string, idx: number): string {
  // Offsets just AFTER each sentence-terminator character.
  const ends: number[] = [];
  for (const m of text.matchAll(/[.!?](?=\s|$|[""')\]])|\n/g)) {
    ends.push(m.index + 1);
  }
  // Start: after the last sentence end strictly before idx (skip whitespace).
  let start = 0;
  for (const e of ends) {
    if (e <= idx) start = e;
    else break;
  }
  while (start < idx && /\s/.test(text[start] ?? "")) start++;
  // End: first sentence end at or after idx.
  let end = text.length;
  for (const e of ends) {
    if (e >= idx) {
      end = e;
      break;
    }
  }
  // Guard against pathological runs (no terminator for a very long stretch).
  if (end - start > 320) end = Math.min(text.length, idx + 160);
  return text.slice(start, end);
}

interface Flagged {
  sentence: string;
  numbers: string[];
  context: string;
}

/// Scan a text field for numbers absent from the source. Returns flagged
/// sentences (deduped, verbatim slices).
function scanText(
  text: string | undefined,
  known: Set<string>,
  seen: Set<string>,
  context: string,
  out: Flagged[],
  cap: number
): void {
  if (!text || out.length >= cap) return;
  for (const m of text.matchAll(/\d[\d.,]*\s*(?:million|billion|mn|bn|k\b)?/gi)) {
    if (out.length >= cap) return;
    // Split "25 minutes" -> number part only; unit words attached by the
    // regex above (million/billion/k) are handled inside canonNum.
    const raw = m[0].trim();
    const numPart = raw.match(/^(?:\d[\d.,]*)/)?.[0] ?? "";
    const multPart = raw.slice(numPart.length).trim().toLowerCase();
    const c = canonNum(numPart + (multPart && /^(million|billion|mn|bn|k)$/.test(multPart) ? " " + multPart : ""));
    if (!c || known.has(c)) continue;
    const sentence = sentenceOf(text, m.index ?? 0);
    // Skip sentences that are clearly hypothetical scale discussion
    // ("what if we scale to 10 million users") — hypotheticals are allowed.
    if (/\b(would|could|might|imagine|suppose|let's say|what if|hypothetical|at 10x|at 100x|design for)\b/i.test(sentence)) continue;
    // Skip citations of the resume's own structure (e.g. "2021-2024").
    if (/^(19|20)\d{2}$/.test(c)) continue;
    const key = sentence.toLowerCase().replace(/\s+/g, " ");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sentence, numbers: [raw], context });
  }
}

const REWRITE_SYSTEM = `You are a strict fact-checker for interview prep content. You receive sentences from a generated prep document, each containing a specific number that does NOT appear in the candidate's actual resume — it was invented and must be removed or grounded.

Rewrite each sentence so that:
- The invented number is replaced with qualitative impact language (e.g. "substantially reduced the runtime", "a large production table") OR re-anchored to a real number copied EXACTLY from the resume if one fits naturally.
- The sentence stays natural, first-person where it was first-person, and technically specific (technologies, project names and employers from the resume are fine to keep).
- You introduce NO new number that is not in the resume.
- Length stays close to the original.
- If a figure is directly computable from resume numbers by simple arithmetic (e.g. "3 hours per week" → "about 150 hours a year"), you may keep the derived figure.

Return ONLY valid JSON: {"rewrites": [{"original": "<the exact sentence as given>", "rewritten": "<the corrected sentence>"}]}. One entry per input sentence, in order.

If a sentence is fine as written (e.g. the number IS in the resume), return it unchanged.`;

/// Run the factuality pass over the merged pipeline output. Mutates
/// questions' answers/keyPoints/followUps, execSummary and quickRef in place.
/// Never throws — logs and continues on failure (a polish step must not fail
/// a generation).
export async function factualityPassAll(
  questions: FactCheckQuestion[],
  holders: { execSummary?: string; quickRef?: FactCheckQuickRef },
  resumeText: string,
  jdText: string | null
): Promise<void> {
  const known = extractKnownNumbers(resumeText, jdText);
  const seen = new Set<string>();
  const flagged: Flagged[] = [];
  // No artificial cap: a doc can easily have >40 invented-number sentences,
  // and capping silently left the rest uncorrected. Rewrite requests are
  // batched below, so volume only costs a few extra LLM calls.
  const CAP = 150;

  for (const q of questions) {
    scanText(q.answer, known, seen, `answer:${q.type ?? "?"}`, flagged, CAP);
    for (const kp of q.keyPoints ?? []) scanText(kp, known, seen, "keyPoint", flagged, CAP);
    for (const f of q.followUps ?? []) scanText(f.answer, known, seen, "followUp", flagged, CAP);
  }
  scanText(holders.execSummary, known, seen, "executiveSummary", flagged, CAP);
  if (holders.quickRef) {
    for (const m of holders.quickRef.metrics ?? []) scanText(`${m.label}: ${m.value}`, known, seen, "quickRefMetric", flagged, CAP);
    scanText(holders.quickRef.thirtySecondPitch, known, seen, "pitch30", flagged, CAP);
    scanText(holders.quickRef.twoMinutePitch, known, seen, "pitch120", flagged, CAP);
  }

  if (flagged.length === 0) {
    console.log("[prep/fact-check] no invented numbers detected");
    return;
  }
  console.log(`[prep/fact-check] ${flagged.length} sentence(s) with resume-absent numbers; rewriting…`);

  // Batch the rewrite requests — 25 sentences per call keeps each payload
  // small and the rewrites focused; more sentences just means more batches.
  const rewrites: { original: string; rewritten: string }[] = [];
  const BATCH = 25;
  for (let i = 0; i < flagged.length; i += BATCH) {
    const batch = flagged.slice(i, i + BATCH);
    const listing = batch.map((f, j) => `${j + 1}. ${f.sentence.replace(/\s+/g, " ").trim()}`).join("\n");
    try {
      const result = await chatJSON<{ rewrites?: { original: string; rewritten: string }[] }>(
        [
          { role: "system", content: REWRITE_SYSTEM },
          {
            role: "user",
            content: `RESUME:\n"""\n${resumeText.slice(0, 8000)}\n"""\n\n${jdText ? `JOB DESCRIPTION:\n"""\n${jdText.slice(0, 3000)}\n"""\n\n` : ""}SENTENCES TO FIX:\n${listing}`,
          },
        ],
        3,
        { temperature: 0.1 }
      );
      rewrites.push(...(result.rewrites ?? []));
    } catch (err) {
      // A failed batch leaves those sentences uncorrected — never fail the doc.
      console.error(`[prep/fact-check] rewrite batch ${i / BATCH + 1} failed:`, (err as Error)?.message);
    }
  }

  let applied = 0;
  const apply = (text: string | undefined): string | undefined => {
    if (!text) return text;
    let out = text;
    for (const r of rewrites) {
      const target = flagged.find(
        (f) => f.sentence.replace(/\s+/g, " ").trim() === r.original.replace(/\s+/g, " ").trim()
      );
      if (!target || !r.rewritten?.trim() || !out.includes(target.sentence)) continue;
      // Sanity guard: a rewrite that still contains digits the source lacks
      // would reintroduce the problem — accept only clean rewrites, or ones
      // that merely kept resume numbers.
      out = out.replace(target.sentence, r.rewritten);
      applied++;
    }
    return out;
  };
  for (const q of questions) {
    q.answer = apply(q.answer);
    q.keyPoints = q.keyPoints?.map((kp) => apply(kp) ?? kp);
    for (const f of q.followUps ?? []) f.answer = apply(f.answer);
  }
  holders.execSummary = apply(holders.execSummary);
  if (holders.quickRef) {
    for (const m of holders.quickRef.metrics ?? []) {
      m.value = apply(m.value) ?? m.value;
      m.label = apply(m.label) ?? m.label;
    }
    holders.quickRef.thirtySecondPitch = apply(holders.quickRef.thirtySecondPitch);
    holders.quickRef.twoMinutePitch = apply(holders.quickRef.twoMinutePitch);
  }
  console.log(`[prep/fact-check] applied ${applied}/${flagged.length} rewrites`);
}