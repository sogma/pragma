import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  type AgentCommand,
  agentAccount,
  loginAgent,
  signOutAntigravity,
  verifyAntigravityAgent,
} from "../../src/cli/agentLogin.ts";
import { tempDir } from "../support/isolation.ts";

const callback = encodeURIComponent("http://localhost:40743/callback");
const claude = `https://claude.com/cai/oauth/authorize?redirect_uri=${callback}&state=fixture`;
const device = "https://auth.openai.com/codex/device";
const google = `https://accounts.google.com/o/oauth2/auth?state=fixture&redirect_uri=${encodeURIComponent("http://localhost:40100/auth/callback")}`;
const active = new AbortController().signal;
const announce = (url: string) =>
  `require("node:child_process").execFileSync(process.env.BROWSER, [${JSON.stringify(url)}], {stdio:"ignore"});`;

// Node treats the first CLI argument as a script name on every desktop OS.
// No shell, executable bits, installed agent or personal profile are needed.
function fixture(subcommand: "login" | "auth" | "agents", script: string): AgentCommand {
  const cwd = tempDir("native agent ");
  const env = { HOME: tempDir(), CLAUDE_CONFIG_DIR: tempDir(), CODEX_HOME: tempDir() };
  writeFileSync(join(cwd, subcommand), script);
  return { executable: process.execPath, cwd, env };
}

const subscription = {
  loggedIn: true,
  authMethod: "claude.ai",
  apiProvider: "firstParty",
  subscriptionType: "max",
  email: "user@example.invalid",
  orgId: "org",
};

function status(value: object, code = 0) {
  const command = fixture(
    "auth",
    `if (process.argv.slice(2).join(" ") !== "status --json") process.exit(2);
     console.log(JSON.stringify(${JSON.stringify(value)})); process.exitCode=${code};`,
  );
  return agentAccount("claude", command, active);
}

