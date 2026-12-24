import type { AgentModelList } from "../../src/protocol/agentSetup.ts";
import { CHAT_AGENTS, type ChatAgent } from "../core/chatAgents.ts";
import { CHOOSE_MODEL, type ModelMenu, renderModelLabel } from "./modelPicker.ts";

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
  const models = list?.models.filter(({ id }) => !list.enabled || list.enabled.includes(id)) ?? [];
  if (selected === undefined) return { models, unavailable: !list?.fixed };
  const chosen = models.find(({ id }) => id === selected);
  if (chosen) return { models, name: chosen.name };
  // Retain a disabled selection until the user picks its replacement.
  const name = list?.models.find(({ id }) => id === selected)?.name ?? selected;
  return { models: [...models, { id: selected, name, unavailable: true }], name, unavailable: true };
}

export function agentConnections(
  selection: AgentSelection,
  choose: (agent: ChatAgent, model?: string) => void,
): ModelMenu["connections"] {
  const { available, agent, agentModels } = selection;
  const agents = agent && !available.includes(agent) ? [...available, agent] : available;
  return agents.map((value) => {
    const { name, vendor, billing, connection } = CHAT_AGENTS[value];
    const { models } = agentChoices(selection, value);
    const list = agentModels?.[value];
    return {
      id: `acp/${value}`,
      label: name,
      vendor,
      connection: "acp",
      tooltip: `${name} · ${billing} · Agent Client Protocol${connection === "subscription" ? " · Subscription" : ""}`,
      models: list?.fixed ? [{ name: "Managed at startup", detail: billing }, ...models] : models,
      failure: list || !available.includes(value) ? undefined : "Refresh its models in AI Models.",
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
  const model = choice.name ? ` · ${choice.name}${choice.unavailable ? " (unavailable)" : ""}` : "";
  renderModelLabel(button, {
    role,
    name: choice.name ?? (choice.unavailable ? CHOOSE_MODEL : name),
    vendor,
    tooltip: `${followsDefault ? "Default model: " : ""}${name} · ${billing}${model}`,
    unlisted: choice.unavailable,
  });
}
