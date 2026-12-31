import {
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { prepareAntigravityProfile } from "../../src/cli/antigravityProfile.ts";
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
  return { home, bin, cwd, find: (agent: "claude" | "codex" | "antigravity") => nativeAgent(agent, cwd, home) };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("native Antigravity", () => {
  it("isolates CLI sign-in and ACP from global Google, Codex and Gemini configuration", () => {
    const { home, bin, cwd, find } = fixture();
    const executable = join(bin, `agy${ext}`);
    writeFileSync(executable, "program", { mode: 0o755 });
    for (const key of ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GEMINI_HOME", "XDG_CONFIG_HOME", "CODEX_HOME"])
      vi.stubEnv(key, "secret");
    const runtime = find("antigravity");
    assert(runtime);
    expect(existsSync(cwd)).toBe(false);
    const { env } = runtime.command;
    expect(runtime.command).toMatchObject({ executable, cwd });
    expect(env).toMatchObject({ HOME: cwd, USERPROFILE: cwd, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" });
    expect(JSON.stringify(env)).not.toContain("secret");
    const session = join(home, "thread");
    expect(runtime.launch(session)).toEqual({
      executable,
      args: ["acp", "--disable-telemetry", "--include-default-customizations=false"],
      cwd: session,
      sessionCwd: session,
      env,
    });
    prepareAntigravityProfile(cwd);
    expect(runtime.launch(cwd).sessionCwd).toBe(join(cwd, "models"));
    const settings = join(cwd, ".gemini", "antigravity-cli", "settings.json");
    expect(existsSync(join(home, ".gemini"))).toBe(false);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({
      auth: { type: "oauth-personal" },
      agentMode: "",
      toolPermission: "request-review",
      permissions: {
        allow: ["mcp(pragma/*)"],
        deny: ["read_file(*)", "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)"],
      },
    });
  });

  it.skipIf(process.platform === "win32")("refuses a redirected profile before writing settings", () => {
    const { home, cwd } = fixture();
    mkdirSync(cwd, { mode: 0o700 });
    symlinkSync(home, join(cwd, ".gemini"));
    expect(() => prepareAntigravityProfile(cwd)).toThrow("private Antigravity profile");
    expect(existsSync(join(home, "antigravity-cli"))).toBe(false);
  });
});

function appImageFixture() {
  const { home, bin, cwd } = fixture();
  const image = join(home, "Pragma.AppImage");
  writeFileSync(image, "image");
  writeFileSync(join(bin, "codex"), "cli", { mode: 0o755 });
  vi.stubEnv("APPIMAGE", image);
  const host = process;
  function mount(name: string) {
    const dir = join(home, name);
    const adapters = join(dir, "resources/app.asar.unpacked/dist/agents");
    const node = join(dir, "pragma");
    const adapter = join(adapters, "codex.mjs");
    mkdirSync(adapters, { recursive: true });
    writeFileSync(node, "electron", { mode: 0o755 });
    writeFileSync(adapter, "adapter");
    vi.stubGlobal(
      "process",
      Object.create(host, {
        versions: { value: { ...host.versions, electron: "test" } },
        execPath: { value: node },
      }),
    );
    vi.stubEnv("APPDIR", dir);
    vi.stubEnv("PATH", [dir, join(dir, "usr/sbin"), bin].join(delimiter));
    const find = () => {
      const found = nativeAgent("codex", cwd, adapters);
      assert(found);
      return found;
    };
    return { find, node, adapter };
  }
  return { mount, image, bin, home };
}

describe.skipIf(process.platform !== "linux")("AppImage agent approval", () => {
  it("recognizes the same image on a new mount and launches from the new one", () => {
    const { mount, bin, home } = appImageFixture();
    const first = mount("first").find();
    const { find, node, adapter } = mount("second");
    const second = find();
    expect(second.fingerprint).toBe(first.fingerprint);
    expect(second.command.env.PATH).toBe(bin);
    expect(second.launch(home)).toMatchObject({ executable: node, args: [adapter], env: { PATH: bin } });
    expect(second.build).toBe(first.build);
  });

  it("keeps the approval across updates to the image, executable, adapter and CLI", () => {
    const { mount, image, bin } = appImageFixture();
    const { find, node, adapter } = mount("app");
    const before = find();
    for (const file of [image, node, adapter]) writeFileSync(file, "replacement");
    expect(find()).toMatchObject({ fingerprint: before.fingerprint, build: before.build });
    writeFileSync(join(bin, "codex"), "replacement");
    expect(find().fingerprint).toBe(before.fingerprint);
    expect(find().build).not.toBe(before.build);
  });

  it("rejects an image inside a registered space even when the mount is outside", () => {
    const { mount } = appImageFixture();
    const { find } = mount("app");
    const image = join(tempSpace(), "Pragma.AppImage");
    writeFileSync(image, "image");
    vi.stubEnv("APPIMAGE", image);
    expect(find).toThrow();
  });

  it("refuses an adapter redirected outside the mount", () => {
    const { mount, home } = appImageFixture();
    const { find, adapter } = mount("app");
    const outside = join(home, "outside.mjs");
    renameSync(adapter, outside);
    symlinkSync(outside, adapter);
    expect(find).toThrow("The AppImage adapter moved");
  });

  it("keeps an unrelated installation's own search path when it inherits AppRun's environment", () => {
    const { mount, home } = appImageFixture();
    vi.stubEnv("APPIMAGE", join(home, "unrelated.AppImage"));
    const { find } = mount("one");
    vi.stubEnv("APPDIR", home);
    expect(find().command.env.PATH.split(delimiter)[0]).toBe(join(home, "one"));
  });
});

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
                CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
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
      expect(find(agent)).toMatchObject({ location: cli, fingerprint: native.fingerprint, build: native.build });
      writeFileSync(join(home, `${agent}.mjs`), "another adapter");
      vi.stubEnv("PATH", [join(home, "editor-1.2"), bin].join(delimiter));
      expect(find(agent)).toMatchObject({ fingerprint: native.fingerprint, build: native.build });
      vi.stubEnv(agent === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME", join(home, "separate login"));
      expect(find(agent)?.fingerprint).not.toBe(native.fingerprint);
    },
  );

  it.skipIf(process.platform === "win32")("keeps the approval when an update repoints the command's link", () => {
    const { home, bin, find } = fixture();
    const install = (version: string) => {
      const file = join(home, version);
      writeFileSync(file, version, { mode: 0o755 });
      rmSync(join(bin, "claude"), { force: true });
      symlinkSync(file, join(bin, "claude"));
      const found = find("claude");
      assert(found);
      expect(found).toMatchObject({ location: join(bin, "claude"), command: { executable: file } });
      return found;
    };
    const before = install("2.1.354");
    const after = install("2.1.355");
    expect(after.fingerprint).toBe(before.fingerprint);
    expect(after.build).not.toBe(before.build);
    // A terminal's own link to the same folder is the same place.
    const shell = join(home, "shell-1");
    symlinkSync(bin, shell);
    vi.stubEnv("PATH", shell);
    expect(find("claude")?.fingerprint).toBe(before.fingerprint);
  });

  it("asks again for a program found somewhere else", () => {
    const { home, bin, find } = fixture();
    writeFileSync(join(bin, `claude${ext}`), "program", { mode: 0o755 });
    const before = find("claude");
    const other = join(home, "other");
    mkdirSync(other);
    writeFileSync(join(other, `claude${ext}`), "program", { mode: 0o755 });
    vi.stubEnv("PATH", [other, bin].join(delimiter));
    expect(find("claude")?.fingerprint).not.toBe(before?.fingerprint);
  });

  it.skipIf(process.platform === "win32")("rejects a link in a space to a program outside it", () => {
    const { home, find } = fixture();
    const root = realpathSync.native(tempSpace());
    writeFileSync(join(home, "claude"), "", { mode: 0o755 });
    symlinkSync(join(home, "claude"), join(root, "claude"));
    vi.stubEnv("PATH", root);
    expect(() => find("claude")).toThrow(/outside the space/);
  });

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
    expect(find("codex")).toMatchObject({
      command: { executable: file },
      location: join(bin, platform === "win32" ? "codex.cmd" : "codex"),
    });
  });
});
