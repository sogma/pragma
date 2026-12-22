import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  type AuthStatusResponse,
  ClientApp,
  type ClientContext,
  type NewSessionRequest,
  type NewSessionResponse,
  ndJsonStream,
  PROTOCOL_VERSION,
  type PromptRequest,
  RequestError,
} from "@agentclientprotocol/sdk";
import type { AgentModelCatalog } from "../../protocol/agentSetup.ts";
import type { ChatRequestBody } from "../../protocol/api.ts";
import { pragmaVersion } from "../version.ts";
import { modelCatalog, selectModel } from "./acpModels.ts";
import type { AgentAdapter, AgentOutcome, AgentRequest } from "./agentHost.ts";
import type { ChatActivity } from "./chatProgress.ts";
import { createCodexPermissions } from "./codexPermissions.ts";
import { openPrivateMcp } from "./privateMcp.ts";

export type AcpAgent = NonNullable<ChatRequestBody["agent"]>;

/** Only the host supplies the launcher. A separate working directory and
 * ACP permissions do not confine a native process to editor tools. */
export interface AcpLaunch {
  executable: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  sessionCwd: string;
  model?: string;
  onModels?(catalog: AgentModelCatalog): void;
  scope?: string;
  timeoutMs?: number;
  mcpSocket?: string;
  bindFd?: number;
  account?: {
    id: string;
    matches(signal: AbortSignal): Promise<boolean>;
  };
  activity?: Pick<ChatActivity, "working" | "stopping" | "tool">;
  editorContext?(): Promise<string | undefined>;
  prompting?(active: boolean): void;
}

// Codex can report a cached login method when an account read fails.
// Standard ACP reports an unknown state then, but its account labels
// are display text and cannot establish the login method.
async function hasCodexAccount(agent: ClientContext) {
  const login = await agent.request<{ type?: unknown }>("authentication/status", {});
  if (login?.type !== "chat-gpt") return false;
  const status = await agent.request("auth/status", {});
  const active = status.accounts?.filter((account) => account.active === true);
  return status.state === "authenticated" && active?.length === 1 && active[0]._meta === undefined;
}

function hasSubscription(status: AuthStatusResponse) {
  const active = status.accounts?.filter((account) => account.active === true);
  if (status.state !== "authenticated" || active?.length !== 1) return false;
  const source = active[0]._meta?.claudeCode;
  return (
    source !== null &&
    typeof source === "object" &&
    "kind" in source &&
    source.kind === "account" &&
    "plan" in source &&
    typeof source.plan === "string" &&
    source.plan.trim().length > 0
  );
}

function claudeOptions(names: string[]) {
  return {
    claudeCode: {
      options: {
        tools: [],
        allowedTools: names.map((name) => `mcp__pragma__${name}`),
        settingSources: [],
        strictMcpConfig: true,
        promptSuggestions: false,
      },
    },
  };
}

function validateLaunch(launch: AcpLaunch) {
  if (![launch.executable, launch.cwd, launch.sessionCwd].every(isAbsolute))
    throw new Error("ACP requires absolute launcher and working paths.");
}

function connect(launch: AcpLaunch, app: ClientApp, revoke?: () => void) {
  const child = spawn(launch.executable, launch.args, {
    cwd: launch.cwd,
    env: launch.env,
    shell: false,
    stdio: ["pipe", "pipe", "ignore", ...(launch.bindFd === undefined ? [] : [launch.bindFd])],
    windowsHide: true,
  });
  if (!child.stdin || !child.stdout) {
    child.once("error", () => revoke?.());
    child.kill("SIGKILL");
    throw new Error("The agent connection failed.");
  }
  const input = Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>;
  const connection = app.connect(ndJsonStream(Writable.toWeb(child.stdin), input));
  const stop = () => {
    revoke?.();
    connection.close();
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  };
  const exited = new Promise<void>((resolve) => {
    child.once("close", () => resolve());
  });
  child.once("error", stop);
  child.once("exit", stop);
  child.stdin.on("error", stop);
  if (revoke) connection.signal.addEventListener("abort", revoke, { once: true });
  return { agent: connection.agent, stop, exited };
}

function initialize(agent: ClientContext) {
  return agent.request("initialize", {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: {},
    clientInfo: { name: "pragma", version: pragmaVersion },
  });
}

async function freshModels(agent: ClientContext, kind: AcpAgent, cwd: string) {
  const opened = await agent.request<Pick<NewSessionResponse, "modes" | "configOptions">>("session/options", {
    cwd,
    ...(kind !== "codex" && { _meta: claudeOptions([]) }),
  });
  if (kind === "codex" && opened.modes?.currentModeId !== "read-only")
    throw new Error("Codex must run in read-only mode.");
  return modelCatalog(opened.configOptions);
}

