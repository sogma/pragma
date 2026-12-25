import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentSetupResult, SetupAgent } from "../protocol/agentSetup.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { hasClaudeSubscription } from "./claudeProfile.ts";
import { readCodexIdentity } from "./codexIdentity.ts";

export interface AgentCommand {
  executable: string;
  cwd: string;
  env: Record<string, string>;
}

function accountCommand(command: AgentCommand, args: string[], signal: AbortSignal) {
  const options = {
    cwd: command.cwd,
    env: command.env,
    signal,
    windowsHide: true,
    maxBuffer: 32_768,
    timeout: 10_000,
    killSignal: "SIGKILL" as const,
  };
  return new Promise<{ success: boolean; stdout: string; stderr: string }>((resolve, reject) => {
    execFile(command.executable, args, options, (error, stdout, stderr) => {
      if (error && error.code !== 1) return reject(error);
      resolve({ success: !error, stdout, stderr });
    });
  });
}

// A failed probe must never start a login over the user's existing account.
// Only a definitive signed-out response permits an interactive sign-in.
export async function agentAccount(
  agent: SetupAgent,
  command: AgentCommand,
  signal: AbortSignal,
): Promise<string | undefined> {
  signal.throwIfAborted();
  try {
    const args = {
      claude: ["auth", "status", "--json"],
      codex: ["login", "status"],
      antigravity: ["login", "--status"],
    }[agent];
    const { success: loggedIn, stdout, stderr } = await accountCommand(command, args, signal);
    signal.throwIfAborted();
    if (agent === "antigravity") {
      const status = stripVTControlCharacters([stdout, stderr].join("\n")).trim();
      if (!loggedIn && status === "Error: not signed in; run 'agy login' to sign in") return;
      const user = /^Signed in as ([^\s@]+@[^\s@]+) \(Google OAuth\)\.$/.exec(status);
      if (loggedIn && user) return createHash("sha256").update(user[1]).digest("hex");
    } else if (agent === "codex") {
      const lines = stripVTControlCharacters(stderr).trim().split(/\r?\n/);
      const status = lines.pop();
      if (lines.every((line) => line.startsWith("WARNING: "))) {
        if (!loggedIn && status === "Not logged in") return;
        if (loggedIn && status === "Logged in using ChatGPT") return await readCodexIdentity(command, signal);
      }
    } else {
      const status = JSON.parse(stdout);
      if (
        !loggedIn &&
        status.loggedIn === false &&
        status.authMethod === "none" &&
        status.apiProvider === "firstParty" &&
        status.apiKeySource == null &&
        status.tokenSource == null
      )
        return;
      const user = status.accountId ?? status.email;
      const org = status.orgId;
      if (
        loggedIn &&
        hasClaudeSubscription(stdout) &&
        typeof user === "string" &&
        user.trim() &&
        typeof org === "string" &&
        org.trim()
      ) {
        return createHash("sha256")
          .update(JSON.stringify([user, org]))
          .digest("hex");
      }
    }
  } catch {
    // Keep login output, account names and provider errors out of the editor.
    signal.throwIfAborted();
  }
  throw new WorkAreaError(
    "denied",
    {
      claude: "Could not verify a Claude subscription.",
      codex: "Could not verify a ChatGPT account and workspace.",
      antigravity: "Could not verify a Google account.",
    }[agent],
  );
}

export async function verifyAntigravityAgent(command: AgentCommand, name: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const result = await accountCommand(command, ["agents"], signal).catch(() => undefined);
  signal.throwIfAborted();
  check(
    result?.success &&
      stripVTControlCharacters(result.stdout)
        .split(/\r?\n/)
        .filter((line) => line === name).length === 1,
    "denied",
    "Antigravity could not confirm the tool-free agent. Update the CLI and try again.",
  );
}

export async function signOutAntigravity(command: AgentCommand, signal: AbortSignal) {
  signal.throwIfAborted();
  const { env, cwd } = command;
  check(
    env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE === "1" && env.HOME === cwd && env.USERPROFILE === cwd,
    "denied",
    "Sign out only from the private Antigravity profile.",
  );
  const { success } = await accountCommand(command, ["logout"], signal);
  check(success && !(await agentAccount("antigravity", command, signal)), "denied", "Could not confirm sign-out.");
}

type Challenge = (value: NonNullable<AgentSetupResult["challenge"]>) => void;
const deviceUrl = "https://auth.openai.com/codex/device";
const failed = "The agent could not complete sign-in.";

