import type { CredentialStoreDescription } from "./api.ts";

export type SetupAgent = "claude" | "codex";

export interface AgentStatus {
  state: "available" | "connected" | "missing" | "managed" | "busy" | "expired";
  detail?: string;
}

export interface AgentSettings {
  store?: CredentialStoreDescription;
  space: string;
  sandbox: boolean;
  agents: Record<SetupAgent, AgentStatus>;
}

export type AgentAction = { space: string } & (
  | { action: "connect" | "disconnect"; agent: SetupAgent }
  | { action: "poll" | "cancel"; id: string }
);

export interface AgentSetupResult {
  phase: "installing" | "signing-in" | "checking" | "done" | "failed";
  id?: string;
  challenge?: { url: string; code?: string };
  message?: string;
}
