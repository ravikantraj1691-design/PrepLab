import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser, unauthorized, forbidden } from "@/lib/auth";
import { PIPELINE_STEPS } from "@/lib/prep/types";

/// Compare an expert's email to a candidate's expert field case-insensitively.
const ownsCandidate = (expertEmail: string | null, candidateExpert: string | null) =>
  (expertEmail || "").toLowerCase() === (candidateExpert || "").toLowerCase();

/// Detect whether the pipeline can run in this environment (sandbox-only,
/// because the z-ai internal API isn't reachable from Vercel serverless).
async function canRunPipelineLocally(): Promise<boolean> {
  try {
    const fs = await import("node:fs/promises");
    await fs.access("/etc/.z-ai-config");
    return true;
  } catch {
    return false;
  }
}

async function runPipelineInBackground(
  prepDocId: string,
  resumeText: string,
  jdText: string | null,
  resumeSource: "text" | "pdf",
  template: string | null,
  priorFeedback: string | null,
  targetRound: number | null
): Promise<void> {
  try {
    const { runFullPipeline } = await import("@/lib/prep/pipeline");
    await runFullPipeline({
      prepDocId,
      resumeText,
      jdText,
      resumeSource,
      template,
      priorFeedback,
      targetRound,
    });
  } catch (err) {
    console.error(`[candidate-prep] pipeline failed for doc ${prepDocId}:`, err);
  }
}

/// GET /api/candidates/[id]/prep
/// Returns the status of the candidate's linked prep document (if any).
/// Body: none. Auth: admin, or the expert who owns the candidate.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();

  if (!candidate.prepDocId) {
    return NextResponse.json({ prepDocId: null, status: null });
  }

  const doc = await db.prepDoc.findUnique({
    where: { id: candidate.prepDocId },
    select: {
      id: true,
      status: true,
      step: true,
      stepLabel: true,
      error: true,
      candidateName: true,
      targetRole: true,
      passcode: true,
      createdAt: true,
      completedAt: true,
      template: true,
      sectionStatus: true,
      targetRound: true,
      priorFeedback: true,
      shareToken: true,
      hideAnswers: true,
    },
  });

  if (!doc) {
    // The linked doc was deleted; clear the stale link.
    await db.candidate.update({ where: { id }, data: { prepDocId: null } });
    return NextResponse.json({ prepDocId: null, status: null });
  }

  return NextResponse.json({
    prepDocId: doc.id,
    status: doc.status,
    step: doc.step,
    stepLabel: doc.stepLabel,
    error: doc.error,
    candidateName: doc.candidateName,
    targetRole: doc.targetRole,
    passcode: doc.passcode,
    createdAt: doc.createdAt,
    completedAt: doc.completedAt,
    template: doc.template,
    sectionStatus: doc.sectionStatus ? JSON.parse(doc.sectionStatus) : null,
    targetRound: doc.targetRound,
    hasPriorFeedback: !!doc.priorFeedback,
    shareToken: doc.shareToken,
    hideAnswers: doc.hideAnswers,
    shareUrl: doc.shareToken ? `/prep/${doc.id}/shared?token=${encodeURIComponent(doc.shareToken)}` : null,
  });
}

