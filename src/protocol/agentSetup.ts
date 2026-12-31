import { isChatAgent, type ThreadSummary } from "./api.ts";

export const SETUP_AGENTS = ["claude", "codex", "antigravity"] as const;
export type SetupAgent = (typeof SETUP_AGENTS)[number];
type Agent = NonNullable<ThreadSummary["agent"]>;

// The leading slash keeps these out of the provider/model namespace.
// Everything after the prefix belongs to the agent, including slashes.
const PREFIX = "/acp/";
export const AGENT_FLOW_UNSUPPORTED_SETTINGS =
  "Claude Code, Codex and Antigravity in Generate Text don't support context or effort. Remove them or choose another model.";
export const AGENT_FLOW_NODE_ONLY =
  "Claude Code, Codex and Antigravity are available only in Generate Text. Choose another model.";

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
  antigravity: { grant: "useAntigravity", name: "Antigravity" },
} as const;

export type FlowAgent = keyof typeof FLOW_AGENTS;

export function isFlowAgent(agent: Agent): agent is FlowAgent {
  return Object.hasOwn(FLOW_AGENTS, agent);
}

/** The name of the agent the grant `type` lets a Flow run, if it is one's. */
export function agentOfGrant(type: string): string | undefined {
  return Object.values(FLOW_AGENTS).find(({ grant }) => grant === type)?.name;
}

export function flowAgentOf(ref?: string) {
  const choice = agentModelOf(ref);
  if (!choice || !isFlowAgent(choice.agent)) return;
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
  /** Shared registration ID. Running it still requires approval in this space. */
  configured?: string;
  // Startup flags can select API billing for Claude Code or leave an agent disabled.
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
  | { action: "connect"; agent: SetupAgent; approval: string; firstUse?: true }
  | { action: "disconnect"; agent: SetupAgent }
  | { action: "remove"; agent: SetupAgent; provider: string }
  | { action: "sign-out"; agent: "antigravity"; provider: string }
  | { action: "discover-models"; agent: SetupAgent }
  | { action: "select-models"; agent: SetupAgent; provider: string; enabled: string[] }
  | { action: "poll" | "cancel"; id: string }
);

export interface AgentSetupResult {
  phase: "installing" | "signing-in" | "checking" | "done" | "failed";
  modelList?: AgentModelList;
  id?: string;
  challenge?: { url: string; code?: string };
  message?: string;
}
