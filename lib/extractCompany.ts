/**
 * Extract company name from job description using heuristics.
 */

const EMAIL_DOMAIN_TO_COMPANY: Record<string, string> = {
  "stripe.com": "Stripe",
  "google.com": "Google",
  "meta.com": "Meta",
  "facebook.com": "Meta",
  "apple.com": "Apple",
  "amazon.com": "Amazon",
  "microsoft.com": "Microsoft",
  "netflix.com": "Netflix",
  "openai.com": "OpenAI",
  "anthropic.com": "Anthropic",
  "notion.so": "Notion",
  "figma.com": "Figma",
  "slack.com": "Slack",
  "salesforce.com": "Salesforce",
  "adobe.com": "Adobe",
  "spotify.com": "Spotify",
  "dropbox.com": "Dropbox",
  "airbnb.com": "Airbnb",
  "uber.com": "Uber",
  "lyft.com": "Lyft",
  "linkedin.com": "LinkedIn",
  "github.com": "GitHub",
  "atlassian.com": "Atlassian",
};

/**
 * Heuristics to extract company name from JD (in order of priority).
 */
export function extractCompanyName(jd: string): string {
  const lines = jd.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    // Company: X
    const m1 = line.match(/^Company:\s*(.+?)(?:\s*[-–|]|$)/i);
    if (m1) return cleanCompanyName(m1[1]!);

    // About X
    const m2 = line.match(/^About\s+(.+?)(?:\s*[-–|\.]|$)/i);
    if (m2) return cleanCompanyName(m2[1]!);

    // At X we... / At X, we...
    const m3 = line.match(/^At\s+(.+?)(?:\s+(?:we|our)|,|\s*[-–|]|$)/i);
    if (m3) return cleanCompanyName(m3[1]!);

    // X is hiring
    const m4 = line.match(/^(.+?)\s+is\s+hiring/i);
    if (m4) return cleanCompanyName(m4[1]!);

    // X (we | our) ...
    const m5 = line.match(/^(.+?)\s+\((?:we|our)\s/i);
    if (m5) return cleanCompanyName(m5[1]!);
  }

  // Email domain: @company.com
  const emailMatch = jd.match(/@([a-z0-9][a-z0-9.-]+\.[a-z]{2,})/i);
  if (emailMatch) {
    const domain = emailMatch[1]!.toLowerCase();
    const known = EMAIL_DOMAIN_TO_COMPANY[domain];
    if (known) return known;
    // Fallback: "stripe.com" -> "Stripe"
    const base = domain.replace(/\.[a-z]+$/, "");
    const parts = base.split(/[.-]/).filter((p) => p.length > 1);
    if (parts.length > 0) {
      return parts
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
        .join(" ");
    }
  }

  return "Company";
}

function cleanCompanyName(s: string): string {
  return s
    .replace(/^["'(\[]|["'))\]]$/g, "")
    .replace(/\s+(Inc|LLC|Ltd|Corp)\.?$/i, "")
    .trim()
    .slice(0, 80) || "Company";
}

/**
 * Create a safe filename slug from company name (letters, numbers, dash).
 */
export function slugifyCompany(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .toLowerCase()
    .slice(0, 50) || "company";
}

/**
 * Slug for target role (e.g. "Applied Customer Engineer" -> "applied-customer-engineer").
 */
export function slugifyTargetRole(role: string): string {
  return slugifyCompany(role).slice(0, 40) || "role";
}

/**
 * Extract last name from full name (e.g. "Aurelia Azarmi" -> "Azarmi").
 */
export function extractLastName(fullName: string): string {
  const trimmed = (fullName || "").trim();
  const parts = trimmed.split(/\s+/).filter(Boolean);
  return parts.length > 1 ? parts[parts.length - 1]! : trimmed || "Resume";
}

/**
 * Sanitize for PDF filename: spaces -> underscore, strip non-alphanumerics.
 * Example: "Acme Corp" -> "Acme_Corp"
 */
export function sanitizeForFilename(s: string): string {
  return (s || "")
    .trim()
    .replace(/\s+/g, "_")
    .replace(/[^a-zA-Z0-9_]/g, "")
    .slice(0, 60) || "unknown";
}
