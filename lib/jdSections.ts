import OpenAI from "openai";

export type JdSections = {
  responsibilities: string[];
  qualifications: string[];
  niceToHave: string[];
  /** Company culture / values mentioned in the JD (e.g. ownership, transparency, collaboration). */
  values?: string[];
};

/** Per-item result with met flag (from second ChatGPT call vs master resume). */
export type JdSectionsWithMet = {
  responsibilities: { label: string; met: boolean }[];
  qualifications: { label: string; met: boolean }[];
  niceToHave: { label: string; met: boolean }[];
};

function safeParseJson<T>(raw: string): T | null {
  try {
    // Fast path
    return JSON.parse(raw) as T;
  } catch {
    let s = raw.trim();

    // If the model wrapped JSON in ``` or ```json fences, strip them.
    if (s.startsWith("```")) {
      const firstFenceEnd = s.indexOf("\n");
      const lastFence = s.lastIndexOf("```");
      if (firstFenceEnd !== -1 && lastFence > firstFenceEnd) {
        s = s.slice(firstFenceEnd + 1, lastFence).trim();
      }
    }

    // Try again on the stripped string
    try {
      return JSON.parse(s) as T;
    } catch {
      // Try to salvage common cases: extra text before/after the JSON object.
      const firstBrace = s.indexOf("{");
      const lastBrace = s.lastIndexOf("}");
      if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
        return null;
      }
      const sliced = s.slice(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(sliced) as T;
      } catch {
        return null;
      }
    }
  }
}

function getOpenAIClient(): OpenAI | null {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) return null;
  return new OpenAI({ apiKey });
}

/**
 * Use OpenAI / ChatGPT to extract responsibilities, qualifications (requirements),
 * and nice-to-haves from a JD. Returns null if API key missing, request fails, or result is empty.
 */
export async function lookupJdSectionsWithOpenAI(
  jobDescription: string
): Promise<JdSections | null> {
  // Always log so you see this in the terminal (where next dev runs), not the browser console.
  console.log("[JD sections] lookupJdSectionsWithOpenAI called");

  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    console.log("[JD sections] OpenAI skipped: OPENAI_API_KEY is not set");
    return null;
  }
  const client = getOpenAIClient();
  if (!client) return null;
  const jd = jobDescription.trim();
  if (!jd) return null;

  console.log("[JD sections] Calling OpenAI to extract JD structure...");

  const prompt = `
You extract structured information from job descriptions.

Given the job description below, identify:
- key responsibilities (what this role is expected to do day-to-day)
- qualifications / requirements (hard requirements, must-haves)
- nice to have (optional or preferred qualifications)
- values: company culture or values explicitly mentioned (e.g. ownership, transparency, collaboration, diversity, innovation, work-life balance, learning, impact, fast-paced). Short phrases only.

Return ONLY valid JSON with this exact shape:
{
  "responsibilities": string[],
  "qualifications": string[],
  "niceToHave": string[],
  "values": string[]
}

Rules:
- Put each bullet/idea as a short sentence in the appropriate array.
- Do not include headings like "Responsibilities" in the items.
- If a section is not present, return an empty array for it.
- For "values", list only clearly stated culture or company values; omit if none.

Job description:
---
${jd}
---`;

  try {
    const res = await client.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [
        {
          role: "system",
          content:
            "You are a strict JSON generator. You MUST respond with a single valid JSON object only, no comments, no trailing commas, no extra text before or after.",
        },
        { role: "user", content: prompt },
      ],
      temperature: 0,
      max_tokens: 512,
      response_format: { type: "json_object" },
    });

    const content = res.choices[0]?.message?.content;
    if (!content) return null;

    const parsed = safeParseJson<Partial<JdSections>>(content);
    if (!parsed) {
      console.error("[JD sections] OpenAI error: could not parse JSON payload");
      return null;
    }
    const responsibilities = Array.isArray(parsed.responsibilities)
      ? parsed.responsibilities.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    const qualifications = Array.isArray(parsed.qualifications)
      ? parsed.qualifications.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    const niceToHave = Array.isArray(parsed.niceToHave)
      ? parsed.niceToHave.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    const values = Array.isArray(parsed.values)
      ? parsed.values.map(String).map((s) => s.trim()).filter((s) => s.length > 0 && s.length < 80)
      : [];

    if (
      responsibilities.length === 0 &&
      qualifications.length === 0 &&
      niceToHave.length === 0
    ) {
      console.log("[JD sections] OpenAI returned all empty arrays");
      return null;
    }

    console.log("[JD sections] OpenAI OK:", {
      responsibilities: responsibilities.length,
      qualifications: qualifications.length,
      niceToHave: niceToHave.length,
      values: values.length,
    });
    return { responsibilities, qualifications, niceToHave, values };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err);
    console.error("[JD sections] OpenAI error:", message);
    return null;
  }
}

