import fs from "fs";
import path from "path";

export function loadMaster() {
  const p = path.join(process.cwd(), "data", "master_resume.json");
  return JSON.parse(fs.readFileSync(p, "utf-8"));
}

export function buildMasterCorpus(master: any): string {
  const parts: string[] = [];

  // skills
  for (const sk of master.core_skills_bank ?? []) parts.push(sk.name ?? "");

  // experience bullets
  for (const e of master.experience ?? []) {
    parts.push(e.company ?? "", e.title ?? "");
    for (const b of e.bullets ?? []) parts.push(b.text ?? "");
  }

  // projects bullets
  for (const p of master.projects ?? []) {
    parts.push(p.name ?? "");
    for (const b of p.bullets ?? []) parts.push(b.text ?? "");
  }

  // education/certs
  for (const ed of master.education ?? []) parts.push(String(ed));
  for (const c of master.certifications ?? []) parts.push(String(c));

  return parts.join(" ");
}