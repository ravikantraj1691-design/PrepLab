import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { PIPELINE_STEPS } from "@/lib/prep/types";

/// POST /api/prep/create
/// Body: { resumeText: string, jobDescription?: string, passcode: string, resumeSource: "text"|"pdf" }
///
/// Creates a PrepDoc row with status="pending" and returns immediately. The
/// frontend then polls /api/prep/[id] for status. Generation is performed by
/// an out-of-band worker (sandbox-only, because the z-ai internal API is not
/// reachable from Vercel serverless functions):
///
///   - In the sandbox/local dev environment, the worker runs alongside the
///     Next.js dev server (see scripts/prep-worker.ts). It polls Neon for
///     `pending` rows and runs the full pipeline, writing status updates and
///     the final content back to the DB.
///   - On Vercel, no worker runs; rows created here wait for the sandbox
///     worker to pick them up. This works because Neon is shared between
///     Vercel and the sandbox.
///
/// If we ARE in the sandbox (detected by availability of /etc/.z-ai-config
/// and a non-Vercel env), we kick off the pipeline inline as a fast path
/// that also serves the dev server. In all cases the row exists immediately
/// so the UI can start polling.
export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const { resumeText, jobDescription, passcode, resumeSource } = body as {
    resumeText?: string;
    jobDescription?: string;
    passcode?: string;
    resumeSource?: "text" | "pdf";
  };

  if (!resumeText || typeof resumeText !== "string" || resumeText.trim().length < 100) {
    return NextResponse.json(
      { error: "Resume text is required and must be at least 100 characters." },
      { status: 400 }
    );
  }
  if (!passcode || typeof passcode !== "string" || passcode.trim().length < 3) {
    return NextResponse.json(
      { error: "Passcode is required (min 3 characters)." },
      { status: 400 }
    );
  }

  const cappedResume = resumeText.slice(0, 20000);
  const cappedJD = jobDescription && jobDescription.trim().length > 50 ? jobDescription.slice(0, 10000) : null;
  const source: "text" | "pdf" = resumeSource === "pdf" ? "pdf" : "text";

  // DUPLICATE-JOB GUARD: if a doc with the same passcode is still pending or
  // generating and was created within the last 2 minutes, return it instead of
  // creating a second doc. This catches double-clicks on the Generate button
  // (the standalone /prep page has no candidate link to dedupe by, so we use
  // passcode + recency as the dedupe key). After 2 minutes we assume the
  // previous submit was either abandoned or the user legitimately wants a
  // fresh generation.
  const recentCutoff = new Date(Date.now() - 2 * 60 * 1000);
  const existing = await db.prepDoc.findFirst({
    where: {
      passcode: passcode.trim(),
      status: { in: ["pending", "generating"] },
      createdAt: { gte: recentCutoff },
    },
    select: { id: true, status: true, step: true, stepLabel: true, passcode: true },
    orderBy: { createdAt: "desc" },
  });
  if (existing) {
    return NextResponse.json(
      {
        id: existing.id,
        status: existing.status,
        step: existing.step,
        stepLabel: existing.stepLabel,
        viewerUrl: `/prep/${existing.id}?passcode=${encodeURIComponent(existing.passcode)}`,
        deduped: true,
      },
      { status: 200 }
    );
  }

  // Create the row first so the ID exists and the UI can poll status.
  const doc = await db.prepDoc.create({
    data: {
      resumeText: cappedResume,
      jobDescription: cappedJD,
      passcode: passcode.trim(),
      status: "pending",
      step: 0,
      stepLabel: PIPELINE_STEPS[0]?.label,
    },
  });

  // Fast path: if we're in the sandbox (z-ai config available), run the
  // pipeline inline. The response still returns immediately because we
  // don't await the pipeline. The sandbox worker (scripts/prep-worker.ts)
  // is the primary driver on Vercel; this inline path is for local dev.
  const canRunLocally = await canRunPipelineLocally();
  if (canRunLocally) {
    void runPipelineInBackground(doc.id, cappedResume, cappedJD, source);
  }

  return NextResponse.json({
    id: doc.id,
    status: doc.status,
    step: doc.step,
    stepLabel: doc.stepLabel,
  });
}

/// Detect whether the pipeline can run in this environment. We check for the
/// local z-ai config file (only present in the sandbox) instead of env vars,
/// because Vercel sets ZAI_BASE_URL but the internal hostname is unreachable
/// from serverless.
async function canRunPipelineLocally(): Promise<boolean> {
  try {
    const fs = await import("node:fs/promises");
    await fs.access("/etc/.z-ai-config");
    return true;
  } catch {
    return false;
  }
}

/// Fire the pipeline in the background without blocking the response. Errors
/// are logged; the pipeline itself updates the DB row status to "failed" on
/// error, so the polling UI will surface it.
async function runPipelineInBackground(
  prepDocId: string,
  resumeText: string,
  jdText: string | null,
  resumeSource: "text" | "pdf"
): Promise<void> {
  try {
    const { runFullPipeline } = await import("@/lib/prep/pipeline");
    await runFullPipeline({
      prepDocId,
      resumeText,
      jdText,
      resumeSource,
    });
  } catch (err) {
    console.error(`[prep] pipeline failed for doc ${prepDocId}:`, err);
  }
}