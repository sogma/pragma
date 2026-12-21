import type { ChatSummary } from "../../src/protocol/api.ts";

export type ChatAgent = NonNullable<ChatSummary["agent"]>;

export const CHAT_AGENTS = {
  "claude-code": { name: "Claude Code", billing: "API billing" },
  "claude-subscription": { name: "Claude Code", billing: "Claude account" },
  codex: { name: "Codex", billing: "ChatGPT account" },
} satisfies Record<ChatAgent, { name: string; billing: string }>;

export function agentName(agent: ChatSummary["agent"]): string {
  return agent ? CHAT_AGENTS[agent].name : "Copilot";
}
