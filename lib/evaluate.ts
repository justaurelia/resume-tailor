import * as fs from "fs";
import * as path from "path";
import { extractCompanyName } from "./extractCompany";
import { tokenize } from "./tokenize";
import { lookupCompanySize } from "./companySize";
import { lookupJdSectionsWithOpenAI, evaluateJdSectionsAgainstResume, getProfileVsJdAnalysis, JdSections, JdSectionsWithMet } from "./jdSections";

export type FitDecision = "apply" | "skip" | "maybe";
export type PickedTrack = "AIStartupPM" | "PM" | "CSE" | "General";

export type DesireDecision = "want" | "neutral" | "avoid";

export interface EvaluateResult {
  fitDecision: FitDecision;
  successProbability: number;
  combinedScore: number;
  pickedTrack: PickedTrack;
  companyName: string;
  /** Optional label like "growth-stage (50–250 employees)"; looked up via OpenAI when possible. */
  companySizeLabel?: string;

  /** Raw JD-derived structure for debugging / UI: */
  responsibilities?: string[];
  qualifications?: string[];
  niceToHave?: string[];
  missingKeywords: string[];

  desireDecision: DesireDecision;
  desireScore: number;

   /** Optional per-category desire breakdown (e.g. domain, stage, role_type). */
  desireBreakdown?: DesireResultCategory[];

  // Section-level scores (0–1) used in success formula: 0.45×qual + 0.4×resp + 0.15×nice
  responsibilityScore?: number;
  qualificationScore?: number;
  niceToHaveScore?: number;

  // Structured checklist items for UI: each with label + met (✓/✕) and per-item score (0–100).
  responsibilityItems?: { label: string; met: boolean; score: number }[];
  qualificationItems?: { label: string; met: boolean; score: number }[];
  niceToHaveItems?: { label: string; met: boolean; score: number }[];

  // Structured preference checklist
  requirements: { label: string; met: boolean }[];
  niceToHaves: { label: string; met: boolean }[];

  /** One-sentence honest ChatGPT analysis of profile vs JD fit. */
  profileVsJdAnalysis?: string;

  /** Debug numbers (for tuning); can be omitted in production. */
  debug?: {
    baseSimilarity: number;
    maxSim: number;
    topKAvg: number;
    blendedSimilarity: number;
    hardMatches: number;
    matchedSkills: number;
    pickedTrack: PickedTrack;
    prob: number;
    responsibilityMatchRate: number;
    requirementsScore: number;
    niceBonus: number;
    finalSuccessScore: number;
  };
}

// --- Preferences (desire / want-to-work) ---

export type PreferencesFile = {
  weights?: Record<string, number>;
  preferences?: Record<string, { prefer?: string[]; avoid?: string[]; min_base_usd?: number }>;
};

export function loadPreferences(cwd: string): PreferencesFile {
  const p = path.join(cwd, "data", "preferences.json");
  try {
    const raw = fs.readFileSync(p, "utf-8");
    return JSON.parse(raw) as PreferencesFile;
  } catch {
    return { weights: {}, preferences: {} };
  }
}

const GENERIC_POSSESSIVE_WORDS = new Set([
  "customer", "company", "team", "client", "user", "product", "employer",
  "partner", "stakeholder", "vendor", "manager", "engineer", "developer",
]);

/** Extract product/software names from JD item (e.g. "CodeRabbit" from "CodeRabbit's AI-powered platform"). */
function extractProductNamesFromText(text: string): string[] {
  const names: string[] = [];
  // Pattern: Word's (possessive) - e.g. "CodeRabbit's", "Salesforce's"
  const regex = /\b([A-Za-z][A-Za-z0-9]{2,})'s\b/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(text)) !== null) {
    const name = m[1]!.toLowerCase();
    if (!GENERIC_POSSESSIVE_WORDS.has(name)) names.push(m[1]!);
  }
  return names.filter((n, i, arr) => arr.indexOf(n) === i);
}

/** If the JD item explicitly names a product/software not in the resume, return that product (so we can penalize). */
function resumeMissingRequiredProduct(itemLabel: string, resumeLower: string): string | null {
  const products = extractProductNamesFromText(itemLabel);
  for (const p of products) {
    if (!resumeLower.includes(p.toLowerCase())) return p;
  }
  return null;
}

function hasAny(hay: string, needles: string[]): boolean {
  const h = hay.toLowerCase();
  return needles.some((n) => h.includes(n.toLowerCase()));
}

function hits(hay: string, needles: string[]): string[] {
  const h = hay.toLowerCase();
  return needles.filter((n) => h.includes(n.toLowerCase()));
}

