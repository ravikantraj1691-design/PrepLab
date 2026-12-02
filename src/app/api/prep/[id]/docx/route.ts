import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import type { PrepContent } from "@/lib/prep/types";

/// GET /api/prep/[id]/docx?passcode=...
/// Generates and returns a DOCX of the prep document.
/// Uses pure-JS generator (works on Vercel) — no Python required.
export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ id: string }> }
) {
  const { id } = await ctx.params;
  const passcode = req.nextUrl.searchParams.get("passcode")?.trim() || "";

  const doc = await db.prepDoc.findUnique({
    where: { id },
    select: { id: true, status: true, content: true, passcode: true, candidateName: true, error: true },
  });

  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (passcode !== doc.passcode) {
    return NextResponse.json({ error: "Incorrect passcode", requiresPasscode: true }, { status: 401 });
  }
  if (doc.status !== "ready" || !doc.content) {
    return NextResponse.json(
      { error: doc.status === "failed" ? (doc.error ?? "Generation failed") : "Document is not ready yet" },
      { status: doc.status === "failed" ? 500 : 409 }
    );
  }

  try {
    const content = JSON.parse(doc.content) as PrepContent;
    // Use the pure-JS generator (works everywhere — Vercel + sandbox).
    const { generatePrepDocx } = await import("@/lib/prep/docx-generator");
    const buf = await generatePrepDocx(content);
    const uint8 = new Uint8Array(buf);

    const safeName = (doc.candidateName || "interview-prep").replace(/[^a-z0-9-_]+/gi, "-").toLowerCase();
    return new NextResponse(uint8, {
      status: 200,
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${safeName}-prep.docx"`,
        "Content-Length": String(uint8.length),
      },
    });
  } catch (err) {
    console.error("[prep/docx] error:", err);
    return NextResponse.json({ error: "Failed to generate DOCX", detail: (err as Error)?.message }, { status: 500 });
  }
}