import type { AgentModelList } from "../../src/protocol/agentSetup.ts";
import { agentDefaultName, CHAT_AGENTS, type ChatAgent } from "../core/chatAgents.ts";
import { connectionDefaultLabel, type ModelMenu, renderModelLabel } from "./modelPicker.ts";

export interface AgentSelection {
  agent?: ChatAgent;
  agentModel?: string;
  agentModels?: Partial<Record<ChatAgent, AgentModelList>>;
  available: readonly ChatAgent[];
}

export function agentChoices(selection: AgentSelection, agent: ChatAgent) {
  const disconnected = !selection.available.includes(agent);
  const list = disconnected ? undefined : selection.agentModels?.[agent];
  const selected = selection.agent === agent ? selection.agentModel : undefined;
  const defaultName = agentDefaultName(list);
  const models = list?.models.filter(({ id }) => !list.enabled || list.enabled.includes(id)) ?? [];
  if (selected === undefined) return { defaultName, models, name: defaultName, unavailable: disconnected };
  const chosen = models.find(({ id }) => id === selected);
  if (chosen) return { defaultName, models, name: chosen.name };
  // Retain a disabled selection until the user picks its replacement.
  const name = list?.models.find(({ id }) => id === selected)?.name ?? selected;
  return { defaultName, models: [...models, { id: selected, name, unavailable: true }], name, unavailable: true };
}

export function agentConnections(
  selection: AgentSelection,
  choose: (agent: ChatAgent, model?: string) => void,
): ModelMenu["connections"] {
  const { available, agent } = selection;
  const agents = agent && !available.includes(agent) ? [...available, agent] : available;
  return agents.map((value) => {
    const { name, vendor, billing, connection } = CHAT_AGENTS[value];
    const { models, defaultName } = agentChoices(selection, value);
    return {
      id: `acp/${value}`,
      label: name,
      vendor,
      connection: "acp",
      detail: billing,
      tooltip: `${name} · ${billing} · Agent Client Protocol${connection === "subscription" ? " · Subscription" : ""}`,
      models,
      defaultName,
      disconnected: !available.includes(value),
      checked: (model) => agent === value && selection.agentModel === model,
      run: (model) => choose(value, model),
    };
  });
}

export function renderAgent(
  button: HTMLButtonElement,
  role: string,
  selection: AgentSelection,
  agent: ChatAgent,
  followsDefault = false,
) {
  const { name, vendor, billing } = CHAT_AGENTS[agent];
  const choice = agentChoices(selection, agent);
  const model = selection.agentModel === undefined ? connectionDefaultLabel(choice.name) : choice.name;
  renderModelLabel(button, {
    role,
    name: choice.name ?? name,
    vendor,
    tooltip: `${followsDefault ? "Default model: " : ""}${name} · ${billing} · ${model}${choice.unavailable ? " (unavailable)" : ""}`,
    unlisted: choice.unavailable,
  });
}
