import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { writeFile, readFile, unlink, mkdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { exec } from "child_process";
import { promisify } from "util";
import type { PrepContent } from "@/lib/prep/types";
import { generatePrepDocx } from "@/lib/prep/docx-generator";

const execAsync = promisify(exec);

/// GET /api/prep/[id]/pdf?passcode=...
/// Generates and returns a PDF of the prep document.
///
/// Strategy:
///   1. Generate DOCX (pure JS), convert to PDF via soffice (sandbox only).
///   2. Fallback: generate a PDF directly via pdf-lib (works on Vercel, simpler layout).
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

  const content = JSON.parse(doc.content) as PrepContent;

  // === Cache check: if the background PDF job already generated this PDF,
  // serve it instantly (no re-generation). The background job writes to
  // /tmp/prep-pdfs/{id}.pdf in the sandbox worker. ===
  const cachedPdfPath = join("/tmp", "prep-pdfs", `${id}.pdf`);
  if (existsSync(cachedPdfPath)) {
    try {
      const buf = await readFile(cachedPdfPath);
      return pdfResponse(buf, doc.candidateName);
    } catch {
      // cache read failed — fall through to sync generation
    }
  }

  const tmpDir = join("/tmp", "prep-exports");
  if (!existsSync(tmpDir)) await mkdir(tmpDir, { recursive: true });
  const tag = randomBytes(6).toString("hex");

  try {
    // === Strategy 1: DOCX → PDF via LibreOffice (sandbox only — soffice not on Vercel) ===
    const docxPath = join(tmpDir, `${tag}.docx`);
    try {
      const docxBuf = await generatePrepDocx(content);
      await writeFile(docxPath, docxBuf);
      const home = join(tmpDir, `soffice-home-${tag}`);
      await mkdir(home, { recursive: true });
      try {
        await execAsync(
          `HOME="${home}" soffice --headless --convert-to pdf --outdir "${tmpDir}" "${docxPath}"`,
          { maxBuffer: 100 * 1024 * 1024, timeout: 90000 }
        );
        const sofficePdf = join(tmpDir, `${tag}.pdf`);
        if (existsSync(sofficePdf)) {
          const buf = await readFile(sofficePdf);
          await unlink(sofficePdf).catch(() => {});
          return pdfResponse(buf, doc.candidateName);
        }
      } catch (err) {
        console.error("[prep/pdf] soffice conversion failed:", (err as Error)?.message);
      }
    } catch (err) {
      console.error("[prep/pdf] DOCX generation for PDF route failed:", (err as Error)?.message);
    }

    // === Strategy 2: Pure-JS PDF via pdf-lib (works on Vercel) ===
    try {
      const buf = await generatePrepPdfLib(content);
      return pdfResponse(buf, doc.candidateName);
    } catch (err) {
      const detail = (err as Error)?.message ?? "unknown error";
      console.error("[prep/pdf] pdf-lib fallback failed:", detail);
      // Return the error detail so we can diagnose remotely.
      return NextResponse.json(
        {
          error: "PDF generation failed (pdf-lib fallback). Try the DOCX export — it works everywhere and can be saved as PDF from Word/Google Docs.",
          detail,
        },
        { status: 500 }
      );
    }
  } catch (err) {
    console.error("[prep/pdf] error:", err);
    return NextResponse.json({ error: "Failed to generate PDF", detail: (err as Error)?.message }, { status: 500 });
  } finally {
    await unlink(join(tmpDir, `${tag}.docx`)).catch(() => {});
  }
}

function pdfResponse(buf: Buffer, candidateName: string | null) {
  const safeName = (candidateName || "interview-prep").replace(/[^a-z0-9-_]+/gi, "-").toLowerCase();
  const uint8 = new Uint8Array(buf);
  return new NextResponse(uint8, {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${safeName}-prep.pdf"`,
      "Content-Length": String(uint8.length),
    },
  });
}

