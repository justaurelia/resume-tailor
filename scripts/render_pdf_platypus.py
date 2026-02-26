"""
Render merged resume JSON to PDF using ReportLab Platypus.

Goal: consistent spacing & layout using flowables instead of manual y-math.
"""
import argparse
import json
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    ListFlowable,
    ListItem,
    KeepTogether,
    HRFlowable,
    Table,
    TableStyle,
)


def _hex_to_rgb_floats(hex_str: str):
    """Convert #RRGGBB to ReportLab color (r,g,b in 0-1)."""
    s = (hex_str or "").strip()
    if not s:
        return 0.0, 0.0, 0.0
    if s.startswith("#"):
        s = s[1:]
    if len(s) != 6:
        return 0.0, 0.0, 0.0
    r = int(s[0:2], 16) / 255.0
    g = int(s[2:4], 16) / 255.0
    b = int(s[4:6], 16) / 255.0
    return r, g, b


def _load_layout_config() -> dict:
    """Load templates/layout_config.json if present, otherwise return {}."""
    try:
        root = Path(__file__).resolve().parent.parent
        cfg_path = root / "templates" / "layout_config.json"
        if cfg_path.exists():
            return json.loads(cfg_path.read_text(encoding="utf-8"))
    except Exception:
        return {}
    return {}


def _short_url(url: str) -> str:
    """Shorten portfolio/LinkedIn URLs for header line."""
    if not url:
        return ""
    s = url.strip()
    if s.startswith("http://") or s.startswith("https://"):
        s = s.split("://", 1)[1]
    if s.startswith("www."):
        s = s[4:]
    if "linkedin.com" in s:
        parts = s.split("/")
        try:
            idx = parts.index("in")
        except ValueError:
            return "LinkedIn"
        slug = parts[idx + 1] if len(parts) > idx + 1 else ""
        return f"LinkedIn: {slug}" if slug else "LinkedIn"
    return s


class Layout:
    """Layout tokens derived from layout_config, used for styles & spacing."""

    def __init__(self, cfg: dict):
        page = cfg.get("page", {}) or {}
        self.page_size = LETTER
        self.margin_x = float(page.get("marginX", 44))
        self.margin_top = float(page.get("marginTop", 36))
        self.margin_bottom = float(page.get("marginBottom", 38))

        sizes = cfg.get("sizes", {}) or {}
        leading_cfg = cfg.get("leading", {}) or {}
        spacing = cfg.get("spacing", {}) or {}

        self.body_size = float(sizes.get("body", 10.2))
        self.body_leading = float(leading_cfg.get("body", 12.2))
        self.small_size = float(sizes.get("small", 9.2))
        self.small_leading = float(leading_cfg.get("small", 11.2))
        self.section_size = float(sizes.get("section", 10.8))
        self.section_leading = float(leading_cfg.get("section", 14.0))
        self.name_size = float(sizes.get("name", 19))
        self.headline_size = float(sizes.get("headline", 11.5))

        self.sp_after_header = float(spacing.get("afterHeader", 12))
        self.sp_after_section = float(spacing.get("afterSectionTitle", 7))
        self.sp_between_roles = float(spacing.get("betweenRoles", 8))
        self.sp_between_bullets = float(spacing.get("betweenBullets", 2.5))
        self.sp_after_role_header = float(spacing.get("afterRoleHeader", 3))

        theme = cfg.get("theme", {}) or {}
        self.accent_rgb = _hex_to_rgb_floats(theme.get("accentHex", "#2F3A34"))
        self.muted_rgb = _hex_to_rgb_floats(theme.get("mutedHex", "#6B7280"))
        self.line_rgb = _hex_to_rgb_floats(theme.get("lineHex", "#E5E7EB"))

        limits = cfg.get("limits", {}) or {}
        self.max_summary_chars = 350
        self.max_skills_chars = 360
        self.max_pages = int(limits.get("maxPages", 2))


