import { type AgentsPanelDeps, wireAgentsPanel } from "./view/agentsPanel.ts";
import { wireMcpServersPanel } from "./view/mcpServersPanel.ts";
import { wireProvidersPanel } from "./view/providersPanel.ts";
import { type PublishersPanelDeps, wirePublishersPanel } from "./view/publishersPanel.ts";
import { wireSharingPanel } from "./view/sharingPanel.ts";

interface ServiceSettingsDeps extends AgentsPanelDeps, PublishersPanelDeps {
  refreshModels(): void;
}

// The server-backed lists reload when their category opens. An MCP server
// enabled for Flows also supplies image models, so its edits refresh the
// same pickers as a provider change.
export function wireServiceSettings(root: HTMLElement, deps: ServiceSettingsDeps) {
  return {
    agents: wireAgentsPanel(root, deps),
    providers: wireProvidersPanel(root, { ...deps, onProvidersChanged: deps.refreshModels }),
    publishers: wirePublishersPanel(root, deps),
    sharing: wireSharingPanel(root, deps),
    mcpServers: wireMcpServersPanel(root, { ...deps, onServersChanged: deps.refreshModels }),
  };
}
