import { type AgentsPanelDeps, wireAgentsPanel } from "./view/agentsPanel.ts";
import { createAiSettings } from "./view/aiSettings.ts";
import { wireMcpServersPanel } from "./view/mcpServersPanel.ts";
import { wireProvidersPanel } from "./view/providersPanel.ts";
import { type PublishersPanelDeps, wirePublishersPanel } from "./view/publishersPanel.ts";
import { wireSharingPanel } from "./view/sharingPanel.ts";

interface ServiceSettingsDeps extends AgentsPanelDeps, PublishersPanelDeps {
  refreshModels(): void;
}

function refreshPage(...loads: (() => Promise<void>)[]) {
  return async () => {
    await Promise.all(loads.map((load) => load()));
  };
}

// An MCP server enabled for Flows can supply models, so its edits refresh
// the same pickers as a provider change.
export function wireServiceSettings(root: HTMLElement, deps: ServiceSettingsDeps) {
  const { promptSuggestions, keepGenerationLog, userSkills } = createAiSettings(root, deps.dialog);
  const agents = wireAgentsPanel(root, deps);
  const providers = wireProvidersPanel(root, {
    ...deps,
    agentChoices: agents.addChoices,
    onProvidersChanged: deps.refreshModels,
  });
  const servers = wireMcpServersPanel(root, { ...deps, onServersChanged: deps.refreshModels });
  return {
    promptSuggestions,
    sharing: wireSharingPanel(root, deps),
    onShowCategory: {
      models: refreshPage(agents.load, providers, promptSuggestions.refresh, keepGenerationLog.refresh),
      tools: refreshPage(servers, userSkills.refresh),
      publishing: wirePublishersPanel(root, deps),
    },
  };
}
