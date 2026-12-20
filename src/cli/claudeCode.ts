import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { type FileHandle, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import { providerKey } from "../config/credentials.ts";
import { findSpaceId, loadGlobalConfig, providerVendor, resolveProviders } from "../config/loadConfig.ts";
import { readLibraries } from "../server/libraries.ts";
import type { ClaudeCodeHost } from "../server/routes/shared.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { CLAUDE_GATEWAY_PORT, checkClaudeKey, claudeGateway } from "../server/workArea/claudeGateway.ts";
import { runClaudeTurn } from "../server/workArea/claudeTurn.ts";
import type { EditorSandbox } from "../server/workArea/editorSandbox.ts";
import { PRIVATE_MCP_PORT } from "../server/workArea/privateMcp.ts";
import { rootIdentity } from "../server/workArea/sandboxBackend.ts";
import { assertAgentRuntime } from "../server/workArea/sandboxStore.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { checkClaudeProfile, openClaudeProfile } from "./claudeProfile.ts";
import { CLAUDE_TUNNEL_PORT, openClaudeTunnel } from "./claudeTunnel.ts";

function command(name: string) {
  try {
    return realpathSync(execFileSync("/usr/bin/which", [name], { encoding: "utf8" }).trim());
  } catch {
    throw new Error(`Claude Code needs ${name} on PATH.`);
  }
}

function runtime(prefix: string, subscription: boolean) {
  check(
    process.platform === "linux" && process.arch === "x64",
    "denied",
    "The isolated Claude Code launcher needs Linux x86-64.",
  );
  const executable = command("bwrap");
  const cli = command("claude");
  const modules = realpathSync(resolve(prefix, "node_modules"));
  const entry = "@agentclientprotocol/claude-agent-acp/dist/index.js";
  check(
    realpathSync(join(modules, entry)) === join(modules, entry),
    "denied",
    "Use a dedicated Claude adapter install.",
  );
  const mounts = [
    ["/lib/x86_64-linux-gnu", "/lib/x86_64-linux-gnu"],
    ["/lib64", "/lib64"],
    [process.execPath, "/bin/node"],
    [cli, "/bin/claude"],
    [modules, "/node_modules"],
    [join(import.meta.dirname, "claudeBridge.mjs"), "/bridge.mjs"],
  ].map(([src, dest]) => [realpathSync(src), dest]);
  const auth = subscription
    ? {
        HTTPS_PROXY: `http://127.0.0.1:${CLAUDE_TUNNEL_PORT}`,
        NO_PROXY: "127.0.0.1,localhost,::1",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      }
    : {
        ANTHROPIC_API_KEY: "pragma-local",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${CLAUDE_GATEWAY_PORT}`,
      };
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
      PATH: "/bin",
      HOME: "/home/agent",
      CLAUDE_CODE_EXECUTABLE: "/bin/claude",
      ...auth,
      PRAGMA_MCP_PORT: String(PRIVATE_MCP_PORT),
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      ENABLE_TOOL_SEARCH: "false",
      CLAUDE_AGENT_ACP_PROTOCOL: "v1",
    }).flatMap(([k, v]) => ["--setenv", k, v]),
  ];
  const sources = [executable, ...mounts.map(([src]) => src)];
  const config = "/home/agent/.claude";
  const login = ["--dir", config, "--bind-fd", "3", `${config}/.credentials.json`];
  function verify(root: string) {
    const roots = [root, ...readLibraries(root).map((item) => item.path)];
    assertAgentRuntime(sources, roots);
    return roots;
  }
  return {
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
             if (process.argv.slice(1).some(require("node:fs").existsSync)) process.exit(1);
             require("node:child_process").execFileSync("/bin/claude", ["--version"]);`,
            root,
            "/bin/sh",
          ],
          { env: {}, stdio: "ignore", timeout: 6000 },
        );
      } catch {
        throw new Error("Cannot start isolated Claude Code. Check the native CLI, Bubblewrap and user namespaces.");
      }
    },
    async verifyProfile(profile: string, root: string, signal: AbortSignal) {
      const handle = await openClaudeProfile(profile, [...verify(root), ...sources]);
      try {
        await checkClaudeProfile(executable, [...args, ...login], handle.fd, signal);
        return handle;
      } catch (error) {
        await handle.close();
        throw error;
      }
    },
    launch(
      home: string,
      sockets: string,
      profile: FileHandle | undefined,
      prompting: (active: boolean) => void,
    ): AcpLaunch {
      return {
        bindFd: profile?.fd,
        executable,
        env: {},
        cwd: sockets,
        sessionCwd: "/work",
        mcpSocket: join(sockets, "mcp.sock"),
        prompting,
        args: [
          ...args,
          ...(profile ? [...login, "--bind", home, `${config}/projects`] : ["--bind", home, "/home/agent"]),
          "--ro-bind",
          sockets,
          "/run/pragma",
          "/bin/node",
          "--import",
          "/bridge.mjs",
          `/node_modules/${entry}`,
        ],
      };
    },
  };
}

