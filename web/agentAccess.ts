import { fetchAgentSettings } from "./core/apiClient.ts";
import type { ChatAgent } from "./core/chatAgents.ts";
import type { DialogService } from "./services/dialog.ts";
import type { SaveQueueState } from "./services/saveQueue.ts";
import type { SpaceChanges } from "./services/spaceChanges.ts";

export function createAgentAccess(
  changes: Pick<SpaceChanges, "agentSpace" | "pendingAgents" | "chatAgents" | "refreshAgents">,
  dialog: DialogService,
  flushPendingSave: () => Promise<SaveQueueState | undefined>,
) {
  const waiting = new Map<ChatAgent, Promise<boolean>>();
  let queue = Promise.resolve();

  async function approve(agent: ChatAgent) {
    if (agent === "claude-code") return true;
    // An explicit Flow model can run before the editor's first poll.
    if (!changes.chatAgents.get().includes(agent)) await changes.refreshAgents();
    if (!changes.pendingAgents.get().includes(agent)) return true;
    const name = agent === "claude-subscription" ? "claude" : agent;
    const settings = await fetchAgentSettings();
    const status = settings.agents[name];
    if (!status.configured || settings.space !== changes.agentSpace.get())
      throw new Error("The provider or space changed. Check AI Models and try again.");
    if (status.state !== "connected") {
      if (!status.approval) throw new Error(status.detail || "Check this provider in AI Models and try again.");
      const { connectAgent } = await import("./view/agentsPanel.ts");
      if (!(await connectAgent({ dialog: () => dialog, flushPendingSave }, settings, name, status.approval, true)))
        return false;
    }
    await changes.refreshAgents();
    if (
      settings.space !== changes.agentSpace.get() ||
      changes.pendingAgents.get().includes(agent) ||
      !changes.chatAgents.get().includes(agent)
    )
      throw new Error("Couldn’t confirm access in this space. Try again.");
    return true;
  }

  // Parallel Flow nodes can ask together. Share the answer for one agent
  // and finish its sign-in before presenting a different approval.
  return (agent: ChatAgent): Promise<boolean> => {
    const pending = waiting.get(agent);
    if (pending) return pending;
    const result = queue.then(() => approve(agent)).finally(() => waiting.delete(agent));
    waiting.set(agent, result);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
