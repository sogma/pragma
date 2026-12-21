export type SetupAgent = "claude" | "codex";

export interface AgentStatus {
  state: "available" | "connected" | "missing" | "managed" | "busy" | "expired";
  // Startup flags can select API billing for Claude Code or leave either agent disabled.
  connection?: "api" | "subscription";
  detail?: string;
  executable?: string;
  approval?: string;
}

export interface AgentSettings {
  space: string;
  sandbox: boolean;
  agents: Record<SetupAgent, AgentStatus>;
}

export type AgentAction = { space: string } & (
  | { action: "connect"; agent: SetupAgent; approval: string }
  | { action: "disconnect"; agent: SetupAgent }
  | { action: "poll" | "cancel"; id: string }
);

export interface AgentSetupResult {
  phase: "installing" | "signing-in" | "checking" | "done" | "failed";
  id?: string;
  challenge?: { url: string; code?: string };
  message?: string;
}
