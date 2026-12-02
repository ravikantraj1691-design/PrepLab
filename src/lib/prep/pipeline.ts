// The prep document generation pipeline.
// Runs 13 steps, persisting progress to the DB after each, so the UI can poll
// status and the work survives serverless function timeouts (each step is a
// separate HTTP request in the streaming model).

import { db } from "@/lib/db";
import { chatJSON, chatJSONCached } from "./llm";

/// Sampling temperature for question-generation steps. Extraction steps
/// (analyze_resume / analyze_jd) use 0.1 inline; generation uses a moderate
/// 0.4 — enough variety in phrasing, low enough that the model doesn't
/// wander into invented metrics/projects.
const GEN_TEMPERATURE = 0.4;
import {
  buildResumeAnalysisMessages,
  buildJDAnalysisMessages,
  buildExecSummaryMessages,
  buildCompanyQuestionsMessages,
  buildProjectQuestionsMessages,
  buildTechnicalQuestionsMessages,
  buildCodingQuestionsMessages,
  buildSystemDesignMessages,
  buildScenarioMessages,
  buildBehavioralMessages,
  buildFollowupsMessages,
  buildQuickReferenceMessages,
} from "./prompts";
import { getTemplate } from "./templates";
import type {
  PrepContent,
  ResumeAnalysis,
  JDAnalysis,
  Question,
  SkillGap,
} from "./types";
import { PIPELINE_STEPS } from "./types";

interface PipelineContext {
  prepDocId: string;
  resumeText: string;
  jdText: string | null;
  resumeSource: "text" | "pdf";
  /// Optional role/company template key (see PREP_TEMPLATES). Biases question
  /// generation toward a company's interview style.
  template?: string | null;
  /// Optional prior-mock feedback fed back into regeneration. When present,
  /// the pipeline emphasizes weak areas flagged across earlier mock rounds.
  priorFeedback?: string | null;
  /// Which mock round this prep targets (1, 2, 3). Informational only —
  /// influences the executive summary tone, not the question mix.
  targetRound?: number | null;
}

type ChatMessage = { role: "system" | "user"; content: string };

/// Build the extra guidance string to append to question-generation prompts.
/// Combines the role/company template guidance with prior-mock feedback so
/// the LLM biases toward the target interview style AND doubles down on weak
/// areas flagged across earlier mock rounds.
function buildGuidance(ctx: PipelineContext): string | null {
  const parts: string[] = [];
  const tpl = getTemplate(ctx.template ?? null);
  if (tpl.key !== "generic") {
    parts.push(`INTERVIEW STYLE GUIDANCE for this prep:\n${tpl.guidance}`);
  }
  if (ctx.priorFeedback && ctx.priorFeedback.trim().length > 20) {
    parts.push(
      `PRIOR MOCK FEEDBACK — this is a regeneration for mock round ${ctx.targetRound ?? "?"}. The expert recorded this feedback from the candidate's previous mock(s). Emphasize questions that probe the weak areas flagged here, and write answers that help the candidate improve on those specific gaps:\n"""\n${ctx.priorFeedback.slice(0, 4000)}\n"""`
    );
  }
  return parts.length ? parts.join("\n\n---\n\n") : null;
}

/// Append extra guidance to the system message of a builder's message array.
/// Used to inject template + prior-feedback biasing without rewriting every
/// prompt builder. No-op when there's no guidance.
function withGuidance(messages: ChatMessage[], guidance: string | null): ChatMessage[] {
  if (!guidance) return messages;
  // Find the system message (builders always put it first) and append.
  if (messages.length && messages[0].role === "system") {
    return [
      { role: "system", content: messages[0].content + "\n\n---\n\n" + guidance },
      ...messages.slice(1),
    ];
  }
  return messages;
}

