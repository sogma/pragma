import { mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { nativeAgent } from "../../src/cli/nativeAgent.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const ext = process.platform === "win32" ? ".exe" : "";
function fixture() {
  isolateConfig();
  const home = realpathSync.native(tempDir("native app "));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("APPDATA", home);
  vi.stubEnv("PATH", ["relative", bin].join(delimiter));
  for (const key of ["CODEX_HOME", "CLAUDE_CONFIG_DIR"]) vi.stubEnv(key, undefined);
  for (const key of [
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "NODE_OPTIONS",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CODEX_API_KEY",
  ])
    vi.stubEnv(key, "secret");
  for (const agent of ["claude", "codex"]) writeFileSync(join(home, `${agent}.mjs`), "test");
  const cwd = join(home, "work");
  return { home, bin, cwd, find: (agent: "claude" | "codex") => nativeAgent(agent, cwd, home) };
}
afterEach(() => vi.unstubAllEnvs());

describe("native agent launch", () => {
  it("prefers the installed Codex over the adapter's npm dependency", () => {
    const { bin, find } = fixture();
    const installed = join(bin, `codex${ext}`);
    writeFileSync(installed, "", { mode: 0o755 });
    const local = resolve(import.meta.dirname, "../../node_modules/.bin");
    vi.stubEnv("PATH", [local, bin].join(delimiter));
    const native = find("codex");
    expect(native?.command.executable).toBe(installed);
    expect(native?.command.env.PATH.split(delimiter).at(-1)).toBe(local);
  });

  it.each(["claude", "codex"] as const)(
    "discovers %s passively and keeps secrets out of the CLI and adapter",
    (agent) => {
      const { home, bin, find, cwd } = fixture();
      expect(find(agent)).toBeUndefined();
      const cli = join(bin, agent + ext);
      writeFileSync(cli, "not a real program", { mode: 0o755 });
      const native = find(agent);
      assert(native);
      expect(native.command).toMatchObject({ executable: cli, cwd });
      expect(native.command.env.PATH.split(delimiter)).not.toContain("relative");
      expect(JSON.stringify(native.command.env)).not.toContain("secret");
      const session = join(home, "thread");
      const launch = native.launch(session, agent === "claude" ? "file:///sdk.mjs" : undefined);
      expect(launch).toMatchObject({
        executable: realpathSync.native(process.execPath),
        args: [join(home, `${agent}.mjs`)],
        cwd: session,
        sessionCwd: session,
        env:
          agent === "claude"
            ? {
                CLAUDE_CODE_EXECUTABLE: cli,
                PRAGMA_CLAUDE_SDK: "file:///sdk.mjs",
                ENABLE_CLAUDEAI_MCP_SERVERS: "false",
              }
            : { CODEX_PATH: cli, INITIAL_AGENT_MODE: "read-only" },
      });
      expect(JSON.stringify(launch.env)).not.toContain("secret");
      if (agent === "codex")
        expect(JSON.parse(launch.env.CODEX_CONFIG)).toMatchObject({
          web_search: "disabled",
          features: { hooks: false, shell_tool: false, plugins: false, apps: false },
        });
      expect(find(agent)?.fingerprint).toBe(native.fingerprint);
      writeFileSync(cli, "second program");
      const changed = find(agent)?.fingerprint;
      expect(changed).not.toBe(native.fingerprint);
      writeFileSync(join(home, `${agent}.mjs`), "another adapter");
      const revised = find(agent)?.fingerprint;
      expect(revised).not.toBe(changed);
      vi.stubEnv(agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME", join(home, "separate login"));
      expect(find(agent)?.fingerprint).not.toBe(revised);
    },
  );

  it("rejects space-owned executables and profiles", () => {
    const { bin, find } = fixture();
    const root = resolve(tempSpace());
    writeFileSync(join(root, `claude${ext}`), "", { mode: 0o755 });
    vi.stubEnv("PATH", root);
    expect(() => find("claude")).toThrow();
    writeFileSync(join(bin, `codex${ext}`), "", { mode: 0o755 });
    vi.stubEnv("CODEX_HOME", join(root, "login"));
    expect(() => find("codex")).toThrow();
    vi.stubEnv("CODEX_HOME", "relative");
    expect(() => find("codex")).toThrow();
  });

  it("selects the native npm binary without running a JavaScript or shell shim", () => {
    const { home, bin, find } = fixture();
    const platform = process.platform;
    const suffix =
      platform === "win32" ? "pc-windows-msvc" : platform === "darwin" ? "apple-darwin" : "unknown-linux-musl";
    const target = `${process.arch === "arm64" ? "aarch64" : "x86_64"}-${suffix}`;
    const modules = join(platform === "win32" ? bin : home, "node_modules", "@openai");
    const dir = join(modules, "codex", "bin");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "codex.js"), "", { mode: 0o755 });
    if (platform === "win32") writeFileSync(join(bin, "codex.cmd"), "");
    else symlinkSync(join(dir, "codex.js"), join(bin, "codex"));
    expect(find("codex")).toBeUndefined();
    const folder = join(modules, `codex-${platform}-${process.arch}`, "vendor", target, "bin");
    mkdirSync(folder, { recursive: true });
    const file = join(folder, `codex${ext}`);
    writeFileSync(file, "", { mode: 0o755 });
    expect(find("codex")?.command.executable).toBe(file);
  });
});