def build_styles(layout: Layout):
    styles = getSampleStyleSheet()

    accent = colors.Color(*layout.accent_rgb)
    muted = colors.Color(*layout.muted_rgb)

    styles.add(
        ParagraphStyle(
            name="Name",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=layout.name_size,
            leading=layout.name_size + 4,
            spaceAfter=0,
            alignment=TA_CENTER,
        )
    )
    styles.add(
        ParagraphStyle(
            name="Headline",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=layout.headline_size,
            leading=layout.headline_size + 2,
            alignment=TA_CENTER,
            spaceAfter=0,
        )
    )
    styles.add(
        ParagraphStyle(
            name="Contact",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=layout.small_size,
            leading=layout.small_leading,
            textColor=muted,
            alignment=TA_CENTER,
            spaceAfter=layout.sp_after_header,
        )
    )
    styles.add(
        ParagraphStyle(
            name="SectionTitle",
            parent=styles["Normal"],
            fontName="Helvetica-Bold",
            fontSize=layout.section_size,
            leading=layout.section_leading,
            textColor=accent,
            alignment=TA_CENTER,
            # More space above, slightly less below for better balance
            spaceBefore=layout.sp_after_section,
            spaceAfter=max(2, layout.sp_after_section * 0.5),
            uppercase=True,
        )
    )
    styles.add(
        ParagraphStyle(
            name="Body",
            parent=styles["Normal"],
            fontName="Helvetica",
            fontSize=layout.body_size,
            leading=layout.body_leading,
        )
    )
    styles.add(
        ParagraphStyle(
            name="SummaryBox",
            parent=styles["Body"],
            backColor=colors.Color(*layout.line_rgb),
            borderPadding=(4, 4, 4, 4),
        )
    )
    styles.add(
        ParagraphStyle(
            name="RoleHeader",
            parent=styles["Body"],
            fontName="Helvetica-Bold",
            spaceBefore=0,
            spaceAfter=0,
        )
    )
    styles.add(
        ParagraphStyle(
            name="RoleMeta",
            parent=styles["Body"],
            fontName="Helvetica",
            fontSize=layout.small_size,
            leading=layout.small_leading,
            textColor=muted,
            spaceAfter=layout.sp_after_role_header,
        )
    )
    styles.add(
        ParagraphStyle(
            name="ResumeBullet",
            parent=styles["Body"],
            leftIndent=14,
            bulletIndent=0,
            spaceBefore=0,
            spaceAfter=layout.sp_between_bullets,
        )
    )
    styles.add(
        ParagraphStyle(
            name="SkillsLine",
            parent=styles["Body"],
        )
    )
    styles.add(
        ParagraphStyle(
            name="SkillsLabel",
            parent=styles["Body"],
            fontName="Helvetica-Bold",
            textColor=accent,
            spaceBefore=2,
            spaceAfter=1,
        )
    )
    return styles


def split_description_date(text: str):
    """Split 'description — date' or 'part1 — part2 — date'; return (left_text, right_date)."""
    s = (text or "").strip()
    if not s:
        return "", ""
    # Support both em dash and ASCII hyphen-minus as separator
    parts = [p.strip() for p in s.replace("\u2014", " — ").split(" — ") if p.strip()]
    if len(parts) <= 1:
        return s, ""
    # Last segment is typically the date (e.g. 08/2008, 01/2025, since 2023)
    right = parts[-1]
    left = " — ".join(parts[:-1])
    return left, right


def format_summary(text: str, max_chars: int) -> str:
    t = (text or "").strip()
    if len(t) <= max_chars:
        return t
    # Heuristic: cut at last sentence end before max_chars
    cut = t[: max_chars + 1]
    for sep in [". ", "! ", "? "]:
        idx = cut.rfind(sep)
        if idx > max_chars * 0.6:
            return cut[: idx + 1].strip()
    return cut.rstrip() + "..."


def format_skills(skills) -> str:
    """Join skill labels with bullets; no truncation so every skill is written completely."""
    names = [str(s).strip() for s in (skills or []) if str(s).strip()]
    return "  •  ".join(names)


def split_skills_soft_technical(skills):
    """
    Roughly split a flat skills list into (technical, soft) buckets.
    Languages are excluded; they are rendered separately as a fixed line.
    """
    technical_keywords = [
        "python",
        "sql",
        "postgres",
        "mysql",
        "supabase",
        "react",
        "typescript",
        "javascript",
        "docker",
        "aws",
        "cloud",
        "saas",
        "api",
        "rest",
        "integration",
        "elasticsearch",
        "search",
        "rag",
        "llm",
        "vector",
        "architecture",
        "data model",
        "database",
        "observability",
        "analytics",
        "workflow system",
    ]
    language_markers = ["french", "english", "korean", "language", "languages"]

    tech = []
    soft = []
    tech_seen = set()
    soft_seen = set()

    for raw in skills or []:
        s = (str(raw) or "").strip()
        if not s:
            continue
        low = s.lower()
        # Skip anything that already looks like a language mention; handled separately.
        if any(mark in low for mark in language_markers):
            continue
        if any(k in low for k in technical_keywords):
            if s not in tech_seen:
                tech.append(s)
                tech_seen.add(s)
        else:
            if s not in soft_seen:
                soft.append(s)
                soft_seen.add(s)

    return tech, soft


