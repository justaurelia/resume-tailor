/**
 * Run evaluate() with a sample CSE/CodeRabbit-style JD to see debug numbers.
 * Usage: npx ts-node --transpile-only -r tsconfig-paths/register scripts/run-evaluate.ts
 * Or: node --import tsx scripts/run-evaluate.ts  (if tsx is installed)
 */
import path from "path";
import { evaluate } from "../lib/evaluate";

const cwd = path.resolve(process.cwd());

const CODERABBIT_JD = `
CodeRabbit - Customer Solutions Engineer (CSE)

We're looking for a Forward Deployed Engineer to help our customers integrate CodeRabbit into their CI/CD pipelines. You'll work with GitHub, GitLab, and Bitbucket; run code review and pull request workflows; and support deployment and self-hosted installations.

Requirements:
- Experience with Docker, Kubernetes, Linux/Unix
- CI/CD pipelines and observability
- Customer onboarding and technical workshops
- Strong communication and integrations focus
`.trim();

async function main() {
  console.log("Running evaluate with CodeRabbit-style JD...\n");
  const result = await evaluate(CODERABBIT_JD, cwd);
  console.log("\n--- Evaluate result ---");
  console.log(JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
