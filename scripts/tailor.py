"""
Tailor resume to a job description by selecting adaptive content only.
Uses a fixed template; GPT returns ONLY headline, summary, skills, and which bullets to include.
Does NOT rewrite company names, titles, dates, education, or certifications.
"""
import argparse
import json
import os
from pathlib import Path

from openai import OpenAI

from merge_template import merge_template

def _load_dotenv(path: Path) -> None:
    """Load KEY=VALUE lines from path into os.environ (no extra deps)."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, _, v = line.partition("=")
        k, v = k.strip(), v.strip()
        if k and (v.startswith('"') and v.endswith('"') or v.startswith("'") and v.endswith("'")):
            v = v[1:-1]
        if k:
            os.environ.setdefault(k, v)

_load_dotenv(Path(__file__).resolve().parent.parent / ".env")

SYSTEM = """You are an ATS-focused resume editor. You ONLY select and summarize.

RULES - DO NOT:
- Rewrite or invent company names, job titles, dates, or locations.
- Change education or certifications.
- Invent employers or degrees.

Bullets:
- You may lightly rewrite / tighten bullet phrasing, but every bullet MUST be grounded in an existing bullet from the same role or project.
- Do NOT introduce new responsibilities, metrics, technologies, or companies that are not present in the source bullets.
- Each experience role must have at MOST 6 bullets. Aim for 4–5 high-impact bullets per role; avoid 1–2 line paragraphs.
- Prefer shorter, scannable bullets: if a source bullet is very long (over ~140 characters), either (a) skip it in favor of more concise bullets for the same role, or (b) safely tighten/truncate it without changing the factual content.

YOU ONLY OUTPUT:
1. headline: Rewrite the professional headline for this application. It must be one line (max 110 chars), tailored to the job description role and title, and phrased to reflect the candidate's actual experience from the resume (e.g. "Applied Customer Engineer" or "Technical PM / Solutions" or "Product Manager — AI & Integrations"). Base it on both the JD and the candidate's roles/titles; do not invent roles they do not have.
2. summary: 3-5 lines summarizing fit for this role. Use only facts from the experience/projects given.
3. skills: 10-16 skill phrases aligned to the JD (from the candidate's experience; do not invent).
4. selected_bullets: Object mapping each EXPERIENCE company name (exact key) to an array of bullet text strings to include. Bullets may be lightly rephrased but MUST be based on the provided bullet pool for that company. Do not exceed 6 bullets per company, and strongly prefer 4–5 concise bullets per role.
5. selected_projects: Object mapping each PROJECT name (exact key) to an array of bullet text strings to include. Bullets may be lightly rephrased but MUST be based on the provided bullet pool for that project.

Use the EXACT company names and project names as keys in selected_bullets and selected_projects (copy them from the input).
Output ONLY valid JSON. No markdown."""


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--job", required=True, help="Path to job description file")
    parser.add_argument("--template", required=True, help="Path to resume_template.json")
    parser.add_argument("--out", required=True, help="Output directory")
    parser.add_argument("--out-json", help="Output JSON path (default: <out>/tailored.json)")
    args = parser.parse_args()

    job_path = Path(args.job)
    template_path = Path(args.template)
    out_dir = Path(args.out)
    if not job_path.exists():
        parser.error(f"--job file not found: {job_path}")
    if not template_path.exists():
        parser.error(f"--template file not found: {template_path}")
    if job_path.is_dir():
        parser.error("--job must be a file, not a directory")
    out_dir.mkdir(parents=True, exist_ok=True)
    out_json = Path(args.out_json) if args.out_json else out_dir / "tailored.json"

    jd = job_path.read_text(encoding="utf-8").strip()
    template = json.loads(template_path.read_text(encoding="utf-8"))

    # Build context for GPT: experience and projects with their bullet pools (text only).
    # Keys must be exact so GPT can return selected_bullets[company] and selected_projects[name].
    experience_for_prompt = []
    for exp in template.get("experience") or []:
        experience_for_prompt.append({
            "company": exp.get("company", ""),
            "title": exp.get("title", ""),
            "dates": exp.get("dates", ""),
            "location": exp.get("location", ""),
            "bullets": list(exp.get("bullets") or []),
        })
    projects_for_prompt = []
    for p in template.get("projects") or []:
        projects_for_prompt.append({
            "name": p.get("name", ""),
            "bullets": list(p.get("bullets") or []),
        })

    prompt = {
        "job_description": jd,
        "experience": experience_for_prompt,
        "projects": projects_for_prompt,
    }

    client = OpenAI()
    resp = client.chat.completions.create(
        model=os.getenv("OPENAI_MODEL", "gpt-4.1-mini"),
        temperature=0.2,
        response_format={"type": "json_object"},
        messages=[
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": json.dumps(prompt)},
        ],
    )

    adaptive = json.loads(resp.choices[0].message.content)
    # Normalize keys so merge can match: use exact template company/project names if GPT used variants
    selected_bullets = adaptive.get("selected_bullets") or {}
    selected_projects = adaptive.get("selected_projects") or {}
    for exp in template.get("experience") or []:
        company = exp.get("company") or ""
        if not company:
            continue
        if company not in selected_bullets:
            for k, v in list(selected_bullets.items()):
                if k.strip().lower() == company.strip().lower():
                    selected_bullets[company] = v
                    break
    for proj in template.get("projects") or []:
        name = proj.get("name") or ""
        if not name:
            continue
        if name not in selected_projects:
            for k, v in list(selected_projects.items()):
                if k.strip().lower() == name.strip().lower():
                    selected_projects[name] = v
                    break
    adaptive["selected_bullets"] = selected_bullets
    adaptive["selected_projects"] = selected_projects

    merged = merge_template(template, adaptive)
    # Ensure contact.portfolio is present for PDF
    merged.setdefault("static", {})
    merged["static"].setdefault("contact", {})["portfolio"] = (
        merged["static"]["contact"].get("portfolio") or "aureliaazarmi.com"
    )
    out_json.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    print(f"Wrote {out_json}")


if __name__ == "__main__":
    main()
