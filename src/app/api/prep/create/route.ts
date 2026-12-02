import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { PIPELINE_STEPS } from "@/lib/prep/types";
import { isLLMConfigured } from "@/lib/prep/llm";

/// POST /api/prep/create
/// Body: { resumeText: string, jobDescription?: string, passcode: string, resumeSource: "text"|"pdf" }
///
/// Creates a PrepDoc row with status="pending" and returns immediately. The
/// frontend then polls /api/prep/[id] for status.
///
/// When OPENAI_API_KEY is set (Vercel or sandbox), the pipeline runs inline
/// in a background promise — the response returns immediately with the doc ID,
/// and the pipeline updates the DB row as it progresses. The frontend polls
/// the status endpoint to see progress.
///
/// Without OPENAI_API_KEY, the row stays pending until an external worker
/// processes it.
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
  // creating a second doc. This catches double-clicks on the Generate button.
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

  // When OPENAI_API_KEY is set, run the pipeline inline in a background
  // promise. The response returns immediately with the doc ID; the pipeline
  // updates the DB row as it progresses.
  if (isLLMConfigured()) {
    void runPipelineInBackground(doc.id, cappedResume, cappedJD, source);
  }

  return NextResponse.json({
    id: doc.id,
    status: doc.status,
    step: doc.step,
    stepLabel: doc.stepLabel,
  });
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
