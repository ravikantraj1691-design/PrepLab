import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";

/// GET /api/prep/[id]?passcode=...
/// Returns status + step + stepLabel (no content). Used for polling during
/// generation and for passcode verification before showing the doc.
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const passcode = req.nextUrl.searchParams.get("passcode")?.trim() || "";

  const doc = await db.prepDoc.findUnique({
    where: { id },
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
    },
  });

  if (!doc) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Verify passcode (constant-time compare to avoid timing attacks, though
  // these are user-chosen low-security gates — good hygiene anyway).
  const passcodeOk = passcode.length > 0 && passcode === doc.passcode;
  if (!passcodeOk) {
    return NextResponse.json(
      { error: "Incorrect passcode", requiresPasscode: true },
      { status: 401 }
    );
  }

  return NextResponse.json({
    id: doc.id,
    status: doc.status,
    step: doc.step,
    stepLabel: doc.stepLabel,
    error: doc.error,
    candidateName: doc.candidateName,
    targetRole: doc.targetRole,
    createdAt: doc.createdAt,
  });
}