/** Parse salary range from JD (e.g. $125k-175k or $125,000 - $175,000). Returns [min, max] in USD or null. */
function parseSalaryRange(jd: string): [number, number] | null {
  // $125k-175k or $125k - $175k
  const kMatch = jd.match(/\$\s*(\d+(?:,\d{3})*)\s*k\s*[-–—]\s*\$?\s*(\d+(?:,\d{3})*)\s*k/i)
    || jd.match(/\$\s*(\d+(?:,\d{3})*)\s*k\s+to\s+\$?\s*(\d+(?:,\d{3})*)\s*k/i);
  if (kMatch) {
    const min = parseInt(kMatch[1].replace(/,/g, ""), 10) * 1000;
    const max = parseInt(kMatch[2].replace(/,/g, ""), 10) * 1000;
    return [min, max];
  }
  // $125,000 - $175,000
  const fullMatch = jd.match(/\$\s*(\d{1,3}(?:,\d{3})+)\s*[-–—]\s*\$?\s*(\d{1,3}(?:,\d{3})+)/i)
    || jd.match(/\$\s*(\d{1,3}(?:,\d{3})+)\s+to\s+\$?\s*(\d{1,3}(?:,\d{3})+)/i);
  if (fullMatch) {
    const min = parseInt(fullMatch[1].replace(/,/g, ""), 10);
    const max = parseInt(fullMatch[2].replace(/,/g, ""), 10);
    return [min, max];
  }
  return null;
}

/** Extract explicit "Requirements" / "Qualifications" / "Nice to Have" items from the JD text.
 * Items are any non-empty lines under a heading until the next section heading (no bullet required).
 */
function extractStructuredRequirements(jd: string): {
  requirements: string[];
  niceToHaves: string[];
} {
  const lines = jd.split(/\r?\n/);
  const requirements: string[] = [];
  const niceToHaves: string[] = [];

  type Section = "none" | "requirements" | "nice";
  let section: Section = "none";

  const reqHeadings = ["requirements", "qualifications", "must have", "must-have"];
  const niceHeadings = [
    "nice to have",
    "nice-to-have",
    "“nice to have”",
    '"nice to have"',
  ];

  const isHeadingMatch = (line: string, candidates: string[]) => {
    const lower = line.toLowerCase();
    return candidates.some((h) => lower.includes(h));
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    // Blank line: skip, but keep current section until we hit another heading
    if (!line) continue;

    if (isHeadingMatch(line, reqHeadings)) {
      section = "requirements";
      continue;
    }
    if (isHeadingMatch(line, niceHeadings)) {
      section = "nice";
      continue;
    }

    // Any non-empty line in a section is an item; strip leading bullet if present
    const bulletMatch = line.match(/^[-*•]\s*(.+)$/);
    const text = bulletMatch ? bulletMatch[1].trim() : line;
    if (!text) continue;

    if (section === "requirements") {
      requirements.push(text);
    } else if (section === "nice") {
      niceToHaves.push(text);
    }
  }

  return { requirements, niceToHaves };
}

/** Parse JD into Responsibilities, Qualifications, and Nice-to-Have sections.
 * Items are any non-empty lines under a heading until the next section heading (no bullet required).
 */
function parseJdSections(jd: string): {
  responsibilities: string[];
  qualifications: string[];
  niceToHave: string[];
} {
  const lines = jd.split(/\r?\n/);
  const responsibilities: string[] = [];
  const qualifications: string[] = [];
  const niceToHave: string[] = [];

  type Section = "none" | "responsibilities" | "qualifications" | "nice";
  let section: Section = "none";

  const respHeadings = [
    "key responsibilities",
    "responsibilities",
    "what you'll do",
    "what you will do",
    "role responsibilities",
  ];
  const qualHeadings = ["qualifications", "requirements", "must have", "must-have"];
  const niceHeadings = [
    "nice to have",
    "nice-to-have",
    "“nice to have”",
    '"nice to have"',
  ];

  const isHeadingMatch = (line: string, candidates: string[]) => {
    const lower = line.toLowerCase();
    return candidates.some((h) => lower.includes(h));
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    // Blank line: do not reset section; items continue until next heading
    if (!line) continue;

    if (isHeadingMatch(line, respHeadings)) {
      section = "responsibilities";
      continue;
    }
    if (isHeadingMatch(line, qualHeadings)) {
      section = "qualifications";
      continue;
    }
    if (isHeadingMatch(line, niceHeadings)) {
      section = "nice";
      continue;
    }

    // Any non-empty line in a section is an item; strip leading bullet if present
    const bulletMatch = line.match(/^[-*•]\s*(.+)$/);
    const text = bulletMatch ? bulletMatch[1].trim() : line;
    if (!text) continue;

    if (section === "responsibilities") responsibilities.push(text);
    else if (section === "qualifications") qualifications.push(text);
    else if (section === "nice") niceToHave.push(text);
  }

  return { responsibilities, qualifications, niceToHave };
}

export interface DesireResultCategory {
  /** Preference category key from preferences.json (e.g. "domain", "stage", "role_type"). */
  category: string;
  /** Normalized score for this category in [0,1]. */
  score: number;
  /** Raw value extracted from the JD for this criterion (e.g. "remote", "$125k–175k"). */
  value?: string;
  /** Net signal for this criterion based on matches: positive / neutral / negative. */
  status: "positive" | "neutral" | "negative";
}

export interface DesireResult {
  score: number;
  decision: DesireDecision;
  reasons: string[];
  /** Per-category scores so the UI can show a breakdown. */
  perCategory: DesireResultCategory[];
}

