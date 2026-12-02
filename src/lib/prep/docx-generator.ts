// Pure-JavaScript DOCX generator for prep documents.
// Works on Vercel (no Python needed) and the sandbox.
import {
  Document, Packer, Paragraph, TextRun, HeadingLevel, AlignmentType,
  Table, TableRow, TableCell, WidthType, BorderStyle, ShadingType,
  PageBreak, LevelFormat,
} from "docx";
import type { PrepContent, Question, FollowUp } from "./types";

const TYPE_LABELS: Record<string, string> = {
  company: "Company Question",
  project: "Project Question",
  technical: "Technical Deep-Dive",
  coding: "Coding Exercise",
  system_design: "System Design",
  scenario: "Scenario Question",
  behavioral: "Behavioral (STAR)",
  followup: "Interviewer Cross-Question",
};
const TYPE_ORDER = ["company", "project", "technical", "coding", "system_design", "scenario", "behavioral", "followup"];

const BLUE = "1E3A8A";
const DARK_BLUE = "1E40AF";
const GRAY = "64748B";
const BLACK = "0F172A";
const GREEN = "059669";
const YELLOW = "B45309";
const RED = "B91C1C";
const PURPLE = "6B21A8";
const LIGHT_BLUE_BG = "DBEAFE";
const LIGHT_GREEN_BG = "DCFCE7";
const LIGHT_YELLOW_BG = "FEF3C7";
const LIGHT_RED_BG = "FEE2E2";
const LIGHT_PURPLE_BG = "FAF5FF";
const HEADER_BG = "1E3A8A";

function normalizeFollowUp(fu: FollowUp | string): FollowUp {
  if (typeof fu === "string") return { question: fu, answer: "", intent: "" };
  return {
    question: fu.question || "",
    answer: fu.answer || "",
    intent: fu.intent || "",
  };
}

function fmtDate(iso: string): string {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" });
  } catch {
    return iso;
  }
}

function para(text: string, opts: { bold?: boolean; italic?: boolean; color?: string; size?: number; align?: (typeof AlignmentType)[keyof typeof AlignmentType]; spaceAfter?: number } = {}): Paragraph {
  return new Paragraph({
    alignment: opts.align,
    spacing: { after: opts.spaceAfter ?? 120 },
    children: [
      new TextRun({
        text,
        bold: opts.bold,
        italics: opts.italic,
        color: opts.color,
        size: opts.size ? opts.size * 2 : 22, // half-points
      }),
    ],
  });
}

function heading(text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel], color = BLUE): Paragraph {
  return new Paragraph({
    heading: level,
    spacing: { before: 240, after: 120 },
    children: [new TextRun({ text, color, bold: true })],
  });
}

function makeQuestionBlock(q: Question, idx: number): Paragraph[] {
  const blocks: Paragraph[] = [];
  const typeLabel = TYPE_LABELS[q.type] || "Question";
  const scope = q.scope;

  // Header
  blocks.push(
    new Paragraph({
      heading: HeadingLevel.HEADING_3,
      spacing: { before: 240, after: 60 },
      children: [new TextRun({ text: `Q${idx}: ${typeLabel}`, color: DARK_BLUE, bold: true })],
    })
  );
  if (scope?.employer) {
    const scopeText = scope.employer + (scope.project ? ` — ${scope.project}` : "");
    blocks.push(para(scopeText, { italic: true, color: GRAY, size: 10 }));
  }

  // Question
  blocks.push(
    new Paragraph({
      spacing: { after: 160 },
      children: [new TextRun({ text: q.question || "", bold: true, size: 22 })],
    })
  );

  // Answer label + body
  blocks.push(para("Answer:", { bold: true, color: BLUE, size: 10, spaceAfter: 40 }));
  const answerText = q.answer || "";
  for (const paraText of answerText.split("\n\n").filter(Boolean)) {
    blocks.push(para(paraText, { size: 11, spaceAfter: 120 }));
  }
  if (!answerText.trim()) {
    blocks.push(para("(No model answer generated for this question.)", { italic: true, color: GRAY, size: 10, spaceAfter: 120 }));
  }

  // Key points
  const kps = q.keyPoints || [];
  if (kps.length > 0) {
    blocks.push(para("Key takeaways to memorize:", { bold: true, color: PURPLE, size: 10, spaceAfter: 40 }));
    for (const kp of kps) {
      blocks.push(
        new Paragraph({
          bullet: { level: 0 },
          spacing: { after: 40 },
          children: [new TextRun({ text: kp || "", size: 20 })],
        })
      );
    }
  }

  // Follow-ups
  const fus = q.followUps || [];
  if (fus.length > 0) {
    blocks.push(para(`Likely interviewer follow-ups (${fus.length}):`, { bold: true, color: GREEN, size: 10, spaceAfter: 40 }));
    fus.forEach((fuRaw, i) => {
      const fu = normalizeFollowUp(fuRaw);
      blocks.push(
        new Paragraph({
          spacing: { after: 40 },
          children: [
            new TextRun({ text: `  Follow-up ${i + 1}: `, bold: true, color: GREEN, size: 20 }),
            new TextRun({ text: fu.question, italics: true, size: 20 }),
          ],
        })
      );
      if (fu.intent) {
        blocks.push(para(`    Why they ask: ${fu.intent}`, { italic: true, color: GRAY, size: 9, spaceAfter: 40 }));
      }
      if (fu.answer) {
        blocks.push(para(`    Suggested answer: ${fu.answer}`, { size: 10, spaceAfter: 80 }));
      }
    });
  }

  blocks.push(new Paragraph({ spacing: { after: 200 }, children: [] }));
  return blocks;
}