async function setStep(prepDocId: string, index: number, status: string, label?: string, error?: string) {
  // Monotonic step counter: only advance the step forward, never backward.
  // During parallel execution (steps 3-11 run concurrently), a lower-indexed
  // step may start AFTER a higher-indexed one — without this guard the
  // frontend progress bar would jump backward (e.g. step 8 → step 3).
  // We read the current step and only update if the new index is higher.
  // This is best-effort (not a transaction) — a tiny race is acceptable since
  // the final "Complete" write at the end always sets the max step.
  try {
    const current = await db.prepDoc.findUnique({
      where: { id: prepDocId },
      select: { step: true },
    });
    const newStep = Math.max(current?.step ?? 0, index);
    await db.prepDoc.update({
      where: { id: prepDocId },
      data: {
        step: newStep,
        stepLabel: label ?? PIPELINE_STEPS[index]?.label,
        status: status === "running" ? "generating" : status === "done" ? "generating" : status,
        ...(error ? { error } : {}),
      },
    });
  } catch {
    // Fallback: if the read fails, just write the step directly.
    await db.prepDoc.update({
      where: { id: prepDocId },
      data: {
        step: index,
        stepLabel: label ?? PIPELINE_STEPS[index]?.label,
        status: status === "running" ? "generating" : status === "done" ? "generating" : status,
        ...(error ? { error } : {}),
      },
    });
  }
}

/// Run ONE step of the pipeline by index. Returns the partial result for that
/// step (stored in memory by the orchestrator; persisted via DB side-effects).
/// Throws on failure — caller should catch and mark the doc as failed.
export async function runStep(index: number, ctx: PipelineContext, prior: {
  resume?: ResumeAnalysis;
  jd?: JDAnalysis | null;
  execSummary?: string;
  skillGap?: SkillGap[];
  questions: Question[];
}): Promise<{
  resume?: ResumeAnalysis;
  jd?: JDAnalysis | null;
  execSummary?: string;
  skillGap?: SkillGap[];
  questions: Question[];
}> {
  const step = PIPELINE_STEPS[index];
  if (!step) throw new Error(`Unknown pipeline step: ${index}`);
  await setStep(ctx.prepDocId, index, "running", step.label);

  try {
    const guidance = buildGuidance(ctx);
    switch (step.key) {
      case "analyze_resume": {
        // Low temperature: this is factual extraction — the resume facts that
        // every downstream step builds on. Higher temperatures fabricate
        // projects/metrics here and hallucinations propagate through the doc.
        const resume = await chatJSONCached<ResumeAnalysis>(
          buildResumeAnalysisMessages(ctx.resumeText),
          3,
          { temperature: 0.1 }
        );
        // Persist candidate name + target role on the doc for display.
        await db.prepDoc.update({
          where: { id: ctx.prepDocId },
          data: { candidateName: resume.candidateName },
        });
        return { ...prior, resume };
      }
      case "analyze_jd": {
        if (!ctx.jdText) {
          return { ...prior, jd: null };
        }
        const jd = await chatJSONCached<JDAnalysis>(buildJDAnalysisMessages(ctx.jdText), 3, { temperature: 0.1 });
        await db.prepDoc.update({
          where: { id: ctx.prepDocId },
          data: { targetRole: jd.title },
        });
        return { ...prior, jd };
      }
      case "exec_summary": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ executiveSummary: string; skillGapMatrix: SkillGap[] }>(
          withGuidance(buildExecSummaryMessages(prior.resume, prior.jd ?? null), guidance),
          3,
          { temperature: GEN_TEMPERATURE }
        );
        return { ...prior, execSummary: result.executiveSummary, skillGap: result.skillGapMatrix };
      }
      case "company_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const newQs: Question[] = [];
        let companyQIdx = 0;
        for (const employer of prior.resume.employers) {
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildCompanyQuestionsMessages(employer, prior.resume!), guidance), 3, { temperature: GEN_TEMPERATURE });
          // Tag with stable IDs and scope.
          for (const q of result.questions) {
            q.id = `${step.key}-${companyQIdx++}`;
            q.scope = { employer: employer.name };
            newQs.push(q);
          }
        }
        return { ...prior, questions: [...prior.questions, ...newQs] };
      }
      case "project_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const newQs: Question[] = [];
        let projectQIdx = 0;
        for (const employer of prior.resume.employers) {
          for (const project of employer.projects) {
            const result = await chatJSONCached<{ questions: Question[] }>(
              withGuidance(buildProjectQuestionsMessages(employer.name, project, prior.resume!), guidance),
              3,
              { temperature: GEN_TEMPERATURE }
            );
            for (const q of result.questions) {
              q.id = `${step.key}-${projectQIdx++}`;
              q.scope = { employer: employer.name, project: project.name };
              newQs.push(q);
            }
          }
        }
        return { ...prior, questions: [...prior.questions, ...newQs] };
      }
      case "technical_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildTechnicalQuestionsMessages(prior.resume), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "coding_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildCodingQuestionsMessages(prior.resume), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "system_design_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildSystemDesignMessages(prior.resume, prior.jd ?? null), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "scenario_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildScenarioMessages(prior.resume), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "behavioral_questions": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildBehavioralMessages(prior.resume), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "followups": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{ questions: Question[] }>(withGuidance(buildFollowupsMessages(prior.resume), guidance), 3, { temperature: GEN_TEMPERATURE });
        for (const q of result.questions) q.id = `${step.key}-${Math.random().toString(36).slice(2, 8)}`;
        return { ...prior, questions: [...prior.questions, ...result.questions] };
      }
      case "quick_reference": {
        if (!prior.resume) throw new Error("Resume analysis missing");
        const result = await chatJSONCached<{
          metrics: { label: string; value: string }[];
          thirtySecondPitch: string;
          twoMinutePitch: string;
        }>(withGuidance(buildQuickReferenceMessages(prior.resume, prior.jd ?? null), guidance), 3, { temperature: GEN_TEMPERATURE });
        // Stash on the questions array as a synthetic — actually we need to
        // carry this to assemble(). Tuck it into execSummary as a sentinel.
        // Better: extend prior. We'll attach via a closure in runFullPipeline.
        (prior as { _quickRef?: typeof result })._quickRef = result;
        return prior;
      }
      case "assemble": {
        // Assembly is handled by runFullPipeline after all steps complete.
        return prior;
      }
      default:
        throw new Error(`Unimplemented step: ${step.key}`);
    }
  } catch (err) {
    const msg = (err as Error)?.message ?? "Unknown error";
    // Map rate-limit failures to a user-actionable message — the raw
    // "chatJSON failed after N parse attempts: LLM call failed after 2
    // attempts: API request failed with status 429..." is meaningless to an
    // expert and reads as a bug. The AI quota is shared and intermittent, so
    // "try again shortly" is genuinely the fix.
    const isRateLimit = msg.includes("429") || /rate limit|too many requests/i.test(msg);
    const userError = isRateLimit
      ? "The AI service is temporarily busy (rate limit). Please wait a few minutes and generate again — your inputs are saved."
      : `Step ${index + 1} (${step.key}): ${msg}`;
    await db.prepDoc.update({
      where: { id: ctx.prepDocId },
      data: { status: "failed", error: userError },
    });
    // Invalidate cached metadata so the next read sees the failed status.
    try {
      const { invalidatePrep } = await import("@/lib/cache-keys");
      await invalidatePrep(ctx.prepDocId);
    } catch {
      // best-effort
    }
    throw err;
  }
}

