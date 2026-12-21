import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openAcpTunnel } from "../../src/cli/acpTunnel.ts";
import { loginAgent } from "../../src/cli/agentLogin.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const close = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../src/cli/acpTunnel.ts", async (original) => ({
  ...(await original<typeof import("../../src/cli/acpTunnel.ts")>()),
  openAcpTunnel: vi.fn(async () => ({ close })),
}));

const callback = encodeURIComponent("http://localhost:40743/callback");
const claude = `https://claude.com/cai/oauth/authorize?redirect_uri=${callback}&state=fixture`;
const device = "https://auth.openai.com/codex/device";
const active = new AbortController().signal;
const announce = (url: string) =>
  `require("node:child_process").execFileSync(process.env.BROWSER, [${JSON.stringify(url)}], {stdio:"ignore"});`;
const saveClaude = `fs.writeFileSync(process.env.CLAUDE_CONFIG_DIR + "/.credentials.json", "fake Claude login", {mode: 0o600});`;
const saveCodex = `fs.writeFileSync("/proc/self/fd/3/auth.json", "fake Codex login", {mode: 0o600});`;

function fixture(agent: "claude" | "codex", script: string, bin = tempDir()) {
  const prefix = tempDir();
  const profile = tempDir();
  const adapter = agent === "claude" ? "claude-agent-acp" : "codex-acp";
  const dist = join(prefix, "node_modules/@agentclientprotocol", adapter, "dist");
  mkdirSync(dist, { recursive: true });
  writeFileSync(join(dist, "index.js"), "");
  const run = `#!${process.execPath}\nconst fs = require("node:fs");\n`;
  const deviceLogin = 'if (process.argv.at(-1) !== "/device.mjs") process.exit(0);\n';
  writeFileSync(join(bin, agent), agent === "claude" ? run + script : "#!/bin/sh\nexit 1\n", { mode: 0o700 });
  writeFileSync(join(bin, "bwrap"), agent === "codex" ? run + deviceLogin + script : "#!/bin/sh\nexit 0\n", {
    mode: 0o700,
  });
  vi.stubEnv("PATH", bin);
  const challenge = vi.fn();
  const login = (signal = active) => loginAgent(agent, prefix, profile, signal, challenge);
  return { profile, challenge, login };
}