function buildSkillGapTable(content: PrepContent): Table {
  const levelMeta: Record<string, { color: string; bg: string; label: string }> = {
    strong: { color: GREEN, bg: LIGHT_GREEN_BG, label: "Strong" },
    related: { color: YELLOW, bg: LIGHT_YELLOW_BG, label: "Related" },
    gap: { color: RED, bg: LIGHT_RED_BG, label: "Gap" },
  };

  const headerRow = new TableRow({
    tableHeader: true,
    children: ["Skill", "Level", "Evidence"].map(
      (t) =>
        new TableCell({
          shading: { type: ShadingType.CLEAR, fill: HEADER_BG },
          children: [new Paragraph({ children: [new TextRun({ text: t, bold: true, color: "FFFFFF", size: 20 })] })],
        })
    ),
  });

  const rows = (content.skillGapMatrix || []).map((g) => {
    const meta = levelMeta[g.level] || levelMeta.related;
    return new TableRow({
      children: [
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: g.skill, bold: true, size: 20 })] })],
        }),
        new TableCell({
          shading: { type: ShadingType.CLEAR, fill: meta.bg },
          children: [new Paragraph({ children: [new TextRun({ text: meta.label, bold: true, color: meta.color, size: 20 })] })],
        }),
        new TableCell({
          children: [new Paragraph({ children: [new TextRun({ text: g.evidence, size: 20 })] })],
        }),
      ],
    });
  });

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...rows],
  });
}

function buildMetricsTable(content: PrepContent): Table {
  const headerRow = new TableRow({
    tableHeader: true,
    children: ["Context", "Metric"].map(
      (t) =>
        new TableCell({
          shading: { type: ShadingType.CLEAR, fill: "F1F5F9" },
          children: [new Paragraph({ children: [new TextRun({ text: t, bold: true, size: 20 })] })],
        })
    ),
  });
  const rows = (content.quickReference.metrics || []).map(
    (m) =>
      new TableRow({
        children: [
          new TableCell({ children: [new Paragraph({ children: [new TextRun({ text: m.label, size: 20 })] })] }),
          new TableCell({
            children: [new Paragraph({ children: [new TextRun({ text: m.value, bold: true, color: GREEN, size: 20 })] })],
          }),
        ],
      })
  );
  return new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows: [headerRow, ...rows] });
}

