import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { acpRuntime } from "../../src/cli/acpRuntime.ts";
import { agentAdapterInstalled, agentPrerequisite, ensureAgentAdapter } from "../../src/cli/agentInstall.ts";
import { assertAgentLocation } from "../../src/server/workArea/sandboxStore.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const signal = new AbortController().signal;

function fixture(action = "") {
  isolateConfig();
  const parent = tempDir("pragma-adapters ");
  const prefix = join(parent, "adapter");
  const bin = tempDir();
  const npm = join(bin, "npm");
  const log = join(bin, "called");
  for (const cli of ["bwrap", "claude", "codex"]) symlinkSync(process.execPath, join(bin, cli));
  writeFileSync(
    npm,
    `
    const fs = require("node:fs");
    const [name, version] = process.argv.at(-1).slice(1).split("@");
    const pkg = "node_modules/@" + name;
    fs.mkdirSync(pkg + "/dist", {recursive:true});
    fs.writeFileSync(pkg + "/dist/index.js", "");
    fs.writeFileSync(pkg + "/package.json", JSON.stringify({name:"@" + name, version}));
    fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({args:process.argv.slice(2), env:process.env, cwd:process.cwd()}));
    ${action}
  `,
    { mode: 0o700 },
  );
  vi.stubEnv("PATH", bin);
  vi.stubEnv("HOME", tempDir());
  vi.stubEnv("NPM_CONFIG_REGISTRY", "https://example.invalid");
  vi.stubEnv("NODE_OPTIONS", "--invalid-fixture-flag");
  vi.stubEnv("ANTHROPIC_API_KEY", "test-only");
  return { parent, prefix, bin, npm, log };
}

