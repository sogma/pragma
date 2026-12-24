import type { FlowEdgeInstance, FlowNodeInstance } from "./types.ts";

interface SlotGroup {
  slotsKey: string;
  max: number;
  floor: number;
  portId(slot: number): string;
}

interface NamedSlots extends SlotGroup {
  configKey(slot: number): string;
}

export interface CollectSlots extends NamedSlots {
  kind: "collect";
  outputId(slot: number): string;
  collectKey(slot: number): string;
}

export type FieldSlots = NamedSlots & { kind: "field" };
export type VariableSlots = NamedSlots & { kind: "variable" };
export type TextSlots = SlotGroup & { kind: "text" };
export type ReferenceSlots = SlotGroup & { kind: "image" | "video" };
export type InputSlots = TextSlots | VariableSlots | CollectSlots | ReferenceSlots;
export type SlotSpec = InputSlots | FieldSlots;

export type ForEachEndCollect = "list" | "join" | "sum" | "last";

export function forEachEndCollect(
  spec: CollectSlots,
  config: Record<string, unknown>,
  slot: number,
): ForEachEndCollect {
  const value = config[spec.collectKey(slot)];
  return value === "join" || value === "sum" || value === "last" ? value : "list";
}

export function slotNumbers(spec: SlotSpec): number[] {
  return Array.from({ length: spec.max }, (_, index) => index + 1);
}

export function slotNumber(spec: SlotSpec, portId: string): number | undefined {
  return slotNumbers(spec).find((slot) => spec.portId(slot) === portId);
}

export function slotKeys(spec: SlotSpec, slot: number): string[] {
  if (spec.kind === "collect") return [spec.configKey(slot), spec.collectKey(slot)];
  if (spec.kind === "text") return [spec.portId(slot)];
  return "configKey" in spec ? [spec.configKey(slot)] : [];
}

export function slotPins(spec: SlotSpec, slot: number): { input?: string; output?: string } {
  if (spec.kind === "field") return { output: spec.portId(slot) };
  if (spec.kind === "collect") return { input: spec.portId(slot), output: spec.outputId(slot) };
  return { input: spec.portId(slot) };
}

function populated(spec: SlotSpec, slot: number, config: Record<string, unknown>): boolean {
  if (spec.kind === "collect" && forEachEndCollect(spec, config, slot) !== "list") return true;
  // Whitespace can be the whole text to join. A blank name or field key
  // carries no value.
  if (spec.kind === "text") {
    const value = config[spec.portId(slot)];
    return typeof value === "string" && value !== "";
  }
  if (!("configKey" in spec)) return false;
  const name = config[spec.configKey(slot)];
  return typeof name === "string" && name.trim() !== "";
}

/** Explicit slots preserve empty rows and gaps. A value, exposure or wire
 * also needs its row even when the author omitted it from the list. */
export function activeSlots(
  spec: SlotSpec,
  node: Pick<FlowNodeInstance, "config" | "exposed">,
  wired: (id: string, side: "input" | "output") => boolean,
): number[] {
  const raw = node.config[spec.slotsKey];
  const listed = new Set(Array.isArray(raw) ? raw : []);
  return slotNumbers(spec).filter((slot) => {
    if (slot <= spec.floor || listed.has(slot) || populated(spec, slot, node.config)) return true;
    const { input, output } = slotPins(spec, slot);
    return (
      (input !== undefined && (node.exposed?.includes(input) || wired(input, "input"))) ||
      (output !== undefined && (node.exposed?.includes(output) || wired(output, "output")))
    );
  });
}

export function graphSlots(spec: SlotSpec, node: FlowNodeInstance, edges: readonly FlowEdgeInstance[]): number[] {
  return activeSlots(spec, node, (id, side) =>
    side === "input"
      ? edges.some((edge) => edge.target === node.id && edge.targetPort === id)
      : edges.some((edge) => edge.source === node.id && edge.sourcePort === id),
  );
}
