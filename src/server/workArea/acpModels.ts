import type { ClientContext, SessionConfigOption, SessionConfigSelectOption } from "@agentclientprotocol/sdk";
import { type AgentModelCatalog, isAgentModelId } from "../../protocol/agentSetup.ts";

type Options = SessionConfigOption[] | null | undefined;

// Only the session model is selectable. Other settings can change the
// agent's access, even if they also advertise a model category.
function readModels(options: Options) {
  const controls = options?.filter((option) => option.id === "model");
  const invalid = new Error("The agent did not report a valid model list.");
  if (controls?.length !== 1) throw invalid;
  const [model] = controls;
  if (model.type !== "select" || (model.category != null && model.category !== "model")) throw invalid;
  const values = model.options.flatMap((item) => ("group" in item ? item.options : [item]));
  const choices = new Map<string, SessionConfigSelectOption>();
  for (const item of values) {
    if (!isAgentModelId(item.value) || choices.has(item.value) || !isAgentModelId(item.name)) throw invalid;
    choices.set(item.value, item);
  }
  const current = choices.get(model.currentValue);
  if (!current || choices.size > (choices.has("default") ? 513 : 512)) throw invalid;
  return { current, choices };
}

export function modelCatalog(options: Options): AgentModelCatalog {
  const { current, choices } = readModels(options);
  choices.delete("default");
  const models = Array.from(choices.values(), ({ value, name }) => ({ id: value, name }));
  const catalog: AgentModelCatalog = { models, defaultId: current.value };
  // Claude can describe its Default alias by an unversioned ID. Only
  // an exact ID match identifies which listed model supplies the version.
  if (current.value !== "default") catalog.defaultName = current.name;
  else if (isAgentModelId(current.description)) {
    const id = current.description.toLowerCase();
    catalog.defaultName = models.find((model) => model.id.toLowerCase() === id)?.name ?? current.description;
  }
  return catalog;
}

export async function selectModel(agent: ClientContext, sessionId: string, options: Options, value: string) {
  if (!readModels(options).choices.has(value)) return false;
  const before = options?.find((option) => option.id === "mode");
  const { configOptions } = await agent.request("session/set_config_option", { sessionId, configId: "model", value });
  const after = configOptions.find((option) => option.id === "mode");
  return before?.currentValue === after?.currentValue && readModels(configOptions).current.value === value;
}
