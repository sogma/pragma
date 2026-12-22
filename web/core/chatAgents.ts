import type { AgentModelCatalog } from "../../src/protocol/agentSetup.ts";
import type { ProviderConnection, ThreadSummary } from "../../src/protocol/api.ts";

export type ChatAgent = NonNullable<ThreadSummary["agent"]>;

export const CHAT_AGENTS = {
  "claude-code": { name: "Claude Code", vendor: "anthropic", billing: "API billing", connection: "api" },
  "claude-subscription": {
    name: "Claude Code",
    vendor: "anthropic",
    billing: "Claude account",
    connection: "subscription",
  },
  codex: { name: "Codex", vendor: "chatgpt", billing: "ChatGPT account", connection: "subscription" },
} satisfies Record<ChatAgent, { name: string; vendor: string; billing: string; connection: ProviderConnection }>;

export function agentName(agent: ThreadSummary["agent"]): string {
  return agent ? CHAT_AGENTS[agent].name : "Assistant";
}

export function agentDefaultName(list?: AgentModelCatalog) {
  const id = list?.defaultId;
  return (
    list?.defaultName?.trim() ||
    list?.models.find((model) => model.id === id)?.name ||
    (id === "default" ? undefined : id)
  );
}
