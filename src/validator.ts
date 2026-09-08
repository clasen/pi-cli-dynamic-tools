import { runProcess } from "./process.js";
import { HELP_SECTIONS, type ValidationResult, type ValidationCheck } from "./types.js";

export async function validate(binPath: string, signal?: AbortSignal): Promise<ValidationResult> {
  const checks: ValidationCheck[] = [];
  let help = "";
  for (const arg of ["--help", "-h", "schema", "--version", "doctor"]) {
    signal?.throwIfAborted();
    const result = await runProcess(binPath, [arg], { signal, timeout: 15_000 });
    signal?.throwIfAborted();
    let message = result.failure ?? (result.exitCode !== 0 ? `Exited with code ${result.exitCode}: ${(result.stderr || result.stdout).slice(0, 200)}` : "");
    if (!message) {
      switch (arg) {
        case "--help": {
          help = result.stdout;
          const missing = HELP_SECTIONS.filter((section) => !help.includes(section));
          if (missing.length) message = `Missing sections: ${missing.join(", ")}`;
          break;
        }
        case "-h":
          if (result.stdout.trim() !== help.trim()) message = "-h output differs from --help";
          break;
        case "schema":
          try {
            const parsed = JSON.parse(result.stdout);
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) message = "schema output is not a JSON object";
          } catch { message = "schema output is not valid JSON"; }
          break;
        case "--version":
          if (!result.stdout.trim()) message = "--version returned empty output";
      }
    }
    checks.push({ name: arg, passed: !message, message: message || "OK" });
  }
  return { passed: checks.every((check) => check.passed), checks };
}
