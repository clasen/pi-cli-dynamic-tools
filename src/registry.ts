import { readFileSync, writeFileSync, readdirSync, existsSync, unlinkSync, mkdirSync, lstatSync } from "node:fs";
import { join } from "node:path";
import { REGISTRY_DIR, INSTALLS_DIR, BIN_DIR, RESERVED_TOOL_NAMES, assertToolName, assertSafePath, type RegistryEntry } from "./types.js";

export function assertEntry(value: unknown): asserts value is RegistryEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid registry record");
  const entry = value as RegistryEntry;
  assertToolName(entry.name);
  if (entry.generation !== undefined && (typeof entry.generation !== "string" || !/^[a-f0-9-]{36}$/.test(entry.generation))) throw new Error("Invalid generation");
  for (const key of ["version", "description", "installedAt", "promptSnippet"] as const) {
    if (typeof entry[key] !== "string" || entry[key].length > 8192) throw new Error(`Invalid registry ${key}`);
  }
  for (const key of ["capabilities", "promptGuidelines"] as const) {
    if (!Array.isArray(entry[key]) || entry[key].length > 100 || entry[key].some((item) => typeof item !== "string" || item.length > 8192)) {
      throw new Error(`Invalid registry ${key}`);
    }
  }
  if (entry.piToolName !== entry.name.replace(/-/g, "_") || RESERVED_TOOL_NAMES.has(entry.piToolName) ||
      entry.installDir !== join(INSTALLS_DIR, entry.name) || entry.binPath !== join(BIN_DIR, entry.name) ||
      !Number.isFinite(Date.parse(entry.installedAt))) throw new Error("Invalid registry identity or paths");
  assertSafePath(entry.installDir);
  assertSafePath(entry.binPath);
  assertSafePath(join(entry.installDir, "index.mjs"));
}

export function getEntry(name: string): RegistryEntry | undefined {
  try {
    assertToolName(name);
    const file = join(REGISTRY_DIR, `${name}.json`);
    assertSafePath(file);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 128 * 1024) return undefined;
    const entry: unknown = JSON.parse(readFileSync(file, "utf8"));
    assertEntry(entry);
    return entry.name === name ? entry : undefined;
  } catch {
    return undefined;
  }
}

export function listEntries(): RegistryEntry[] {
  try {
    assertSafePath(REGISTRY_DIR);
    if (!existsSync(REGISTRY_DIR)) return [];
    return readdirSync(REGISTRY_DIR).filter((file) => file.endsWith(".json"))
      .map((file) => getEntry(file.slice(0, -5))).filter((entry): entry is RegistryEntry => Boolean(entry));
  } catch {
    return [];
  }
}

export function saveEntry(entry: RegistryEntry): void {
  assertEntry(entry);
  assertSafePath(REGISTRY_DIR);
  mkdirSync(REGISTRY_DIR, { recursive: true });
  writeFileSync(join(REGISTRY_DIR, `${entry.name}.json`), JSON.stringify(entry, null, 2), { encoding: "utf8", flag: "wx" });
}

export function removeEntry(name: string): boolean {
  assertToolName(name);
  const file = join(REGISTRY_DIR, `${name}.json`);
  assertSafePath(file);
  if (!existsSync(file)) return false;
  unlinkSync(file);
  return true;
}

export function findByCapability(capability: string): RegistryEntry | undefined {
  const keyword = capability.toLowerCase();
  return listEntries().find((entry) => entry.capabilities.some((item) => item.toLowerCase().includes(keyword)) ||
    entry.name.toLowerCase().includes(keyword) || entry.description.toLowerCase().includes(keyword));
}
