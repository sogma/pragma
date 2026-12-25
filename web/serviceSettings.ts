import { type AgentsPanelDeps, wireAgentsPanel } from "./view/agentsPanel.ts";
import type { createAiSettings } from "./view/aiSettings.ts";
import { wireMcpServersPanel } from "./view/mcpServersPanel.ts";
import { wireProvidersPanel } from "./view/providersPanel.ts";
import { type PublishersPanelDeps, wirePublishersPanel } from "./view/publishersPanel.ts";
import { wireSharingPanel } from "./view/sharingPanel.ts";

export interface ServiceSettingsDeps extends AgentsPanelDeps, PublishersPanelDeps {
  ai: ReturnType<typeof createAiSettings>;
  refreshModels(): void;
}

function refreshPage(...loads: (() => Promise<void>)[]) {
  return async () => {
    await Promise.all(loads.map((load) => load()));
  };
}

// An MCP server enabled for Flows can supply models, so its edits refresh
// the same pickers as a provider change.
export function servicePages(deps: ServiceSettingsDeps) {
  return {
    models(root: HTMLElement) {
      const refreshLog = deps.ai.bindModels(root);
      const agents = wireAgentsPanel(root, deps);
      const providers = wireProvidersPanel(root, {
        ...deps,
        agentChoices: agents.addChoices,
        onProvidersChanged: deps.refreshModels,
      });
      return refreshPage(agents.load, providers, deps.ai.promptSuggestions.refresh, refreshLog);
    },
    tools(root: HTMLElement) {
      const servers = wireMcpServersPanel(root, { ...deps, onServersChanged: deps.refreshModels });
      return refreshPage(servers, deps.ai.bindTools(root));
    },
    publishing: (root: HTMLElement) => wirePublishersPanel(root, deps),
    sharing: (root: HTMLElement) => wireSharingPanel(root, deps),
  };
}
