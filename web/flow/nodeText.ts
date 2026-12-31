// What a list says of a Flow's node, and what its filter looks through: the
// node's name, its type, and what is typed and picked in it.
import { ADJUST_KEY } from "../../src/protocol/adjustmentNodes.ts";
import { buttonLabel } from "../../src/protocol/flowActions.ts";
import { nodeLabel } from "../../src/protocol/flowInputs.ts";
import { definitionOf } from "../../src/protocol/flowNodes.ts";
import { slotNumbers } from "../../src/protocol/flowSlots.ts";
import { FOR_EACH_PAIR_KEY } from "../../src/protocol/flowZones.ts";
import { classQueryLines } from "../../src/protocol/loadClassNode.ts";
import { MEDIA_KIND_KEY } from "../../src/protocol/mediaPins.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { TABLE_SHAPE_KEYS } from "../../src/protocol/writeTableNode.ts";
import type { ModelKind } from "../lib/modelPicker.ts";
import { modelKindOf } from "./modelOptions.ts";

export interface NodeText {
  name: string;
  type: string;
  /** What is typed and picked in it, on one line. */
  content: string;
}

// Settings that no one would know a node by: what the editor keeps of a file
// by itself, and a pick between a few words of its own, such as "append".
const UNTOLD = new Set<string>([
  ADJUST_KEY,
  "affixMode",
  "appletHash",
  "control",
  FOR_EACH_PAIR_KEY,
  MEDIA_KIND_KEY,
  "removedFrames",
  "sortOrder",
  ...TABLE_SHAPE_KEYS,
]);

const texts = (values: readonly unknown[]) => values.filter((value): value is string => typeof value === "string");

/** `modelName` gives a model the name its picker shows. */
export function nodeText(node: FlowNodeInstance, modelName: (kind: ModelKind, ref: string) => string): NodeText {
  const { config, description, label } = node;
  const definition = definitionOf(node.type);
  const widgets = new Map(definition?.inputWidgets?.map((widget) => [widget.portId, widget.type]));
  const fields = new Map(definition?.configFields.map((field) => [field.key, field]));
  const untold = new Set(UNTOLD);
  for (const spec of definition?.slotGroups ?? []) {
    if (spec.kind === "collect") for (const slot of slotNumbers(spec)) untold.add(spec.collectKey(slot));
  }

  const told = (key: string): string[] => {
    const value = config[key];
    const field = fields.get(key);
    const widget = widgets.get(key);
    if (untold.has(key) || widget === "checkbox" || field?.type === "checkbox") return [];
    if (typeof value === "string") {
      const kind = widget && modelKindOf(widget);
      return [kind && value ? modelName(kind, value) : (field?.optionLabels?.[value]?.label ?? value)];
    }
    if (typeof value === "number") return field ? [String(value)] : [];
    if (key === "filters") return classQueryLines(config).flatMap(({ property, values }) => [property, ...values]);
    if (Array.isArray(value)) return texts(value);
    // The other records are what a file or an Applet gave the node.
    return key === "values" || key === "modelSettings" ? texts(Object.values(value ?? {})) : [];
  };

  const said = definition?.action ? buttonLabel(node) : nodeLabel(node);
  const name = label?.trim() || said;
  // The card's own order: the fields beside its pins, then the ones under them.
  const keys = new Set([...widgets.keys(), ...fields.keys(), ...Object.keys(config)]);
  const parts = [...[...keys].flatMap(told), description ?? "", said === name ? "" : said];
  return {
    name,
    type: definition?.label ?? node.type,
    content: parts
      .map((part) => part.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .join(" · "),
  };
}
