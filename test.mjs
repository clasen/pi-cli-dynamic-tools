#!/usr/bin/env node
/**
 * Focused integration tests for toolbox storage, generated scripts, registry,
 * validation, and generated skill content. Uses PI_TOOLBOX_DIR so tests never
 * touch the real ~/.pi/agent/toolbox directory.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { rejects } from "node:assert/strict";
import { tmpdir } from "node:os";

const testRoot = mkdtempSync(join(tmpdir(), "pi-cli-dynamic-tools-"));
process.env.PI_TOOLBOX_DIR = join(testRoot, "toolbox");

process.on("exit", () => rmSync(testRoot, { recursive: true, force: true }));
const moduleUrl = (file) => new URL(`./src/${file}`, import.meta.url).href;
const { BIN_DIR, HELP_SECTIONS, INSTALLS_DIR, REGISTRY_DIR, SKILLS_DIR, TOOLBOX_DIR } = await import(moduleUrl("types.ts"));
const { buildScript } = await import(moduleUrl("skeleton.ts"));
const { install, uninstall } = await import(moduleUrl("installer.ts"));
const { getEntry, listEntries } = await import(moduleUrl("registry.ts"));
const { validate } = await import(moduleUrl("validator.ts"));
const extension = (await import(moduleUrl("index.ts"))).default;

const TOOL_NAME = "echo-test";
let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) { console.log(`  PASS  ${label}`); passed++; }
  else { console.error(`  FAIL  ${label}`); failed++; }
}

function run(bin, args) {
  try {
    const stdout = execFileSync(bin, args, { encoding: "utf8", timeout: 15000, stdio: ["pipe", "pipe", "pipe"] });
    return { stdout, stderr: "", exitCode: 0 };
  } catch (err) {
    return { stdout: err.stdout || "", stderr: err.stderr || "", exitCode: err.status ?? 1 };
  }
}

const spec = {
  name: TOOL_NAME,
  description: "Echo back the input for testing",
  dependencies: {},
  imports: "",
  options_help: "  --text, -t <text>    Text to echo back",
  examples_help: `  ${TOOL_NAME} "hello world"\n  ${TOOL_NAME} -t "hello" --json`,
  parse_options: `{ text: { type: "string", short: "t" } }`,
  schema: `{
    name: "${TOOL_NAME}",
    version: "1.0.0",
    input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    output: { type: "object", properties: { echoed: { type: "string" } } }
  }`,
  run_code: `  const text = values.text || positionals.join(" ");
  if (!text) { const err = new Error("text is required"); err.code = 3; throw err; }
  return { echoed: text };`,
  doctor_code: `  console.log("OK: echo-test is operational");
  process.exit(0);`,
};

try {
  const { loadExtensions } = await import(new URL("./core/extensions/loader.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href);
  const loaded = await loadExtensions([new URL("./src/index.ts", import.meta.url).pathname], process.cwd());
  assert(loaded.errors.length === 0 && loaded.extensions.length === 1, "real pi 0.85.1 loader loads extension without errors");

  console.log("\n=== Step 1: storage is test-scoped ===");
  assert(TOOLBOX_DIR === process.env.PI_TOOLBOX_DIR, "PI_TOOLBOX_DIR controls toolbox root");
  assert(!TOOLBOX_DIR.includes(`${process.env.HOME}/.pi/agent/toolbox`), "test toolbox is not the real home toolbox");

  console.log("\n=== Step 2: build script via implementation ===");
  const script = buildScript(spec);
  assert(script.includes("parseArgs"), "buildScript returns CLI source");
  for (const section of HELP_SECTIONS) {
    assert(script.includes(section), `script contains help section ${section}`);
  }

  console.log("\n=== Step 3: install and validate via implementation ===");
  const result = await install(spec);
  assert(result.success, `install succeeds${result.error ? `: ${result.error}` : ""}`);
  assert(Boolean(result.entry), "install returns registry entry");
  assert(existsSync(join(INSTALLS_DIR, TOOL_NAME, "index.mjs")), "index.mjs created");
  assert(existsSync(join(BIN_DIR, TOOL_NAME)), "wrapper created");
  assert(existsSync(join(REGISTRY_DIR, `${TOOL_NAME}.json`)), "registry entry written");
  assert(existsSync(join(SKILLS_DIR, TOOL_NAME, "SKILL.md")), "generated SKILL.md written");

  const validation = await validate(result.entry.binPath);
  assert(validation.passed, "validate() passes generated wrapper");
  for (const check of validation.checks) {
    assert(check.passed, `${check.name} passes`);
  }

  console.log("\n=== Step 4: generated tool behavior ===");
  const wrapperPath = result.entry.binPath;
  const echoPlain = run(wrapperPath, ["hello", "world"]);
  assert(echoPlain.exitCode === 0, "echo plain exits 0");
  assert(echoPlain.stdout.includes("hello world"), "echo plain has correct output");

  const echoJson = run(wrapperPath, ["-t", "test123", "--json"]);
  assert(echoJson.exitCode === 0, "--json exits 0");
  try {
    const obj = JSON.parse(echoJson.stdout);
    assert(obj.echoed === "test123", "--json has correct echoed value");
  } catch { assert(false, "--json is valid JSON"); }

  const echoNoArgs = run(wrapperPath, []);
  assert(echoNoArgs.exitCode === 3, "no args exits with code 3");
  assert(echoNoArgs.stderr.includes("text is required"), "no args error on stderr");

  console.log("\n=== Step 5: Pi active tool alignment ===");
  const registeredTools = new Map();
  const handlers = new Map();
  let activeTools = ["other_extension_tool"];
  const fakePi = {
    registerTool(tool) {
      registeredTools.set(tool.name, tool);
      activeTools = [...new Set([...activeTools, tool.name])];
    },
    registerCommand() {},
    on(event, handler) { handlers.set(event, handler); },
    getAllTools() { return [...registeredTools.values()]; },
    getActiveTools() { return [...activeTools]; },
    setActiveTools(next) { activeTools = next; },
  };
  extension(fakePi);
  await handlers.get("session_start")();
  assert(registeredTools.has("toolbox_create"), "toolbox_create registered");
  assert(registeredTools.has("toolbox_manage"), "toolbox_manage registered");
  assert(registeredTools.has(result.entry.piToolName), "generated tool registered");
  assert(activeTools.includes("toolbox_create"), "toolbox_create remains active");
  assert(activeTools.includes("toolbox_manage"), "toolbox_manage remains active");
  assert(activeTools.includes("other_extension_tool"), "other extension active tool preserved");
  assert(!activeTools.includes(result.entry.piToolName), "generated tool inactive by default");
  await registeredTools.get("toolbox_manage").execute("test-call", { action: "enable", name: TOOL_NAME });
  assert(activeTools.includes(result.entry.piToolName), "toolbox_manage enable adds generated tool");
  assert(activeTools.includes("other_extension_tool"), "enable preserves other extension active tool");

  const generatedTool = registeredTools.get(result.entry.piToolName);
  assert(generatedTool.parameters.properties.args.type === "array", "generated tool args parameter is an array");
  assert(generatedTool.parameters.properties.args.items.type === "string", "generated tool args array contains strings");
  const generatedArgvResult = await generatedTool.execute("test-call", {
    args: ["alpha beta", "quote \"mark\"", "apostrophe 'value'"],
  });
  assert(
    JSON.parse(generatedArgvResult.content[0].text).echoed === "alpha beta quote \"mark\" apostrophe 'value'",
    "generated tool forwards argv entries with spaces and quotes unchanged",
  );

  const makeCreateSpec = (name) => ({
    ...spec,
    name,
    examples_help: `  ${name} ok`,
    schema: `{ name: "${name}", version: "1.0.0", input: {}, output: {} }`,
    doctor_code: `  console.log("OK: ${name} is operational");\n  process.exit(0);`,
  });
  const executeCreate = async (createSpec, ctx) => registeredTools.get("toolbox_create").execute("test-call", {
    ...createSpec,
    dependencies: JSON.stringify(createSpec.dependencies),
  }, undefined, undefined, ctx);
  let lastConfirmPrompt = "";
  const fakeCtx = (hasUI, confirmed) => ({
    hasUI,
    ui: {
      async confirm(title, message) {
        lastConfirmPrompt = `${title}\n${message}`;
        return confirmed;
      },
    },
  });

  const noUiSpec = makeCreateSpec("create-no-ui");
  const noUiResult = await executeCreate(noUiSpec, fakeCtx(false, true));
  assert(noUiResult.content[0].text.includes("requires interactive confirmation"), "toolbox_create without UI fails closed clearly");
  assert(!existsSync(join(REGISTRY_DIR, "create-no-ui.json")), "toolbox_create without UI writes no registry entry");
  assert(!existsSync(join(INSTALLS_DIR, "create-no-ui")), "toolbox_create without UI writes no install directory");
  assert(!existsSync(join(SKILLS_DIR, "create-no-ui")), "toolbox_create without UI writes no skill");

  const declinedSpec = makeCreateSpec("create-declined");
  const declinedResult = await executeCreate(declinedSpec, fakeCtx(true, false));
  assert(declinedResult.content[0].text.includes("declined"), "toolbox_create declined confirmation fails closed clearly");
  assert(!existsSync(join(REGISTRY_DIR, "create-declined.json")), "toolbox_create declined writes no registry entry");
  assert(!existsSync(join(INSTALLS_DIR, "create-declined")), "toolbox_create declined writes no install directory");
  assert(!existsSync(join(SKILLS_DIR, "create-declined")), "toolbox_create declined writes no skill");

  const acceptedSpec = makeCreateSpec("create-accepted");
  const acceptedResult = await executeCreate(acceptedSpec, fakeCtx(true, true));
  assert(acceptedResult.content[0].text.includes("created and registered"), "toolbox_create accepted confirmation creates tool");
  assert(registeredTools.has("create_accepted"), "toolbox_create registers accepted generated tool");
  assert(!activeTools.includes("create_accepted"), "toolbox_create leaves accepted generated tool inactive");
  assert(activeTools.includes("other_extension_tool"), "toolbox_create accepted preserves other extension active tool");
  assert(existsSync(join(REGISTRY_DIR, "create-accepted.json")), "toolbox_create accepted writes registry entry");
  assert(
    lastConfirmPrompt.includes("arbitrary code") && lastConfirmPrompt.includes("npm") && lastConfirmPrompt.includes("current user's permissions"),
    "toolbox_create confirmation prompt explains arbitrary code, npm, and permission risk",
  );
  assert(uninstall("create-accepted"), "created-by-extension test tool cleaned up");

  console.log("\n=== Regression checks ===");
  const { runProcess, boundedText, MAX_CAPTURE_BYTES } = await import(moduleUrl("process.ts"));
  const timeout = await runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeout: 50 });
  assert(timeout.failure === "Process timed out", "process deadline enforced");
  const controller = new AbortController();
  const pending = runProcess(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal: controller.signal });
  controller.abort();
  assert((await pending).failure === "Cancelled", "running process cancellation enforced");
  const overflow = await runProcess(process.execPath, ["-e", "process.stdout.write('x'.repeat(100000))"]);
  assert(overflow.exitCode !== 0 && overflow.failure.includes("limit"), "output overflow stops execution");
  assert(Buffer.byteLength(overflow.stdout) <= MAX_CAPTURE_BYTES, "capture memory bounded");
  assert(boundedText("x\n".repeat(3000)).split("\n").length <= 2000, "line limit enforced");
  const duplicate = await install(spec);
  assert(!duplicate.success && Boolean(getEntry(TOOL_NAME)), "duplicate install preserves existing tool");
  const invalid = await install({ ...spec, name: "../escape" });
  assert(!invalid.success, "path traversal rejected");
  const broken = await install({ ...spec, name: "broken-test", run_code: "invalid syntax !!!" });
  assert(!broken.success && !existsSync(join(INSTALLS_DIR, "broken-test")), "failed validation rolls back owned artifacts");
  const cancelled = new AbortController();
  cancelled.abort();
  const aborted = await install({ ...spec, name: "aborted-test" }, cancelled.signal);
  assert(!aborted.success && !existsSync(join(INSTALLS_DIR, "aborted-test")), "aborted install writes nothing");

  console.log("\n=== Step 6: registry and skill content ===");
  assert(getEntry(TOOL_NAME)?.name === TOOL_NAME, "getEntry reads installed entry");
  assert(listEntries().some((entry) => entry.name === TOOL_NAME), "listEntries includes installed entry");

  const skillContent = readFileSync(join(SKILLS_DIR, TOOL_NAME, "SKILL.md"), "utf8");
  assert(skillContent.includes("Recreate or Remove"), "skill explains recreate/remove flow");
  assert(skillContent.includes("action `enable`"), "skill explains current-session enablement");
  assert(!skillContent.includes("entry.template"), "skill omits stale entry.template references");
  assert(!skillContent.includes('action "install"'), "skill omits unsupported toolbox_manage install instructions");

  console.log("\n=== Step 7: uninstall via implementation ===");
  await registeredTools.get("toolbox_manage").execute("remove", { action: "remove", name: TOOL_NAME });
  assert(!activeTools.includes(result.entry.piToolName), "remove deactivates generated tool");
  await rejects(() => generatedTool.execute("stale", { args: [] }), /removed or replaced/);
  assert(true, "removed handler cannot execute");
  assert(!existsSync(join(INSTALLS_DIR, TOOL_NAME)), "install dir removed");
  assert(!existsSync(join(REGISTRY_DIR, `${TOOL_NAME}.json`)), "registry entry removed");
  assert(!existsSync(join(SKILLS_DIR, TOOL_NAME)), "skill dir removed");
} finally {
  rmSync(testRoot, { recursive: true, force: true });
  console.log("  Test artifacts cleaned up");
}

console.log(`\n${"=".repeat(40)}`);
console.log(`Results: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log("All checks passed!");