export function evaluateDesire(jd: string, prefs: PreferencesFile): DesireResult {
  const reasons: string[] = [];
  const jdLower = jd.toLowerCase();
  const prefsPrefs = prefs.preferences ?? {};
  const weights = prefs.weights ?? {};
  const categories = Object.keys(prefsPrefs);
  if (categories.length === 0) {
    return { score: 0.5, decision: "neutral", reasons: [], perCategory: [] };
  }

  const categoryScores: Record<string, number> = {};
  const categoryMeta: Record<
    string,
    { valueParts: string[]; status: "positive" | "neutral" | "negative" }
  > = {};
  for (const cat of categories) {
    const pref = prefsPrefs[cat];
    if (!pref || typeof pref !== "object") continue;
    let catScore = 0.5;
    let catStatus: "positive" | "neutral" | "negative" = "neutral";
    const valueParts: string[] = [];

    // Prefer/avoid (prefer and avoid are arrays of strings)
    const prefer = Array.isArray(pref.prefer) ? pref.prefer : [];
    const avoid = Array.isArray(pref.avoid) ? pref.avoid : [];
    const preferMatched = hits(jdLower, prefer);
    const avoidMatched = hits(jdLower, avoid);
    if (preferMatched.length > 0) {
      catScore += 0.15;
      catScore = Math.min(0.9, catScore);
      for (const term of preferMatched.slice(0, 2)) {
        reasons.push(`+ ${cat}: matched ${term}`);
        valueParts.push(term);
      }
      if (catStatus === "neutral") catStatus = "positive";
    }
    if (avoidMatched.length > 0) {
      catScore -= 0.25;
      catScore = Math.max(0.05, catScore);
      for (const term of avoidMatched.slice(0, 2)) {
        reasons.push(`- ${cat}: avoid ${term}`);
        valueParts.push(term);
      }
      catStatus = "negative";
    }

    // Compensation: min_base_usd
    const minBase = typeof pref.min_base_usd === "number" ? pref.min_base_usd : null;
    if (minBase != null) {
      const range = parseSalaryRange(jd);
      if (range) {
        const [minVal, maxVal] = range;
        const salaryStr = `$${minVal.toLocaleString()}–$${maxVal.toLocaleString()}`;
        valueParts.push(salaryStr);
        if (maxVal < minBase) {
          catScore -= 0.3;
          catScore = Math.max(0.05, catScore);
          reasons.push(`- ${cat}: salary max ${maxVal} below min ${minBase}`);
          catStatus = "negative";
        } else if (minVal >= minBase) {
          catScore += 0.15;
          catScore = Math.min(0.9, catScore);
          reasons.push(`+ ${cat}: salary meets min ${minBase}`);
          if (catStatus === "neutral") catStatus = "positive";
        }
      }
    }

    categoryScores[cat] = catScore;
    categoryMeta[cat] = {
      valueParts,
      status: catStatus,
    };
  }

  // Weighted average
  const weightSum = categories.reduce((s, c) => s + (weights[c] ?? 0), 0);
  const weightsToUse = weightSum > 0 ? weights : {};
  const denom = weightSum > 0 ? weightSum : categories.length;
  const scoreSum = categories.reduce((s, c) => {
    const w = weightSum > 0 ? (weightsToUse[c] ?? 0) : 1;
    return s + (categoryScores[c] ?? 0.5) * w;
  }, 0);
  const score = denom === 0 ? 0.5 : scoreSum / denom;

  let decision: DesireDecision;
  if (score >= 0.67) decision = "want";
  else if (score >= 0.45) decision = "neutral";
  else decision = "avoid";

  // avoid reasons first, then prefer; top 5
  const avoidReasons = reasons.filter((r) => r.startsWith("-"));
  const preferReasons = reasons.filter((r) => r.startsWith("+"));
  const sortedReasons = [...avoidReasons, ...preferReasons].slice(0, 5);
  const perCategory: DesireResultCategory[] = categories
    // Keep visa/sponsorship logic inside the aggregate score, but do not expose it as its own criterion row.
    .filter((c) => c !== "visa_sponsorship")
    .map((c) => {
      const meta = categoryMeta[c];
      const value =
        meta && meta.valueParts.length > 0
          ? Array.from(new Set(meta.valueParts)).join(", ")
          : undefined;
      const status = meta?.status ?? "neutral";
      return {
        category: c,
        score: categoryScores[c] ?? 0.5,
        value,
        status,
      };
    });

  return { score, decision, reasons: sortedReasons, perCategory };
}

const MY_SKILL_KEYWORDS = [
  "aws",
  "api",
  "saas",
  "ai",
  "llm",
  "react",
  "integrations",
  "product",
];

const NEGATIVE_CONSTRAINTS = ["phd", "doctorate", "10+ years", "10+ years pm"];

const CSE_DEVTOOLS_TERMS = [
  "ci/cd", "cicd", "github", "gitlab", "bitbucket",
  "pull request", "code review", "docker",
  "kubernetes", "linux", "unix", "observability",
  "deployment", "integrations", "self-hosted",
];