/// Run the full pipeline end-to-end. Used by the synchronous generate route
/// (for small resumes) and by tests. Production uses runStep incrementally.
///
/// Parallelization: the first 3 steps (analyze_resume, analyze_jd,
/// exec_summary) run sequentially because each depends on the prior. After
/// that, the 7 question-generation steps (company, project, technical,
/// coding, system_design, scenario, behavioral, followups) + quick_reference
/// are INDEPENDENT — they only need the resume analysis. These run in
/// parallel with controlled concurrency (max 3 concurrent LLM calls to avoid
/// hitting the z-ai rate limit). This cuts total generation time from ~4 min
/// (sequential) to ~1.5 min (parallel) on a typical resume.
export async function runFullPipeline(ctx: PipelineContext): Promise<PrepContent> {
  const startedAt = Date.now();
  const prior: {
    resume?: ResumeAnalysis;
    jd?: JDAnalysis | null;
    execSummary?: string;
    skillGap?: SkillGap[];
    questions: Question[];
    _quickRef?: { metrics: { label: string; value: string }[]; thirtySecondPitch: string; twoMinutePitch: string };
  } = { questions: [] };

  // --- Phase 1: sequential prerequisite steps (analyze_resume, analyze_jd, exec_summary) ---
  // These must run in order because each depends on the prior's output.
  const PREREQ_STEPS = 3; // indexes 0, 1, 2
  for (let i = 0; i < PREREQ_STEPS; i++) {
    const result = await runStep(i, ctx, prior);
    Object.assign(prior, result);
  }

  if (!prior.resume) {
    throw new Error("Resume analysis did not complete");
  }

  // --- Phase 2: parallel independent steps (question generation + quick_reference) ---
  // Steps 3..N-2 are all independent (they only need prior.resume). Run them
  // concurrently with a concurrency limit to avoid exceeding the LLM rate
  // limit. Each step's results are merged into `prior` after all complete.
  const PARALLEL_START = PREREQ_STEPS; // index 3
  const PARALLEL_END = PIPELINE_STEPS.length - 1; // exclude the final "assemble" step
  const parallelSteps: { index: number; step: typeof PIPELINE_STEPS[number] }[] = [];
  for (let i = PARALLEL_START; i < PARALLEL_END; i++) {
    parallelSteps.push({ index: i, step: PIPELINE_STEPS[i] });
  }

  const MAX_CONCURRENT_LLM = 3;
  const results: { index: number; result: typeof prior }[] = [];
  let running = 0;
  let nextIdx = 0;

  // Track per-section status for progressive rendering. The frontend polls
  // the doc's sectionStatus to show which sections are ready while others
  // still generate.
  const sectionStatus: Record<string, { status: string; completedAt?: string }> = {};
  for (const { step } of parallelSteps) {
    sectionStatus[step.key] = { status: "pending" };
  }
  await db.prepDoc.update({
    where: { id: ctx.prepDocId },
    data: { sectionStatus: JSON.stringify(sectionStatus) },
  });

  const markSection = async (key: string, status: string) => {
    sectionStatus[key] = { status, completedAt: status === "done" ? new Date().toISOString() : undefined };
    // Best-effort persist — don't block the pipeline on this.
    db.prepDoc.update({
      where: { id: ctx.prepDocId },
      data: { sectionStatus: JSON.stringify(sectionStatus) },
    }).catch(() => {});
  };

  await new Promise<void>((resolve, reject) => {
    const runNext = () => {
      if (results.length + running === 0 && nextIdx >= parallelSteps.length) {
        resolve();
        return;
      }
      while (running < MAX_CONCURRENT_LLM && nextIdx < parallelSteps.length) {
        const { index, step } = parallelSteps[nextIdx++];
        running++;
        void markSection(step.key, "running");
        // Each parallel step gets a shallow copy of `prior` so it can read
        // resume/jd without mutating the shared state. The step returns its
        // own new questions (or _quickRef) which we merge later.
        const stepPrior = { ...prior, questions: [] };
        runStep(index, ctx, stepPrior)
          .then((result) => {
            results.push({ index, result });
            void markSection(step.key, "done");
          })
          .catch((err) => {
            void markSection(step.key, "failed");
            reject(err);
          })
          .finally(() => {
            running--;
            if (nextIdx >= parallelSteps.length && running === 0) {
              resolve();
            } else {
              runNext();
            }
          });
      }
    };
    runNext();
  });

  // Merge parallel results in step order so question IDs stay deterministic.
  results.sort((a, b) => a.index - b.index);
  for (const { result } of results) {
    if (result.questions) prior.questions.push(...result.questions);
    if (result._quickRef) prior._quickRef = result._quickRef;
    if (result.execSummary) prior.execSummary = result.execSummary;
    if (result.skillGap) prior.skillGap = result.skillGap;
  }

  if (!prior.resume || !prior.execSummary || !prior.skillGap) {
    throw new Error("Pipeline did not produce required outputs");
  }

  // --- Factuality pass (best-effort) ---
  // The generation model invents elaboration details (numbers not in the
  // resume: "reduced from 25 min to 3 min", "10 million rows", "80% gain").
  // Detect resume-absent numbers deterministically and rewrite only those
  // sentences with one small LLM call. Failure here logs and continues —
  // a polish step must never fail the whole generation.
  try {
    const { factualityPassAll } = await import("./fact-check");
    await factualityPassAll(
      prior.questions,
      { execSummary: prior.execSummary, quickRef: prior._quickRef },
      ctx.resumeText,
      ctx.jdText
    );
  } catch (err) {
    console.error("[prep/pipeline] factuality pass failed (continuing):", (err as Error)?.message);
  }

  // Build byEmployer index.
  const byEmployer = prior.resume.employers.map((e) => ({
    employer: e.name,
    questionIds: prior.questions.filter((q) => q.scope?.employer === e.name).map((q) => q.id),
  }));

  // Pick top questions for quick reference (one per type, highest difficulty).
  const topQuestions: { id: string; title: string }[] = [];
  const types: Question["type"][] = ["company", "project", "technical", "coding", "system_design", "scenario", "behavioral", "followup"];
  for (const t of types) {
    const candidates = prior.questions.filter((q) => q.type === t).sort((a, b) => (b.difficulty ?? 3) - (a.difficulty ?? 3));
    if (candidates[0]) {
      topQuestions.push({
        id: candidates[0].id,
        title: candidates[0].question.slice(0, 80) + (candidates[0].question.length > 80 ? "…" : ""),
      });
    }
  }

  const totalFollowUps = prior.questions.reduce((sum, q) => sum + (q.followUps?.length ?? 0), 0);

  const content: PrepContent = {
    version: 1,
    candidateName: prior.resume.candidateName,
    targetRole: prior.jd?.title ?? "General Interview Prep",
    generatedAt: new Date().toISOString(),
    resumeSource: ctx.resumeSource,
    hasJD: !!ctx.jdText,
    executiveSummary: prior.execSummary,
    skillGapMatrix: prior.skillGap,
    questions: prior.questions,
    byEmployer,
    quickReference: {
      metrics: prior._quickRef?.metrics ?? [],
      topQuestions,
      thirtySecondPitch: prior._quickRef?.thirtySecondPitch ?? "",
      twoMinutePitch: prior._quickRef?.twoMinutePitch ?? "",
    },
    pipelineStats: {
      resumeAnalysis: prior.resume,
      jdAnalysis: prior.jd ?? null,
      totalQuestions: prior.questions.length,
      totalFollowUps,
      generationTimeMs: Date.now() - startedAt,
    },
  };

  // Persist final content.
  await db.prepDoc.update({
    where: { id: ctx.prepDocId },
    data: {
      content: JSON.stringify(content),
      status: "ready",
      step: PIPELINE_STEPS.length,
      stepLabel: "Complete",
      completedAt: new Date(),
      error: null,
    },
  });

  // Invalidate cached metadata + content for this doc so the next read picks
  // up the freshly generated content. Also invalidate dashboards (status
  // changed from generating → ready).
  try {
    const { invalidatePrep } = await import("@/lib/cache-keys");
    await invalidatePrep(ctx.prepDocId);
  } catch {
    // Cache invalidation is best-effort — don't fail the pipeline.
  }

  // Accumulate this doc's questions into the shared question bank so experts
  // can search across all candidates' prep docs. Best-effort: a failure here
  // must not affect the doc's ready status.
  try {
    await accumulateToBank(ctx.prepDocId, content);
  } catch (err) {
    console.error(`[pipeline] question-bank accumulation failed for ${ctx.prepDocId}:`, err);
  }

  return content;
}