export async function generatePrepDocx(content: PrepContent): Promise<Buffer> {
  const children: (Paragraph | Table)[] = [];

  // === Cover ===
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { before: 1200, after: 120 },
      children: [new TextRun({ text: content.candidateName, bold: true, color: DARK_BLUE, size: 56 })],
    })
  );
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 80 },
      children: [new TextRun({ text: content.targetRole, italics: true, color: GRAY, size: 28 })],
    })
  );
  const totalQ = content.questions.length;
  const totalFU = content.questions.reduce((s, q) => s + (q.followUps?.length ?? 0), 0);
  children.push(
    new Paragraph({
      alignment: AlignmentType.CENTER,
      spacing: { after: 400 },
      children: [new TextRun({ text: `Generated ${fmtDate(content.generatedAt)}  ·  ${totalQ} questions  ·  ${totalFU} follow-ups`, color: GRAY, size: 18 })],
    })
  );

  // === Executive Summary ===
  children.push(heading("Executive Summary", HeadingLevel.HEADING_1));
  const summaryText = content.executiveSummary || "";
  for (const p of summaryText.split("\n\n").filter(Boolean)) {
    children.push(para(p, { size: 11, spaceAfter: 160 }));
  }
  if (!summaryText.trim()) {
    children.push(para("(Executive summary not available.)", { italic: true, color: GRAY, size: 10 }));
  }

  // === Skill Gap Matrix ===
  if (content.skillGapMatrix && content.skillGapMatrix.length > 0) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(heading("Skill Gap Matrix", HeadingLevel.HEADING_1));
    children.push(
      para(
        "Required skills mapped to resume evidence. Strong = direct evidence; Related = adjacent experience; Gap = not on resume.",
        { italic: true, color: GRAY, size: 10, spaceAfter: 160 }
      )
    );
    children.push(buildSkillGapTable(content));
  }

  // === Quick Reference ===
  const qr = content.quickReference;
  if (qr.thirtySecondPitch || qr.twoMinutePitch || (qr.metrics && qr.metrics.length > 0)) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(heading("Quick Reference", HeadingLevel.HEADING_1));

    if (qr.thirtySecondPitch) {
      children.push(para("30-Second Pitch", { bold: true, color: BLUE, size: 12, spaceAfter: 80 }));
      children.push(para(qr.thirtySecondPitch, { size: 11, spaceAfter: 200 }));
    }
    if (qr.twoMinutePitch) {
      children.push(para("2-Minute Pitch", { bold: true, color: BLUE, size: 12, spaceAfter: 80 }));
      children.push(para(qr.twoMinutePitch, { size: 11, spaceAfter: 200 }));
    }
    if (qr.metrics && qr.metrics.length > 0) {
      children.push(para("Metrics to Memorize", { bold: true, color: BLUE, size: 12, spaceAfter: 80 }));
      children.push(buildMetricsTable(content));
    }
  }

  // === Questions by type ===
  children.push(new Paragraph({ children: [new PageBreak()] }));
  children.push(heading("Interview Questions & Answers", HeadingLevel.HEADING_1));
  children.push(
    para(
      `${totalQ} questions across ${TYPE_ORDER.length} categories, each with model answer, key takeaways, and likely interviewer follow-ups.`,
      { italic: true, color: GRAY, size: 10, spaceAfter: 200 }
    )
  );

  let qidx = 0;
  for (const qtype of TYPE_ORDER) {
    const typeQs = content.questions.filter((q) => q.type === qtype);
    if (typeQs.length === 0) continue;
    children.push(heading(`${TYPE_LABELS[qtype]} (${typeQs.length})`, HeadingLevel.HEADING_2, DARK_BLUE));
    for (const q of typeQs) {
      qidx++;
      for (const block of makeQuestionBlock(q, qidx)) {
        children.push(block);
      }
    }
  }

  // === Appendix: Resume Analysis ===
  const resume = content.pipelineStats.resumeAnalysis;
  if (resume) {
    children.push(new Paragraph({ children: [new PageBreak()] }));
    children.push(heading("Appendix: Resume Analysis", HeadingLevel.HEADING_1));
    if (resume.summary) {
      children.push(para("Summary", { bold: true, color: BLUE, size: 12, spaceAfter: 80 }));
      children.push(para(resume.summary, { size: 11, spaceAfter: 200 }));
    }
    for (const emp of resume.employers || []) {
      children.push(
        new Paragraph({
          spacing: { before: 120, after: 60 },
          children: [
            new TextRun({ text: `${emp.name} — ${emp.role}`, bold: true, size: 22 }),
            ...(emp.duration ? [new TextRun({ text: `  (${emp.duration})`, italics: true, color: GRAY, size: 20 })] : []),
          ],
        })
      );
      for (const proj of emp.projects || []) {
        children.push(
          new Paragraph({
            bullet: { level: 0 },
            spacing: { after: 40 },
            children: [
              new TextRun({ text: proj.name, bold: true, size: 20 }),
              ...(proj.description ? [new TextRun({ text: `: ${proj.description}`, size: 20 })] : []),
            ],
          })
        );
        for (const ach of proj.achievements || []) {
          children.push(
            new Paragraph({
              bullet: { level: 1 },
              spacing: { after: 20 },
              children: [new TextRun({ text: ach, color: GREEN, size: 18 })],
            })
          );
        }
      }
    }
  }

  const doc = new Document({
    creator: "Prep Studio",
    title: `${content.candidateName} — Interview Prep`,
    description: content.targetRole,
    sections: [{ properties: {}, children }],
  });

  return Packer.toBuffer(doc);
}