export async function discoverAcpModels(
  kind: AcpAgent,
  launch: AcpLaunch,
  signal: AbortSignal,
): Promise<AgentModelCatalog> {
  validateLaunch(launch);
  const account = launch.account;
  if (kind === "claude-code" || !account) throw new Error("A connected subscription is required.");
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(launch.timeoutMs ?? 30_000)]);
  deadline.throwIfAborted();
  const app = new ClientApp().onRequest("session/request_permission", () => ({ outcome: { outcome: "cancelled" } }));
  const { agent, stop, exited } = connect(launch, app);
  deadline.addEventListener("abort", stop, { once: true });
  const failed = new Error("Could not verify the agent's models.");
  const verify = async () => {
    const active =
      kind === "codex" ? await hasCodexAccount(agent) : hasSubscription(await agent.request("auth/status", {}));
    if (!active || !(await account.matches(deadline))) throw failed;
    deadline.throwIfAborted();
  };
  try {
    const init = await initialize(agent);
    if (init.protocolVersion !== PROTOCOL_VERSION || !init.agentCapabilities?.auth?.status) throw failed;
    const session = init.agentCapabilities.sessionCapabilities;
    if (!session || !("options" in session) || !session.options) throw failed;
    await verify();
    const catalog = await freshModels(agent, kind, launch.sessionCwd);
    await verify();
    return catalog;
  } catch {
    deadline.throwIfAborted();
    throw failed;
  } finally {
    deadline.removeEventListener("abort", stop);
    stop();
    await exited;
  }
}

// Reconnect with a fresh process and credential. Loading a session can
// replay messages, so only the active prompt can emit text or run a tool.
export function createAcpAdapter(
  kind: AcpAgent,
  launch: AcpLaunch,
  remember?: (id: string) => Promise<void>,
): AgentAdapter {
  validateLaunch(launch);
  return { run: (turn) => run(kind, launch, turn, remember) };
}