/// Generate a simple but complete PDF directly via pdf-lib (no external tools).
/// This produces a text-based PDF with all content, simpler styling than the
/// DOCX but fully readable. Used as the Vercel fallback when soffice is absent.
async function generatePrepPdfLib(content: PrepContent): Promise<Buffer> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${content.candidateName} — Interview Prep`);
  pdf.setCreator("Prep Studio");
  pdf.setSubject(content.targetRole);

  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontItalic = await pdf.embedFont(StandardFonts.HelveticaOblique);

  const pageWidth = 595.28; // A4 in points
  const pageHeight = 841.89;
  const margin = 50;
  const contentWidth = pageWidth - margin * 2;
  let page = pdf.addPage([pageWidth, pageHeight]);
  let y = pageHeight - margin;
  const lineHeight = 14;
  const sectionGap = 18;

  const colors = {
    blue: rgb(0.12, 0.23, 0.54),
    darkBlue: rgb(0.12, 0.27, 0.54),
    gray: rgb(0.39, 0.45, 0.55),
    black: rgb(0.06, 0.09, 0.16),
    green: rgb(0.02, 0.59, 0.41),
    purple: rgb(0.42, 0.13, 0.66),
    red: rgb(0.73, 0.11, 0.11),
    yellow: rgb(0.71, 0.33, 0.04),
  };

  const ensureSpace = (needed: number) => {
    if (y - needed < margin) {
      page = pdf.addPage([pageWidth, pageHeight]);
      y = pageHeight - margin;
    }
  };

  const writeText = (text: string, opts: { size?: number; color?: ReturnType<typeof rgb>; bold?: boolean; italic?: boolean; indent?: number; gap?: number } = {}) => {
    const safeText = text || "";
    const size = opts.size ?? 10;
    const color = opts.color ?? colors.black;
    const f = opts.bold ? fontBold : opts.italic ? fontItalic : font;
    const indent = opts.indent ?? 0;
    const gap = opts.gap ?? 0;
    // Word-wrap
    const words = safeText.split(" ");
    let line = "";
    const maxWidth = contentWidth - indent;
    for (const word of words) {
      const test = line ? line + " " + word : word;
      try {
        const w = f.widthOfTextAtSize(test, size);
        if (w > maxWidth && line) {
          ensureSpace(lineHeight);
          page.drawText(line, { x: margin + indent, y, size, font: f, color });
          y -= lineHeight;
          line = word;
        } else {
          line = test;
        }
      } catch {
        // glyph not in font — skip
        line = test;
      }
    }
    if (line) {
      ensureSpace(lineHeight);
      try {
        page.drawText(line, { x: margin + indent, y, size, font: f, color });
      } catch {
        // skip unrenderable
      }
      y -= lineHeight;
    }
    if (gap) y -= gap;
  };

  const writeHeading = (text: string, size = 16, color = colors.blue) => {
    y -= sectionGap;
    ensureSpace(size + 10);
    try {
      page.drawText(text, { x: margin, y, size, font: fontBold, color });
    } catch {}
    y -= size + 8;
  };

  const writeDivider = () => {
    y -= 8;
    ensureSpace(2);
    page.drawLine({ start: { x: margin, y }, end: { x: margin + contentWidth, y }, thickness: 0.5, color: colors.gray, opacity: 0.3 });
    y -= 8;
  };

  // === Cover ===
  y = pageHeight - margin - 40;
  writeText(content.candidateName, { size: 24, color: colors.darkBlue, bold: true, gap: 6 });
  writeText(content.targetRole, { size: 14, color: colors.gray, italic: true, gap: 4 });
  const totalQ = content.questions.length;
  const totalFU = content.questions.reduce((s, q) => s + (q.followUps?.length ?? 0), 0);
  writeText(`Generated ${fmtDate(content.generatedAt)}  ·  ${totalQ} questions  ·  ${totalFU} follow-ups`, { size: 9, color: colors.gray, gap: 20 });
  writeDivider();

  // === Executive Summary ===
  writeHeading("Executive Summary");
  const summaryText = content.executiveSummary || "";
  for (const p of summaryText.split("\n\n").filter(Boolean)) {
    writeText(p, { size: 10, gap: 6 });
  }
  if (!summaryText.trim()) {
    writeText("(Executive summary not available.)", { size: 10, color: colors.gray, italic: true, gap: 6 });
  }

  // === Skill Gap Matrix ===
  if (content.skillGapMatrix && content.skillGapMatrix.length > 0) {
    writeHeading("Skill Gap Matrix");
    for (const g of content.skillGapMatrix) {
      const levelColor = g.level === "strong" ? colors.green : g.level === "gap" ? colors.red : colors.yellow;
      const levelLabel = g.level === "strong" ? "Strong" : g.level === "gap" ? "Gap" : "Related";
      writeText(`${g.skill}  [${levelLabel}]`, { size: 10, bold: true, color: levelColor, indent: 0, gap: 2 });
      writeText(g.evidence, { size: 9, color: colors.gray, indent: 12, gap: 6 });
    }
  }

  // === Quick Reference ===
  const qr = content.quickReference;
  if (qr.thirtySecondPitch || qr.twoMinutePitch) {
    writeHeading("Quick Reference");
    if (qr.thirtySecondPitch) {
      writeText("30-Second Pitch", { size: 11, bold: true, color: colors.blue, gap: 4 });
      writeText(qr.thirtySecondPitch, { size: 10, gap: 10 });
    }
    if (qr.twoMinutePitch) {
      writeText("2-Minute Pitch", { size: 11, bold: true, color: colors.blue, gap: 4 });
      writeText(qr.twoMinutePitch, { size: 10, gap: 10 });
    }
    if (qr.metrics && qr.metrics.length > 0) {
      writeText("Metrics to Memorize", { size: 11, bold: true, color: colors.blue, gap: 4 });
      for (const m of qr.metrics) {
        writeText(`${m.label}: ${m.value}`, { size: 10, indent: 12, gap: 2 });
      }
    }
  }

  // === Questions ===
  writeHeading("Interview Questions & Answers");
  const TYPE_LABELS: Record<string, string> = {
    company: "Company Questions", project: "Project Questions", technical: "Technical Deep-Dive",
    coding: "Coding Exercises", system_design: "System Design", scenario: "Scenario Questions",
    behavioral: "Behavioral (STAR)", followup: "Interviewer Cross-Questions",
  };
  const TYPE_ORDER = ["company", "project", "technical", "coding", "system_design", "scenario", "behavioral", "followup"];
  let qidx = 0;
  for (const qtype of TYPE_ORDER) {
    const typeQs = content.questions.filter((q) => q.type === qtype);
    if (typeQs.length === 0) continue;
    writeHeading(`${TYPE_LABELS[qtype]} (${typeQs.length})`, 13, colors.darkBlue);
    for (const q of typeQs) {
      qidx++;
      writeText(`Q${qidx}: ${TYPE_LABELS[qtype]}`, { size: 11, bold: true, color: colors.darkBlue, gap: 4 });
      if (q.scope?.employer) {
        const scopeText = q.scope.employer + (q.scope.project ? ` / ${q.scope.project}` : "");
        writeText(scopeText, { size: 9, italic: true, color: colors.gray, indent: 0, gap: 2 });
      }
      writeText(q.question || "", { size: 10, bold: true, gap: 4 });
      writeText("Answer:", { size: 9, bold: true, color: colors.blue, gap: 2 });
      const answerText = q.answer || "";
      for (const p of answerText.split("\n\n").filter(Boolean)) {
        writeText(p, { size: 10, gap: 4 });
      }
      if (!answerText.trim()) {
        writeText("(No model answer generated.)", { size: 9, italic: true, color: colors.gray, gap: 4 });
      }
      if (q.keyPoints && q.keyPoints.length > 0) {
        writeText("Key takeaways:", { size: 9, bold: true, color: colors.purple, gap: 2 });
        for (const kp of q.keyPoints) {
          writeText(`  • ${kp}`, { size: 9, indent: 8, gap: 1 });
        }
        y -= 4;
      }
      const fus = q.followUps || [];
      if (fus.length > 0) {
        writeText(`Follow-ups (${fus.length}):`, { size: 9, bold: true, color: colors.green, gap: 2 });
        fus.forEach((fuRaw, i) => {
          const fu = typeof fuRaw === "string" ? { question: fuRaw, answer: "", intent: "" } : fuRaw;
          writeText(`  → ${fu.question}`, { size: 9, italic: true, color: colors.green, indent: 8, gap: 1 });
          if (fu.intent) writeText(`    Why: ${fu.intent}`, { size: 8, color: colors.gray, indent: 12, gap: 1 });
          if (fu.answer) writeText(`    A: ${fu.answer}`, { size: 9, indent: 12, gap: 3 });
        });
      }
      writeDivider();
    }
  }

  const bytes = await pdf.save();
  return Buffer.from(bytes);
}

function fmtDate(iso: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return iso;
  }
}
