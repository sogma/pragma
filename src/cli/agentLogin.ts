import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  copyFileSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { AgentSetupResult, SetupAgent } from "../protocol/agentSetup.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { acpRuntime } from "./acpRuntime.ts";
import { registeredAgentRoots, withAcpSetup } from "./acpSetup.ts";
import { ACP_TUNNEL_PORT, openAcpTunnel } from "./acpTunnel.ts";
import { openClaudeProfile, personalClaudeProfiles } from "./claudeProfile.ts";
import { withCodexSetup } from "./codexAccount.ts";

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

async function runLogin(
  command: Pick<AcpLaunch, "executable" | "args" | "cwd" | "env" | "bindFd">,
  signal: AbortSignal,
  challenge: Challenge,
  browserFile?: string,
) {
  signal.throwIfAborted();
  const child = spawn(command.executable, command.args, {
    cwd: command.cwd,
    env: command.env,
    signal,
    killSignal: "SIGKILL",
    stdio: ["pipe", "pipe", "pipe", command.bindFd ?? "ignore"],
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
      } else {
        const device = codexChallenge(stripVTControlCharacters(output.join("\n")));
        if (!device) return;
        challenge(device);
      }
      shown = true;
    } catch {
      fail();
    }
  };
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
  check(!invalid && shown && code === 0, "denied", failed);
}

async function claudeLogin(prefix: string, profile: string, signal: AbortSignal, challenge: Challenge) {
  await withAcpSetup(
    profile,
    personalClaudeProfiles(),
    () => acpRuntime(prefix, "claude", {}, ACP_TUNNEL_PORT),
    async (runtime, root) => {
      // Keep login files on the private profile's filesystem. The
      // temporary CLI home also receives settings and diagnostics.
      const parent = dirname(profile);
      check(lstatSync(parent).isDirectory(), "denied", failed);
      const home = mkdtempSync(join(parent, ".pragma-claude-"));
      let fd: number | undefined;
      try {
        fd = openSync(profile, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
        const pinned = `/proc/self/fd/${fd}`;
        const verify = (directory: number) => {
          const destination = fstatSync(directory);
          check(
            realpathSync.native(pinned) === profile &&
              destination.uid === process.getuid?.() &&
              !(destination.mode & 0o077) &&
              !readdirSync(pinned).length,
            "denied",
            failed,
          );
        };
        verify(fd);
        assertAgentRuntime([home], [...registeredAgentRoots(), ...personalClaudeProfiles(), ...runtime.sources]);
        const config = join(home, ".claude");
        mkdirSync(config, { mode: 0o700 });
        // The CLI's printed link can require a pasted code. Its browser
        // link returns to the CLI's own listener on this machine.
        const browser = join(root, "browser");
        writeFileSync(
          browser,
          '#!/bin/sh\nprintf "%s\\n" "$@" > "$HOME/link.tmp" && mv "$HOME/link.tmp" "$HOME/link"\n',
          { mode: 0o700, flag: "wx" },
        );
        await runLogin(
          {
            executable: runtime.binary,
            args: ["auth", "login", "--claudeai"],
            cwd: home,
            env: {
              PATH: "/usr/bin:/bin",
              HOME: home,
              CLAUDE_CONFIG_DIR: config,
              BROWSER: browser,
              DISABLE_AUTOUPDATER: "1",
              CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
            },
          },
          signal,
          challenge,
          join(home, "link"),
        );

        const roots = [...registeredAgentRoots(), ...runtime.sources];
        const handle = await openClaudeProfile(config, roots);
        try {
          signal.throwIfAborted();
          assertAgentRuntime([profile], [...roots, ...personalClaudeProfiles()]);
          verify(fd);
          copyFileSync(`/proc/self/fd/${handle.fd}`, join(pinned, ".credentials.json"), constants.COPYFILE_EXCL);
        } finally {
          await handle.close();
        }
      } finally {
        if (fd !== undefined) closeSync(fd);
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
}

export async function loginAgent(
  agent: SetupAgent,
  prefix: string,
  profile: string,
  signal: AbortSignal,
  challenge: Challenge,
) {
  const active = AbortSignal.any([signal, AbortSignal.timeout(15 * 60_000)]);
  active.throwIfAborted();
  try {
    if (agent === "claude") return await claudeLogin(prefix, profile, active, challenge);
    await withCodexSetup(prefix, profile, async (runtime, root, sockets) => {
      const tunnel = await openAcpTunnel("codex-login", join(sockets, "messages.sock"), active);
      try {
        await runtime.enroll(root, profile, sockets, active, (launch) => {
          check(launch.bindFd !== undefined, "denied", failed);
          return runLogin(launch, active, challenge);
        });
      } finally {
        await tunnel.close();
      }
    });
  } catch {
    active.throwIfAborted();
    throw new Error(failed);
  }
}
