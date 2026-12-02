import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import type { PrepContent, Question } from "@/lib/prep/types";

/// GET /api/prep/[id]/shared?token=...
/// Returns the prep content for the candidate-facing read-only view, gated by
/// the shareToken (NOT the expert passcode). When the doc has hideAnswers=true,
/// model answers, key points, and follow-up intents are stripped so the
/// candidate can self-prep without spoilers.
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const token = req.nextUrl.searchParams.get("token")?.trim() || "";

  const doc = await db.prepDoc.findUnique({
    where: { id },
    select: { id: true, status: true, content: true, shareToken: true, hideAnswers: true, error: true },
  });

  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });

  // Share link must be enabled AND the token must match.
  if (!doc.shareToken || token !== doc.shareToken) {
    return NextResponse.json({ error: "Invalid or expired share link", requiresToken: true }, { status: 401 });
  }

  if (doc.status !== "ready" || !doc.content) {
    return NextResponse.json(
      {
        error: doc.status === "failed" ? (doc.error ?? "Generation failed") : "Document is not ready yet",
        status: doc.status,
      },
      { status: doc.status === "failed" ? 500 : 409 }
    );
  }

  try {
    const content = JSON.parse(doc.content) as PrepContent;

    // Candidate-facing spoiler-free mode: strip answers, key points, and
    // follow-up intents. Keep the question text and follow-up question text
    // (those are prompts to practice, not spoilers).
    if (doc.hideAnswers) {
      const stripped: PrepContent = {
        ...content,
        questions: content.questions.map((q: Question) => ({
          ...q,
          answer: "",
          keyPoints: [],
          followUps: (q.followUps ?? []).map((fu) => ({
            question: fu.question,
            answer: "",
            intent: "",
          })),
        })),
        // Pitches reveal too much pre-written content; blank them in spoiler mode.
        quickReference: {
          ...content.quickReference,
          thirtySecondPitch: "",
          twoMinutePitch: "",
        },
      };
      return NextResponse.json({ ...stripped, candidateMode: true, hideAnswers: true });
    }

    return NextResponse.json({ ...content, candidateMode: true, hideAnswers: false });
  } catch {
    return NextResponse.json({ error: "Stored content is corrupt" }, { status: 500 });
  }
}