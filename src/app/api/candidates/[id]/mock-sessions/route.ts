import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser, unauthorized, forbidden } from "@/lib/auth";

/// Compare an expert's email to a candidate's expert field case-insensitively.
const ownsCandidate = (expertEmail: string | null, candidateExpert: string | null) =>
  (expertEmail || "").toLowerCase() === (candidateExpert || "").toLowerCase();

/// GET /api/candidates/[id]/mock-sessions
/// List mock sessions for a candidate. Admin sees all; expert sees only their
/// own sessions (filtered by expertEmail). Auth: admin or owning expert.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id }, select: { id: true, expert: true } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();

  const sessions = await db.mockSession.findMany({
    where: { candidateId: id },
    orderBy: { createdAt: "desc" },
  });

  return NextResponse.json({
    sessions: sessions.map((s) => ({
      id: s.id,
      prepDocId: s.prepDocId,
      candidateId: s.candidateId,
      expertEmail: s.expertEmail,
      round: s.round,
      responses: s.responses ? JSON.parse(s.responses) : [],
      notes: s.notes,
      score: s.score,
      status: s.status,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      completedAt: s.completedAt,
    })),
  });
}

/// POST /api/candidates/[id]/mock-sessions
/// Start a new mock session for a candidate, based on their linked prep doc.
/// Body: { round?: 1|2|3 }
/// Creates a session in "in_progress" status. Requires the candidate to have a
/// ready prep doc (the session's question checklist comes from that doc).
/// Auth: admin or owning expert.
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const me = await getSessionUser();
  if (!me) return unauthorized();
  const { id } = await ctx.params;

  const candidate = await db.candidate.findUnique({ where: { id } });
  if (!candidate) return NextResponse.json({ error: "Candidate not found" }, { status: 404 });
  if (me.role !== "admin" && !ownsCandidate(me.expertEmail, candidate.expert)) return forbidden();
  if (!candidate.prepDocId) {
    return NextResponse.json({ error: "Generate a prep document first" }, { status: 400 });
  }

  const doc = await db.prepDoc.findUnique({
    where: { id: candidate.prepDocId },
    select: { id: true, status: true },
  });
  if (!doc || doc.status !== "ready") {
    return NextResponse.json({ error: "Prep document is not ready yet" }, { status: 400 });
  }

  const body = await req.json().catch(() => ({}));
  const round = typeof body.round === "number" && body.round >= 1 && body.round <= 3 ? Math.floor(body.round) : 1;

  const session = await db.mockSession.create({
    data: {
      prepDocId: doc.id,
      candidateId: id,
      expertEmail: me.email,
      round,
      responses: JSON.stringify([]),
      notes: null,
      status: "in_progress",
    },
  });

  return NextResponse.json({
    id: session.id,
    prepDocId: session.prepDocId,
    candidateId: session.candidateId,
    expertEmail: session.expertEmail,
    round: session.round,
    responses: [],
    notes: null,
    score: null,
    status: session.status,
    createdAt: session.createdAt,
  });
}
