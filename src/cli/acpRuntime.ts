import { execFileSync } from "node:child_process";
import { accessSync, constants, lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { readLibraries } from "../server/libraries.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { PRIVATE_MCP_PORT } from "../server/workArea/privateMcp.ts";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";

export function acpCommand(name: "claude" | "codex" | "bwrap" | "npm" | "node") {
  if (name === "node" && !process.versions.electron) return process.execPath;
  for (const dir of process.env.PATH?.split(":") ?? []) {
    if (!isAbsolute(dir)) continue;
    try {
      const file = realpathSync.native(join(dir, name));
      accessSync(file, constants.X_OK);
      if (lstatSync(file).isFile()) return file;
    } catch {
      // Missing or inaccessible entries do not shadow a later executable.
    }
  }
}

// Bubblewrap opens the mounted files itself, outside Electron's archive
// filesystem. Codex also mounts its config in the temporary login home.
function unpacked(path: string) {
  if (!process.versions.electron || !path.startsWith(`${import.meta.dirname}/`)) return path;
  return path.replace("/app.asar/src/cli/", "/app.asar.unpacked/src/cli/");
}

export function acpRuntime(
  prefix: string,
  cli: "claude" | "codex",
  env: Record<string, string>,
  modelPort: number,
  readOnly: [string, string][] = [],
) {
  const agent = cli === "claude" ? "Claude Code" : "Codex";
  check(
    process.platform === "linux" && process.arch === "x64",
    "denied",
    `The isolated ${agent} launcher needs Linux x86-64.`,
  );
  function command(name: "bwrap" | "claude" | "codex" | "node") {
    const file = acpCommand(name);
    if (!file) throw new Error(`${agent} needs ${name} on PATH.`);
    return file;
  }
  const executable = command("bwrap");
  const native = `/bin/${cli}`;
  const binary = command(cli);
  // Some Codex models reach MCP exclusively through Code Mode. Mount
  // only the matching sibling executable, never the whole install.
  const helper = join(dirname(binary), "codex-code-mode-host");
  const modules = realpathSync(resolve(prefix, "node_modules"));
  const adapter = cli === "claude" ? "claude-agent-acp" : "codex-acp";
  const entry = `@agentclientprotocol/${adapter}/dist/index.js`;
  check(
    realpathSync(join(modules, entry)) === join(modules, entry),
    "denied",
    `Use a dedicated ${agent} adapter install.`,
  );
  const mounts = [
    ["/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu"],
    ["/lib64", "/lib64"],
    [command("node"), "/bin/node"],
    [binary, native],
    ...(cli === "codex" && lstatSync(helper, { throwIfNoEntry: false })?.isFile()
      ? [[helper, "/bin/codex-code-mode-host"]]
      : []),
    [modules, "/node_modules"],
    [join(import.meta.dirname, "acpBridge.mjs"), "/bridge.mjs"],
    ...readOnly,
  ].map(([src, dest]) => [realpathSync(unpacked(src)), dest]);
  const args = [
    "--unshare-all",
    "--unshare-user",
    "--disable-userns",
    "--die-with-parent",
    "--new-session",
    "--clearenv",
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--tmpfs",
    "/tmp",
    "--dir",
    "/work",
    "--chdir",
    "/work",
    ...mounts.flatMap(([src, dest]) => ["--ro-bind", src, dest]),
    ...Object.entries({
      ...env,
      PATH: "/bin",
      HOME: "/home/agent",
      PRAGMA_MODEL_PORT: String(modelPort),
      PRIVATE_MCP_PORT: String(PRIVATE_MCP_PORT),
    }).flatMap(([k, v]) => ["--setenv", k, v]),
  ];
  const sources = [executable, ...mounts.map(([src]) => src)];
  function verify(root: string) {
    const roots = [root, ...readLibraries(root).map((item) => item.path)];
    assertAgentRuntime(sources, roots);
    return roots;
  }
  return {
    executable,
    binary,
    args,
    sources,
    verify,
    preflight(root: string) {
      verify(root);
      try {
        execFileSync(
          executable,
          [
            ...args,
            "/bin/node",
            "-e",
            `if (Object.keys(require("node:os").networkInterfaces()).join() !== "lo") process.exit(1);
             if (process.argv.slice(2).some(require("node:fs").existsSync)) process.exit(1);
             require("node:child_process").execFileSync(process.argv[1], ["--version"]);`,
            native,
            root,
            "/bin/sh",
          ],
          { env: {}, stdio: "ignore", timeout: 6000 },
        );
      } catch {
        throw new Error(`Cannot start isolated ${agent}. Check the native CLI, Bubblewrap and user namespaces.`);
      }
    },
    launch(
      home: string,
      sockets: string,
      homeMounts = ["--bind", home, "/home/agent"],
      script = `/node_modules/${entry}`,
    ): AcpLaunch {
      return {
        executable,
        env: {},
        cwd: sockets,
        sessionCwd: "/work",
        mcpSocket: join(sockets, "mcp.sock"),
        args: [
          ...args,
          ...homeMounts.map(unpacked),
          "--ro-bind",
          sockets,
          "/run/pragma",
          "/bin/node",
          "--import",
          "/bridge.mjs",
          script,
        ],
      };
    },
  };
}
