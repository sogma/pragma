import { isChatAgent, type ThreadSummary } from "./api.ts";

export type SetupAgent = "claude" | "codex";
type Agent = NonNullable<ThreadSummary["agent"]>;
export type FlowAgent = Exclude<Agent, "claude-code">;

// The leading slash keeps these out of the provider/model namespace.
// Everything after the prefix belongs to the agent, including slashes.
const PREFIX = "/acp/";
export const AGENT_FLOW_UNSUPPORTED_SETTINGS =
  "Claude Code and Codex in Generate Text don't support context or effort. Remove them or choose another model.";
export const AGENT_FLOW_NODE_ONLY = "Claude Code and Codex are available only in Generate Text. Choose another model.";

export function agentModelRef(agent: Agent, model: string): string {
  return `${PREFIX}${agent}/${model}`;
}

export function isAgentModelRef(ref?: string): boolean {
  return typeof ref === "string" && ref.startsWith(PREFIX);
}

export function agentModelOf(ref?: string): { agent: Agent; agentModel: string } | undefined {
  if (!ref || !isAgentModelRef(ref)) return;
  const slash = ref.indexOf("/", PREFIX.length);
  if (slash === -1) return;
  const agent = ref.slice(PREFIX.length, slash);
  const agentModel = ref.slice(slash + 1);
  if (!isChatAgent(agent) || !isAgentModelId(agentModel)) return;
  return { agent, agentModel };
}

const FLOW_AGENTS = {
  "claude-subscription": { grant: "useClaudeCode", name: "Claude Code" },
  codex: { grant: "useCodex", name: "Codex" },
} as const;

export function flowAgentOf(ref?: string) {
  const choice = agentModelOf(ref);
  if (!choice || choice.agent === "claude-code") return;
  return { agent: choice.agent, model: choice.agentModel, ...FLOW_AGENTS[choice.agent] };
}

export interface AgentModelCatalog {
  models: { id: string; name: string }[];
}

export interface AgentModelList extends AgentModelCatalog {
  // Absent follows the full catalog. An empty selection offers no models.
  enabled?: string[];
  // Startup flags chose this agent, which then runs on its own model and
  // offers no others. A missing list means one that hasn't loaded.
  fixed?: true;
}

export function hasAgentModel(list: AgentModelList | undefined, id: string): boolean {
  return !!list?.models.some((model) => model.id === id) && (!list.enabled || list.enabled.includes(id));
}

export function isAgentModelId(id: unknown): id is string {
  return (
    typeof id === "string" &&
    id.length > 0 &&
    id.length <= 256 &&
    id.trim() === id &&
    id.isWellFormed() &&
    !/\p{Cc}/u.test(id)
  );
}

export interface AgentStatus {
  state: "available" | "connected" | "missing" | "managed" | "busy" | "expired";
  // Startup flags can select API billing for Claude Code or leave either agent disabled.
  connection?: "api" | "subscription";
  detail?: string;
  executable?: string;
  approval?: string;
  modelList?: AgentModelList;
}

export interface AgentSettings {
  space: string;
  sandbox: boolean;
  agents: Record<SetupAgent, AgentStatus>;
}

export type AgentAction = { space: string } & (
  | { action: "connect"; agent: SetupAgent; approval: string }
  | { action: "disconnect"; agent: SetupAgent }
  | { action: "discover-models"; agent: SetupAgent }
  | { action: "select-models"; agent: SetupAgent; enabled: string[] }
  | { action: "poll" | "cancel"; id: string }
);

export interface AgentSetupResult {
  phase: "installing" | "signing-in" | "checking" | "done" | "failed";
  modelList?: AgentModelList;
  id?: string;
  challenge?: { url: string; code?: string };
  message?: string;
}
