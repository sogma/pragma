import { spawn } from "node:child_process";
import { join } from "node:path";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { acpRuntime } from "./acpRuntime.ts";
import { withAcpSetup } from "./acpSetup.ts";
import { ACP_TUNNEL_PORT } from "./acpTunnel.ts";
import { codexIdentity } from "./codexIdentity.ts";
import { checkCodexLogin, enrollCodexProfile, personalCodexProfiles, withCodexProfile } from "./codexProfile.ts";

export type CodexLaunch = (sessions: string, sockets: string) => AcpLaunch;

export async function runDeviceLogin(launch: AcpLaunch, signal: AbortSignal, terminal: number) {
  signal.throwIfAborted();
  check(launch.bindFd !== undefined, "denied", "No private Codex login directory.");
  const child = spawn(launch.executable, launch.args, {
    cwd: launch.cwd,
    env: {},
    // Codex writes the code to stdout and other sign-in messages to
    // stderr. Both must reach the same private terminal.
    stdio: ["ignore", terminal, terminal, launch.bindFd],
    signal,
    timeout: 15 * 60_000,
    killSignal: "SIGKILL",
  });
  let failed = false;
  child.once("error", () => {
    failed = true;
  });
  const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
  signal.throwIfAborted();
  check(!failed && code === 0, "denied", "Codex device sign-in did not finish.");
}

export function codexAccountRuntime(prefix: string, certificates: string) {
  const home = "/home/agent";
  const ca = "/roots.pem";
  const config = join(import.meta.dirname, "codex/config.toml");
  // Session options arrive after the app server starts. Its first request
  // must already use the restricted tool and telemetry configuration.
  const tools = acpRuntime(
    prefix,
    "codex",
    {
      CODEX_PATH: "/bin/codex",
      CODEX_HOME: home,
      CODEX_CA_CERTIFICATE: ca,
      SSL_CERT_FILE: ca,
      INITIAL_AGENT_MODE: "read-only",
      NO_BROWSER: "1",
      HTTPS_PROXY: `http://127.0.0.1:${ACP_TUNNEL_PORT}`,
      NO_PROXY: "127.0.0.1,localhost,::1",
    },
    ACP_TUNNEL_PORT,
    [
      [certificates, ca],
      [config, `${home}/config.toml`],
      [join(import.meta.dirname, "codex/requirements.toml"), "/etc/codex/requirements.toml"],
      [join(import.meta.dirname, "codex/device.mjs"), "/device.mjs"],
    ],
  );
  // Refresh replaces the target beside the old file. Only that directory
  // is shared across turns. The thread keeps its own transcripts and the
  // rest of the CLI home disappears with the process.
  const login = (mount: "--ro-bind-fd" | "--bind-fd") => [
    mount,
    "3",
    "/login",
    "--symlink",
    "/login/auth.json",
    `${home}/auth.json`,
  ];
  return {
    sources: tools.sources,
    preflight: tools.preflight,
    enroll(
      root: string,
      profile: string,
      sockets: string,
      signal: AbortSignal,
      run: (launch: AcpLaunch) => Promise<void>,
    ) {
      const roots = [...tools.verify(root), ...tools.sources];
      return enrollCodexProfile(profile, roots, signal, async (fd) => {
        const setup = "/setup";
        const mounts = [
          "--bind-fd",
          "3",
          setup,
          "--ro-bind",
          config,
          `${setup}/config.toml`,
          "--setenv",
          "CODEX_HOME",
          setup,
        ];
        await run({ ...tools.launch(setup, sockets, mounts, "/device.mjs"), bindFd: fd });
      });
    },
    withLogin<T>(
      root: string,
      profile: string,
      signal: AbortSignal,
      run: (launch: CodexLaunch, id: string) => Promise<T>,
    ) {
      const roots = [...tools.verify(root), ...tools.sources];
      return withCodexProfile(profile, roots, signal, async (fd) => {
        const args = [...tools.args, ...login("--ro-bind-fd")];
        await checkCodexLogin(tools.executable, args, fd, signal);
        const identify = (active: AbortSignal) => codexIdentity(tools.executable, args, fd, active);
        const id = await identify(signal);
        return run((sessions, sockets) => {
          signal.throwIfAborted();
          tools.verify(root);
          return {
            ...tools.launch(sessions, sockets, [...login("--bind-fd"), "--bind", sessions, `${home}/sessions`]),
            bindFd: fd,
            codexAccount: { id, matches: async (active) => (await identify(active)) === id },
          };
        }, id);
      });
    },
  };
}

export function withCodexSetup<T>(
  prefix: string,
  profile: string,
  run: (runtime: ReturnType<typeof codexAccountRuntime>, root: string, sockets: string) => Promise<T>,
  certificates?: readonly string[],
) {
  return withAcpSetup(profile, personalCodexProfiles(), (ca) => codexAccountRuntime(prefix, ca), run, certificates);
}
