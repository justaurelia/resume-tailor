export const runtime = "nodejs";

import { NextRequest, NextResponse } from "next/server";
import { evaluate } from "@/lib/evaluate";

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
    const result = await evaluate(jobDescription.trim(), cwd);
    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Evaluation failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
