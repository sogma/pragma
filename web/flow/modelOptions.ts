// A Flow's model fields: a picker per Generate node's model input, over the
// model lists every picker shares (services/modelLists.ts).
import { agentModelOf, agentModelRef, flowAgentOf } from "../../src/protocol/agentSetup.ts";
import type { ModelSetting } from "../../src/protocol/api.ts";
import {
  EFFORT_KEY,
  FLOW_NODE_REGISTRY,
  type FlowNodeInputWidget,
  type FlowNodeInputWidgetType,
  type FrameKind,
  IMAGE_REFERENCES_MAX,
} from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { CHAT_AGENTS } from "../core/chatAgents.ts";
import { type AgentSelection, agentChoices, agentConnections, renderAgent } from "../lib/agentModelPicker.ts";
import { effortSlider } from "../lib/effort.ts";
import {
  createModelPickerButton,
  type ModelKind,
  modelNameOf,
  renderModelLabel,
  renderModelPicker,
  toggleModelMenu,
} from "../lib/modelPicker.ts";
import type { ContextMenuService } from "../services/menus.ts";
import type { ModelLists } from "../services/modelLists.ts";
import type { SpaceChanges } from "../services/spaceChanges.ts";

/** A Generate node's effort, which its model menu's slider sets. */
export interface EffortField {
  value(): string;
  pick(pick: string): void;
}

export interface ModelFields {
  // A model input's control, naming the model a run will use: the node's
  // own, or on "" the default it falls back to, with the effort it runs at,
  // the default's on the default model when the node picks none.
  // `onRedraw` runs whenever it redraws, as a list or a default arrives, so
  // what depends on the model can follow it.
  create(
    kind: ModelKind,
    value: () => string,
    onPick: (ref: string, fallback?: string) => void,
    options?: { onRedraw?: () => void; effort?: EffortField; allowAgents?: boolean },
  ): HTMLButtonElement;
  // How many reference images the model a ref names takes, "" for the
  // default; undefined while its list hasn't come, or when nobody says.
  imageReferences(kind: ModelKind, ref: string): number | undefined;
  // How many reference clips it takes, the same way.
  videoReferences(kind: ModelKind, ref: string): number | undefined;
  // Which frames it takes, the same way.
  frames(kind: ModelKind, ref: string): FrameKind[] | undefined;
  // The settings it offers beyond the node's own inputs, the same way.
  settings(kind: ModelKind, ref: string): ModelSetting[] | undefined;
  // Its own name, as its picker names it; "" for the default names that.
  name(kind: ModelKind, ref: string): string;
  // The sizes a video model lists, the same way: empty for one taking none.
  resolutions(kind: ModelKind, ref: string): string[] | undefined;
}

export interface ModelFieldsDeps {
  contextMenu: ContextMenuService;
  modelLists: ModelLists;
  spaceChanges?: Pick<SpaceChanges, "flowAgents" | "agentModels">;
}

const ROLES: Record<ModelKind, string> = { text: "Model", image: "Image model", video: "Video model" };

const WIDGET_KINDS: Partial<Record<FlowNodeInputWidgetType, ModelKind>> = {
  textModel: "text",
  imageModel: "image",
  videoModel: "video",
};

/** The list a model widget picks from, or undefined for any other widget. */
export function modelKindOf(widget: FlowNodeInputWidgetType): ModelKind | undefined {
  return WIDGET_KINDS[widget];
}

/** A node's effort, kept in its config, for a type that takes one; left out
 * at the default, so a Flow nobody set it on keeps its file as it was. */
export function effortFieldOf(node: FlowNodeInstance, persist: () => void): EffortField | undefined {
  if (!FLOW_NODE_REGISTRY[node.type]?.configKeys.includes(EFFORT_KEY)) return undefined;
  return {
    value: () => (typeof node.config[EFFORT_KEY] === "string" ? (node.config[EFFORT_KEY] as string) : ""),
    pick(pick) {
      if (pick) node.config[EFFORT_KEY] = pick;
      else delete node.config[EFFORT_KEY];
      persist();
    },
  };
}

// The canvas and App mode must save the model and drop an unsupported
// effort in one edit so undo restores both.
export function createNodeModelField(
  fields: ModelFields,
  node: FlowNodeInstance,
  widget: FlowNodeInputWidget,
  value: () => string,
  persist: () => void,
  onRedraw?: () => void,
) {
  const kind = modelKindOf(widget.type);
  if (!kind) return;
  const allowAgents = node.type === "generateText";
  return fields.create(
    kind,
    value,
    (ref, fallback) => {
      node.config[widget.portId] = ref;
      if (allowAgents && flowAgentOf(ref || fallback)) delete node.config[EFFORT_KEY];
      persist();
    },
    { onRedraw, effort: effortFieldOf(node, persist), allowAgents },
  );
}