/// POST /api/candidates/[id]/prep
/// Generates (or regenerates) the AI interview prep document for a candidate.
/// Body: { resumeText?: string, jobDescription?: string, passcode?: string }
///   - resumeText: optional. If omitted, the candidate's stored resumeText is
///     used (and must be non-empty / >= 100 chars). If provided, it overwrites
///     the stored resumeText on the candidate for reuse next time.
///   - jobDescription: optional. Customizes the prep for a specific role.
///   - passcode: optional. Auto-generated if omitted.
///
/// Creates a new PrepDoc row, atomically swaps the candidate.prepDocId link to
/// point at it (clearing the old link so the unique constraint holds), and
/// triggers generation. On Vercel the row is created in `pending` status and
/// the sandbox worker picks it up; in the sandbox the pipeline runs inline.
///
/// Auth: admin, or the expert who owns the candidate.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();

  const body = await req.json().catch(() => ({}));
  const { resumeText, jobDescription, passcode, template, priorFeedback, targetRound } = (body || {}) as {
    resumeText?: string;
    jobDescription?: string;
    passcode?: string;
    template?: string;
    priorFeedback?: string;
    targetRound?: number;
  };

  // Resolve resume text: prefer the request body, fall back to the stored value.
  const effectiveResume =
    (typeof resumeText === "string" && resumeText.trim().length >= 100
      ? resumeText.trim()
      : null) ?? candidate.resumeText ?? "";

  if (effectiveResume.trim().length < 100) {
    return NextResponse.json(
      {
        error:
          "Resume text is required (at least 100 characters). Paste the candidate's resume and try again.",
      },
      { status: 400 }
    );
  }

  // Persist the resume text on the candidate so the expert doesn't need to
  // paste it again next time.
  const resumeChanged = (candidate.resumeText ?? "") !== effectiveResume;
  if (resumeChanged) {
    await db.candidate.update({ where: { id }, data: { resumeText: effectiveResume } });
  }

  // DUPLICATE-JOB GUARD: if the candidate already has a linked prep doc that
  // is still pending or generating, reject the request instead of creating a
  // second job. This prevents the "double-click Generate -> two jobs race for
  // the same candidate" problem. The expert must wait for the in-flight job
  // to finish (or fail) before regenerating.
  if (candidate.prepDocId) {
    const existing = await db.prepDoc.findUnique({
      where: { id: candidate.prepDocId },
      select: { id: true, status: true, step: true, stepLabel: true, passcode: true },
    });
    if (existing && (existing.status === "pending" || existing.status === "generating")) {
      return NextResponse.json(
        {
          error: "A generation is already in progress for this candidate. Wait for it to finish before regenerating.",
          prepDocId: existing.id,
          status: existing.status,
          step: existing.step,
          stepLabel: existing.stepLabel,
          passcode: existing.passcode,
          viewerUrl: `/prep/${existing.id}?passcode=${encodeURIComponent(existing.passcode)}`,
        },
        { status: 409 }
      );
    }
  }

  const cappedResume = effectiveResume.slice(0, 20000);
  const cappedJD =
    jobDescription && jobDescription.trim().length > 50 ? jobDescription.slice(0, 10000) : null;

  // Auto-generate a passcode if none provided. Use a short random token so the
  // expert doesn't have to invent one; they can share the link as-is.
  const finalPasscode =
    (passcode && passcode.trim().length >= 3 ? passcode.trim() : null) ??
    `prep-${Math.random().toString(36).slice(2, 8)}`;

  // Resolve prior-mock feedback: prefer an explicit value from the request,
  // otherwise auto-assemble from the candidate's existing mock feedback so a
  // regeneration for mock 2/3 doubles down on weak areas automatically.
  const effectivePriorFeedback = (() => {
    if (typeof priorFeedback === "string" && priorFeedback.trim().length > 0) {
      return priorFeedback.trim().slice(0, 8000);
    }
    const chunks: string[] = [];
    if (candidate.mock1Feedback) chunks.push(`Mock 1 feedback:\n${candidate.mock1Feedback}`);
    if (candidate.mock2Feedback) chunks.push(`Mock 2 feedback:\n${candidate.mock2Feedback}`);
    if (candidate.mock3Feedback) chunks.push(`Mock 3 feedback:\n${candidate.mock3Feedback}`);
    if (candidate.feedback) chunks.push(`Overall feedback:\n${candidate.feedback}`);
    return chunks.length ? chunks.join("\n\n").slice(0, 8000) : null;
  })();

  // Normalize the template key (null/empty -> null).
  const effectiveTemplate =
    typeof template === "string" && template.trim() && template !== "generic"
      ? template.trim()
      : null;

  // Normalize the target round (1-3).
  const effectiveTargetRound =
    typeof targetRound === "number" && targetRound >= 1 && targetRound <= 3
      ? Math.floor(targetRound)
      : null;

  // Create the new PrepDoc row in pending state.
  const doc = await db.prepDoc.create({
    data: {
      resumeText: cappedResume,
      jobDescription: cappedJD,
      passcode: finalPasscode,
      status: "pending",
      step: 0,
      stepLabel: PIPELINE_STEPS[0]?.label,
      template: effectiveTemplate,
      priorFeedback: effectivePriorFeedback,
      targetRound: effectiveTargetRound,
    },
  });

  // Atomically swap the link. We use a transaction so the candidate never has
  // a dangling pointer. Inside the transaction we ALSO re-check for a race: if
  // another POST concurrently linked a different pending/generating doc, we
  // abandon our newly-created doc (mark it cancelled) and return the winner.
  // This closes the double-submit race that the pre-transaction guard can't
  // catch (two POSTs reading the same stale candidate row).
  const winner = await db.$transaction(async (tx) => {
    // Re-read the candidate inside the transaction for the latest link.
    const fresh = await tx.candidate.findUnique({ where: { id }, select: { prepDocId: true } });
    if (fresh?.prepDocId && fresh.prepDocId !== doc.id) {
      // Another doc is linked — check if it's still in flight.
      const other = await tx.prepDoc.findUnique({
        where: { id: fresh.prepDocId },
        select: { id: true, status: true, step: true, stepLabel: true, passcode: true },
      });
      if (other && (other.status === "pending" || other.status === "generating")) {
        // Another POST won the race — abandon ours.
        await tx.prepDoc.update({
          where: { id: doc.id },
          data: { status: "failed", error: "Superseded by a concurrent generation request" },
        });
        return { winner: other, ours: false as const };
      }
    }
    // We won (or no race) — swap the link to our doc.
    await tx.candidate.updateMany({
      where: { prepDocId: doc.id },
      data: { prepDocId: null },
    });
    await tx.candidate.update({
      where: { id },
      data: { prepDocId: doc.id },
    });
    return { winner: null, ours: true as const };
  });

  // If another POST won the race, return its doc info (409) so the frontend
  // resumes polling on the winner instead of our abandoned doc.
  if (!winner.ours && winner.winner) {
    const w = winner.winner;
    return NextResponse.json(
      {
        error: "A generation is already in progress for this candidate.",
        prepDocId: w.id,
        status: w.status,
        step: w.step,
        stepLabel: w.stepLabel,
        passcode: w.passcode,
        viewerUrl: `/prep/${w.id}?passcode=${encodeURIComponent(w.passcode)}`,
      },
      { status: 409 }
    );
  }

  // Kick off generation. In the sandbox this runs inline (fast path); on
  // Vercel the row stays pending until the sandbox worker picks it up.
  const canRunLocally = await canRunPipelineLocally();
  if (canRunLocally) {
    void runPipelineInBackground(doc.id, cappedResume, cappedJD, "text", effectiveTemplate, effectivePriorFeedback, effectiveTargetRound);
  }

  return NextResponse.json({
    prepDocId: doc.id,
    status: doc.status,
    step: doc.step,
    stepLabel: doc.stepLabel,
    passcode: finalPasscode,
    viewerUrl: `/prep/${doc.id}?passcode=${encodeURIComponent(finalPasscode)}`,
    template: effectiveTemplate,
    targetRound: effectiveTargetRound,
    usedPriorFeedback: !!effectivePriorFeedback,
  });
}