describe("local agent account checks", () => {
  it("requires the CLI to list the exact isolated Antigravity agent once", async () => {
    const name = "pragma-generate-test";
    const verify = (text: string, code = 0) =>
      verifyAntigravityAgent(
        fixture("agents", `console.log(${JSON.stringify(text)}); process.exitCode=${code};`),
        name,
        active,
      );
    await verify(`other\r\n${name}`);
    await expect(verify(`${name}-extra`)).rejects.toThrow("tool-free agent");
    await expect(verify(`${name}\n${name}`)).rejects.toThrow("tool-free agent");
    await expect(verify(name, 1)).rejects.toThrow("tool-free agent");
    await expect(verify("private", 2)).rejects.toThrow("tool-free agent");
  });

  it("signs out only from a private Antigravity profile and requires confirmation from the CLI", async () => {
    const command = fixture(
      "login",
      `console.error("Error: not signed in; run 'agy login' to sign in"); process.exitCode=1;`,
    );
    writeFileSync(join(command.cwd, "logout"), 'require("node:fs").writeFileSync("ran", "yes")');
    await expect(signOutAntigravity(command, active)).rejects.toThrow("private Antigravity profile");
    expect(readdirSync(command.cwd)).not.toContain("ran");
    command.env = { HOME: command.cwd, USERPROFILE: command.cwd, AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1" };
    await signOutAntigravity(command, active);
    expect(readdirSync(command.cwd)).toContain("ran");
    writeFileSync(join(command.cwd, "login"), 'console.log("Signed in as private@example.invalid (Google OAuth).")');
    await expect(signOutAntigravity(command, active)).rejects.toThrow("confirm sign-out");
  });

  it("pins Antigravity to the Google OAuth account and refuses ambiguous status", async () => {
    const signedIn = "Signed in as one@example.invalid (Google OAuth).";
    const signedOut = "Error: not signed in; run 'agy login' to sign in";
    const verify = (text: string, code = 0) =>
      agentAccount(
        "antigravity",
        fixture(
          "login",
          `if(process.argv[2]!=="--status") process.exit(2);
          console.error(${JSON.stringify(text)}); process.exitCode=${code};`,
        ),
        active,
      );
    const id = await verify(signedIn);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(await verify(signedIn)).toBe(id);
    expect(await verify(signedIn.replace("one@", "two@"))).not.toBe(id);
    expect(await verify(signedOut, 1)).toBeUndefined();
    await expect(verify(signedIn, 1)).rejects.toThrow("verify a Google account");
    await expect(verify(signedOut)).rejects.toThrow("verify a Google account");
    await expect(verify(signedIn.replace("Google OAuth", "API key"))).rejects.toThrow("verify a Google account");
    await expect(verify(`${signedIn}\n${signedIn}`)).rejects.toThrow("verify a Google account");
  });

  it("pins a Claude subscription to the account and organization without exposing either", async () => {
    const id = await status(subscription);
    expect(id).toMatch(/^[a-f0-9]{64}$/);
    expect(await status({ ...subscription, subscriptionType: "pro" })).toBe(id);
    expect(await status({ ...subscription, email: "another@example.invalid" })).not.toBe(id);
    expect(await status({ ...subscription, orgId: "new" })).not.toBe(id);
  });

  it("requires an explicit signed-out response before starting a login", async () => {
    const logout = { loggedIn: false, authMethod: "none", apiProvider: "firstParty" };
    expect(await status(logout, 1)).toBeUndefined();
    await expect(status(logout)).rejects.toMatchObject({ code: "denied" });
    await expect(status({}, 1)).rejects.toMatchObject({ code: "denied" });
    const codex = fixture("login", 'console.error("Not logged in"); process.exitCode=1;');
    expect(await agentAccount("codex", codex, active)).toBeUndefined();
  });

  it.each([
    { apiKeySource: "user" },
    { tokenSource: "private" },
    { authMethod: "api_key" },
    { subscriptionType: null },
    { apiProvider: "thirdParty" },
    { email: null },
    { orgId: " " },
  ])("rejects a non-subscription or ambiguous Claude account %j", async (change) => {
    await expect(status({ ...subscription, ...change })).rejects.toThrow("verify a Claude subscription");
  });

  it("requires a verified ChatGPT login before resolving the current Codex identity", async () => {
    const command = fixture(
      "login",
      `if (process.argv[2]!=="status") process.exit(2);
       console.error("WARNING: fixture");
       console.error("Logged in using ChatGPT");`,
    );
    writeFileSync(
      join(command.cwd, "app-server"),
      `
      if(process.env.CODEX_HOME!==${JSON.stringify(command.env.CODEX_HOME)}) process.exit(1);
      require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
        const {id,method}=JSON.parse(line);
        if(method==="initialize") console.log(JSON.stringify({id,result:{}}));
        if(method==="accountSession/list") {
          const sessions=[{sessionId:"active",userId:"id",isActive:true,selectedWorkspaceAccountId:"space"}];
          console.log(JSON.stringify({id,result:{activeSessionId:"active",sessions}}));
        }
      });`,
    );
    await expect(agentAccount("codex", command, active)).resolves.toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ["Logged in using an API key", 0],
    ["private account error", 1],
    ["Not logged in", 0],
    ["Logged in using ChatGPT", 1],
  ] as const)("rejects unexpected Codex login status %s", async (text, code) => {
    const command = fixture("login", `console.error("${text}");process.exitCode=${code};`);
    await expect(agentAccount("codex", command, active)).rejects.toThrow("verify a ChatGPT account");
  });

  it("redacts malformed and oversized responses and launch errors", async () => {
    const command = fixture("auth", 'console.log("private".repeat(10000));');
    await expect(agentAccount("claude", command, active)).rejects.toThrow("verify a Claude subscription");
    const missing = { ...command, executable: join(command.cwd, "missing-private") };
    await expect(agentAccount("codex", missing, active)).rejects.toThrow("verify a ChatGPT account");
    await expect(loginAgent("codex", missing, active, vi.fn())).rejects.toThrow("could not complete");
  });
});

describe("native agent sign-in", () => {
  it("relays only complete Google sign-in links returning to the desktop listener", async () => {
    const challenge = vi.fn();
    const login = (url: string) =>
      loginAgent(
        "antigravity",
        fixture(
          "login",
          `if(process.argv.length!==2) process.exit(2);
        console.error("Opening your browser…");
        process.stdout.write(${JSON.stringify(url.slice(0, -1))});
        setTimeout(()=>console.log(${JSON.stringify(url.slice(-1))}),10);`,
        ),
        active,
        challenge,
      );
    await login(google);
    expect(challenge.mock.calls).toEqual([[{ url: google }]]);
    for (const invalid of [
      google.replace("accounts.google.com", "accounts.google.com.invalid"),
      google.replace("localhost", "localhost.invalid"),
      google.replace("state=fixture", "redirect_uri=https://example.com"),
    ])
      await expect(login(invalid)).rejects.toThrow("could not complete");
    expect(challenge).toHaveBeenCalledOnce();
  });

  it("lets Claude Code handle its own sign-in, forwarding only the browser callback", async () => {
    const command = fixture(
      "auth",
      `
      if (process.argv.slice(2).join(" ") !== "login --claudeai") process.exit(2);
      if (process.env.CLAUDE_CONFIG_DIR===process.cwd()) process.exit(3);
      console.log("https://claude.ai/oauth/authorize?manual-code-only");
      console.error("private login output");
      if (process.platform!=="win32") ${announce(claude)}
    `,
    );
    const challenge = vi.fn();
    await loginAgent("claude", command, active, challenge);
    expect(challenge.mock.calls).toEqual(process.platform === "win32" ? [] : [[{ url: claude }]]);
    expect(readdirSync(command.cwd)).toEqual(["auth"]);
    expect(readdirSync(command.env.CLAUDE_CONFIG_DIR)).toEqual([]);
  });

  it
    .skipIf(process.platform === "win32")
    .each([
      "https://claude.com.evil.test/cai/oauth/authorize",
      "https://claude.com/cai/oauth/authorize?redirect_uri=http://localhost.other:4000/callback",
      "https://claude.ai/oauth/authorize?redirect_uri=http://localhost:4000/callback&redirect_uri=https://example.com",
      "https://claude.ai/oauth/authorize?redirect_uri=https://console.anthropic.com/oauth/code/callback",
      `http://claude.com/cai/oauth/authorize?redirect_uri=${callback}`,
      `https://user@claude.ai/oauth/authorize?redirect_uri=${callback}`,
    ])("rejects a browser handoff outside the local flow (%s)", async (url) => {
    const command = fixture("auth", announce(url));
    const challenge = vi.fn();
    await expect(loginAgent("claude", command, active, challenge)).rejects.toThrow("could not complete");
    expect(challenge).not.toHaveBeenCalled();
    expect(readdirSync(command.cwd)).toEqual(["auth"]);
  });

  it("relays the Codex device challenge once across streams and chunks", async () => {
    const command = fixture(
      "login",
      `
      if(process.argv[2]!=="--device-auth") process.exit(2);
      console.error("  \\x1B[4m${device}\\x1B[0m ");
      process.stdout.write("  ABC");
      setTimeout(()=>{console.log("D-EFGH");console.log("private output");},10);
    `,
    );
    const challenge = vi.fn();
    await loginAgent("codex", command, active, challenge);
    expect(challenge.mock.calls).toEqual([[{ url: device, code: "ABCD-EFGH" }]]);
    expect(readdirSync(command.env.CODEX_HOME)).toEqual([]);
  });

  it.each(["claude", "codex", "antigravity"] as const)("cancels a pending %s sign-in and cleans up", async (agent) => {
    const command = fixture(agent === "claude" ? "auth" : "login", "setInterval(()=>{},1000);");
    const controller = new AbortController();
    const login = loginAgent(agent, command, controller.signal, vi.fn());
    controller.abort();
    await expect(login).rejects.toMatchObject({ name: "AbortError" });
    await expect(agentAccount(agent, command, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(readdirSync(command.cwd)).toHaveLength(1);
  });

  it.each([
    ["external URL", "https://example.com\\nABCD-EFGH"],
    ["unknown code", `${device}\\nwrong-code`],
    ["overlong output", "x".repeat(33000)],
  ])("withholds unexpected Codex output (%s)", async (_, output) => {
    const command = fixture("login", `console.log("${output}"); console.error("private details");`);
    const challenge = vi.fn();
    await expect(loginAgent("codex", command, active, challenge)).rejects.toThrow("could not complete");
    expect(challenge).not.toHaveBeenCalled();
  });
});
