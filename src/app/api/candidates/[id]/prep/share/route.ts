import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser, unauthorized, forbidden } from "@/lib/auth";
import { randomBytes } from "crypto";

/// Compare an expert's email to a candidate's expert field case-insensitively.
const ownsCandidate = (expertEmail: string | null, candidateExpert: string | null) =>
  (expertEmail || "").toLowerCase() === (candidateExpert || "").toLowerCase();

/// PATCH /api/candidates/[id]/prep/share
/// Manage the candidate-facing share link for a candidate's prep doc.
/// Body: { action: "enable" | "disable" | "rotate" | "update", hideAnswers?: boolean }
///   - enable: create a shareToken if none exists; returns the share URL.
///   - disable: clear the shareToken (revokes the link).
///   - rotate: replace the shareToken with a new one (old link stops working).
///   - update: change hideAnswers only.
///
/// Auth: admin, or the expert who owns the candidate.
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();
  if (!candidate.prepDocId) {
    return NextResponse.json({ error: "No prep doc linked to this candidate" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const { action, hideAnswers } = (body || {}) as { action?: string; hideAnswers?: boolean };
  if (!action || !["enable", "disable", "rotate", "update"].includes(action)) {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const doc = await db.prepDoc.findUnique({ where: { id: candidate.prepDocId } });
  if (!doc) return NextResponse.json({ error: "Prep doc not found" }, { status: 404 });

  let newToken: string | null = doc.shareToken;
  let newHideAnswers = doc.hideAnswers;

  if (action === "enable") {
    if (!doc.shareToken) {
      newToken = randomBytes(9).toString("base64url");
    }
    if (typeof hideAnswers === "boolean") newHideAnswers = hideAnswers;
  } else if (action === "disable") {
    newToken = null;
  } else if (action === "rotate") {
    newToken = randomBytes(9).toString("base64url");
    if (typeof hideAnswers === "boolean") newHideAnswers = hideAnswers;
  } else if (action === "update") {
    if (typeof hideAnswers === "boolean") newHideAnswers = hideAnswers;
  }

  await db.prepDoc.update({
    where: { id: doc.id },
    data: { shareToken: newToken, hideAnswers: newHideAnswers },
  });

  return NextResponse.json({
    shareToken: newToken,
    hideAnswers: newHideAnswers,
    shareUrl: newToken ? `/prep/${doc.id}/shared?token=${encodeURIComponent(newToken)}` : null,
  });
}
