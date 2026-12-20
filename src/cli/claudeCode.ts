import { once } from "node:events";
import { type FileHandle, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { providerKey } from "../config/credentials.ts";
import { findSpaceId, loadGlobalConfig, providerVendor, resolveProviders } from "../config/loadConfig.ts";
import type { ClaudeCodeHost } from "../server/routes/shared.ts";
import type { AcpLaunch } from "../server/workArea/acpAdapter.ts";
import { runAcpTurn } from "../server/workArea/acpTurn.ts";
import { CLAUDE_GATEWAY_PORT, checkClaudeKey, claudeGateway } from "../server/workArea/claudeGateway.ts";
import type { EditorSandbox } from "../server/workArea/editorSandbox.ts";
import { rootIdentity } from "../server/workArea/sandboxBackend.ts";
import { check } from "../server/workArea/spaceSnapshot.ts";
import { acpRuntime } from "./acpRuntime.ts";
import { checkClaudeProfile, openClaudeProfile } from "./claudeProfile.ts";
import { CLAUDE_TUNNEL_PORT, openClaudeTunnel } from "./claudeTunnel.ts";

function runtime(prefix: string, subscription: boolean) {
  const port = subscription ? CLAUDE_TUNNEL_PORT : CLAUDE_GATEWAY_PORT;
  const url = `http://127.0.0.1:${port}`;
  const auth: Record<string, string> = subscription
    ? {
        HTTPS_PROXY: url,
        NO_PROXY: "127.0.0.1,localhost,::1",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      }
    : { ANTHROPIC_API_KEY: "pragma-local", ANTHROPIC_BASE_URL: url };
  const tools = acpRuntime(
    prefix,
    "claude",
    {
      CLAUDE_CODE_EXECUTABLE: "/bin/claude",
      ...auth,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
      ENABLE_TOOL_SEARCH: "false",
      CLAUDE_AGENT_ACP_PROTOCOL: "v1",
    },
    port,
  );
  const config = "/home/agent/.claude";
  const login = ["--dir", config, "--bind-fd", "3", `${config}/.credentials.json`];
  return {
    verify: tools.verify,
    preflight: tools.preflight,
    async verifyProfile(profile: string, root: string, signal: AbortSignal) {
      const handle = await openClaudeProfile(profile, [...tools.verify(root), ...tools.sources]);
      try {
        await checkClaudeProfile(tools.executable, [...tools.args, ...login], handle.fd, signal);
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
      const mounts = profile ? [...login, "--bind", home, `${config}/projects`] : undefined;
      return { ...tools.launch(home, sockets, mounts), bindFd: profile?.fd, prompting };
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
        return await runAcpTurn(
          root,
          host,
          async () => {
            active.throwIfAborted();
            const home = await host.agentHome(input.chat, "claude");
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
