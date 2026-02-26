"""
Render merged resume JSON to PDF. Top-tier layout: tight hierarchy, consistent spacing,
ATS-friendly (no graphics/columns), hanging-indent bullets, 1–2 pages with graceful truncation.
Template/merge logic unchanged; this file is layout only.
"""
import argparse
import json
from pathlib import Path

from reportlab.lib.pagesizes import LETTER
from reportlab.pdfgen import canvas


def _hex_to_rgb_floats(hex_str: str):
    """Convert #RRGGBB to floats in [0,1]."""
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
    # Strip scheme
    if s.startswith("http://") or s.startswith("https://"):
        s = s.split("://", 1)[1]
    # Strip www.
    if s.startswith("www."):
        s = s[4:]
    # Special-case LinkedIn: keep linkedin.com/in/slug
    if "linkedin.com" in s:
        parts = s.split("/")
        try:
            idx = parts.index("in")
        except ValueError:
            return "linkedin.com"
        slug = "/".join(parts[idx:idx + 2])  # in/<slug>
        return f"linkedin.com/{slug}"
    return s


# -----------------------------------------------------------------------------
# 1) Single source of truth: layout tokens driven by layout_config.json
# -----------------------------------------------------------------------------
class Tokens:
    def __init__(self, cfg: dict):
        # Page
        page = cfg.get("page", {}) or {}
        self.PAGE_W, self.PAGE_H = LETTER  # currently fixed; page.size reserved
        self.marginX = float(page.get("marginX", 44))
        self.marginTop = float(page.get("marginTop", 36))
        self.marginBottom = float(page.get("marginBottom", 38))
        self.contentWidth = self.PAGE_W - 2 * self.marginX

        # Theme
        theme = cfg.get("theme", {}) or {}
        self.accent_rgb = _hex_to_rgb_floats(theme.get("accentHex", "#2F3A34"))
        self.muted_rgb = _hex_to_rgb_floats(theme.get("mutedHex", "#6B7280"))
        self.line_rgb = _hex_to_rgb_floats(theme.get("lineHex", "#E5E7EB"))

        # Fonts (points)
        sizes = cfg.get("sizes", {}) or {}
        self.nameSize = float(sizes.get("name", 19))
        self.headlineSize = float(sizes.get("headline", 11.5))
        self.bodySize = float(sizes.get("body", 10.2))
        self.sectionSize = float(sizes.get("section", 10.8))
        # "small" used for meta (location/dates)
        self.roleMetaSize = float(sizes.get("small", 9.2))
        self.bulletSize = self.bodySize

        # Line heights (points)
        leading = cfg.get("leading", {}) or {}
        self.bodyLH = float(leading.get("body", 12.2))
        self.smallLH = float(leading.get("small", 11.2))
        self.sectionLH = float(leading.get("section", 14.0))
        # Derive name/headline line heights from sizes for a consistent rhythm
        self.nameLH = self.nameSize + 5
        self.headlineLH = self.bodyLH
        self.bulletLH = self.bodyLH - 1

        # Spacing (points)
        spacing = cfg.get("spacing", {}) or {}
        self.afterHeader = float(spacing.get("afterHeader", 12))
        self.afterSection = float(spacing.get("afterSectionTitle", 7))
        self.afterRoleHeader = float(spacing.get("afterRoleHeader", 3))
        self.afterRoleBullets = float(spacing.get("betweenRoles", 8))
        self.bulletGap = float(spacing.get("betweenBullets", 2.5))
        # Specific spacer between summary block and skills band
        self.afterSummaryBeforeSkills = float(spacing.get("afterSummaryBeforeSkills", 10.0))

        # Bullet indent (points)
        self.leftIndent = 14
        self.hangingIndent = 12
        self.bulletChar = "•"

        # Limits
        limits = cfg.get("limits", {}) or {}
        self.maxPages = int(limits.get("maxPages", 2))
        self.maxBulletsPerRole = int(limits.get("maxBulletsPerRole", 5))
        self.maxProjectBullets = int(limits.get("maxBulletsPerProject", 2))
        self.maxSkillsChips = int(limits.get("maxSkillsChips", 14))
        self.maxSummaryLines = int(limits.get("maxSummaryLines", 4))
        self.minLinesBeforeWidow = 2

        # Skill chips
        chips = cfg.get("chips", {}) or {}
        self.chipHeight = float(chips.get("height", 14))
        self.chipPadX = float(chips.get("padX", 6))
        self.chipGap = float(chips.get("gap", 4))
        self.chipRadius = float(chips.get("radius", 7))

        # Header bar (visual anchor)
        self.headerBarHeight = 18