// Heuristic words that often mark hard requirements sections in JDs
const REQUIREMENT_WORD_BANK = [
  "requirement",
  "requirements",
  "qualification",
  "qualifications",
  "must have",
  "must-have",
  "basic qualification",
  "basic qualifications",
  "minimum qualification",
  "minimum qualifications",
];

// Phrases that usually indicate benefits / perks / \"what we offer\" rather than hard requirements.
const BENEFIT_WORD_BANK = [
  "what we offer",
  "we offer",
  "benefits",
  "perks",
  "compensation",
  "salary",
  "equity",
  "stock options",
  "stock-based",
  "stock based",
  "401k",
  "401(k)",
  "healthcare",
  "medical",
  "dental",
  "vision",
  "insurance",
  "pto",
  "paid time off",
  "vacation",
  "leave",
  "parental leave",
  "wellness",
  "learning stipend",
  "education stipend",
  "professional development",
  "home office stipend",
  "equipment budget",
];

function isBenefitOrOfferItem(label: string): boolean {
  const lower = label.toLowerCase();
  return BENEFIT_WORD_BANK.some((w) => lower.includes(w));
}

/** Filter noise from missing-keywords report (generic words, stemmed garbage, company names, etc.). */
const GENERIC_KEYWORDS = new Set([
  "success", "succes", "provide", "provid", "human", "review",
  "team", "work", "ability", "strong", "experience",
  "skills", "responsibilities", "requirements", "preferred", "required", "company",
  "role", "position", "candidate", "join", "help", "build", "drive", "lead",
  "cross", "functional", "stakeholder", "internal", "external", "environment",
]);

const TRACK_TAG_MAP: Record<PickedTrack, string[]> = {
  AIStartupPM: ["ai", "saas", "pm"],
  PM: ["pm", "analytics", "ops"],
  CSE: ["integrations", "customer", "architecture"],
  General: [],
};

/** Rewrite common JD/resume phrases to canonical tokens so similarity can match. */
function normalizeForSimilarity(text: string): string {
  if (!text || typeof text !== "string") return text;
  let s = text.toLowerCase();
  // Longer phrases first to avoid partial rewrites
  const rewrites: [RegExp | string, string][] = [
    ["continuous integration", " cicd "],
    ["ci/cd", " cicd "],
    ["ci cd", " cicd "],
    ["pull request", " pullrequest "],
    ["pull requests", " pullrequest "],
    [/\bpr\b/gi, " pullrequest "],
    ["code review", " codereview "],
    ["code reviews", " codereview "],
    ["self-hosted", " selfhosted "],
    ["self hosted", " selfhosted "],
    [/\brca\b/gi, " rootcause "],
    ["root cause analysis", " rootcause "],
  ];
  for (const [from, to] of rewrites) {
    if (typeof from === "string") {
      s = s.split(from).join(to);
    } else {
      s = s.replace(from, to);
    }
  }
  return s.replace(/\s+/g, " ").trim();
}

function computeTfIdf(docs: string[]): { vectors: number[][]; vocab: string[] } {
  const vocabSet = new Set<string>();
  const termFreqs: Map<string, number>[] = [];

  for (const doc of docs) {
    const tokens = tokenize(doc);
    const tf: Map<string, number> = new Map();
    for (const t of tokens) {
      tf.set(t, (tf.get(t) || 0) + 1);
      vocabSet.add(t);
    }
    termFreqs.push(tf);
  }

  const vocab = Array.from(vocabSet);
  const N = docs.length;

  const vectors: number[][] = termFreqs.map((tf) => {
    const vec = vocab.map((term) => {
      const tfVal = tf.get(term) || 0;
      const df = termFreqs.filter((t) => t.has(term)).length;
      const idf = Math.log((N + 1) / (df + 1)) + 1;
      return tfVal * idf;
    });
    return vec;
  });

  return { vectors, vocab };
}

function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0,
    normA = 0,
    normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

interface MasterResume {
  contact?: { name?: string; location?: string; portfolio?: string };

  core_skills_bank?: Array<{ name: string; tags?: string[] }>;

  experience?: Array<{
    company?: string;
    name?: string;
    title?: string;
    bullets?: Array<{ text: string; tags?: string[]; variant_group?: string; strength?: number }>;
  }>;

  projects?: Array<{
    name?: string;
    bullets?: Array<{ text: string; tags?: string[]; variant_group?: string; strength?: number }>;
  }>;

  education?: string[];
  certifications?: string[];
}

function loadMasterResume(cwd: string): MasterResume {
  const p = path.join(cwd, "data", "master_resume.json");
  const raw = fs.readFileSync(p, "utf-8");
  return JSON.parse(raw) as MasterResume;
}

/** Build a single text representation of the resume for ChatGPT to compare against JD items. */
function masterResumeToText(master: MasterResume): string {
  const parts: string[] = [];
  if (master.contact?.name) parts.push(`Name: ${master.contact.name}`);
  if (master.core_skills_bank?.length) {
    parts.push(
      "Skills: " +
        master.core_skills_bank.map((s) => s.name).join(". ")
    );
  }
  for (const exp of master.experience || []) {
    const title = [(exp.company ?? exp.name), exp.title].filter(Boolean).join(" – ");
    if (title) parts.push(title);
    for (const b of exp.bullets || []) parts.push(`  • ${b.text}`);
  }
  for (const proj of master.projects || []) {
    if (proj.name) parts.push(proj.name);
    for (const b of proj.bullets || []) parts.push(`  • ${b.text}`);
  }
  if (master.education?.length) parts.push("Education: " + master.education.join(". "));
  if (master.certifications?.length) parts.push("Certifications: " + master.certifications.join(". "));
  return parts.join("\n");
}

