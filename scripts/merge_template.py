"""
Merge adaptive data (from GPT) into the fixed resume template.
Only adaptive fields and selected bullets are updated; static content and order are preserved.
"""
import copy
import json
from pathlib import Path
from typing import Any


def merge_template(template: dict, adaptive_data: dict) -> dict:
    """
    Merge adaptive output into template. Returns a new dict (template is not mutated).
    - template.adaptive.headline, .summary, .skills are set from adaptive_data
    - For each experience: if experience.company is in adaptive_data.selected_bullets,
      replace bullets with that list; otherwise leave template bullets unchanged
    - For each project: if project.name is in adaptive_data.selected_projects,
      replace bullets with that list; otherwise leave template bullets unchanged
    """
    result = copy.deepcopy(template)
    adaptive = result.setdefault("adaptive", {})
    adaptive["headline"] = adaptive_data.get("headline", "") or adaptive.get("headline", "")
    adaptive["summary"] = adaptive_data.get("summary", "") or adaptive.get("summary", "")
    adaptive["skills"] = list(adaptive_data.get("skills") or adaptive.get("skills") or [])

    # Enforce bullet caps defensively at merge time (max 5 per experience, 2 per project)
    selected_bullets = adaptive_data.get("selected_bullets") or {}
    max_bullets_per_role = 5
    for exp in result.get("experience") or []:
        company = exp.get("company") or ""
        if company and company in selected_bullets:
            exp["bullets"] = list(selected_bullets[company])[:max_bullets_per_role]
        else:
            # Cap template bullets too so no experience ever exceeds 6
            exp["bullets"] = list(exp.get("bullets") or [])[:max_bullets_per_role]

    selected_projects = adaptive_data.get("selected_projects") or {}
    max_bullets_per_project = 2
    for proj in result.get("projects") or []:
        name = proj.get("name") or ""
        if name and name in selected_projects:
            proj["bullets"] = list(selected_projects[name])[:max_bullets_per_project]
        else:
            proj["bullets"] = list(proj.get("bullets") or [])[:max_bullets_per_project]

    return result


if __name__ == "__main__":
    import argparse
    p = argparse.ArgumentParser()
    p.add_argument("--template", required=True, help="Path to resume_template.json")
    p.add_argument("--adaptive", required=True, help="Path to adaptive JSON (GPT output)")
    p.add_argument("--out", required=True, help="Output path for merged JSON")
    args = p.parse_args()
    template = json.loads(Path(args.template).read_text(encoding="utf-8"))
    adaptive = json.loads(Path(args.adaptive).read_text(encoding="utf-8"))
    merged = merge_template(template, adaptive)
    Path(args.out).write_text(json.dumps(merged, indent=2), encoding="utf-8")
    print(f"Wrote {args.out}")
