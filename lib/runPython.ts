import { spawn } from "child_process";
import * as path from "path";

export interface RunPythonOptions {
  script: string;
  args: string[];
  cwd?: string;
}

/**
 * Spawn a Python script and capture stdout/stderr. Throws with a useful error on non-zero exit.
 */
export async function runPython(options: RunPythonOptions): Promise<string> {
  const { script, args, cwd = process.cwd() } = options;
  const scriptPath = path.resolve(cwd, script);
  const pythonCmd = "python3";

  return new Promise((resolve, reject) => {
    const proc = spawn(pythonCmd, [scriptPath, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env },
    });

    let stdout = "";
    let stderr = "";

    proc.stdout?.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });

    proc.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    proc.on("close", (code, signal) => {
      if (code === 0) {
        resolve(stdout.trim());
      } else {
        const errMsg =
          stderr.trim() || stdout.trim() || `Process exited with code ${code}`;
        const full = `Python script failed (${script}): ${errMsg}`;
        reject(new Error(full));
      }
    });

    proc.on("error", (err) => {
      reject(new Error(`Failed to spawn python3: ${err.message}`));
    });
  });
}