def build_story(data: dict, layout: Layout):
    styles = build_styles(layout)
    story = []

    static = data.get("static") or {}
    adaptive = data.get("adaptive") or {}
    experience = data.get("experience") or []
    projects = data.get("projects") or []

    if not static and "contact" in data:
        contact = data.get("contact", {})
        name = contact.get("name", "Aurelia Azarmi")
        headline = data.get("headline", "")
        summary = data.get("summary", "")
        skills = data.get("core_skills", [])
        education = data.get("education", [])
        certifications = data.get("certifications", [])
        memberships = []
        experience_flat = []
        projects_flat = data.get("projects", [])
    else:
        contact = static.get("contact", {})
        name = static.get("name") or contact.get("name", "Aurelia Azarmi")
        headline = adaptive.get("headline", "")
        summary = adaptive.get("summary", "")
        skills = adaptive.get("skills", [])
        education = static.get("education", [])
        certifications = static.get("certifications", [])
        memberships = static.get("memberships", [])
        experience_flat = experience
        projects_flat = projects

    # Header block
    name_para = Paragraph(name, styles["Name"])
    story.append(name_para)
    if headline:
        story.append(Paragraph(headline, styles["Headline"]))

    loc = contact.get("location", "")
    email = contact.get("email", "")
    phone = contact.get("phone", "")
    portfolio = _short_url(contact.get("portfolio", "aureliaazarmi.com"))
    linkedin = _short_url(contact.get("linkedin", ""))
    contact_parts = [loc, email, phone, portfolio, linkedin]
    contact_line = " | ".join(p for p in contact_parts if p)
    if contact_line:
        story.append(Paragraph(contact_line, styles["Contact"]))

    story.append(HRFlowable(width="100%", thickness=0.6, color=colors.Color(*layout.line_rgb)))
    story.append(Spacer(1, layout.sp_after_header))

    # Summary (with light gray background behind text)
    if summary:
        story.append(Paragraph("SUMMARY", styles["SectionTitle"]))
        story.append(Paragraph(format_summary(summary, layout.max_summary_chars), styles["SummaryBox"]))
        story.append(Spacer(1, 6))

    # Skills
    story.append(Paragraph("SKILLS", styles["SectionTitle"]))
    if skills:
        tech_skills, soft_skills = split_skills_soft_technical(skills)
        if tech_skills:
            story.append(Paragraph("Technical", styles["SkillsLabel"]))
            story.append(Paragraph(format_skills(tech_skills), styles["SkillsLine"]))
            story.append(Spacer(1, 3))
        if soft_skills:
            story.append(Paragraph("Soft", styles["SkillsLabel"]))
            story.append(Paragraph(format_skills(soft_skills), styles["SkillsLine"]))
            story.append(Spacer(1, 3))
    # Always render languages with fixed values
    story.append(Paragraph("Languages", styles["SkillsLabel"]))
    languages_line = "French (native); English (fluent); Korean (beginner)"
    story.append(Paragraph(languages_line, styles["SkillsLine"]))
    story.append(Spacer(1, 6))

    def section_divider():
        story.append(Spacer(1, 4))
        story.append(HRFlowable(width="100%", thickness=0.6, color=colors.Color(*layout.line_rgb)))
        story.append(Spacer(1, 2))

    # Experience
    if experience_flat:
        section_divider()
        story.append(Paragraph("EXPERIENCE", styles["SectionTitle"]))
        for exp in experience_flat:
            company = (exp.get("company") or exp.get("name") or "").strip()
            title = (exp.get("title") or "").strip()
            dates = (exp.get("dates") or "").strip()
            location = (exp.get("location") or "").strip()
            bullets = list(exp.get("bullets") or [])

            header_txt = f"{company} — {title}" if (company and title) else (company or title)

            role_flow = []
            if header_txt:
                role_flow.append(Paragraph(header_txt, styles["RoleHeader"]))
            if location or dates:
                meta_row = [
                    Paragraph(location or "", styles["RoleMeta"]),
                    Paragraph(dates or "", styles["RoleMeta"]),
                ]
                meta_table = Table([meta_row], colWidths=[None, None])
                meta_table.setStyle(
                    TableStyle(
                        [
                            ("ALIGN", (0, 0), (0, 0), "LEFT"),
                            ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                            ("VALIGN", (0, 0), (-1, -1), "TOP"),
                            ("LEFTPADDING", (0, 0), (-1, -1), 0),
                            ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                            ("TOPPADDING", (0, 0), (-1, -1), 0),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                        ]
                    )
                )
                role_flow.append(meta_table)

            if bullets:
                items = []
                for b in bullets:
                    text = (b if isinstance(b, str) else str(b)).strip()
                    if not text:
                        continue
                    para = Paragraph(text, styles["ResumeBullet"])
                    items.append(ListItem(para))
                if items:
                    role_flow.append(
                        ListFlowable(
                            items,
                            bulletType="bullet",
                            leftIndent=12,
                        )
                    )

            if role_flow:
                story.append(KeepTogether(role_flow))
                story.append(Spacer(1, layout.sp_between_roles))

    # Projects (compact)
    if projects_flat:
        section_divider()
        story.append(Paragraph("PROJECTS", styles["SectionTitle"]))
        for p in projects_flat:
            if not isinstance(p, dict) or not p.get("name"):
                continue
            name_txt = str(p["name"])
            story.append(Paragraph(name_txt, styles["RoleHeader"]))
            bullets = list(p.get("bullets") or [])
            if bullets:
                items = []
                for b in bullets:
                    text = (b if isinstance(b, str) else str(b)).strip()
                    if not text:
                        continue
                    para = Paragraph(text, styles["ResumeBullet"])
                    items.append(ListItem(para))
                if items:
                    story.append(
                        ListFlowable(
                            items,
                            bulletType="bullet",
                            leftIndent=12,
                        )
                    )
                    story.append(Spacer(1, layout.sp_between_roles))

    # Education / Certifications (dates right-aligned)
    if education:
        section_divider()
        story.append(Paragraph("EDUCATION", styles["SectionTitle"]))
        for e in education:
            left_txt, right_date = split_description_date(str(e))
            row = [
                Paragraph(left_txt, styles["Body"]),
                Paragraph(right_date, styles["Body"]),
            ]
            tbl = Table([row], colWidths=[None, None])
            tbl.setStyle(
                TableStyle([
                    ("ALIGN", (0, 0), (0, 0), "LEFT"),
                    ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ])
            )
            story.append(tbl)
        story.append(Spacer(1, 6))

    if certifications:
        section_divider()
        story.append(Paragraph("CERTIFICATIONS", styles["SectionTitle"]))
        for e in certifications:
            left_txt, right_date = split_description_date(str(e))
            row = [
                Paragraph(left_txt, styles["Body"]),
                Paragraph(right_date, styles["Body"]),
            ]
            tbl = Table([row], colWidths=[None, None])
            tbl.setStyle(
                TableStyle([
                    ("ALIGN", (0, 0), (0, 0), "LEFT"),
                    ("ALIGN", (1, 0), (1, 0), "RIGHT"),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 0),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                    ("TOPPADDING", (0, 0), (-1, -1), 0),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
                ])
            )
            story.append(tbl)
        story.append(Spacer(1, 6))

    return story


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="input_file", required=True, help="Path to merged tailored.json")
    parser.add_argument("--out", required=True, help="Path to output PDF file")
    args = parser.parse_args()

    input_path = Path(args.input_file)
    output_path = Path(args.out)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    data = json.loads(input_path.read_text(encoding="utf-8"))
    cfg = _load_layout_config()
    layout = Layout(cfg)

    doc = SimpleDocTemplate(
        str(output_path),
        pagesize=layout.page_size,
        leftMargin=layout.margin_x,
        rightMargin=layout.margin_x,
        topMargin=layout.margin_top,
        bottomMargin=layout.margin_bottom,
        allowSplitting=1,
    )

    story = build_story(data, layout)
    doc.build(story)
    print(f"Wrote {output_path}")


if __name__ == "__main__":
    main()

