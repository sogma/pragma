import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { AgentTurnBusyError, assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { WorkAreaError } from "../server/workArea/spaceFS.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";

const unsafe = "Use a dedicated private Codex login directory containing only auth.json and its locks.";
const invalid = "Codex could not confirm a ChatGPT login. Sign in with ChatGPT using the dedicated profile.";

export function personalCodexProfiles() {
  const personal = [join(homedir(), ".codex")];
  if (process.env.CODEX_HOME) personal.push(resolve(process.env.CODEX_HOME));
  return personal;
}

function checkLoginFile(file: string, uid: number) {
  const stat = lstatSync(file, { throwIfNoEntry: false });
  check(stat?.isFile() && stat.nlink === 1 && stat.uid === uid && (stat.mode & 0o7777) === 0o600, "denied", unsafe);
}

function privateFolder(fd: number, dir: string) {
  const pinned = `/proc/self/fd/${fd}`;
  const folder = fstatSync(fd);
  check(
    realpathSync.native(pinned) === dir && folder.uid === process.getuid?.() && (folder.mode & 0o7777) === 0o700,
    "denied",
    unsafe,
  );
  return folder;
}

function verify(fd: number, dir: string, empty: boolean) {
  const folder = privateFolder(fd, dir);
  const pinned = `/proc/self/fd/${fd}`;
  const names = readdirSync(pinned);
  if (empty) {
    check(names.length === 0, "denied", "Codex sign-in requires a new, empty private directory.");
    return;
  }
  check(names.includes("auth.json"), "denied", invalid);
  for (const name of names) {
    if (name === "auth.json") {
      checkLoginFile(join(pinned, name), folder.uid);
      continue;
    }
    check(["auth.lock", "auth.json.lock"].includes(name), "denied", unsafe);
    const file = lstatSync(join(pinned, name));
    const mode = file.mode & 0o7777;
    check(file.isFile() && file.nlink === 1 && file.uid === folder.uid && (mode & ~0o044) === 0o600, "denied", unsafe);
  }
}

// A Linux flock stays on the open directory description after the helper
// exits. It survives auth.json replacement and covers other Pragma configs
// without putting a lock file in the agent's login directory.
function pin(profile: string, roots: string[], empty = false) {
  let fd: number | undefined;
  try {
    const dir = resolve(profile);
    check(process.platform === "linux" && profile.trim() && dir !== homedir(), "denied", unsafe);
    assertAgentRuntime([dir], [...roots, ...personalCodexProfiles()]);
    fd = openSync(dir, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
    const result = spawnSync("/usr/bin/flock", ["--nonblock", "--conflict-exit-code", "73", "3"], {
      stdio: ["ignore", "ignore", "ignore", fd],
      env: {},
      timeout: 2000,
    });
    if (result.status === 73) throw new AgentTurnBusyError("Another turn is using this Codex login.");
    check(result.status === 0, "denied", "Cannot lock the dedicated Codex login. Check /usr/bin/flock.");
    verify(fd, dir, empty);
    return fd;
  } catch (error) {
    if (fd !== undefined) closeSync(fd);
    if (error instanceof WorkAreaError) throw error;
    throw new WorkAreaError("denied", unsafe);
  }
}

// Initial sign-in can revoke a previous login and remove its symlink.
// Give the CLI a fresh home and publish only the resulting file. A hard
// link fails if a different process populated the profile during sign-in.
export async function enrollCodexProfile(
  profile: string,
  roots: string[],
  signal: AbortSignal,
  run: (fd: number) => Promise<void>,
) {
  signal.throwIfAborted();
  const fd = pin(profile, roots, true);
  const pinned = `/proc/self/fd/${fd}`;
  try {
    const scratch = mkdtempSync(join(pinned, ".login-"));
    try {
      const home = openSync(scratch, constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_RDONLY);
      try {
        await run(home);
        signal.throwIfAborted();
        const folder = privateFolder(fd, resolve(profile));
        check(readdirSync(pinned).length === 1, "denied", unsafe);
        const source = `/proc/self/fd/${home}/auth.json`;
        checkLoginFile(source, folder.uid);
        linkSync(source, join(pinned, "auth.json"));
      } finally {
        closeSync(home);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
    verify(fd, resolve(profile), false);
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof WorkAreaError) throw error;
    throw new WorkAreaError("denied", "Could not create the dedicated Codex login.");
  } finally {
    closeSync(fd);
  }
}

export async function withCodexProfile<T>(
  profile: string,
  roots: string[],
  signal: AbortSignal,
  run: (fd: number) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const fd = pin(profile, roots);
  try {
    return await run(fd);
  } finally {
    closeSync(fd);
  }
}

export async function checkCodexLogin(executable: string, args: string[], fd: number, signal: AbortSignal) {
  signal.throwIfAborted();
  const expected = "Logged in using ChatGPT";
  try {
    const child = spawn(executable, [...args, "/bin/codex", "login", "status"], {
      env: {},
      stdio: ["ignore", "ignore", "pipe", fd],
      timeout: 8000,
      killSignal: "SIGKILL",
      signal,
    });
    let failed = false;
    let output = "";
    const fail = () => {
      failed = true;
      child.kill("SIGKILL");
    };
    child.once("error", fail);
    child.stderr
      ?.on("error", fail)
      .setEncoding("utf8")
      .on("data", (chunk: string) => {
        if (output.length + chunk.length > expected.length + 1) fail();
        else output += chunk;
      });
    const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
    signal.throwIfAborted();
    if (code === 0 && !failed && (output === expected || output === `${expected}\n`)) return;
  } catch {
    signal.throwIfAborted();
  }
  throw new WorkAreaError("denied", invalid);
}
