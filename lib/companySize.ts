import OpenAI from "openai";

const client = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
});

/**
 * Best-effort lookup of company size / stage using OpenAI.
 * Returns a short human-readable label (e.g. "growth-stage (50–250 employees)") or null if unknown.
 * If the first response is "unknown", retries once with a best-guess prompt.
 */
export async function lookupCompanySize(companyName: string): Promise<string | null> {
  if (!process.env.OPENAI_API_KEY) return null;
  const name = companyName.trim();
  if (!name) return null;

  console.log("[lookupCompanySize] company:", name);

  const basePrompt = `
You are a concise assistant. For the company "${name}", answer with a short company size / stage label only, no explanation.

Examples:
- "early-stage startup (1–50 employees)"
- "growth-stage (50–250 employees)"
- "mid-size (250–1000 employees)"
- "large enterprise (1000+ employees)"

Prefer giving a best estimate based on what you know (e.g. tech companies with a product name are often early-stage or growth-stage). Only answer "unknown" if the company name is completely unrecognizable.
`;

  const retryPrompt = `
For the company "${name}": give your best-guess company size / stage in one short phrase. For software or tech companies you're not certain about, "early-stage startup (1–50 employees)" or "growth-stage (50–250 employees)" is usually appropriate. Answer with only that phrase, no explanation. Use "unknown" only if the name is totally unrecognizable.
`;

  async function ask(prompt: string): Promise<string | null> {
    console.log("[lookupCompanySize] prompt:", prompt.trim());
    try {
      const res = await client.chat.completions.create({
        model: "gpt-4.1-mini",
        messages: [{ role: "user", content: prompt }],
        temperature: 0,
        max_tokens: 32,
      });
      const text = res.choices[0]?.message?.content?.trim() || "";
      if (!text) return null;
      if (/^unknown$/i.test(text)) return null;
      return text;
    } catch {
      return null;
    }
  }

  const first = await ask(basePrompt);
  if (first) return first;
  return await ask(retryPrompt);
}

