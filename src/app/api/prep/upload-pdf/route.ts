import { NextRequest, NextResponse } from "next/server";
import { writeFile, readFile, unlink, mkdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { randomBytes } from "crypto";
import { exec } from "child_process";
import { promisify } from "util";

const execAsync = promisify(exec);

/// POST /api/prep/upload-pdf
/// Accepts a multipart/form-data upload with a single PDF file.
/// Extracts text via the pdf skill's extract.text tool and returns it.
/// Used by the /prep landing page when the user uploads a resume PDF.
export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const file = formData.get("resume");
    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: "No file uploaded (field name must be 'resume')" }, { status: 400 });
    }
    if (file.type !== "application/pdf" && !file.name.toLowerCase().endsWith(".pdf")) {
      return NextResponse.json({ error: "Only PDF files are supported" }, { status: 400 });
    }
    if (file.size > 5 * 1024 * 1024) {
      return NextResponse.json({ error: "File too large (max 5 MB)" }, { status: 400 });
    }

    // Write to a temp dir. We use a random name under /tmp (not the project
    // dir) so it's automatically cleaned up by the OS.
    const tmpDir = join("/tmp", "prep-uploads");
    if (!existsSync(tmpDir)) await mkdir(tmpDir, { recursive: true });
    const tmpName = `${randomBytes(8).toString("hex")}.pdf`;
    const tmpPath = join(tmpDir, tmpName);
    const bytes = await file.arrayBuffer();
    await writeFile(tmpPath, Buffer.from(bytes));

    try {
      // Try pdftotext first (fastest, most reliable for text-based PDFs).
      let text = "";
      try {
        const { stdout } = await execAsync(`pdftotext -layout "${tmpPath}" -`, {
          maxBuffer: 10 * 1024 * 1024,
        });
        text = stdout;
      } catch {
        // Fallback to the pdf skill's Python extract tool.
        const pdfSkillDir = "/home/z/my-project/skills/pdf";
        try {
          const { stdout } = await execAsync(
            `python3 "${pdfSkillDir}/scripts/pdf.py" extract.text "${tmpPath}"`,
            { maxBuffer: 10 * 1024 * 1024 }
          );
          text = stdout;
        } catch {
          // Last resort: pypdf via python -c
          const { stdout } = await execAsync(
            `python3 -c "import pypdf; r=pypdf.PdfReader('${tmpPath}'); print('\\n\\n'.join(p.extract_text() or '' for p in r.pages))"`,
            { maxBuffer: 10 * 1024 * 1024 }
          );
          text = stdout;
        }
      }

      text = text.trim();
      if (text.length < 50) {
        return NextResponse.json(
          { error: "Could not extract text from this PDF. It may be a scanned image — please paste the resume text instead." },
          { status: 422 }
        );
      }

      return NextResponse.json({
        text,
        fileName: file.name,
        pages: text.split("\f").length, // form-feed = page break in pdftotext
        source: "pdf",
      });
    } finally {
      await unlink(tmpPath).catch(() => {});
    }
  } catch (err) {
    console.error("[prep/upload-pdf] error:", err);
    return NextResponse.json(
      { error: "Failed to process PDF upload", detail: (err as Error)?.message },
      { status: 500 }
    );
  }
}