describe.skipIf(process.platform !== "linux" || process.arch !== "x64")("local agent sign-in", () => {
  beforeEach(() => {
    isolateConfig();
    vi.stubEnv("HOME", tempDir());
    vi.stubEnv("CLAUDE_CONFIG_DIR", tempDir());
    vi.stubEnv("ANTHROPIC_API_KEY", "personal");
    vi.stubEnv("OPENAI_API_KEY", "personal");
    vi.stubEnv("CODEX_HOME", tempDir());
    vi.clearAllMocks();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("lets Claude Code handle the callback in a fresh home and keeps only the login", async () => {
    const { login, challenge, profile } = fixture(
      "claude",
      `
      const env = process.env;
      if (process.argv.slice(2).join(" ") !== "auth login --claudeai") process.exit(2);
      if (env.HOME !== process.cwd() || env.CLAUDE_CONFIG_DIR !== env.HOME + "/.claude") process.exit(3);
      if (env.ANTHROPIC_API_KEY || env.OPENAI_API_KEY || env.CODEX_HOME) process.exit(4);
      if (fs.readdirSync(env.CLAUDE_CONFIG_DIR).length) process.exit(5);
      console.log("https://claude.ai/oauth/authorize?manual-code-only");
      console.error("private login output");
      ${announce(claude)}
      fs.writeFileSync(env.CLAUDE_CONFIG_DIR + "/settings.json", "private settings");
      ${saveClaude}
    `,
    );
    await login();
    expect(challenge.mock.calls).toEqual([[{ url: claude }]]);
    expect(openAcpTunnel).not.toHaveBeenCalled();
    expect(readdirSync(profile)).toEqual([".credentials.json"]);
    const file = join(profile, ".credentials.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8")).toBe("fake Claude login");
    await expect(login()).rejects.toThrow("could not complete");
    expect(challenge).toHaveBeenCalledTimes(1);
  });

  it.each([
    "https://claude.com.evil.test/cai/oauth/authorize",
    "https://claude.com/cai/oauth/authorize?redirect_uri=http://localhost.other:4000/callback",
    "https://claude.ai/oauth/authorize?redirect_uri=http://localhost:4000/callback&redirect_uri=https://example.com",
    "https://claude.ai/oauth/authorize?redirect_uri=https://console.anthropic.com/oauth/code/callback",
    `http://claude.com/cai/oauth/authorize?redirect_uri=${callback}`,
    `https://user@claude.ai/oauth/authorize?redirect_uri=${callback}`,
  ])("rejects a browser handoff outside the local flow (%s)", async (url) => {
    const { login, challenge, profile } = fixture("claude", announce(url) + saveClaude);
    await expect(login()).rejects.toThrow("could not complete");
    expect(challenge).not.toHaveBeenCalled();
    expect(readdirSync(profile)).toEqual([]);
  });

  it("refuses an executable from a registered space before launch", async () => {
    const { login, challenge } = fixture("claude", announce(claude) + saveClaude, tempSpace());
    await expect(login()).rejects.toThrow("could not complete");
    expect(challenge).not.toHaveBeenCalled();
  });

  it("rejects a profile swapped under a pending login", async () => {
    const { login, challenge, profile } = fixture("claude", announce(claude) + saveClaude);
    const moved = join(tempDir(), "moved");
    challenge.mockImplementation(() => {
      renameSync(profile, moved);
      mkdirSync(profile, { mode: 0o700 });
    });
    await expect(login()).rejects.toThrow("could not complete");
    expect(readdirSync(moved)).toEqual([]);
    expect(readdirSync(profile)).toEqual([]);
  });

  it("passes the Codex device code through the existing enrollment and closes the private tunnel", async () => {
    const { login, challenge, profile } = fixture(
      "codex",
      `
      if (process.env.OPENAI_API_KEY || process.env.CODEX_HOME) process.exit(1);
      fs.writeSync(2,"  \\x1B[4m${device}\\x1B[0m \\n");
      fs.writeSync(1,"  ABC");
      setTimeout(()=>{fs.writeSync(1,"D-EFGH\\n"); ${saveCodex}}, 10);
    `,
    );
    await login();
    expect(challenge.mock.calls).toEqual([[{ url: device, code: "ABCD-EFGH" }]]);
    expect(openAcpTunnel).toHaveBeenCalledWith(
      "codex-login",
      expect.stringMatching(/messages\.sock$/),
      expect.any(AbortSignal),
    );
    expect(close).toHaveBeenCalledOnce();
    expect(readdirSync(profile)).toEqual(["auth.json"]);
  });

  it.each(["claude", "codex"] as const)(
    "cancels a pending %s sign-in without publishing credentials",
    async (agent) => {
      const tell = agent === "claude" ? announce(claude) : `fs.writeSync(1,"${device}\\nABCD-EFGH\\n");`;
      const { login, challenge, profile } = fixture(agent, `${tell}setInterval(() => {},1000);`);
      const stop = new AbortController();
      challenge.mockImplementation(() => stop.abort());
      await expect(login(stop.signal)).rejects.toMatchObject({ name: "AbortError" });
      expect(challenge).toHaveBeenCalledOnce();
      expect(readdirSync(profile)).toEqual([]);
      if (agent === "codex") expect(close).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ["external URL", "https://example.com\\nABCD-EFGH"],
    ["unknown code", `${device}\\nwrong-code`],
    ["overlong output", "x".repeat(33000)],
  ])("withholds unexpected Codex output (%s)", async (_, output) => {
    const { login, challenge, profile } = fixture(
      "codex",
      `console.log("${output}");console.error("private details");${saveCodex}`,
    );
    await expect(login()).rejects.toThrow("could not complete");
    expect(challenge).not.toHaveBeenCalled();
    expect(readdirSync(profile)).toEqual([]);
    expect(close).toHaveBeenCalledOnce();
  });
});
