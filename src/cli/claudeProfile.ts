import { spawn } from "node:child_process";
import { once } from "node:events";
import { constants, lstatSync, realpathSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";

const login = "Sign in with CLAUDE_CONFIG_DIR=<dedicated-directory> claude auth login --claudeai.";
const unsafe = "Use a separate, private Claude CLI profile outside Pragma and your personal Claude profile.";
const invalid = `Claude Code could not confirm a subscription. ${login}`;

export function personalClaudeProfiles() {
  const profiles = [join(homedir(), ".claude")];
  if (process.env.CLAUDE_CONFIG_DIR) profiles.push(resolve(process.env.CLAUDE_CONFIG_DIR));
  return profiles;
}

// Pin the one CLI-owned file for the check and the turn. Mounting the
// profile directory would also share settings, plugins and other sessions.
export async function openClaudeProfile(profile: string, roots: string[]) {
  const dir = resolve(profile);
  check(dir !== homedir(), "denied", unsafe);
  const folder = lstatSync(dir, { throwIfNoEntry: false });
  check(folder?.isDirectory() && folder.uid === process.getuid?.() && !(folder.mode & 0o077), "denied", unsafe);
  assertAgentRuntime([dir], [...roots, ...personalClaudeProfiles()]);
  const file = join(dir, ".credentials.json");
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = constants;
  const handle = await open(file, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(() => undefined);
  check(handle, "denied", login);
  try {
    const stat = await handle.stat();
    check(
      stat.isFile() &&
        stat.nlink === 1 &&
        stat.uid === process.getuid?.() &&
        !(stat.mode & 0o077) &&
        realpathSync.native(`/proc/self/fd/${handle.fd}`) === file,
      "denied",
      unsafe,
    );
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export function hasClaudeSubscription(result: string) {
  try {
    const status = JSON.parse(result);
    return (
      status?.loggedIn === true &&
      status.authMethod === "claude.ai" &&
      status.apiProvider === "firstParty" &&
      typeof status.subscriptionType === "string" &&
      !!status.subscriptionType.trim() &&
      status.apiKeySource == null &&
      status.tokenSource == null
    );
  } catch {
    return false;
  }
}

export async function checkClaudeProfile(executable: string, args: string[], fd: number, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    const child = spawn(executable, [...args, "/bin/claude", "auth", "status", "--json"], {
      env: {},
      stdio: ["ignore", "pipe", "ignore", fd],
      timeout: 8000,
      killSignal: "SIGKILL",
      signal,
    });
    let result = "";
    let oversized = false;
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      if (result.length + chunk.length > 16_384) {
        oversized = true;
        child.kill("SIGKILL");
      } else result += chunk;
    });
    const [code] = await once(child, "close");
    if (code === 0 && !oversized && hasClaudeSubscription(result)) return;
  } catch {
    // CLI errors and account metadata stay out of the editor and its logs.
    signal.throwIfAborted();
  }
  check(false, "denied", invalid);
}
