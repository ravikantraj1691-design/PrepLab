import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getSessionUser, unauthorized } from "@/lib/auth";
import { invalidatePrep } from "@/lib/cache-keys";

/// POST /api/prep/[id]/pdf/generate
/// Enqueue background PDF generation for a prep doc. Returns immediately with
/// a "generating" status — the candidate can keep reading the web document
/// while the PDF renders in the sandbox worker. The frontend polls
/// /api/candidates/[id]/prep (which now includes pdfStatus) to know when the
/// PDF is ready, then fetches it from /api/prep/[id]/pdf.
///
/// Auth: logged-in user (expert/admin) OR ?token=<selfShareToken> (candidate).
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const me = await getSessionUser();
  const selfToken = req.nextUrl.searchParams.get("token")?.trim();
  if (!me && !selfToken) return unauthorized();

  const doc = await db.prepDoc.findUnique({
    where: { id },
    select: { id: true, status: true, content: true, passcode: true, pdfStatus: true },
  });
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (doc.status !== "ready" || !doc.content) {
    return NextResponse.json({ error: "Document not ready" }, { status: 409 });
  }

  // Self-token auth: verify the token belongs to a session on THIS doc.
  if (!me && selfToken) {
    const session = await db.mockSession.findUnique({
      where: { selfShareToken: selfToken },
      select: { id: true, prepDocId: true, status: true },
    });
    if (!session || session.prepDocId !== id) {
      return NextResponse.json({ error: "Invalid share token" }, { status: 401 });
    }
  }
  // Expert auth: verify ownership.
  if (me && me.role !== "admin") {
    const candidate = await db.candidate.findFirst({
      where: { prepDocId: doc.id },
      select: { expert: true },
    });
    if (candidate && candidate.expert.toLowerCase() !== (me.expertEmail || "").toLowerCase()) {
      return NextResponse.json({ error: "Not authorized" }, { status: 403 });
    }
  }

  // If PDF is already ready or currently generating, return that status.
  if (doc.pdfStatus === "ready") {
    return NextResponse.json({ pdfStatus: "ready" });
  }
  if (doc.pdfStatus === "generating") {
    return NextResponse.json({ pdfStatus: "generating" });
  }

  // Mark as generating + enqueue the work request.
  await db.prepDoc.update({
    where: { id },
    data: { pdfStatus: "generating", pdfError: null },
  });
  await invalidatePrep(id);

  await db.workRequest.create({
    data: {
      kind: "pdf-generate",
      request: JSON.stringify({ prepDocId: id }),
      status: "pending",
    },
  });

  return NextResponse.json({ pdfStatus: "generating" });
}