function claudeUrl(text: string) {
  for (const part of text.split(/\s+/)) {
    if (!/^https:\/\/(?:claude\.com\/cai|claude\.ai)\/oauth\/authorize\?/.test(part)) continue;
    const link = URL.parse(part);
    if (!link || link.hash) continue;
    const redirects = link.searchParams.getAll("redirect_uri");
    if (
      redirects.length === 1 &&
      /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):[1-9]\d{0,4}\/callback$/.test(redirects[0]) &&
      URL.canParse(redirects[0])
    )
      return link.href;
  }
}

function codexChallenge(text: string) {
  const lines = text.split(/\r?\n/).map((line) => line.trim());
  const code = lines.find((line) => /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(line));
  if (code && lines.includes(deviceUrl)) return { url: deviceUrl, code };
}

function googleUrl(text: string) {
  for (const line of text.split(/\r?\n/).slice(0, -1)) {
    const url = URL.parse(line.trim());
    if (url?.origin !== "https://accounts.google.com" || url.pathname !== "/o/oauth2/auth") continue;
    if (url.username || url.password || url.hash || !url.searchParams.get("state")) continue;
    const redirects = url.searchParams.getAll("redirect_uri");
    if (
      redirects.length === 1 &&
      /^http:\/\/localhost:[1-9]\d{0,4}\/auth\/callback$/.test(redirects[0]) &&
      URL.canParse(redirects[0])
    )
      return url.href;
  }
}

async function runLogin(
  agent: SetupAgent,
  command: AgentCommand,
  signal: AbortSignal,
  challenge: Challenge,
  browser?: string,
) {
  signal.throwIfAborted();
  const browserFile = browser && join(browser, "open.link");
  const args = {
    claude: ["auth", "login", "--claudeai"],
    codex: ["login", "--device-auth"],
    antigravity: ["login"],
  }[agent];
  const child = spawn(command.executable, args, {
    cwd: command.cwd,
    env: browser ? { ...command.env, BROWSER: join(browser, "open") } : command.env,
    signal,
    killSignal: "SIGKILL",
    windowsHide: true,
    stdio: "pipe",
  });
  let invalid = false;
  const fail = () => {
    invalid = true;
    child.kill("SIGKILL");
  };
  child.once("error", fail);
  child.stdin?.on("error", fail);
  let shown = false;
  const output = ["", ""];
  const inspect = () => {
    if (invalid || shown || signal.aborted) return;
    try {
      if (browserFile) {
        const file = lstatSync(browserFile, { throwIfNoEntry: false });
        if (!file) return;
        if (!file.isFile() || file.size > 16_384) return fail();
        const url = claudeUrl(readFileSync(browserFile, "utf8"));
        if (!url) return fail();
        challenge({ url });
      } else if (agent === "codex") {
        const device = codexChallenge(stripVTControlCharacters(output.join("\n")));
        if (!device) return;
        challenge(device);
      } else if (agent === "antigravity") {
        const url = output.map((text) => googleUrl(stripVTControlCharacters(text))).find(Boolean);
        if (!url) return;
        challenge({ url });
      }
      shown = true;
    } catch {
      fail();
    }
  };
  // Desktop sign-in returns to the CLI's local listener. With no display
  // the CLI switches to a manual code prompt, which must not wait forever.
  if (agent === "antigravity") child.stdin?.end();
  for (const [i, stream] of [child.stdout, child.stderr].entries()) {
    stream
      ?.on("error", fail)
      .setEncoding("utf8")
      .on("data", (chunk: string) => {
        if (output[i].length + chunk.length > 32_768) return fail();
        output[i] += chunk;
        inspect();
      });
  }
  const timer = browserFile ? setInterval(inspect, 100) : undefined;
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  clearInterval(timer);
  inspect();
  signal.throwIfAborted();
  check(!invalid && (shown || (agent === "claude" && !browser)) && code === 0, "denied", failed);
}

export async function loginAgent(
  agent: SetupAgent,
  command: AgentCommand,
  signal: AbortSignal,
  challenge: Challenge,
): Promise<void> {
  const active = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  active.throwIfAborted();
  let browser: string | undefined;
  try {
    // Claude prints a manual-code URL. Only the URL sent to the browser
    // returns to its loopback listener. On Windows the CLI opens it itself.
    if (agent === "claude" && process.platform !== "win32") {
      browser = mkdtempSync(join(command.cwd, "browser-"));
      writeFileSync(
        join(browser, "open"),
        '#!/bin/sh\nprintf "%s\\n" "$@" > "$0.tmp" && /bin/mv "$0.tmp" "$0.link"\n',
        { mode: 0o700, flag: "wx" },
      );
    }
    await runLogin(agent, command, active, challenge, browser);
  } catch {
    active.throwIfAborted();
    throw new Error(failed);
  } finally {
    if (browser) rmSync(browser, { recursive: true, force: true });
  }
}
