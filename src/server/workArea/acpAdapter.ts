import { spawn } from "node:child_process";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import {
  type AuthStatusResponse,
  ClientApp,
  type ClientContext,
  type InitializeResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  ndJsonStream,
  PROTOCOL_VERSION,
  type PromptRequest,
  RequestError,
} from "@agentclientprotocol/sdk";
import type { AgentModelCatalog, FlowAgent } from "../../protocol/agentSetup.ts";
import { type ChatRequestBody, isClaudeAgent } from "../../protocol/api.ts";
import { isAgentCommand } from "../../protocol/chatFiles.ts";
import { isInlineImage } from "../../protocol/types.ts";
import { pragmaVersion } from "../version.ts";
import { modelCatalog, selectModel } from "./acpModels.ts";
import type { AgentAdapter, AgentImage, AgentOutcome, AgentRequest } from "./agentHost.ts";
import type { ChatActivity } from "./chatProgress.ts";
import { createCodexPermissions } from "./codexPermissions.ts";
import { openPrivateMcp } from "./privateMcp.ts";
import { WorkAreaError } from "./spaceFS.ts";

export type AcpAgent = NonNullable<ChatRequestBody["agent"]>;

// A model can think for minutes without sending anything.
const SILENCE_MS = 5 * 60_000;

/** Aborts once the agent has been silent for `ms`. A turn's whole length has
 * no limit, since a long job that keeps working is not a stuck one. */
function silenceLimit(ms: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms).unref();
  return {
    signal: controller.signal,
    heard() {
      if (!controller.signal.aborted) timer.refresh();
    },
    end: () => clearTimeout(timer),
  };
}

/** Only the host supplies the launcher. A separate working directory and
 * ACP permissions do not confine a native process to editor tools. */
