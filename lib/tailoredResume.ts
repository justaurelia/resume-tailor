/**
 * Output contract for tailored resume JSON (from tailor.py / API).
 * Frontend and PDF renderer expect this shape.
 */

export interface TailoredResume {
  target_role?: string;
  headline?: string;
  summary?: string;
  core_skills?: string[];
  highlights?: string[];
  keywords_used?: string[];
  contact?: Record<string, string>;
  projects?: Array<{ name: string; bullets?: string[] }>;
  education?: string[];
  certifications?: string[];
}
