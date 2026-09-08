import { mkdirSync, writeFileSync, rmSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { INSTALLS_DIR, BIN_DIR, SKILLS_DIR, REGISTRY_DIR, RESERVED_TOOL_NAMES, assertToolName, assertSafePath, type RegistryEntry, type ToolSpec, type ValidationResult } from "./types.js";
import { saveEntry, getEntry } from "./registry.js";
import { validate } from "./validator.js";
import { generateSkill } from "./skill-gen.js";
import { buildScript } from "./skeleton.js";
import { runProcess, boundedText } from "./process.js";

export interface InstallResult {
  success: boolean;
  entry?: RegistryEntry;
  validation?: ValidationResult;
  error?: string;
}

const installing = new Set<string>();
const targets = (name: string) => [join(INSTALLS_DIR, name), join(BIN_DIR, name), join(SKILLS_DIR, name), join(REGISTRY_DIR, `${name}.json`)];

export function assertSpec(spec: ToolSpec): void {
  assertToolName(spec?.name);
  if (RESERVED_TOOL_NAMES.has(spec.name.replace(/-/g, "_"))) throw new Error("Tool name collides with a reserved tool");
  for (const key of ["description", "imports", "options_help", "examples_help", "parse_options", "schema", "run_code", "doctor_code"] as const) {
    if (typeof spec[key] !== "string" || spec[key].length > 100_000) throw new Error(`Invalid ${key}`);
  }
  if (!spec.description.trim() || spec.description.length > 512) throw new Error("Description must contain 1–512 characters");
  if (!spec.dependencies || typeof spec.dependencies !== "object" || Array.isArray(spec.dependencies) ||
      Object.entries(spec.dependencies).some(([name, version]) => !/^(?:@[a-z0-9._-]+\/)?[a-z0-9][a-z0-9._-]*$/.test(name) || typeof version !== "string" || !version.trim() || version.length > 2048)) {
    throw new Error("Dependencies must be an object mapping npm package names to version strings");
  }
}

export function assertInstallAvailable(spec: ToolSpec): void {
  assertSpec(spec);
  if (installing.has(spec.name)) throw new Error("Tool lifecycle operation already in progress");
  for (const path of targets(spec.name)) {
    assertSafePath(path);
    try {
      lstatSync(path);
    } catch (error: any) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    throw new Error(`Target already exists; remove it explicitly first: ${path}`);
  }
}

export async function install(spec: ToolSpec, signal?: AbortSignal): Promise<InstallResult> {
  // Track only artifacts this attempt actually created; never clean by requested name.
  const owned: { path: string; dev: number; ino: number }[] = [];
  const remember = (path: string) => { const stat = lstatSync(path); owned.push({ path, dev: stat.dev, ino: stat.ino }); };
  let locked = false;
  let validation: ValidationResult | undefined;
  try {
    signal?.throwIfAborted();
    assertInstallAvailable(spec);
    installing.add(spec.name);
    locked = true;
    const [installDir, binPath] = targets(spec.name);
    for (const dir of [INSTALLS_DIR, BIN_DIR, SKILLS_DIR, REGISTRY_DIR]) mkdirSync(dir, { recursive: true });
    mkdirSync(installDir);
    remember(installDir);
    writeFileSync(join(installDir, "package.json"), JSON.stringify({ name: `toolbox-${spec.name}`, version: "1.0.0", type: "module", dependencies: spec.dependencies }, null, 2), { flag: "wx" });
    writeFileSync(join(installDir, "index.mjs"), buildScript(spec), { flag: "wx", mode: 0o755 });
    if (Object.keys(spec.dependencies).length) {
      const npm = await runProcess("npm", ["install", "--omit=dev", "--no-fund", "--no-audit"], { cwd: installDir, signal, timeout: 60_000 });
      if (npm.exitCode !== 0) throw new Error(`npm install failed: ${npm.failure ?? npm.stderr}`);
    }
    signal?.throwIfAborted();
    assertSafePath(binPath);
    const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    writeFileSync(binPath, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(installDir, "index.mjs"))} "$@"\n`, { flag: "wx", mode: 0o755 });
    remember(binPath);
    validation = await validate(binPath, signal);
    if (!validation.passed) throw new Error(`Contract validation failed: ${validation.checks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.message}`).join("; ")}`);
    signal?.throwIfAborted();
    const piToolName = spec.name.replace(/-/g, "_");
    const entry: RegistryEntry = {
      name: spec.name, version: "1.0.0", description: spec.description, capabilities: [spec.name],
      installedAt: new Date().toISOString(), installDir, binPath, piToolName,
      promptSnippet: spec.description,
      promptGuidelines: [`Use ${piToolName} when the user needs ${spec.description.toLowerCase()}.`],
    };
    // A generation ID prevents an old handler from executing a replacement installation.
    Object.assign(entry, { generation: randomUUID() });
    generateSkill(entry);
    remember(join(SKILLS_DIR, spec.name));
    saveEntry(entry);
    remember(join(REGISTRY_DIR, `${spec.name}.json`));
    return { success: true, entry, validation };
  } catch (error: any) {
    const cleanupErrors: string[] = [];
    for (const artifact of owned.reverse()) {
      try {
        assertSafePath(artifact.path);
        const stat = lstatSync(artifact.path);
        if (stat.dev === artifact.dev && stat.ino === artifact.ino) rmSync(artifact.path, { recursive: stat.isDirectory(), force: true });
      } catch (cleanupError: any) {
        if (cleanupError.code !== "ENOENT") cleanupErrors.push(cleanupError.message);
      }
    }
    return { success: false, validation, error: boundedText(`${error.message}${cleanupErrors.length ? `; cleanup incomplete: ${cleanupErrors.join("; ")}` : ""}`) };
  } finally {
    if (locked) installing.delete(spec.name);
  }
}

export function uninstall(name: string): boolean {
  assertToolName(name);
  if (installing.has(name)) throw new Error("Tool lifecycle operation already in progress");
  if (!getEntry(name)) return false;
  const paths = targets(name);
  // Validate all paths before deleting anything. Registry removal revokes stale handlers first.
  paths.forEach(assertSafePath);
  for (const path of paths.reverse()) rmSync(path, { recursive: true, force: true });
  return true;
}