function openGateway(socket: string, signal: AbortSignal, secret: string, send: typeof fetch) {
  let prompting = false;
  const server = createServer(claudeGateway(() => (prompting ? secret : undefined), signal, send));
  server.listen(socket);
  return {
    ready: once(server, "listening"),
    prompting(enabled: boolean) {
      prompting = enabled;
    },
    close() {
      prompting = false;
      server.close();
      server.closeAllConnections();
    },
  };
}

export async function createClaudeCodeHost(
  spaceRoot: string,
  adapterPrefix: string,
  auth: string | { profile: string },
  send: typeof fetch = fetch,
): Promise<ClaudeCodeHost> {
  const subscription = typeof auth !== "string";
  const tools = runtime(adapterPrefix, subscription);
  const original = rootIdentity(spaceRoot);
  const spaceId = findSpaceId(loadGlobalConfig(), spaceRoot);
  check(spaceId, "denied", "Claude Code needs a registered space.");
  const provider = () => {
    const config = loadGlobalConfig();
    if (findSpaceId(config, spaceRoot) !== spaceId) return;
    return resolveProviders(config).find((p) => p.id === auth && providerVendor(p) === "anthropic");
  };
  const key = async () => {
    const selected = provider();
    check(selected, "denied", "Select a direct Anthropic provider for Claude Code.");
    const result = await providerKey(selected);
    check(result.found, "denied", "Set an API key on the selected Anthropic provider.");
    return result.key;
  };
  tools.preflight(spaceRoot);
  if (subscription) {
    const login = await tools.verifyProfile(auth.profile, spaceRoot, AbortSignal.timeout(10_000));
    await login.close();
  } else {
    await checkClaudeKey(await key(), AbortSignal.timeout(15_000), send);
  }

  function available(root: string, host: EditorSandbox) {
    try {
      return (
        root === spaceRoot &&
        host.spaceId === spaceId &&
        rootIdentity(root) === original &&
        (subscription ? findSpaceId(loadGlobalConfig(), root) === spaceId : !!provider())
      );
    } catch {
      return false;
    }
  }
  return {
    ...(subscription && { subscription: true }),
    available,
    async run(root, host, input, signal) {
      check(available(root, host), "denied", "Claude Code is unavailable in this space.");
      const done = new AbortController();
      const active = AbortSignal.any([signal, done.signal]);
      let gateway: ReturnType<typeof openGateway> | undefined;
      let tunnel: Awaited<ReturnType<typeof openClaudeTunnel>> | undefined;
      let profile: FileHandle | undefined;
      let sockets: string | undefined;
      try {
        return await runClaudeTurn(
          root,
          host,
          async () => {
            active.throwIfAborted();
            const home = await host.agentHome(input.chat);
            sockets = await mkdtemp("/tmp/pragma-claude-");
            const socket = join(sockets, "messages.sock");
            if (subscription) {
              profile = await tools.verifyProfile(auth.profile, root, active);
              tunnel = await openClaudeTunnel(socket, active);
            } else {
              gateway = openGateway(socket, active, await key(), send);
              await gateway.ready;
            }
            active.throwIfAborted();
            tools.verify(root);
            return tools.launch(home, sockets, profile, (enabled) => gateway?.prompting(enabled));
          },
          input,
          active,
          subscription ? "claude-subscription" : "claude-code",
        );
      } finally {
        done.abort();
        gateway?.close();
        await Promise.all([tunnel?.close(), profile?.close()]);
        if (sockets) await rm(sockets, { recursive: true, force: true });
      }
    },
  };
}