export function createModelFields({ contextMenu, modelLists, spaceChanges }: ModelFieldsDeps): ModelFields {
  const selection = (ref: string): AgentSelection => ({
    available: spaceChanges?.flowAgents.get() ?? [],
    agentModels: spaceChanges?.agentModels.get(),
    ...agentModelOf(ref),
  });
  const agentName = (ref: string) => {
    const current = selection(ref);
    if (current.agent) return agentChoices(current, current.agent).name ?? CHAT_AGENTS[current.agent].name;
  };
  // The list's entry for a ref, "" for the kind's default.
  const listed = (kind: ModelKind, ref: string) => {
    const chosen = ref || modelLists.defaultOf(kind);
    return modelLists.get(kind)?.models.find((model) => model.id === chosen);
  };
  // A field names the default it follows and flags a model no list holds,
  // so a new default or a new list redraws them all. Held weakly: a card is
  // rebuilt on every open, and a strong hold would keep each discarded one
  // alive.
  const live = new Set<WeakRef<HTMLButtonElement>>();
  const redraws = new WeakMap<HTMLButtonElement, () => void>();
  const redrawLive = () => {
    for (const ref of live) {
      const button = ref.deref();
      if (button?.isConnected) redraws.get(button)?.();
      else live.delete(ref);
    }
  };
  modelLists.subscribe(redrawLive);
  spaceChanges?.agentModels.subscribe(redrawLive);
  spaceChanges?.flowAgents.subscribe(redrawLive);

  return {
    create(kind, value, onPick, { onRedraw, effort, allowAgents } = {}) {
      const button = createModelPickerButton("form-input flow-picker");
      const render = () => {
        const ref = value();
        const chosen = ref || modelLists.defaultOf(kind);
        const current = kind === "text" ? selection(chosen) : undefined;
        if (current?.agent && allowAgents && flowAgentOf(chosen)) {
          renderAgent(button, ROLES[kind], current, current.agent, !ref);
        } else if (current?.agent) {
          const provider = CHAT_AGENTS[current.agent];
          renderModelLabel(button, {
            role: ROLES[kind],
            name: agentName(chosen) ?? provider.name,
            vendor: provider.vendor,
            tooltip: `${provider.name} is unavailable for this node. Choose another model.`,
            unlisted: true,
          });
        } else
          renderModelPicker(button, chosen, modelLists.get(kind), {
            role: ROLES[kind],
            none: "No model",
            follows: ref ? undefined : kind,
            effort: effort && modelLists.effortOf(ref, effort.value()),
          });
        onRedraw?.();
      };
      render();
      modelLists.load(kind);

      button.addEventListener("click", () => {
        const ref = value();
        const fallback = modelLists.defaultOf(kind);
        const current = kind === "text" ? selection(ref) : undefined;
        const offered = effort ? listed(kind, ref)?.effortLevels : undefined;
        const pick = (next: string) => {
          if (next) onPick(next);
          else onPick(next, fallback);
          render();
        };
        const menu = {
          stored: current?.agent ? undefined : ref,
          connections:
            current && allowAgents
              ? agentConnections(current, (agent, model) => pick(agentModelRef(agent, model)))
              : undefined,
          pick,
          defaultRow: { fallback: kind === "text" ? (agentName(fallback) ?? fallback) : fallback },
          settingsRow: true,
          slider:
            effort && offered?.length
              ? effortSlider(offered, effort.value(), (pick) => {
                  effort.pick(pick);
                  render();
                })
              : undefined,
        };
        const list = modelLists.get(kind) ?? { models: [], providers: [] };
        toggleModelMenu(contextMenu, button, list, menu, { ariaLabel: ROLES[kind] });
      });

      for (const ref of live) if (!ref.deref()) live.delete(ref);
      live.add(new WeakRef(button));
      redraws.set(button, render);
      return button;
    },
    imageReferences(kind, ref) {
      if (kind === "text" && flowAgentOf(ref || modelLists.defaultOf(kind))) return IMAGE_REFERENCES_MAX;
      return listed(kind, ref)?.references?.image;
    },
    videoReferences(kind, ref) {
      return listed(kind, ref)?.references?.video;
    },
    frames(kind, ref) {
      return listed(kind, ref)?.frames;
    },
    settings(kind, ref) {
      const model = listed(kind, ref);
      return model && (model.settings ?? []);
    },
    resolutions(kind, ref) {
      return listed(kind, ref)?.resolutions;
    },
    name(kind, ref) {
      const chosen = ref || modelLists.defaultOf(kind);
      if (kind === "text") return agentName(chosen) ?? modelNameOf(chosen, modelLists.get(kind));
      return chosen ? modelNameOf(chosen, modelLists.get(kind)) : "";
    },
  };
}