function buildCorpus(master: MasterResume): {
  similarityCorpus: string[];
  keywordCorpus: string[];
  byTrack: Record<PickedTrack, string[]>;
  allTerms: Set<string>;
} {
  const similarityCorpus: string[] = [];
  const keywordCorpus: string[] = [];
  const byTrack: Record<PickedTrack, string[]> = {
    AIStartupPM: [],
    PM: [],
    CSE: [],
    General: [],
  };
  const allTerms = new Set<string>();

  function addSimilarityText(text: string) {
    if (!text.trim()) return;
    similarityCorpus.push(text);
  }

  function addKeywordText(text: string, tags?: string[]) {
    if (!text.trim()) return;
    keywordCorpus.push(text);
    for (const term of tokenize(text)) allTerms.add(term);
    if (tags) {
      for (const [track, tagList] of Object.entries(TRACK_TAG_MAP)) {
        if (track === "General") continue;
        if (tagList.some((t) => tags.includes(t))) {
          byTrack[track as PickedTrack].push(text);
        }
      }
    }
  }

  // experience: bullets → both; company/title → keyword only
  for (const exp of master.experience || []) {
    if (exp.company) addKeywordText(exp.company);
    if (exp.title) addKeywordText(exp.title);
    for (const b of exp.bullets || []) {
      addSimilarityText(b.text);
      addKeywordText(b.text, b.tags);
    }
  }
  // projects: bullets → both; name → keyword only
  for (const p of master.projects || []) {
    if (p.name) addKeywordText(p.name);
    for (const b of p.bullets || []) {
      addSimilarityText(b.text);
      addKeywordText(b.text, b.tags);
    }
  }
  // skills / education / certs → keyword only
  for (const s of master.core_skills_bank || []) addKeywordText(s.name, s.tags);
  for (const ed of master.education || []) addKeywordText(String(ed));
  for (const c of master.certifications || []) addKeywordText(String(c));

  return { similarityCorpus, keywordCorpus, byTrack, allTerms };
}

function extractJdKeywords(jd: string, maxKeywords = 18): string[] {
  const tokens = tokenize(jd);
  const important =
    "api aws sql ai llm saas react python product integration architecture analytics".split(
      " "
    );
  const freq: Record<string, number> = {};
  for (const t of tokens) {
    if (t.length >= 5 || important.some((x) => t.includes(x))) {
      freq[t] = (freq[t] || 0) + 1;
    }
  }
  return Object.entries(freq)
    .sort((a, b) => b[1] - a[1])
    .slice(0, maxKeywords)
    .map(([k]) => k);
}

