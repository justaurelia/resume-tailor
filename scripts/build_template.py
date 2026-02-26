"""
Build templates/resume_template.json from data/master_resume.json.
Run once to (re)generate the template; template is then fixed and only adaptive fields change.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MASTER = ROOT / "data" / "master_resume.json"
OUT = ROOT / "templates" / "resume_template.json"


def main():
    master = json.loads(MASTER.read_text(encoding="utf-8"))
    experience = []
    for exp in master.get("experience") or []:
        company = exp.get("company") or exp.get("name") or ""
        bullets = [b.get("text", "") for b in exp.get("bullets") or [] if b.get("text")]
        experience.append({
            "company": company,
            "title": exp.get("title", ""),
            "dates": exp.get("dates", ""),
            "location": exp.get("location", ""),
            "bullets": bullets,
        })
    projects = []
    for p in master.get("projects") or []:
        bullets = [b.get("text", "") for b in p.get("bullets") or [] if b.get("text")]
        projects.append({
            "name": p.get("name", ""),
            "bullets": bullets,
        })
    template = {
        "static": {
            "name": (master.get("contact") or {}).get("name", "Aurelia Azarmi"),
            "contact": master.get("contact") or {},
            "education": list(master.get("education") or []),
            "certifications": list(master.get("certifications") or []),
            "memberships": list(master.get("memberships_volunteering") or []),
        },
        "experience": experience,
        "projects": projects,
        "adaptive": {
            "headline": "",
            "summary": "",
            "skills": [],
        },
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(template, indent=2), encoding="utf-8")
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
