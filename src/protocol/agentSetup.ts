export type SetupAgent = "claude" | "codex";

// The leading slash keeps these out of the provider/model namespace.
// Everything after the prefix belongs to the agent, including slashes.
const CLAUDE_FLOW_PREFIX = "/acp/claude-subscription/";
export const CLAUDE_FLOW_TEXT_ONLY =
  "Claude Code in Generate Text accepts plain text only. Remove images, context and effort, or choose another model.";
export const CLAUDE_FLOW_NODE_ONLY = "Claude Code is available only in Generate Text.";

export function claudeFlowRef(model = "default"): string {
  return CLAUDE_FLOW_PREFIX + model;
}

export function claudeFlowModel(ref: string): string | undefined {
  return typeof ref === "string" && ref.startsWith(CLAUDE_FLOW_PREFIX)
    ? ref.slice(CLAUDE_FLOW_PREFIX.length)
    : undefined;
}

export interface AgentModelCatalog {
  models: { id: string; name: string }[];
  defaultId?: string;
  defaultName?: string;
}

export interface AgentModelList extends AgentModelCatalog {
  // Absent follows the full catalog. An empty selection leaves only Default.
  enabled?: string[];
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