/// DELETE /api/candidates/[id]/prep
/// Cancel an in-flight generation. Marks the linked prep doc as "failed"
/// with a "Cancelled by user" error so the worker (which checks status before
/// processing) skips it, and the frontend's poller sees the failed status and
/// stops. Does NOT delete the doc row (keeps the audit trail). The expert can
/// then regenerate. Auth: admin, or the expert who owns the candidate.
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();

  if (!candidate.prepDocId) {
    return NextResponse.json({ error: "No prep doc to cancel" }, { status: 404 });
  }

  const doc = await db.prepDoc.findUnique({
    where: { id: candidate.prepDocId },
    select: { id: true, status: true },
  });
  if (!doc) return NextResponse.json({ error: "Prep doc not found" }, { status: 404 });

  // Only pending/generating docs can be cancelled.
  if (doc.status !== "pending" && doc.status !== "generating") {
    return NextResponse.json(
      { error: `Cannot cancel a doc that is already ${doc.status}` },
      { status: 409 }
    );
  }

  // Mark as failed with a cancellation message. The worker's claimNextPending
  // only picks up status="pending", and processDoc's runFullPipeline checks
  // status at each setStep — so a doc flipped to "failed" mid-flight will be
  // abandoned by the worker on its next DB write check.
  await db.prepDoc.update({
    where: { id: doc.id },
    data: { status: "failed", error: "Cancelled by user" },
  });

  // Clear the candidate's link so a fresh generation can start.
  await db.candidate.update({ where: { id }, data: { prepDocId: null } });

  return NextResponse.json({ ok: true, cancelled: doc.id });
}
