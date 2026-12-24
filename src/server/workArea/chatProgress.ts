import type { ChatStopRequestBody, ChatTurnProgress } from "../../protocol/api.ts";
import type { AcpAgent } from "./acpAdapter.ts";
import type { CommandResult } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";

type View = Pick<EditorSandbox, "spaceId" | "sandboxId">;
type Activity = {
  root: string;
  spaceId?: string;
  sandboxId?: string;
  progress: ChatTurnProgress;
  agent?: AcpAgent;
  stop?: () => void;
};
const active = new Set<Activity>();

function* activities(root: string, view: View | undefined) {
  for (const entry of active) {
    if (entry.root === root && entry.spaceId === view?.spaceId && entry.sandboxId === view?.sandboxId) yield entry;
  }
}

export function chatTurns(root: string, view: View | undefined, includeAcp: boolean): ChatTurnProgress[] {
  const turns: ChatTurnProgress[] = [];
  for (const { agent, progress } of activities(root, view)) {
    if (!agent || includeAcp) turns.push({ ...progress });
  }
  return turns;
}

/** Stops the turn if it can still be stopped here. An agent's turn also
 * needs its agent `available`. */
export function stopChatTurn(
  root: string,
  view: View | undefined,
  { thread, turn }: ChatStopRequestBody,
  available: (agent: AcpAgent) => boolean,
) {
  for (const { progress, agent, stop } of activities(root, view)) {
    if (progress.thread !== thread || progress.turn !== turn) continue;
    if (!stop || (agent && !available(agent))) return false;
    if (progress.phase !== "stopping") stop();
    return true;
  }
  return false;
}

export type ChatActivity = ReturnType<typeof startChatActivity>;

export function startChatActivity(
  root: string,
  view: View | undefined,
  { thread, turn }: Pick<ChatTurnProgress, "thread" | "turn">,
  signal: AbortSignal,
  agent?: AcpAgent,
  stop?: () => void,
) {
  const progress: ChatTurnProgress = {
    thread,
    turn,
    phase: agent ? "starting" : "working",
    listed: 0,
    read: 0,
    staged: 0,
    written: 0,
  };
  const entry: Activity = { root, spaceId: view?.spaceId, sandboxId: view?.sandboxId, progress, agent, stop };
  active.add(entry);
  const stopping = () => {
    progress.phase = "stopping";
  };
  if (signal.aborted) stopping();
  else signal.addEventListener("abort", stopping, { once: true });

  const counts = {
    listed() {
      progress.listed++;
    },
    read() {
      progress.read++;
    },
    staged(count: number) {
      progress.staged = count;
    },
  };
  // A sandbox retry can return the same receipt. Direct chat supplies
  // the size of its proposal set, which can also shrink on revalidation.
  const operations = new Set<string>();
  return {
    ...counts,
    stopping,
    working() {
      if (progress.phase === "starting") progress.phase = "working";
    },
    replying() {
      if (progress.phase === "working") progress.phase = "replying";
    },
    tool(result: CommandResult) {
      if (progress.phase !== "working" && progress.phase !== "replying") return;
      if (result.kind === "list") counts.listed();
      if (result.kind === "read") counts.read();
      if (result.kind === "staged") {
        operations.add(result.receipt.operationId);
        counts.staged(operations.size);
      }
      if (result.kind === "written") progress.written++;
    },
    // The log still owns the thread while it saves the result. A late
    // Stop cannot change that result or turn an answer into a failure.
    settle() {
      signal.removeEventListener("abort", stopping);
      if (progress.phase !== "stopping") entry.stop = undefined;
    },
    finish() {
      signal.removeEventListener("abort", stopping);
      active.delete(entry);
    },
  };
}
