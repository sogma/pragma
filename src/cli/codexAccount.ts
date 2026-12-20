import { join } from "node:path";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { acpRuntime } from "./acpRuntime.ts";
import { ACP_TUNNEL_PORT } from "./acpTunnel.ts";
import { codexIdentity } from "./codexIdentity.ts";
import { checkCodexLogin, withCodexProfile } from "./codexProfile.ts";

type Launch = (sessions: string, sockets: string) => AcpLaunch;

export function codexAccountRuntime(prefix: string) {
  const home = "/home/agent";
  // Session options arrive after the app server starts. Its first request
  // must already use the restricted tool and telemetry configuration.
  const tools = acpRuntime(
    prefix,
    "codex",
    {
      CODEX_PATH: "/bin/codex",
      CODEX_HOME: home,
      INITIAL_AGENT_MODE: "read-only",
      NO_BROWSER: "1",
      HTTPS_PROXY: `http://127.0.0.1:${ACP_TUNNEL_PORT}`,
      NO_PROXY: "127.0.0.1,localhost,::1",
    },
    ACP_TUNNEL_PORT,
    [
      [join(import.meta.dirname, "codex/config.toml"), `${home}/config.toml`],
      [join(import.meta.dirname, "codex/requirements.toml"), "/etc/codex/requirements.toml"],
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
    preflight: tools.preflight,
    withLogin<T>(root: string, profile: string, signal: AbortSignal, run: (launch: Launch) => Promise<T>) {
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
        });
      });
    },
  };
}