async function run(
  kind: AcpAgent,
  launch: AcpLaunch,
  turn: AgentRequest,
  remember?: (id: string) => Promise<void>,
): Promise<AgentOutcome> {
  let sessionId = turn.sessionId;
  let prompting = false;
  let loading = false;
  const failed = (reason: string): AgentOutcome => ({ status: "failed", sessionId, reason });
  const timeout = AbortSignal.timeout(launch.timeoutMs ?? 120_000);
  const signal = AbortSignal.any([turn.signal, timeout]);
  if (turn.signal.aborted) return { status: "cancelled", sessionId };
  const tools = await openPrivateMcp(
    {
      signal,
      scope: launch.scope,
      prompting: () => prompting,
      async invoke(command) {
        const result = await turn.invoke(command);
        if (prompting && !signal.aborted) launch.activity?.tool(result);
        return result;
      },
    },
    turn.writable,
    launch.mcpSocket,
  );
  try {
    signal.throwIfAborted();
    const permissions = kind === "codex" ? createCodexPermissions(tools.inputs) : undefined;
    const live = (id: string) => prompting && id === sessionId && !signal.aborted;
    const app = new ClientApp()
      .onRequest("session/request_permission", ({ params }) => {
        if (permissions && live(params.sessionId)) return permissions.request(params);
        return { outcome: { outcome: "cancelled" } };
      })
      .onNotification("session/update", ({ params }) => {
        if (!live(params.sessionId)) return;
        const { update } = params;
        permissions?.observe(update);
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text")
          turn.progress(update.content.text);
      });
    const { agent, stop, exited } = connect(launch, app, () => {
      launch.prompting?.(false);
      turn.revoke();
    });
    let grace: NodeJS.Timeout | undefined;
    const cancel = () => {
      launch.activity?.stopping();
      launch.prompting?.(false);
      turn.revoke();
      if (!prompting || !sessionId) return stop();
      void agent.notify("session/cancel", { sessionId }).catch(stop);
      grace = setTimeout(stop, 500);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      const init = await initialize(agent);
      if (init.protocolVersion !== PROTOCOL_VERSION || !init.agentCapabilities?.mcpCapabilities?.http)
        return failed("The agent requires ACP v1 and HTTP MCP support.");
      if (kind === "claude-subscription" && !init.agentCapabilities.auth?.status)
        return failed("The agent cannot confirm a Claude subscription.");
      if (kind === "codex" && !init.agentCapabilities.sessionCapabilities?.title)
        return failed("The agent cannot disable automatic titles.");
      const setup: NewSessionRequest = {
        cwd: launch.sessionCwd,
        mcpServers: [tools.server],
        ...(kind !== "codex" && { _meta: claudeOptions(Object.keys(tools.inputs)) }),
      };
      if (sessionId !== undefined && !init.agentCapabilities.loadSession)
        return failed("The agent cannot reload this session.");
      const account = kind === "codex" ? launch.account : undefined;
      const unverified = "Codex did not confirm an active ChatGPT login.";
      async function confirmed() {
        if (!account) return true;
        return (
          !!init.agentCapabilities?.auth?.status && (await hasCodexAccount(agent)) && (await account.matches(signal))
        );
      }
      if (!(await confirmed())) return failed(unverified);
      signal.throwIfAborted();
      // A loaded session reports its previous model. Codex has no Default
      // alias, so resolve the account's fresh choice before loading it.
      let model = launch.model;
      let catalog: AgentModelCatalog | undefined;
      if (model === "default" && sessionId === undefined) model = undefined;
      if (model === "default" && kind === "codex") {
        catalog = await freshModels(agent, kind, launch.sessionCwd).catch(() => undefined);
        signal.throwIfAborted();
        if (!catalog?.defaultId) return failed("Could not check the Codex default. Refresh models in Settings.");
        model = catalog.defaultId;
      }
      loading = sessionId !== undefined;
      const opened =
        sessionId === undefined
          ? await agent.request("session/new", setup)
          : await agent.request("session/load", { ...setup, sessionId });
      loading = false;
      signal.throwIfAborted();
      if (kind === "codex" && opened.modes?.currentModeId !== "read-only")
        return failed("Codex must run in read-only mode.");
      if (!(await confirmed())) return failed(unverified);
      if (kind === "claude-subscription") {
        if (!hasSubscription(await agent.request("auth/status", {})))
          return failed("The agent did not confirm an active Claude subscription.");
        if (launch.account && !(await launch.account.matches(signal)))
          return failed("The Claude account changed. Reconnect in Settings.");
      }
      const id = sessionId ?? ("sessionId" in opened ? opened.sessionId : undefined);
      if (typeof id !== "string" || !id) return failed("The agent returned no session.");
      if (sessionId === undefined && launch.onModels && opened.configOptions?.some((option) => option.id === "model"))
        catalog = modelCatalog(opened.configOptions);
      if (catalog) launch.onModels?.(catalog);
      if (model !== undefined) {
        const selected = await selectModel(agent, id, opened.configOptions, model).catch(() => false);
        signal.throwIfAborted();
        if (!selected) return failed("The agent could not confirm the selected model. Refresh models in Settings.");
      }
      // Only transcripts persist in an account session. Restore the title
      // after reload too, or Codex makes a second model request to infer it.
      if (kind === "codex" && (sessionId === undefined || account))
        await agent.request("session/set_title", { sessionId: id, title: "Pragma" });
      if (sessionId === undefined) {
        signal.throwIfAborted();
        await remember?.(id);
        sessionId = id;
      }
      signal.throwIfAborted();
      // Agent slash commands can require a single text block. Appending
      // editor data can turn a local command into a model request.
      const command = /^\s*\/[\w:-]+(?:\s|$)/.test(turn.prompt);
      const context = command ? undefined : await launch.editorContext?.();
      signal.throwIfAborted();
      const prompt: PromptRequest["prompt"] = [{ type: "text", text: turn.prompt }];
      if (context) prompt.push({ type: "text", text: `\n\n${context}` });
      prompting = true;
      launch.prompting?.(true);
      launch.activity?.working();
      const result = await agent.request("session/prompt", { sessionId: id, prompt });
      signal.throwIfAborted();
      if (result.stopReason === "cancelled") {
        launch.activity?.stopping();
        return { status: "cancelled", sessionId };
      }
      if (result.stopReason !== "end_turn") return failed("The agent stopped before completing the turn.");
      return { status: "completed", sessionId };
    } finally {
      prompting = false;
      clearTimeout(grace);
      signal.removeEventListener("abort", cancel);
      stop();
      await exited;
    }
  } catch (error) {
    if (turn.signal.aborted) return { status: "cancelled", sessionId };
    if (timeout.aborted) return failed("The agent timed out. Review any pending edits.");
    if (error instanceof RequestError && error.code === -32000) return failed("The agent requires authentication.");
    if (loading) return failed("Could not reload the agent session.");
    return failed("The agent connection failed. Review any pending edits.");
  } finally {
    turn.revoke();
    await tools.close();
  }
}