/**
 * Second ChatGPT call: given extracted JD sections and the candidate's resume text,
 * return for each item whether it is met (true) or not met (false) based on the resume.
 */
export async function evaluateJdSectionsAgainstResume(
  sections: JdSections,
  masterResumeText: string
): Promise<JdSectionsWithMet | null> {
  const client = getOpenAIClient();
  if (!client) return null;

  const total =
    sections.responsibilities.length +
    sections.qualifications.length +
    sections.niceToHave.length;
  if (total === 0) return null;

  console.log("[JD sections] Evaluating items against master resume via OpenAI...");

  const prompt = `
You are comparing a job description's requirements to a candidate's resume.

Below are three lists extracted from the job description:
- responsibilities: what the role will do
- qualifications: hard requirements
- niceToHave: preferred but optional

For each item, decide if the candidate's resume shows they meet it (true) or not (false).
Use "true" only if the resume clearly demonstrates that skill/experience. Use "false" if unclear or not shown.

Return ONLY valid JSON with this exact shape (keep the same order and text for each item):
{
  "responsibilities": [ {"label": "<exact item text>", "met": true or false}, ... ],
  "qualifications": [ {"label": "<exact item text>", "met": true or false}, ... ],
  "niceToHave": [ {"label": "<exact item text>", "met": true or false}, ... ]
}

Candidate resume:
---
${masterResumeText}
---

Job responsibilities (one per item, preserve order):
${JSON.stringify(sections.responsibilities)}

Job qualifications (one per item, preserve order):
${JSON.stringify(sections.qualifications)}

Job nice to have (one per item, preserve order):
${JSON.stringify(sections.niceToHave)}
`;

  try {
    const res = await client.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0,
      max_tokens: 1024,
      response_format: { type: "json_object" },
    });

    const content = res.choices[0]?.message?.content;
    if (!content) return null;

    const parsed = safeParseJson<Partial<{
      responsibilities: Array<{ label?: string; met?: boolean }>;
      qualifications: Array<{ label?: string; met?: boolean }>;
      niceToHave: Array<{ label?: string; met?: boolean }>;
    }>>(content);
    if (!parsed) {
      console.error("[JD sections] Resume evaluation error: could not parse JSON payload");
      return null;
    }

    const toItems = (
      arr: Array<{ label?: string; met?: boolean }> | undefined,
      fallbackLabels: string[]
    ): { label: string; met: boolean }[] => {
      if (!Array.isArray(arr)) {
        return fallbackLabels.map((label) => ({ label, met: false }));
      }
      return arr.map((entry, i) => ({
        label: typeof entry.label === "string" ? entry.label : fallbackLabels[i] ?? "",
        met: Boolean(entry.met),
      }));
    };

    const responsibilities = toItems(parsed.responsibilities, sections.responsibilities);
    const qualifications = toItems(parsed.qualifications, sections.qualifications);
    const niceToHave = toItems(parsed.niceToHave, sections.niceToHave);

    console.log("[JD sections] Resume evaluation OK");
    return { responsibilities, qualifications, niceToHave };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : String(err);
    console.error("[JD sections] Resume evaluation error:", message);
    return null;
  }
}

/**
 * One-sentence honest ChatGPT analysis of how the candidate's profile fits the JD.
 * Returns null if API key missing or request fails.
 */
export async function getProfileVsJdAnalysis(
  resumeText: string,
  jobDescription: string
): Promise<string | null> {
  const client = getOpenAIClient();
  if (!client) return null;

  const prompt = `You are comparing a candidate's resume to a job description. In exactly one short sentence, give an honest, direct assessment of how well this profile matches the role (e.g. strengths, gaps, or overall fit). Be concise and specific. Do not use filler or hedging.

Candidate resume:
---
${resumeText.slice(0, 4000)}
---

Job description:
---
${jobDescription.slice(0, 4000)}
---

Reply with only that one sentence, no quotes or prefix.`;

  try {
    const res = await client.chat.completions.create({
      model: "gpt-4.1-mini",
      messages: [{ role: "user", content: prompt }],
      temperature: 0.3,
      max_tokens: 120,
    });
    const text = res.choices[0]?.message?.content?.trim();
    return text && text.length > 0 ? text : null;
  } catch (err) {
    console.error("[JD sections] Profile vs JD analysis error:", err);
    return null;
  }
}