/// Write a doc's questions into the QuestionBank table. Called after a doc
/// reaches "ready". Old entries for the same doc are deleted first so a
/// regeneration replaces rather than duplicates.
async function accumulateToBank(prepDocId: string, content: PrepContent): Promise<void> {
  await db.questionBankEntry.deleteMany({ where: { prepDocId } });
  if (!content.questions?.length) return;
  const rows = content.questions.map((q) => ({
    prepDocId,
    candidateName: content.candidateName ?? null,
    type: q.type,
    question: q.question,
    answer: q.answer ?? null,
    keyPoints: q.keyPoints ? JSON.stringify(q.keyPoints) : null,
    difficulty: q.difficulty ?? null,
    tags: [q.type, q.scope?.employer, q.scope?.project].filter(Boolean).join(" "),
    notes: null,
    starred: false,
  }));
  // Batch create (Prisma createMany — supported on postgres + sqlite).
  await db.questionBankEntry.createMany({ data: rows });
}

/// Reconstruct prior context from a partial DB state — used when resuming
/// a failed/interrupted pipeline. For v1 we don't resume; we fail and the
/// user regenerates. Kept here for v2.
export async function loadPartialContent(prepDocId: string): Promise<PrepContent | null> {
  const doc = await db.prepDoc.findUnique({ where: { id: prepDocId } });
  if (!doc?.content) return null;
  try {
    return JSON.parse(doc.content) as PrepContent;
  } catch {
    return null;
  }
}