def wrap_text(c, text, max_width_pt, font_name, font_size):
    """Return list of lines that fit within max_width_pt. Uses canvas for measure."""
    text = (text or "").strip()
    if not text:
        return []
    words = text.split()
    lines = []
    current = []
    for w in words:
        candidate = " ".join(current + [w]) if current else w
        if c.stringWidth(candidate, font_name, font_size) <= max_width_pt:
            current.append(w)
        else:
            if current:
                lines.append(" ".join(current))
            current = [w]
    if current:
        lines.append(" ".join(current))
    return lines


def ellipsis_line(c, text, max_width_pt, font_name, font_size):
    """Truncate to one line with '…' if over max_width_pt."""
    text = (text or "").strip()
    if not text:
        return ""
    if c.stringWidth(text, font_name, font_size) <= max_width_pt:
        return text
    suffix = "…"
    while len(text) > 1 and c.stringWidth(text + suffix, font_name, font_size) > max_width_pt:
        text = text[:-1].rstrip()
    return text.rstrip() + suffix if text else "…"


def draw_wrapped(c, lines, x, y, lh, font_name, font_size, bold=False):
    """Draw lines at (x, y), return new y (top-down coords: y decreases)."""
    font = "Helvetica-Bold" if bold else "Helvetica"
    c.setFont(font, font_size)
    for line in lines:
        c.drawString(x, y, line[:500])
        y -= lh
    return y


def draw_section_title(c, title, y, t):
    """Draw uppercase section title, return new y (after title + afterSection)."""
    c.setFont("Helvetica-Bold", t.sectionSize)
    c.drawString(t.marginX, y, (title or "").upper())
    return y - t.sectionLH - t.afterSection


def ensure_space(c, y, need_lines, t):
    """If less than need_lines * bodyLH above marginBottom, start new page (up to maxPages)."""
    page_count = getattr(c, "_resume_page_count", 1)
    if y - t.marginBottom < need_lines * t.bodyLH and page_count < t.maxPages:
        c.showPage()
        page_count += 1
        c._resume_page_count = page_count
        return t.PAGE_H - t.marginTop
    return y


