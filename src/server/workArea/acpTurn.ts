import { createHash } from "node:crypto";
import { type ChatRequestBody, isThreadId } from "../../protocol/api.ts";
import { threadStore } from "../threadStore.ts";
import { newTurnId, registeredSpaceId, requireThreadView, runChatTurn, UnfinishedReplyError } from "../threads.ts";
import { type AcpAgent, type AcpLaunch, createAcpAdapter } from "./acpAdapter.ts";
import { createAgentHost } from "./agentHost.ts";
import type { AgentSnapshot } from "./agentImages.ts";
import { type ChatActivity, startChatActivity } from "./chatProgress.ts";
import { documentWriter } from "./directWrites.ts";
import { readEditorContext, type SandboxEditor } from "./editorContext.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import { withSandboxRecords } from "./sandboxStore.ts";
import { openScreen, type ScreenPictures } from "./screen.ts";
import { check } from "./spaceSnapshot.ts";
import { boundThread, openThreadSandbox } from "./threadSandbox.ts";

export type AcpTurnInput = Pick<
  ChatRequestBody,
  "thread" | "turn" | "page" | "scope" | "message" | "mode" | "agentModel"
> & {
  editor?: SandboxEditor;
  /** Where the pictures on screen are kept once drawn. */
  pictures?: ScreenPictures;
  images?: AgentSnapshot[];
  stop?: () => void;
};

// Scope the private binding to one thread so the log doesn't contain
// an account identifier shared across threads.
function accountBinding(agent: AcpAgent, id: string, spaceId: string, sandboxId: string, thread: string) {
  check(
    agent !== "claude-code" && typeof id === "string" && /^[0-9a-f]{64}$/.test(id),
    "denied",
    "Cannot identify the agent account.",
  );
  const key = createHash("sha256")
    .update(JSON.stringify([id, spaceId, sandboxId, thread]))
    .digest("hex");
  return `${agent}-account:${key}`;
}

/** The host owns the launch and binds a session before sending the first
 * prompt. Losing the connection must never start another conversation
 * implicitly or send a second copy of the user's message. */
export async function runAcpTurn(
  root: string,
  host: EditorSandbox,
  launch: AcpLaunch | (() => Promise<AcpLaunch>),
  { thread, turn = newTurnId(), page, scope, message, mode, agentModel, images, editor, pictures, stop }: AcpTurnInput,
  signal: AbortSignal,
  agent: AcpAgent,
) {
  check(isThreadId(thread) && registeredSpaceId(root) === host.spaceId, "invalid", "No such thread or space.");
  signal.throwIfAborted();
  const { spaceId, sandboxId } = host;
  const session = async (binding: string) => {
    const events = await boundThread(host, thread);
    requireThreadView(events, sandboxId, binding);
    const saved = events.filter((event) => event.type === "agentSession");
    check(
      saved.length === 1 || (!saved.length && !events.some((event) => event.type === "answered")),
      "conflict",
      "The thread has no unique agent session.",
    );
    return saved[0]?.sessionId;
  };
  return host.withAgentTurn(thread, async () => {
    signal.throwIfAborted();
    // Resolve the Codex identity before recording the message. Other
    // launchers can wait until the thread has accepted the turn.
    const prepared = agent === "codex" && typeof launch === "function" ? await launch() : launch;
    const account = typeof prepared === "function" ? undefined : prepared.account;
    const binding = account ? accountBinding(agent, account.id, spaceId, sandboxId, thread) : agent;
    signal.throwIfAborted();
    let activity: ChatActivity | undefined;
    try {
      return await runChatTurn(
        root,
        { thread, turn, scope, message, mode, agentModel },
        async (log) => {
          activity = startChatActivity(root, host, { thread, turn }, signal, agent, stop);
          try {
            const active = await openThreadSandbox(root, host, thread);
            signal.throwIfAborted();
            const ready = typeof prepared === "function" ? await prepared() : prepared;
            signal.throwIfAborted();
            check(ready.account === account, "denied", "Unexpected agent account.");
            const screen = editor && openScreen(root, host, editor, pictures);
            const editorContext =
              screen &&
              (async () => {
                const result = await readEditorContext(active.backend, active.thread, active.grants, screen);
                return result.context;
              });
            const adapter = createAcpAdapter(
              agent,
              { ...ready, scope: log.scope, activity, editorContext },
              async (sessionId) => {
                await withSandboxRecords(spaceId, async () => {
                  check(!(await session(binding)), "conflict", "This thread already has a session.");
                  await threadStore().append(spaceId, thread, [{ type: "agentSession", at: Date.now(), sessionId }]);
                });
              },
            );
            const runner = createAgentHost(active.backend, active.thread, adapter, await session(binding));
            let reply = "";
            const outcome = await runner.prompt({
              turnId: turn,
              prompt: message,
              images: images?.map(({ image }) => image),
              signal,
              screen,
              grants() {
                const current = active.grants();
                return current && mode === "viewing" ? { read: current.read } : current;
              },
              ...(mode === "editing" && {
                write: documentWriter({
                  root,
                  panes: host.panes,
                  backend: active.backend,
                  thread: active.thread,
                  turn,
                  signal,
                  page,
                }),
              }),
              progress(text) {
                if (text) activity?.replying();
                reply += text;
              },
            });
            check(outcome.status !== "cancelled", "closed", "The agent turn was cancelled.");
            if (outcome.status === "completed") return { reply, ...screen?.looks.sent() };
            throw new UnfinishedReplyError(outcome.reason ?? "The agent could not finish the turn.", reply.trim());
          } catch (error) {
            check(!signal.aborted, "closed", "The agent turn was cancelled.");
            throw error;
          } finally {
            activity.settle();
          }
        },
        { title: async () => undefined, sandboxId, agent: binding, uploads: images },
      );
    } finally {
      activity?.finish();
    }
  });
}