export async function evaluate(
  jobDescription: string,
  cwd: string,
  onProgress?: (percent: number, label: string) => void
): Promise<EvaluateResult> {
  const master = loadMasterResume(cwd);
  const { similarityCorpus, keywordCorpus, byTrack, allTerms } = buildCorpus(master);

  const normalizedJd = normalizeForSimilarity(jobDescription);
  const normalizedCorpus = similarityCorpus.map(normalizeForSimilarity);
  const docs = [normalizedJd, ...normalizedCorpus];
  const { vectors } = computeTfIdf(docs);
  const jdVec = vectors[0];
  const corpusVecs = vectors.slice(1);

  const sims = corpusVecs
    .map((v) => cosineSimilarity(jdVec, v))
    .sort((a, b) => b - a);
  const maxSim = sims[0] ?? 0;
  const topK = sims.slice(0, Math.min(10, sims.length));
  const topKAvg = topK.length
    ? topK.reduce((a, b) => a + b, 0) / topK.length
    : 0;

  const avgCorpusVec = corpusVecs[0]
    ? corpusVecs.reduce(
        (acc, v) => acc.map((x, i) => x + v[i]),
        new Array(jdVec.length).fill(0)
      )
    : new Array(jdVec.length).fill(0);
  if (corpusVecs.length > 0) {
    for (let i = 0; i < avgCorpusVec.length; i++) {
      avgCorpusVec[i] /= corpusVecs.length;
    }
  }

  let baseSimilarity = cosineSimilarity(jdVec, avgCorpusVec);
  baseSimilarity = Math.max(0, Math.min(1, baseSimilarity));

  const blendedSimilarity = Math.max(
    baseSimilarity,
    0.6 * topKAvg + 0.4 * maxSim
  );

  let trackScores: { track: PickedTrack; score: number }[] = [];
  for (const track of ["AIStartupPM", "PM", "CSE"] as PickedTrack[]) {
    const trackTexts = byTrack[track].filter((t) => t.trim()).map(normalizeForSimilarity);
    if (trackTexts.length === 0) {
      trackScores.push({ track, score: baseSimilarity * 0.8 });
    } else {
      const trackDocs = [normalizedJd, ...trackTexts];
      const { vectors: tv } = computeTfIdf(trackDocs);
      const avgTrack = tv.slice(1).reduce(
        (acc, v) => acc.map((x, i) => x + v[i]),
        new Array(tv[0].length).fill(0)
      );
      for (let i = 0; i < avgTrack.length; i++) avgTrack[i] /= tv.length - 1;
      const sim = cosineSimilarity(tv[0], avgTrack);
      trackScores.push({ track, score: Math.max(0, Math.min(1, sim)) });
    }
  }
  trackScores.sort((a, b) => b.score - a.score);
  const pickedTrack =
    trackScores[0]!.score > baseSimilarity * 0.9
      ? trackScores[0]!.track
      : "General";

  const jdLower = jobDescription.toLowerCase();
  const cseSignals = [
    "forward deployed",
    "applied customer",
    "solutions engineer",
    "deploy",
    "integrat",
    "onboarding",
    "workshop",
  ];
  const hasCseSignal = cseSignals.some((s) => jdLower.includes(s));
  const hardMatches = CSE_DEVTOOLS_TERMS.filter((t) => jdLower.includes(t)).length;

  // Legacy semantic success estimate (used as fallback when JD headings are missing)
  let legacyProb = blendedSimilarity;
  const matchedSkills = MY_SKILL_KEYWORDS.filter((k) =>
    jdLower.includes(k)
  ).length;
  if (matchedSkills >= 3) legacyProb += 0.05;
  else if (matchedSkills >= 1) legacyProb += 0.03;

  const hasNegative = NEGATIVE_CONSTRAINTS.some((c) => jdLower.includes(c));
  if (hasNegative) legacyProb -= 0.05;

  if (pickedTrack === "CSE" && hasCseSignal) legacyProb += 0.06;

  if (pickedTrack === "CSE") {
    legacyProb += Math.min(0.22, hardMatches * 0.02);
  }

  legacyProb = Math.max(0, Math.min(1, legacyProb));

  // --- New structured Success scoring from JD sections ---
  // First, always try to have ChatGPT/OpenAI read the JD and return structured JSON.
  console.log("[evaluate] Fetching JD sections via OpenAI...");
  let sections: JdSections = await (async () => {
    const llmSections = await lookupJdSectionsWithOpenAI(jobDescription);
    if (llmSections) {
      console.log("[evaluate] Using JD sections from OpenAI");
      return llmSections;
    }
    console.log("[evaluate] Falling back to heuristic JD parser");
    return parseJdSections(jobDescription);
  })();
  onProgress?.(30, "Reading the Job description");
  let hasStructuredSections =
    sections.responsibilities.length > 0 ||
    sections.qualifications.length > 0 ||
    sections.niceToHave.length > 0;

  function bestSimilarityAgainstCorpus(text: string): number {
    if (!text.trim() || similarityCorpus.length === 0) return 0;
    const normText = normalizeForSimilarity(text);
    const normCorpus = similarityCorpus.map(normalizeForSimilarity);
    const docs = [normText, ...normCorpus];
    const { vectors: localVectors } = computeTfIdf(docs);
    const v0 = localVectors[0];
    let maxSimLocal = 0;
    for (let i = 1; i < localVectors.length; i++) {
      const sim = cosineSimilarity(v0, localVectors[i]);
      if (sim > maxSimLocal) maxSimLocal = sim;
    }
    return maxSimLocal;
  }

  let responsibilityMatchRate = 0;
  let requirementsScore = 0.5;
  let niceBonus = 0;
  let successProbability: number;

  let responsibilityItems: { label: string; met: boolean; score: number }[] = [];
  let qualificationItems: { label: string; met: boolean; score: number }[] = [];
  let niceToHaveItems: { label: string; met: boolean; score: number }[] = [];

  // Only use structured scoring when we have parsed headings; otherwise fall back to legacyProb.
  if (hasStructuredSections) {
    const resumeText = masterResumeToText(master);
    const resumeLower = resumeText.toLowerCase();
    const sectionsWithMet = await evaluateJdSectionsAgainstResume(sections, resumeText);

    const penalizeIfProductMissing = (met: boolean, label: string) => {
      if (!met) return { met: false, score: 0 };
      const missing = resumeMissingRequiredProduct(label, resumeLower);
      if (missing) return { met: false, score: 0 };
      return { met: true, score: 100 };
    };

    if (sectionsWithMet) {
      responsibilityItems = sectionsWithMet.responsibilities.map((r) => {
        const { met, score } = penalizeIfProductMissing(r.met, r.label);
        return { label: r.label, met, score };
      });
      const rawQualificationsWithMet = sectionsWithMet.qualifications;
      // Drop obvious benefits / \"what we offer\" bullets from the hard-requirements denominator.
      const filteredQualificationsWithMet = rawQualificationsWithMet.filter(
        (q) => !isBenefitOrOfferItem(q.label)
      );
      const qualificationsSource =
        filteredQualificationsWithMet.length > 0
          ? filteredQualificationsWithMet
          : rawQualificationsWithMet;

      qualificationItems = qualificationsSource.map((q) => {
        const { met, score } = penalizeIfProductMissing(q.met, q.label);
        return { label: q.label, met, score };
      });
      niceToHaveItems = sectionsWithMet.niceToHave.map((n) => {
        const { met, score } = penalizeIfProductMissing(n.met, n.label);
        return { label: n.label, met, score };
      });
      const respMet = responsibilityItems.filter((r) => r.met).length;
      const qualMet = qualificationItems.filter((q) => q.met).length;
      const niceMet = niceToHaveItems.filter((n) => n.met).length;
      responsibilityMatchRate =
        responsibilityItems.length > 0 ? respMet / responsibilityItems.length : 0.5;
      requirementsScore =
        qualificationItems.length > 0 ? qualMet / qualificationItems.length : 0.5;
      niceBonus =
        niceToHaveItems.length > 0 ? niceMet / niceToHaveItems.length : 0;
      const finalSuccessScoreRaw =
        0.45 * requirementsScore +
        0.4 * responsibilityMatchRate +
        0.15 * niceBonus;
      const finalSuccessScoreClamped = Math.max(
        0,
        Math.min(1, finalSuccessScoreRaw)
      );
      successProbability =
        Math.round(finalSuccessScoreClamped * 100) / 100;
    } else {
      // Fallback: use similarity-based scoring
      const penalizeScoreIfProductMissing = (simScore: number, label: string) => {
        if (resumeMissingRequiredProduct(label, resumeLower)) return 0;
        return Math.round(simScore * 100);
      };
      if (sections.responsibilities.length > 0) {
        const respSims = sections.responsibilities.map((b) =>
          bestSimilarityAgainstCorpus(b)
        );
        responsibilityItems = sections.responsibilities.map((b, i) => {
          const rawScore = penalizeScoreIfProductMissing(respSims[i] ?? 0, b);
          return {
            label: b,
            met: rawScore >= 55,
            score: rawScore,
          };
        });
        const matchedResp = responsibilityItems.filter((r) => r.met).length;
        responsibilityMatchRate =
          matchedResp / responsibilityItems.length;
      } else {
        responsibilityMatchRate = 0.5;
      }

      let metCount = 0;
      let partialCount = 0;
      if (sections.qualifications.length > 0) {
        const rawQualifications = sections.qualifications;
        const filteredQualifications = rawQualifications.filter(
          (q) => !isBenefitOrOfferItem(q)
        );
        const qualificationsSource =
          filteredQualifications.length > 0 ? filteredQualifications : rawQualifications;

        const qualSims = qualificationsSource.map((q) =>
          bestSimilarityAgainstCorpus(q)
        );
        qualificationItems = qualificationsSource.map((q, i) => {
          const rawScore = penalizeScoreIfProductMissing(qualSims[i] ?? 0, q);
          return {
            label: q,
            met: rawScore >= 70,
            score: rawScore,
          };
        });
        for (const item of qualificationItems) {
          if (item.score >= 70) metCount++;
          else if (item.score >= 45) partialCount++;
        }
        const total = qualificationItems.length;
        requirementsScore =
          total > 0 ? (metCount + 0.5 * partialCount) / total : 0.5;
      } else {
        requirementsScore = 0.5;
      }

      if (sections.niceToHave.length > 0) {
        niceToHaveItems = sections.niceToHave.map((n, i) => {
          const sim = bestSimilarityAgainstCorpus(n);
          const rawScore = penalizeScoreIfProductMissing(sim, n);
          return {
            label: n,
            met: rawScore >= 60,
            score: rawScore,
          };
        });
        const niceHits = niceToHaveItems.filter((n) => n.met).length;
        niceBonus = niceToHaveItems.length
          ? niceHits / niceToHaveItems.length
          : 0;
      } else {
        niceBonus = 0;
      }

      const finalSuccessScoreRaw =
        0.45 * requirementsScore +
        0.4 * responsibilityMatchRate +
        0.15 * niceBonus;
      const finalSuccessScoreClamped = Math.max(
        0,
        Math.min(1, finalSuccessScoreRaw)
      );
      successProbability =
        Math.round(finalSuccessScoreClamped * 100) / 100;
    }
  } else {
    // Fallback to legacy behavior when JD headings not detected.
    responsibilityMatchRate = 0;
    requirementsScore = legacyProb;
    niceBonus = 0;
    successProbability = Math.round(legacyProb * 100) / 100;
  }

  onProgress?.(70, "Evaluating profile vs JD");

  const prefs = loadPreferences(cwd);
  const desire = evaluateDesire(jobDescription, prefs);
  onProgress?.(100, "Evaluating desire for this opportunity");
  const desireScoreRounded = Math.round(desire.score * 100) / 100;

  const combinedScore = Math.round((0.7 * successProbability + 0.3 * desireScoreRounded) * 100) / 100;

  let fitDecision: FitDecision;
  if (desireScoreRounded < 0.3) {
    fitDecision = combinedScore >= 0.45 ? "maybe" : "skip";
  } else if (combinedScore >= 0.6) {
    fitDecision = "apply";
  } else if (combinedScore >= 0.45) {
    fitDecision = "maybe";
  } else {
    fitDecision = "skip";
  }

  const companyName = extractCompanyName(jobDescription);
  const companyTokens = new Set(tokenize(companyName.toLowerCase()));

  const jdKeywords = extractJdKeywords(jobDescription, 15);
  const missingKeywords = jdKeywords
    .filter(
      (k) =>
        !allTerms.has(k) &&
        !GENERIC_KEYWORDS.has(k) &&
        !companyTokens.has(k.toLowerCase())
    )
    .slice(0, 10);

  // Checklist-style breakdown: combine preference-derived reasons and explicit JD sections.
  const requirements: { label: string; met: boolean }[] = [];
  const niceToHaves: { label: string; met: boolean }[] = [];

  // 1) From desire reasons (preference/salary-based).
  for (const r of desire.reasons) {
    const raw = r.trim();
    const lower = raw.toLowerCase();
    const isReqWord = REQUIREMENT_WORD_BANK.some((w) => lower.includes(w));
    const isPositive = raw.startsWith("+");
    const isNegative = raw.startsWith("-");
    const baseLabel = raw.replace(/^[-+]\s*/, "").trim();

    if (isNegative || isReqWord) {
      requirements.push({ label: baseLabel, met: isPositive });
    } else if (isPositive) {
      niceToHaves.push({ label: baseLabel, met: true });
    }
  }

  // 2) From explicit "Qualifications" / "Requirements" / "Nice to Have" sections in the JD.
  const structured = extractStructuredRequirements(jobDescription);
  const reqLabels = new Set(requirements.map((r) => r.label));
  const niceLabels = new Set(niceToHaves.map((n) => n.label));

  for (const text of structured.requirements) {
    if (!reqLabels.has(text)) {
      requirements.push({ label: text, met: true });
      reqLabels.add(text);
    }
  }
  for (const text of structured.niceToHaves) {
    if (!niceLabels.has(text)) {
      niceToHaves.push({ label: text, met: true });
      niceLabels.add(text);
    }
  }

  // Try to enrich with company size via OpenAI; failure just leaves it undefined.
  let companySizeLabel: string | undefined;
  try {
    companySizeLabel = (await lookupCompanySize(companyName)) ?? undefined;
  } catch {
    companySizeLabel = undefined;
  }

  // One-sentence honest ChatGPT analysis of profile vs JD.
  let profileVsJdAnalysis: string | undefined;
  try {
    const resumeText = masterResumeToText(master);
    profileVsJdAnalysis = (await getProfileVsJdAnalysis(resumeText, jobDescription)) ?? undefined;
  } catch {
    profileVsJdAnalysis = undefined;
  }

  // Use values extracted by the first JD sections API call for "Culture / values" in desire column.
  const cultureValuesFromJd = sections.values ?? [];
  const cultureValueStr =
    cultureValuesFromJd.length > 0 ? cultureValuesFromJd.join(", ") : undefined;
  let desireBreakdown = desire.perCategory;
  const hasCultureRow = desireBreakdown.some((c) => c.category === "culture_values");
  if (hasCultureRow) {
    desireBreakdown = desireBreakdown.map((c) =>
      c.category === "culture_values"
        ? { ...c, value: cultureValueStr ?? c.value }
        : c
    );
  } else if (cultureValueStr) {
    desireBreakdown = [
      ...desireBreakdown,
      {
        category: "culture_values",
        score: 0.5,
        value: cultureValueStr,
        status: "neutral" as const,
      },
    ];
  }

  const debugEnabled = process.env.EVALUATE_DEBUG === "1" || process.env.EVALUATE_DEBUG === "true";
  if (debugEnabled) {
    console.log({
      baseSimilarity,
      maxSim,
      topKAvg,
      blendedSimilarity,
      hardMatches,
      matchedSkills,
      pickedTrack,
      legacyProb,
      responsibilityMatchRate,
      requirementsScore,
      niceBonus,
      finalSuccessScore: successProbability,
    });
  }

  return {
    fitDecision,
    successProbability,
    combinedScore,
    pickedTrack,
    companyName,
    companySizeLabel,
    profileVsJdAnalysis,

    responsibilities: sections.responsibilities,
    qualifications: sections.qualifications,
    niceToHave: sections.niceToHave,
    missingKeywords: missingKeywords.slice(0, 10),

    desireDecision: desire.decision,
    desireScore: desireScoreRounded,

    desireBreakdown: desireBreakdown,

    requirements,
    niceToHaves,

    responsibilityScore: hasStructuredSections ? responsibilityMatchRate : undefined,
    qualificationScore: hasStructuredSections ? requirementsScore : undefined,
    niceToHaveScore: hasStructuredSections ? niceBonus : undefined,

    responsibilityItems,
    qualificationItems,
    niceToHaveItems,

    ...(debugEnabled && {
      debug: {
        baseSimilarity,
        maxSim,
        topKAvg,
        blendedSimilarity,
        hardMatches,
        matchedSkills,
        pickedTrack,
        prob: legacyProb,
        responsibilityMatchRate,
        requirementsScore,
        niceBonus,
        finalSuccessScore: successProbability,
      },
    }),
  };
}
