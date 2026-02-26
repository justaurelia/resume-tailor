export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import * as fs from "fs";
import * as path from "path";
import { runPython } from "@/lib/runPython";
import { evaluate } from "@/lib/evaluate";
import {
  extractCompanyName,
  extractLastName,
  sanitizeForFilename,
  slugifyCompany,
  slugifyTargetRole,
} from "@/lib/extractCompany";
/** Folder name: companyName_date (e.g. acme-corp_2025-02-23). If exists, we overwrite. */
function generatedFolderName(companyName: string): string {
  const slug = slugifyCompany(companyName);
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  return `${slug}_${date}`;
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const jobDescription =
      typeof body.jobDescription === "string" ? body.jobDescription : "";

    if (!jobDescription || jobDescription.trim().length < 50) {
      return NextResponse.json(
        { error: "Job description must be at least 50 characters" },
        { status: 400 }
      );
    }

    const cwd = process.cwd();
    const companyName = extractCompanyName(jobDescription.trim());
    const companySlug = slugifyCompany(companyName);
    const folderName = generatedFolderName(companyName);

    const outDir = path.join(cwd, "public", "generated", folderName);
    fs.mkdirSync(outDir, { recursive: true });

    const jobPath = path.join(outDir, "job.txt");
    fs.writeFileSync(jobPath, jobDescription.trim(), "utf-8");

    const templatePath = path.join(cwd, "templates", "resume_template.json");
    const tempJsonPath = path.join(outDir, "tailored_temp.json");

    await runPython({
      script: "scripts/tailor.py",
      args: [
        "--job",
        jobPath,
        "--template",
        templatePath,
        "--out",
        outDir,
        "--out-json",
        tempJsonPath,
      ],
      cwd,
    });

    const tailored = JSON.parse(
      fs.readFileSync(tempJsonPath, "utf-8")
    ) as { static?: { contact?: Record<string, string> }; adaptive?: { headline?: string } };
    const contactName = tailored.static?.contact?.name ?? "Resume";
    const headline = tailored.adaptive?.headline ?? "";
    const targetRoleSlug = headline.trim()
      ? slugifyTargetRole(headline.trim().slice(0, 50))
      : "";
    const jsonFilename = targetRoleSlug
      ? `tailored_${targetRoleSlug}_${companySlug}.json`
      : `tailored_${companySlug}.json`;
    // PDF filename: LastName_Company_Role.pdf (sanitized)
    const lastName = extractLastName(contactName);
    const rolePart = headline.trim().slice(0, 40) || "Resume";
    const pdfFilename = `${sanitizeForFilename(lastName)}_${sanitizeForFilename(companyName)}_${sanitizeForFilename(rolePart)}.pdf`;
    const tailoredJsonPath = path.join(outDir, jsonFilename);
    const pdfPath = path.join(outDir, pdfFilename);

    fs.renameSync(tempJsonPath, tailoredJsonPath);

    await runPython({
      // Use Platypus-based renderer for more consistent layout
      script: "scripts/render_pdf_platypus.py",
      args: ["--in", tailoredJsonPath, "--out", pdfPath],
      cwd,
    });

    const evaluateResult = await evaluate(jobDescription.trim(), cwd);

    return NextResponse.json({
      pdfUrl: `/generated/${folderName}/${pdfFilename}`,
      jsonUrl: `/generated/${folderName}/${jsonFilename}`,
      pickedTrack: evaluateResult.pickedTrack,
      companyName,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "PDF generation failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
