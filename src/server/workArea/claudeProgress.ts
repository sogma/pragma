import { randomUUID } from "node:crypto";
import type { ChatTurnProgress } from "../../protocol/api.ts";
import type { CommandResult } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";

type View = Pick<EditorSandbox, "spaceId" | "sandboxId">;
const active = new Set<View & { root: string; progress: ChatTurnProgress }>();

export function claudeTurns(root: string, { spaceId, sandboxId }: View): ChatTurnProgress[] {
  const turns: ChatTurnProgress[] = [];
  for (const entry of active) {
    if (entry.root === root && entry.spaceId === spaceId && entry.sandboxId === sandboxId)
      turns.push({ ...entry.progress });
  }
  return turns;
}

export type ClaudeActivity = ReturnType<typeof startClaudeActivity>;

export function startClaudeActivity(root: string, { spaceId, sandboxId }: View, chat: string, signal: AbortSignal) {
  const progress: ChatTurnProgress = { chat, turn: randomUUID(), phase: "starting", listed: 0, read: 0, staged: 0 };
  const entry = { root, spaceId, sandboxId, progress };
  active.add(entry);
  const stopping = () => {
    progress.phase = "stopping";
  };
  if (signal.aborted) stopping();
  else signal.addEventListener("abort", stopping, { once: true });

  // Only actual host results count. The agent may replay tool notifications
  // on load, and a retried write can return the same operation receipt.
  const operations = new Set<string>();
  return {
    stopping,
    working() {
      if (progress.phase === "starting") progress.phase = "working";
    },
    replying() {
      if (progress.phase === "working") progress.phase = "replying";
    },
    tool(result: CommandResult) {
      if (progress.phase !== "working" && progress.phase !== "replying") return;
      if (result.kind === "list") progress.listed++;
      if (result.kind === "read") progress.read++;
      if (result.kind === "staged") {
        operations.add(result.receipt.operationId);
        progress.staged = operations.size;
      }
    },
    finish() {
      signal.removeEventListener("abort", stopping);
      active.delete(entry);
    },
  };
}