afterEach(() => vi.unstubAllEnvs());

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("local agent installation", () => {
  it.each([
    ["claude", "@agentclientprotocol/claude-agent-acp@0.118.1"],
    ["codex", "@agentclientprotocol/codex-acp@2.16.1"],
  ] as const)("installs the pinned %s adapter once outside the project and login", async (agent, spec) => {
    const { parent, prefix, npm, log } = fixture();
    expect(agentPrerequisite(agent, prefix)).toBeUndefined();
    expect(agentAdapterInstalled(agent, prefix)).toBe(false);
    expect(existsSync(log)).toBe(false);
    await ensureAgentAdapter(agent, prefix, signal);
    const { args, env, cwd } = JSON.parse(readFileSync(log, "utf8"));
    expect(args).toEqual([
      "install",
      "--prefix",
      cwd,
      "--registry=https://registry.npmjs.org/",
      "--ignore-scripts",
      "--save-exact",
      "--no-audit",
      "--no-update-notifier",
      "--no-fund",
      spec,
    ]);
    expect(env).toEqual({
      HOME: dirname(cwd),
      TMPDIR: dirname(cwd),
      PATH: dirname(process.execPath),
      NPM_CONFIG_GLOBALCONFIG: "/dev/null",
    });
    expect(dirname(env.HOME)).toBe(parent);
    expect(readdirSync(parent)).toEqual(["adapter"]);
    unlinkSync(npm);
    expect(agentPrerequisite(agent, prefix)).toBeUndefined();
    expect(agentAdapterInstalled(agent, prefix)).toBe(true);
    expect(agentAdapterInstalled(agent === "codex" ? "claude" : "codex", prefix)).toBe(false);
    await ensureAgentAdapter(agent, prefix, signal);
    expect(acpRuntime(prefix, agent, {}, 8801).sources).toContain(join(prefix, "node_modules"));
  });

  it("checks the reserved roots and existing parent before creating a private agent folder", () => {
    const config = isolateConfig();
    const space = tempSpace();
    const parent = tempDir();
    const path = join(parent, "agents");
    assertAgentLocation(path, [space]);
    expect(existsSync(path)).toBe(false);
    expect(() => assertAgentLocation(join(config, "agents"), [space])).toThrow("outside");
    expect(() => assertAgentLocation(join(space, "agents"), [space])).toThrow("outside");
    expect(() => assertAgentLocation(path, [join(path, "library")])).toThrow("outside");
    const alias = join(tempDir(), "link");
    symlinkSync(parent, alias);
    expect(() => assertAgentLocation(join(alias, "agents"), [space])).toThrow();
    mkdirSync(path);
    expect(() => assertAgentLocation(path, [space])).toThrow();
  });

  it("identifies missing executables and CLI wrappers without invoking them", () => {
    const { bin, prefix, npm, log } = fixture();
    unlinkSync(npm);
    expect(agentPrerequisite("claude", prefix)).toMatch(/npm/);
    unlinkSync(join(bin, "codex"));
    expect(agentPrerequisite("codex", prefix)).toMatch(/Install Codex/);
    writeFileSync(join(bin, "codex"), "#!/bin/sh", { mode: 0o700 });
    expect(agentPrerequisite("codex", prefix)).toMatch(/native/);
    unlinkSync(join(bin, "bwrap"));
    expect(agentPrerequisite("claude", prefix)).toMatch(/Bubblewrap.*--bind-fd.*bwrap.*PATH/);
    expect(existsSync(log)).toBe(false);
  });

  it("does not launch npm from a registered space or write an adapter there", async () => {
    const { prefix, npm, log } = fixture();
    const root = tempSpace();
    await expect(ensureAgentAdapter("claude", join(root, "adapter"), signal)).rejects.toThrow();
    const local = join(root, "npm");
    writeFileSync(local, readFileSync(npm), { mode: 0o700 });
    unlinkSync(npm);
    symlinkSync(local, npm);
    await expect(ensureAgentAdapter("claude", prefix, signal)).rejects.toThrow();
    expect(existsSync(log)).toBe(false);
    expect(readdirSync(root)).toEqual(["npm"]);
  });

  it.each([
    'console.error("private log"); process.exit(1)',
    'fs.unlinkSync(pkg + "/dist/index.js")',
    'fs.writeFileSync(pkg + "/package.json", JSON.stringify({name:"@" + name,version:"1.0.0"}))',
    'fs.unlinkSync(pkg + "/dist/index.js"); fs.symlinkSync(process.execPath, pkg + "/dist/index.js")',
  ])("removes incomplete installations without surfacing npm output", async (action) => {
    const { parent, prefix, log } = fixture(action);
    await expect(ensureAgentAdapter("claude", prefix, signal)).rejects.toThrow(
      /^Could not install the Claude Code adapter\.[^.]+\.$/,
    );
    expect(existsSync(log)).toBe(true);
    expect(readdirSync(parent)).toEqual([]);
  });

  it("keeps pre-existing directories and links untouched", async () => {
    const { parent, prefix, log } = fixture();
    mkdirSync(prefix, { mode: 0o700 });
    const linked = join(parent, "link");
    symlinkSync(prefix, linked);
    for (const destination of [prefix, linked]) {
      await expect(ensureAgentAdapter("claude", destination, signal)).rejects.toThrow();
    }
    expect(existsSync(log)).toBe(false);
    expect(readdirSync(prefix)).toEqual([]);
    expect(realpathSync(linked)).toBe(prefix);
  });

  it("waits for npm to exit on cancellation and discards its staged adapter", async () => {
    const { parent, prefix, log } = fixture("setInterval(() => {}, 1000)");
    const controller = new AbortController();
    onTestFinished(() => controller.abort());
    const pending = ensureAgentAdapter("claude", prefix, controller.signal);
    await vi.waitFor(() => expect(existsSync(log)).toBe(true));
    expect(existsSync(prefix)).toBe(false);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(readdirSync(parent)).toEqual([]);
  });

  it("uses an external Node runtime for the isolated bridge in Electron", async () => {
    const { prefix, bin } = fixture();
    await ensureAgentAdapter("claude", prefix, signal);
    Object.defineProperty(process.versions, "electron", { value: "test", configurable: true });
    onTestFinished(() => {
      Reflect.deleteProperty(process.versions, "electron");
    });
    expect(agentPrerequisite("claude", prefix)).toMatch(/Node.js/);
    const external = realpathSync("/bin/true");
    symlinkSync(external, join(bin, "node"));
    const { args, sources } = acpRuntime(prefix, "claude", {}, 8801);
    expect(args[args.indexOf("/bin/node") - 1]).toBe(external);
    expect(sources).toContain(join(import.meta.dirname, "../../src/cli/acpBridge.mjs"));
  });
});
