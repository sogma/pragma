import { randomUUID } from "node:crypto";
import { type ChatRequestBody, isChatId } from "../../protocol/api.ts";
import { chatStore } from "../chatStore.ts";
import { registeredSpaceId, requireChatView, runChatTurn } from "../chats.ts";
import { type AcpLaunch, createClaudeAcpAdapter } from "./acpAdapter.ts";
import { createAgentHost } from "./agentHost.ts";
import { boundChat, openChatSandbox } from "./chatSandbox.ts";
import { type ClaudeActivity, startClaudeActivity } from "./claudeProgress.ts";
import type { EditorSandbox } from "./editorSandbox.ts";
import { withSandboxRecords } from "./sandboxStore.ts";
import { check } from "./spaceSnapshot.ts";

/** The host owns the launch and binds a session before sending the first
 * prompt. Losing the connection must never start another conversation
 * implicitly or send a second copy of the user's message. */
export async function runClaudeTurn(
  root: string,
  host: EditorSandbox,
  launch: AcpLaunch | (() => Promise<AcpLaunch>),
  { chat, scope, message, mode }: Pick<ChatRequestBody, "chat" | "scope" | "message" | "mode">,
  signal: AbortSignal,
  agent: NonNullable<ChatRequestBody["agent"]> = "claude-code",
) {
  check(isChatId(chat) && registeredSpaceId(root) === host.spaceId, "invalid", "No such thread or space.");
  signal.throwIfAborted();
  const { spaceId, sandboxId } = host;
  const session = async () => {
    const events = await boundChat(host, chat);
    requireChatView(events, sandboxId, agent);
    const saved = events.filter((event) => event.type === "agentSession");
    check(
      saved.length === 1 || (!saved.length && !events.some((event) => event.type === "answered")),
      "conflict",
      "The thread has no unique agent session.",
    );
    return saved[0]?.sessionId;
  };
  return host.withAgentTurn(chat, async () => {
    signal.throwIfAborted();
    let activity: ClaudeActivity | undefined;
    try {
      return await runChatTurn(
        root,
        { chat, scope, message },
        async (log) => {
          activity = startClaudeActivity(root, host, chat, signal);
          const active = await openChatSandbox(root, host, chat);
          const ready = typeof launch === "function" ? await launch() : launch;
          const subscription = agent === "claude-subscription" ? true : undefined;
          const adapter = createClaudeAcpAdapter(
            { ...ready, subscription, scope: log.scope, activity },
            async (sessionId) => {
              await withSandboxRecords(spaceId, async () => {
                check(!(await session()), "conflict", "This thread already has a session.");
                await chatStore().append(spaceId, chat, [{ type: "agentSession", at: Date.now(), sessionId }]);
              });
            },
          );
          const runner = createAgentHost(active.backend, active.thread, adapter, await session());
          let reply = "";
          const outcome = await runner.prompt({
            turnId: randomUUID(),
            prompt: message,
            signal,
            grants() {
              const current = active.grants();
              return current && mode === "viewing" ? { read: current.read } : current;
            },
            progress(text) {
              if (text) activity?.replying();
              reply += text;
            },
          });
          check(outcome.status !== "cancelled", "closed", "The agent turn was cancelled.");
          check(outcome.status === "completed", "conflict", outcome.reason ?? "The agent could not finish the turn.");
          return { reply };
        },
        { title: async () => undefined, sandboxId, agent },
      );
    } finally {
      activity?.finish();
    }
  });
}