def estimate_bullet_height(num_bullets, avg_words_per_bullet, t):
    """Rough height for N bullets (wrapped)."""
    avg_lines = max(1, (avg_words_per_bullet * 6) // 80)
    return num_bullets * (t.bulletLH + t.bulletGap) * avg_lines


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--in", dest="input_file", required=True, help="Path to merged tailored.json")
    parser.add_argument("--out", required=True, help="Path to output PDF file")
    args = parser.parse_args()

    input_path = Path(args.input_file)
    output_path = Path(args.out)
    output_path.parent.mkdir(parents=True, exist_ok=True)

    data = json.loads(input_path.read_text(encoding="utf-8"))
    layout_cfg = _load_layout_config()
    t = Tokens(layout_cfg)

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

    c = canvas.Canvas(str(output_path), pagesize=LETTER)
    page_count = [0]

    def new_page():
        page_count[0] += 1
        c._resume_page_count = page_count[0]
        c.showPage()

    def y_cursor():
        return getattr(c, "_resume_y", t.PAGE_H - t.marginTop)

    def set_y(val):
        c._resume_y = val

    body_width_pt = t.contentWidth

    # ---------- 2) Header bar: NAME + headline on accent band, contact below ----------
    page_count[0] = 1
    c._resume_page_count = 1

    bar_h = t.headerBarHeight
    top_margin = 18  # small padding from top edge
    bar_top = t.PAGE_H - top_margin
    bar_bottom = bar_top - bar_h

    # Accent bar background
    ar, ag, ab = t.accent_rgb
    c.setFillColorRGB(ar, ag, ab)
    c.rect(0, bar_bottom, t.PAGE_W, bar_h, stroke=0, fill=1)

    # NAME and headline in white
    c.setFillColorRGB(1, 1, 1)
    name_text = (name or "Resume")[:80]
    c.setFont("Helvetica-Bold", t.nameSize)
    name_y = bar_bottom + bar_h - 4
    c.drawString(t.marginX, name_y, name_text)

    headline_one = ellipsis_line(
        c,
        (headline or "").strip()[:140],
        body_width_pt * 0.8,
        "Helvetica",
        t.headlineSize,
    )
    if headline_one:
        c.setFont("Helvetica", t.headlineSize)
        c.drawString(t.marginX, name_y - t.headlineLH, headline_one)

    # Contact line just below bar, muted (single truncated line)
    location = contact.get("location", "")
    email = contact.get("email", "")
    phone = contact.get("phone", "")
    portfolio = _short_url(contact.get("portfolio", "aureliaazarmi.com"))
    linkedin = _short_url(contact.get("linkedin", ""))
    contact_parts = [location, email, phone, portfolio, linkedin]
    contact_line = " | ".join(p for p in contact_parts if p)
    c.setFont("Helvetica", t.roleMetaSize)
    mr, mg, mb = t.muted_rgb
    c.setFillColorRGB(mr, mg, mb)
    contact_one = ellipsis_line(c, contact_line, body_width_pt, "Helvetica", t.roleMetaSize)
    contact_y = bar_bottom - 6
    c.drawString(t.marginX, contact_y, contact_one)

    # Reset fill for body text
    c.setFillColorRGB(0, 0, 0)
    set_y(contact_y - t.afterHeader)

    # ---------- Helpers that use global y and page limit ----------
    def draw_line(s, size=None, lh=None, bold=False):
        size = size or t.bodySize
        lh = lh or t.bodyLH
        y = y_cursor()
        if y - t.marginBottom < lh and page_count[0] < t.maxPages:
            new_page()
            set_y(t.PAGE_H - t.marginTop)
            y = y_cursor()
        c.setFont("Helvetica-Bold" if bold else "Helvetica", size)
        c.drawString(t.marginX, y, (s or "")[:500])
        set_y(y - lh)

    def draw_section(title):
        y = y_cursor()
        if y - t.marginBottom < 30 and page_count[0] < t.maxPages:
            new_page()
            set_y(t.PAGE_H - t.marginTop)
        set_y(ensure_space(c, y_cursor(), t.minLinesBeforeWidow, t))
        set_y(draw_section_title(c, title, y_cursor(), t))

    def draw_skill_chips(skills_list):
        labels = [str(s).strip() for s in (skills_list or []) if str(s).strip()]
        if not labels:
            return
        max_chips = max(1, t.maxSkillsChips)
        display = labels[: max_chips]

        x = t.marginX
        y = y_cursor()
        chip_h = t.chipHeight
        pad_x = t.chipPadX
        gap = t.chipGap
        max_x = t.PAGE_W - t.marginX
        max_rows = 2
        row_count = 1

        for label in display:
            text = label
            c.setFont("Helvetica", t.bodySize)
            text_w = c.stringWidth(text, "Helvetica", t.bodySize)
            chip_w = text_w + 2 * pad_x
            if x + chip_w > max_x:
                # Move to next line of chips
                if row_count >= max_rows:
                    break
                y -= chip_h + gap
                if y - t.marginBottom < chip_h and page_count[0] < t.maxPages:
                    new_page()
                    set_y(t.PAGE_H - t.marginTop)
                    y = y_cursor()
                x = t.marginX
                row_count += 1

            bottom = y - chip_h
            ar, ag, ab = t.accent_rgb
            c.setStrokeColorRGB(ar, ag, ab)
            c.setFillColorRGB(1, 1, 1)
            c.roundRect(x, bottom, chip_w, chip_h, t.chipRadius, stroke=1, fill=0)

            c.setFillColorRGB(0, 0, 0)
            text_y = bottom + (chip_h + t.bodySize) / 2 - 2
            c.drawString(x + pad_x, text_y, text[:80])

            x += chip_w + gap

        # Space after chips block
        set_y(y - chip_h - t.afterSection)

    # ---------- 6) Summary callout: light block under header ----------
    if summary and page_count[0] <= t.maxPages:
        # Wrap within padded block
        pad_x = 8
        pad_y = 5
        lines = wrap_text(c, summary, body_width_pt - 2 * pad_x, "Helvetica", t.bodySize)
        if len(lines) > t.maxSummaryLines:
            lines = lines[: t.maxSummaryLines]
            last = lines[-1]
            lines[-1] = ellipsis_line(c, last, body_width_pt - 2 * pad_x, "Helvetica", t.bodySize)

        if lines:
            y = y_cursor()
            # Ensure space (summary block ~ lines + padding)
            approx_lines = max(2, len(lines) + 1)
            y = ensure_space(c, y, approx_lines, t)
            set_y(y)
            y = y_cursor()

            block_height = len(lines) * t.bodyLH + 2 * pad_y
            block_bottom = y - block_height

            lr, lg, lb = t.line_rgb
            c.setFillColorRGB(lr, lg, lb)
            c.setStrokeColorRGB(lr, lg, lb)
            c.rect(t.marginX, block_bottom, body_width_pt, block_height, stroke=0, fill=1)

            # Text inside block
            c.setFillColorRGB(0, 0, 0)
            c.setFont("Helvetica", t.bodySize)
            text_y = block_bottom + block_height - pad_y - t.bodyLH + 2
            for ln in lines:
                c.drawString(t.marginX + pad_x, text_y, ln[:500])
                text_y -= t.bodyLH

            set_y(block_bottom - t.afterSummaryBeforeSkills)

    # ---------- 5) Skills: chips, not paragraph ----------
    if skills and page_count[0] <= t.maxPages:
        draw_section("Skills")
        draw_skill_chips(skills)

    experience_truncated = False
    # ---------- 4) Experience: Company — Title; Location | Dates; hanging indent bullets ----------
    if experience_flat and page_count[0] <= t.maxPages:
        draw_section("Experience")
        for exp in experience_flat:
            if page_count[0] > t.maxPages:
                experience_truncated = True
                break
            company = (exp.get("company") or exp.get("name") or "").strip()
            title = (exp.get("title") or "").strip()
            dates = (exp.get("dates") or "").strip()
            location = (exp.get("location") or "").strip()
            bullets = list(exp.get("bullets") or [])[: t.maxBulletsPerRole]

            # Page-break guard for the full role block (header + bullets + spacing)
            est_header_h = t.bodyLH + t.smallLH + t.afterRoleHeader
            est_bullets_h = len(bullets) * (t.bulletLH + t.bulletGap)
            est_block_h = est_header_h + est_bullets_h + t.afterRoleBullets + t.bodyLH
            if y_cursor() - est_block_h < t.marginBottom and page_count[0] < t.maxPages:
                new_page()
                set_y(t.PAGE_H - t.marginTop)

            # Line 1: Company — Title (left, bold), Dates (right-aligned)
            if company or title:
                y_rol = y_cursor()
                role_line = f"{company} — {title}" if (company and title) else (company or title)
                role_short = ellipsis_line(c, role_line, body_width_pt - 70, "Helvetica-Bold", t.bodySize)
                c.setFont("Helvetica-Bold", t.bodySize)
                c.drawString(t.marginX, y_rol, role_short[:500])
                if dates:
                    c.setFont("Helvetica", t.roleMetaSize)
                    c.drawRightString(t.PAGE_W - t.marginX, y_rol, dates)
                set_y(y_rol - t.bodyLH)
            # Line 2: Location only (left)
            if location:
                c.setFont("Helvetica", t.roleMetaSize)
                c.drawString(t.marginX, y_cursor(), location[:200])
                set_y(y_cursor() - t.bodyLH - 1)
            set_y(y_cursor() - t.afterRoleHeader)

            # Bullets with hanging indent: bullet at leftIndent, text at leftIndent + hangingIndent
            bullet_content_width = body_width_pt - t.leftIndent - t.hangingIndent
            bullet_x = t.marginX + t.leftIndent
            text_x = t.marginX + t.leftIndent + t.hangingIndent
            for b in bullets:
                if page_count[0] > t.maxPages:
                    break
                text = (b if isinstance(b, str) else str(b)).strip()
                if not text:
                    continue
                set_y(ensure_space(c, y_cursor(), 2, t))
                if y_cursor() - t.marginBottom < t.bulletLH * 2 and page_count[0] >= t.maxPages:
                    experience_truncated = True
                    break
                lines = wrap_text(c, text, bullet_content_width, "Helvetica", t.bulletSize)
                c.setFont("Helvetica", t.bulletSize)
                for i, ln in enumerate(lines):
                    yy = y_cursor()
                    if yy - t.marginBottom < t.bulletLH:
                        if page_count[0] < t.maxPages:
                            new_page()
                            set_y(t.PAGE_H - t.marginTop)
                            yy = y_cursor()
                        else:
                            experience_truncated = True
                            break
                    if i == 0:
                        c.drawString(bullet_x, yy, t.bulletChar + " ")
                        c.drawString(text_x, yy, ln[:500])
                    else:
                        c.drawString(text_x, yy, ln[:500])
                    set_y(yy - t.bulletLH)
                set_y(y_cursor() - t.bulletGap)
            # Space and subtle divider between roles
            set_y(y_cursor() - t.afterRoleBullets)
            y_div = y_cursor()
            if y_div - t.marginBottom > t.bodyLH:
                lr, lg, lb = t.line_rgb
                c.setStrokeColorRGB(lr, lg, lb)
                c.setLineWidth(0.4)
                c.line(t.marginX, y_div, t.PAGE_W - t.marginX, y_div)
                c.setStrokeColorRGB(0, 0, 0)
                set_y(y_div - t.afterSection)

    # ---------- 8) Selected Projects: mini-cards with left accent border ----------
    if projects_flat and page_count[0] <= t.maxPages:
        draw_section("Selected Projects")
        # Keep projects compact to preserve page fit
        for idx, p in enumerate(projects_flat[:2]):
            if not isinstance(p, dict) or not p.get("name"):
                continue
            if page_count[0] > t.maxPages:
                break

            # Start of card
            y_start = y_cursor()
            draw_line(p["name"], size=t.bodySize, lh=t.bodyLH, bold=True)

            proj_bullets = (p.get("bullets") or [])[: t.maxProjectBullets]
            bullet_content_width = body_width_pt - t.leftIndent - t.hangingIndent
            bullet_x = t.marginX + t.leftIndent
            text_x = t.marginX + t.leftIndent + t.hangingIndent

            for b in proj_bullets:
                text = (b if isinstance(b, str) else str(b)).strip()
                if not text:
                    continue
                set_y(ensure_space(c, y_cursor(), 2, t))
                lines = wrap_text(c, text, bullet_content_width, "Helvetica", t.bulletSize)
                c.setFont("Helvetica", t.bulletSize)
                for i, ln in enumerate(lines):
                    yy = y_cursor()
                    if yy - t.marginBottom < t.bulletLH:
                        if page_count[0] < t.maxPages:
                            new_page()
                            set_y(t.PAGE_H - t.marginTop)
                            yy = y_cursor()
                        else:
                            break
                    if i == 0:
                        c.drawString(bullet_x, yy, t.bulletChar + " ")
                        c.drawString(text_x, yy, ln[:500])
                    else:
                        c.drawString(text_x, yy, ln[:500])
                    set_y(yy - t.bulletLH)
                set_y(y_cursor() - t.bulletGap)

            # Left accent border for the project card
            y_end = y_cursor()
            ar, ag, ab = t.accent_rgb
            c.setStrokeColorRGB(ar, ag, ab)
            c.setLineWidth(1.0)
            border_x = t.marginX - 3
            c.line(border_x, y_start + t.bodyLH, border_x, y_end + t.bodyLH / 2)
            c.setStrokeColorRGB(0, 0, 0)

            # Space between project cards
            set_y(y_end - t.afterRoleBullets)

    # ---------- Education, Certifications, Memberships (static) ----------
    if education and page_count[0] <= t.maxPages:
        draw_section("Education")
        for e in education:
            for ln in wrap_text(c, str(e), body_width_pt, "Helvetica", t.bodySize):
                draw_line(ln, size=t.bodySize, lh=t.bodyLH)

    if certifications and page_count[0] <= t.maxPages:
        draw_section("Certifications")
        for e in certifications:
            for ln in wrap_text(c, str(e), body_width_pt, "Helvetica", t.bodySize):
                draw_line(ln, size=t.bodySize, lh=t.bodyLH)

    if memberships and page_count[0] <= t.maxPages:
        draw_section("Memberships")
        for e in memberships:
            for ln in wrap_text(c, str(e), body_width_pt, "Helvetica", t.bodySize):
                draw_line(ln, size=t.bodySize, lh=t.bodyLH)

    if experience_truncated:
        y = y_cursor()
        if y - t.marginBottom > t.bodyLH:
            c.setFont("Helvetica", t.roleMetaSize)
            c.setFillColorRGB(0.4, 0.4, 0.4)
            c.drawString(t.marginX, y - t.bodyLH, "(Additional experience available on request.)")
            c.setFillColorRGB(0, 0, 0)

    c.save()
    print(f"Wrote {output_path}")


if __name__ == "__main__":
    main()