export interface AcpLaunch {
  executable: string;
  args: readonly string[];
  env: Record<string, string>;
  cwd: string;
  sessionCwd: string;
  model?: string;
  onModels?(catalog: AgentModelCatalog): void | Promise<void>;
  scope?: string;
  /** How long the agent may stay silent. A model check is limited to this
   * long in total. */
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

function supportsAntigravity(init: InitializeResponse) {
  return (
    init.agentInfo?.name === "Antigravity ACP Server" &&
    init.authMethods?.some(({ id }) => id === "oauth-personal") &&
    init.agentCapabilities?.loadSession &&
    init.agentCapabilities.mcpCapabilities?.http
  );
}

function antigravityDefaultMode({ modes, configOptions }: Pick<NewSessionResponse, "modes" | "configOptions">) {
  const mode = configOptions?.find((option) => option.id === "mode");
  return mode?.currentValue === "default" && (!modes || modes.currentModeId === "default");
}

function claudeOptions(names: string[], completion = false, withImages = false, verbatim = false) {
  return {
    claudeCode: {
      options: {
        tools: [],
        allowedTools: names.map((name) => `mcp__pragma__${name}`),
        settingSources: [],
        strictMcpConfig: true,
        promptSuggestions: false,
        // Claude can expand @paths even with no tools. A verbatim prompt stops
        // that but runs no slash command, so a command is sent without it and
        // relies on CLAUDE_CODE_DISABLE_FILE_MENTIONS in the launch environment.
        ...(verbatim && { verbatimPrompts: true }),
        // Deliver settings at initialization so older CLIs that ignore verbatim
        // prompts fail startup.
        ...((completion || withImages) && {
          settings: { disableAllHooks: true, autoMemoryEnabled: false },
          settingsDelivery: "initialize",
        }),
        ...(completion && {
          allowDangerouslySkipPermissions: false,
          persistSession: false,
          maxTurns: 1,
        }),
      },
    },
  };
}

function validateLaunch(launch: AcpLaunch) {
  if (![launch.executable, launch.cwd, launch.sessionCwd].every(isAbsolute))
    throw new Error("ACP requires absolute launcher and working paths.");
}

function connect(launch: AcpLaunch, app: ClientApp, revoke?: () => void, heard?: () => void) {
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
  if (heard) child.stdout.on("data", heard);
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
    if (init.protocolVersion !== PROTOCOL_VERSION) throw failed;
    if (kind === "antigravity") {
      // Antigravity reports the catalog only on a session. Check its
      // isolated CLI login on both sides and never send a discovery prompt.
      if (!supportsAntigravity(init) || !(await account.matches(deadline))) throw failed;
      const opened = await agent.request("session/new", { cwd: launch.sessionCwd, mcpServers: [] });
      if (!antigravityDefaultMode(opened) || !(await account.matches(deadline))) throw failed;
      deadline.throwIfAborted();
      return modelCatalog(opened.configOptions);
    }
    if (!init.agentCapabilities?.auth?.status) throw failed;
    const session = init.agentCapabilities.sessionCapabilities;
    if (!session || !("options" in session) || !session.options) throw failed;
    await verify();
    const opened = await agent.request<Pick<NewSessionResponse, "modes" | "configOptions">>("session/options", {
      cwd: launch.sessionCwd,
      ...(kind !== "codex" && { _meta: claudeOptions([]) }),
    });
    if (kind === "codex" && opened.modes?.currentModeId !== "read-only") throw failed;
    const catalog = modelCatalog(opened.configOptions);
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

export async function completeAgentText(
  kind: FlowAgent,
  launch: AcpLaunch,
  prompt: string,
  signal: AbortSignal,
  images?: readonly AgentImage[],
): Promise<string> {
  signal.throwIfAborted();
  validateLaunch(launch);
  if (!launch.account) throw new Error("A connected subscription is required.");
  if (kind === "codex") launch = { ...launch, env: { ...launch.env, PRAGMA_CODEX_GENERATION: "1" } };
  if (kind === "antigravity") {
    const index = launch.args.indexOf("--agent");
    if (index < 0 || !/^pragma-generate-[a-z0-9-]+$/.test(launch.args[index + 1] ?? ""))
      throw new Error("Antigravity text generation requires an isolated agent.");
    // Keep file mentions out of the CLI's input even when a Flow interpolates
    // a path. Escaping the whole string preserves literal backslashes.
    if (prompt.includes("@"))
      prompt = `Follow the request in this JSON string. Decode it once.\n\n${JSON.stringify(prompt).replaceAll("@", "\\u0040")}`;
  }
  const chunks: string[] = [];
  const result = await run(kind, launch, {
    // A Flow value beginning with a slash must never run an agent command.
    prompt: /^\s*\//.test(prompt) ? `Generate text for this request.\n\n${prompt}` : prompt,
    images,
    signal,
    progress: (text) => chunks.push(text),
  });
  signal.throwIfAborted();
  if (result.status !== "completed") throw new Error(result.reason ?? "The agent cancelled text generation.");
  const text = chunks.join("");
  if (!text.trim()) throw new Error("The agent returned no text.");
  return text;
}

async function run(
  kind: AcpAgent,
  launch: AcpLaunch,
  turn: AgentRequest | Pick<AgentRequest, "prompt" | "images" | "signal" | "progress">,
  remember?: (id: string) => Promise<void>,
): Promise<AgentOutcome> {
  const editor = "invoke" in turn ? turn : undefined;
  const codexText = !editor && kind === "codex";
  const name = isClaudeAgent(kind) ? "Claude Code" : kind === "codex" ? "Codex" : "Antigravity";
  const startup = `Could not start text generation. Update ${name} and reconnect in Settings.`;
  let sessionId = editor?.sessionId;
  let prompting = false;
  let loading = false;
  const failed = (reason: string): AgentOutcome => ({ status: "failed", sessionId, reason });
  const silence = silenceLimit(launch.timeoutMs ?? SILENCE_MS);
  const forbidden = editor ? undefined : new AbortController();
  const signal = AbortSignal.any([turn.signal, silence.signal, ...(forbidden ? [forbidden.signal] : [])]);
  if (turn.signal.aborted) return { status: "cancelled", sessionId };
  const command = isAgentCommand(turn.prompt);
  const images = turn.images ?? [];
  if (command && images.length) return failed("Remove images before sending a slash command.");
  if (images.some(({ data, mediaType }) => !data || !isInlineImage(mediaType, data)))
    return failed("An image attachment is missing or unsupported.");
  if (kind === "antigravity" && (!launch.account || !launch.model))
    return failed("Choose a connected Antigravity model.");
  const tools =
    editor &&
    (await openPrivateMcp(
      {
        signal,
        scope: launch.scope,
        shown: editor.shown,
        looks: editor.looks,
        direct: editor.direct,
        prompting: () => prompting,
        async invoke(command) {
          silence.heard();
          const result = await editor.invoke(command);
          silence.heard();
          if (prompting && !signal.aborted) launch.activity?.tool(result);
          return result;
        },
      },
      editor.writable,
      launch.mcpSocket,
    ));
  try {
    signal.throwIfAborted();
    const permissions = kind === "codex" && tools ? createCodexPermissions(tools.inputs) : undefined;
    const live = (id: string) => prompting && id === sessionId && !signal.aborted;
    const app = new ClientApp()
      .onRequest("session/request_permission", ({ params }) => {
        forbidden?.abort();
        if (permissions && live(params.sessionId)) return permissions.request(params);
        return { outcome: { outcome: "cancelled" } };
      })
      .onNotification("session/update", ({ params }) => {
        const { update } = params;
        if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update") forbidden?.abort();
        if (!live(params.sessionId)) return;
        permissions?.observe(update);
        if (update.sessionUpdate === "agent_message_chunk" && update.content.type === "text")
          turn.progress(update.content.text);
      });
    const revoke = () => {
      launch.prompting?.(false);
      editor?.revoke();
    };
    const { agent, stop, exited } = connect(launch, app, revoke, silence.heard);
    let grace: NodeJS.Timeout | undefined;
    const cancel = () => {
      launch.activity?.stopping();
      launch.prompting?.(false);
      editor?.revoke();
      if (!prompting || !sessionId) return stop();
      void agent.notify("session/cancel", { sessionId }).catch(stop);
      grace = setTimeout(stop, 500);
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      const init = await initialize(agent);
      if (init.protocolVersion !== PROTOCOL_VERSION || (tools && !init.agentCapabilities?.mcpCapabilities?.http))
        return failed(tools ? "The agent requires ACP v1 and HTTP MCP support." : "The agent requires ACP v1.");
      if (images.length && init.agentCapabilities?.promptCapabilities?.image !== true)
        return failed("This agent does not support image attachments.");
      if (kind === "claude-subscription" && !init.agentCapabilities?.auth?.status)
        return failed("The agent cannot confirm a Claude subscription.");
      if (kind === "antigravity" && !supportsAntigravity(init))
        return failed("Update Antigravity CLI and reconnect in Settings.");
      const setTitle = kind === "codex" ? !!editor && (!sessionId || !!launch.account) : isClaudeAgent(kind) && !editor;
      if (setTitle && !init.agentCapabilities?.sessionCapabilities?.title)
        return failed("The agent cannot disable automatic titles.");
      const setup: NewSessionRequest = {
        cwd: launch.sessionCwd,
        mcpServers: tools ? [tools.server] : [],
        ...(isClaudeAgent(kind) && {
          _meta: claudeOptions(tools ? Object.keys(tools.inputs) : [], !tools, images.length > 0, !tools || !command),
        }),
        ...(kind === "antigravity" &&
          tools && {
            _meta: {
              antigravity: {
                eagerMcpServers: [tools.server.name],
                systemPrompt: {
                  append:
                    "Use only the pragma MCP tools to read or change the user's space. Your local working directory is separate from the space.",
                },
              },
            },
          }),
      };
      if (sessionId !== undefined && !init.agentCapabilities?.loadSession)
        return failed("The agent cannot reload this session.");
      const account = isClaudeAgent(kind) ? undefined : launch.account;
      const unverified =
        kind === "antigravity"
          ? "The Google account changed. Reconnect Antigravity in Settings."
          : "Codex did not confirm an active ChatGPT login.";
      async function confirmed() {
        if (!account) return true;
        if (kind === "antigravity") return account.matches(signal);
        return (
          !!init.agentCapabilities?.auth?.status && (await hasCodexAccount(agent)) && (await account.matches(signal))
        );
      }
      if (!(await confirmed())) return failed(unverified);
      signal.throwIfAborted();
      loading = sessionId !== undefined;
      const opened =
        sessionId === undefined
          ? await agent.request("session/new", setup)
          : await agent.request("session/load", { ...setup, sessionId });
      loading = false;
      signal.throwIfAborted();
      if (codexText && opened._meta?.pragmaIsolatedText !== true) return failed(startup);
      if (kind === "codex" && opened.modes?.currentModeId !== "read-only")
        return failed("Codex must run in read-only mode.");
      if (kind === "antigravity" && !antigravityDefaultMode(opened))
        return failed("Antigravity must run in default mode.");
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
        await launch.onModels(modelCatalog(opened.configOptions));
      if (launch.model !== undefined) {
        const selected = await selectModel(agent, id, opened.configOptions, launch.model).catch(() => false);
        signal.throwIfAborted();
        if (!selected) return failed("The agent could not confirm the selected model. Refresh models in Settings.");
      }
      // Even a disposable Claude session can spend a request on a title.
      // Codex also needs its title restored after an account session reload.
      if (setTitle) await agent.request("session/set_title", { sessionId: id, title: "Pragma" });
      if (sessionId === undefined) {
        signal.throwIfAborted();
        await remember?.(id);
        sessionId = id;
      }
      signal.throwIfAborted();
      const context = !editor || command ? undefined : await launch.editorContext?.();
      signal.throwIfAborted();
      const prompt: PromptRequest["prompt"] = [];
      for (const { label, mediaType, data } of images)
        prompt.push({ type: "text", text: label }, { type: "image", mimeType: mediaType, data });
      prompt.push({ type: "text", text: turn.prompt });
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
    if (forbidden?.signal.aborted) return failed(`${name} tried to use a tool during text generation.`);
    if (silence.signal.aborted)
      return failed(editor ? "The agent stopped responding. Review any pending edits." : `${name} stopped responding.`);
    if (error instanceof RequestError && error.code === -32000) return failed("The agent requires authentication.");
    if (error instanceof WorkAreaError && error.code === "denied") return failed(error.message);
    if (
      images.length &&
      error instanceof RequestError &&
      error.code === -32600 &&
      error.data === "The current model does not support image input"
    )
      return failed("Choose a model with image support or remove the images.");
    if (loading) return failed("Could not reload the agent session.");
    if (!editor && !sessionId) return failed(startup);
    return failed(editor ? "The agent connection failed. Review any pending edits." : `The ${name} connection failed.`);
  } finally {
    silence.end();
    editor?.revoke();
    await tools?.close();
  }
}
