import { mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { SKILLS_DIR, assertToolName, assertSafePath, type RegistryEntry } from "./types.js";
import { assertEntry } from "./registry.js";

export function generateSkill(entry: RegistryEntry): string {
  assertEntry(entry);
  const skillDir = join(SKILLS_DIR, entry.name);
  assertSafePath(skillDir);
  const skillPath = join(skillDir, "SKILL.md");

  mkdirSync(SKILLS_DIR, { recursive: true });
  mkdirSync(skillDir);

  const content = `---
name: ${JSON.stringify(entry.name)}
description: ${JSON.stringify(`${entry.description}. Use when the user needs ${entry.capabilities.join(", ")} capabilities.`)}
---

# ${entry.name}

## Overview

${entry.description}

Managed CLI tool installed via the \`pi-cli-dynamic-tools\` extension.

## Path

\`\`\`
${entry.binPath}
\`\`\`

## Usage

\`\`\`bash
${entry.binPath} --help
${entry.binPath} --version
${entry.binPath} schema
${entry.binPath} doctor
\`\`\`

## Recreate or Remove

This tool was generated from LLM-provided code and is managed by the \`pi-cli-dynamic-tools\` extension. There is no template install action. To change it, remove it first with \`toolbox_manage\` action \`remove\`, then create a replacement with \`toolbox_create\`.

## Pi Tool

This tool is registered as \`${entry.piToolName}\` in Pi. Generated tools are inactive by default; enable it for the current session with \`toolbox_manage\` action \`enable\` and name \`${entry.name}\`.
`;

  try {
    writeFileSync(skillPath, content, { encoding: "utf8", flag: "wx" });
  } catch (error) {
    rmSync(skillDir, { recursive: true, force: true });
    throw error;
  }
  return skillPath;
}

export function removeSkill(name: string): void {
  assertToolName(name);
  const skillDir = join(SKILLS_DIR, name);
  assertSafePath(skillDir);
  if (existsSync(skillDir)) {
    rmSync(skillDir, { recursive: true, force: true });
  }
}
