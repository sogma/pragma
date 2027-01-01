// A Flow's adjustment nodes: a type for each adjustment a canvas has, and one
// implementation for them all. A node keeps its settings in the text a canvas
// keeps a layer's in, so they draw alike in both.
import { type AdjustmentLayerLook, adjustValue, parseAdjustments } from "./canvasFile.ts";
import { isBuiltInLook } from "./looks.ts";
import { MEDIA_PORT } from "./mediaPins.ts";
import { newLook } from "./newLook.ts";
import type { FlowGraph } from "./types.ts";

/** Each node type, and the adjustment it makes. */
export const ADJUSTMENT_NODES = {
  brightnessContrast: "brightness-contrast",
  hueSaturation: "hue-saturation",
  grayscale: "grayscale",
  sepia: "sepia",
  invert: "invert",
  levels: "levels",
  curves: "curves",
  channelMixer: "channel-mixer",
  colorGrading: "color-grading",
  lut: "lut",
  vignette: "vignette",
  film: "film",
} as const satisfies Record<string, AdjustmentLayerLook["filter"]>;

export type AdjustmentNodeType = keyof typeof ADJUSTMENT_NODES;

export function isAdjustmentNode(type: string): type is AdjustmentNodeType {
  return Object.hasOwn(ADJUSTMENT_NODES, type);
}

/** The node a picture comes from, by its id, past any adjustments on its way
 * to `nodeId`'s own output. */
export function pictureSource({ nodes, edges }: Pick<FlowGraph, "nodes" | "edges">, nodeId: string): string {
  const types = new Map(nodes.map(({ id, type }) => [id, type]));
  const seen = new Set<string>();
  let source = nodeId;
  while (!seen.has(source) && isAdjustmentNode(types.get(source) ?? "")) {
    seen.add(source);
    const wire = edges.find(({ target, targetPort }) => target === source && targetPort === MEDIA_PORT);
    if (!wire) break;
    source = wire.source;
  }
  return source;
}

/** The settings, written as one look of a canvas layer's `data-adjust` is. */
export const ADJUST_KEY = "adjust";

/** A LUT node's file, used in place of the look its settings name. A key of
 * its own, never part of the settings, so the read it needs can be derived. */
export const LUT_PATH_KEY = "lutPath";

/** The file a LUT node reads, or "" for a node that reads none. */
export function lutPathOf(type: AdjustmentNodeType, config: Readonly<Record<string, unknown>>): string {
  const path = config[LUT_PATH_KEY];
  return type === "lut" && typeof path === "string" ? path : "";
}

/** A node's settings: a new layer's where it holds none or a LUT file takes
 * their place, or undefined where this version can't read them. */
export function adjustmentLook(
  type: AdjustmentNodeType,
  config: Readonly<Record<string, unknown>>,
): AdjustmentLayerLook | undefined {
  const filter = ADJUSTMENT_NODES[type];
  const written = config[ADJUST_KEY];
  if (written === undefined || written === "" || lutPathOf(type, config)) return newLook(filter);
  const looks = typeof written === "string" ? parseAdjustments(written) : undefined;
  if (looks?.length !== 1) return undefined;
  const [look] = looks;
  if (look.filter !== filter || look.hidden) return undefined;
  return look.filter === "lut" && look.lut !== "" && !isBuiltInLook(look.lut) ? undefined : look;
}

/** Why a run fails a node over its settings, or undefined where it can read
 * them. */
export function adjustmentProblem(
  type: AdjustmentNodeType,
  config: Readonly<Record<string, unknown>>,
): string | undefined {
  if (adjustmentLook(type, config)) return undefined;
  const sample = adjustValue([newLook(ADJUSTMENT_NODES[type])]);
  return `This version of Pragma can't read the settings ${JSON.stringify(config[ADJUST_KEY])}. It reads ones like "${sample}".`;
}
