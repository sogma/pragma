import { randomUUID } from "node:crypto";
import type { ChatStopRequestBody, ChatTurnProgress } from "../../protocol/api.ts";
import type { AcpAgent } from "./acpAdapter.ts";
import type { CommandResult } from "./agentHost.ts";
import type { EditorSandbox } from "./editorSandbox.ts";

type View = Pick<EditorSandbox, "spaceId" | "sandboxId">;
type Activity = View & {
  root: string;
  progress: ChatTurnProgress;
  agent: AcpAgent;
  stop?: () => void;
};
const active = new Set<Activity>();

function* activities(root: string, { spaceId, sandboxId }: View) {
  for (const entry of active) {
    if (entry.root === root && entry.spaceId === spaceId && entry.sandboxId === sandboxId) yield entry;
  }
}

export function acpTurns(root: string, view: View): ChatTurnProgress[] {
  return Array.from(activities(root, view), ({ progress }) => ({ ...progress }));
}

export function stopAcpActivity(
  root: string,
  view: View,
  { chat, turn }: ChatStopRequestBody,
  available: (agent: AcpAgent) => boolean,
) {
  for (const { progress, agent, stop } of activities(root, view)) {
    if (progress.chat !== chat || progress.turn !== turn) continue;
    if (!stop || !available(agent)) return false;
    if (progress.phase !== "stopping") stop();
    return true;
  }
  return false;
}

export type AcpActivity = ReturnType<typeof startAcpActivity>;

export function startAcpActivity(
  root: string,
  { spaceId, sandboxId }: View,
  chat: string,
  signal: AbortSignal,
  agent: AcpAgent,
  stop?: () => void,
) {
  const progress: ChatTurnProgress = { chat, turn: randomUUID(), phase: "starting", listed: 0, read: 0, staged: 0 };
  const entry: Activity = { root, spaceId, sandboxId, progress, agent, stop };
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
