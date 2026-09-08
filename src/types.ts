import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { lstatSync } from "node:fs";

export interface ToolSpec {
  name: string;
  description: string;
  dependencies: Record<string, string>;
  imports: string;
  options_help: string;
  examples_help: string;
  parse_options: string;
  schema: string;
  run_code: string;
  doctor_code: string;
}

export interface RegistryEntry {
  generation?: string;
  name: string;
  version: string;
  description: string;
  capabilities: string[];
  installedAt: string;
  installDir: string;
  binPath: string;
  piToolName: string;
  promptSnippet: string;
  promptGuidelines: string[];
}

export interface ValidationResult {
  passed: boolean;
  checks: ValidationCheck[];
}

export interface ValidationCheck {
  name: string;
  passed: boolean;
  message: string;
}

export const TOOLBOX_DIR = resolve(process.env.PI_TOOLBOX_DIR || join(homedir(), ".pi", "agent", "toolbox"));
export const REGISTRY_DIR = join(TOOLBOX_DIR, "registry");
export const INSTALLS_DIR = join(TOOLBOX_DIR, "installs");
export const BIN_DIR = join(TOOLBOX_DIR, "bin");
export const SKILLS_DIR = join(TOOLBOX_DIR, "skills");

export const RESERVED_TOOL_NAMES = new Set([
  "read", "write", "edit", "bash", "powershell", "grep", "find", "ls", "toolbox_create", "toolbox_manage",
]);

export function assertToolName(name: unknown): asserts name is string {
  if (typeof name !== "string" || name.length > 64 || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(name)) {
    throw new Error("Invalid tool name: use 1–64 lowercase letters, digits, and single hyphens, starting with a letter.");
  }
}

// Reject symlinks inside the configured storage root, including dangling links.
// The configured root's parent is trusted (macOS /var itself is a symlink).
export function assertSafePath(path: string): void {
  let current = resolve(path);
  for (;;) {
    try {
      if (lstatSync(current).isSymbolicLink()) throw new Error(`Symlink not allowed: ${current}`);
    } catch (error: any) {
      if (error.code !== "ENOENT") throw error;
    }
    if (current === TOOLBOX_DIR) break;
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

export const HELP_SECTIONS = ["NAME", "USAGE", "DESCRIPTION", "OPTIONS", "EXAMPLES", "EXIT CODES"] as const;
