// A Flow's Load Canvas node: a pin per layer of a dragged canvas, which a
// wire replaces for the run, never in the file. A pin's id is the layer's id,
// a dot and what the pin sets, so a rename keeps its wire and a later setting
// adds pins beside the ones a saved wire names.
import { pictureSource } from "./adjustmentNodes.ts";
import type { CanvasLayerRead } from "./api.ts";
import { shownExtrusion } from "./canvasExtrusion.ts";
import type { CanvasLayer } from "./canvasFile.ts";
import { type FlowGraph, type FlowPort, imageMediaTypeForPath } from "./types.ts";

export const LOAD_CANVAS_NODE_TYPE = "loadCanvas";

/** What a pin sets on its layer: an image layer's picture or a text
 * layer's text. */
export type CanvasPinSetting = "image" | "text";

/** A layer as the node records it, top first, so a run and the canvas type
 * edges without reading the file. `gone` keeps a layer the canvas lost while
 * a wire still names its pin: it gives no pin, and the missing one goes by
 * its name. */
export interface CanvasPinLayer {
  id: string;
  name: string;
  kind: CanvasPinSetting;
  gone?: true;
}

export interface LoadCanvasConfig {
  canvasPath: string;
  layers: CanvasPinLayer[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// The saved layers, re-checked: a hand-edited graph is trusted here no more
// than anywhere else. A repeat is judged by pin id, not layer id: a layer
// edited into another kind keeps its old pin's entry, gone, beside its new.
function readSavedLayers(value: unknown): CanvasPinLayer[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const kept: CanvasPinLayer[] = [];
  for (const raw of value.filter(isRecord)) {
    const { id, name, kind } = raw;
    if (typeof id !== "string" || id === "" || id.includes(".")) continue;
    if (kind !== "image" && kind !== "text") continue;
    const pin = canvasPinId({ id, kind });
    if (seen.has(pin)) continue;
    seen.add(pin);
    const label = typeof name === "string" && name !== "" ? name : id;
    kept.push({ id, name: label, kind, ...(raw.gone === true ? { gone: true as const } : {}) });
  }
  return kept;
}

export function loadCanvasConfig(config: Record<string, unknown>): LoadCanvasConfig {
  return {
    canvasPath: typeof config.canvasPath === "string" ? config.canvasPath : "",
    layers: readSavedLayers(config.layers),
  };
}

/** A layer's pin: `<layer id>.<setting>`. */
export function canvasPinId(layer: Pick<CanvasPinLayer, "id" | "kind">): string {
  return `${layer.id}.${layer.kind}`;
}

/** The layer id and setting a pin id names; undefined for one of another
 * shape. A setting this host doesn't know is read, so a run refuses it by
 * name rather than drawing without it. */
export function readCanvasPinId(portId: string): { id: string; setting: string } | undefined {
  const dot = portId.indexOf(".");
  if (dot <= 0 || dot === portId.length - 1) return undefined;
  return { id: portId.slice(0, dot), setting: portId.slice(dot + 1) };
}

/** A pin per recorded layer still in the canvas, each optional: one left
 * unwired draws as the file has it. */
export function canvasPinInputs(config: Record<string, unknown>): FlowPort[] {
  return loadCanvasConfig(config)
    .layers.filter((layer) => !layer.gone)
    .map((layer) => ({ id: canvasPinId(layer), type: layer.kind, label: layer.name, required: false }));
}

const PIN_LABEL_LENGTH = 20;

/** A layer's name as its pin's label shows it: at most 20 characters, a
 * longer one cut to end in "…". Only the card's pin is cut: the port keeps
 * the whole name, which a form has room for. */
export function canvasPinLabel(name: string): string {
  const characters = Array.from(name);
  if (characters.length <= PIN_LABEL_LENGTH) return name;
  const kept = characters.slice(0, PIN_LABEL_LENGTH - 1).join("");
  return `${kept.trimEnd()}…`;
}

/** The recorded name of a gone layer's pin, for its missing pin's label. */
export function goneCanvasPinName(config: Record<string, unknown>, portId: string): string | undefined {
  return loadCanvasConfig(config).layers.find((layer) => layer.gone && canvasPinId(layer) === portId)?.name;
}

// Image and text layers, in groups too, top first.
function contentLayers(layers: readonly CanvasLayer[]): CanvasLayer[] {
  return layers.flatMap((layer) =>
    layer.kind === "group"
      ? contentLayers(layer.layers)
      : layer.kind === "text" || layer.kind === "image" || layer.kind === undefined
        ? [layer]
        : [],
  );
}

// Those a run can set: one drawn as its snapshot would go on showing its old
// words or image.
function pinnable(layers: readonly CanvasLayer[]): CanvasLayer[] {
  return contentLayers(layers).filter((layer) => !shownExtrusion(layer));
}

function settingOf(layer: CanvasLayer): CanvasPinSetting {
  return layer.kind === "text" ? "text" : "image";
}

/** The layers a canvas gives pins for: each image or text layer that isn't 3D
 * and whose id no other layer has. An id two layers share names neither, as a
 * run reads it. */
export function canvasPinLayers(layers: readonly CanvasLayer[]): CanvasPinLayer[] {
  const counts = idCounts(layers);
  return pinnable(layers).flatMap((layer) =>
    layer.id !== undefined && counts.get(layer.id) === 1
      ? [{ id: layer.id, name: layer.name, kind: settingOf(layer) }]
      : [],
  );
}

function idCounts(layers: readonly CanvasLayer[]): Map<string, number> {
  const counts = new Map<string, number>();
  const count = (each: readonly CanvasLayer[]): void => {
    for (const layer of each) {
      if (layer.id !== undefined) counts.set(layer.id, (counts.get(layer.id) ?? 0) + 1);
      if (layer.kind === "group") count(layer.layers);
    }
  };
  count(layers);
  return counts;
}

/** The names of the image and text layers that give no pin: those drawn in
 * 3D, those without an id, and those sharing one. */
export interface PinlessLayers {
  solid: string[];
  unnamed: string[];
  shared: string[];
}

export function pinlessLayers(layers: readonly CanvasLayer[]): PinlessLayers {
  const counts = idCounts(layers);
  const unnamed: string[] = [];
  const shared: string[] = [];
  for (const layer of pinnable(layers)) {
    if (layer.id === undefined) unnamed.push(layer.name);
    else if (counts.get(layer.id) !== 1) shared.push(layer.name);
  }
  const solid = contentLayers(layers).flatMap((layer) => (shownExtrusion(layer) ? [layer.name] : []));
  return { solid, unnamed, shared };
}

/** The layers to record now: the canvas's, then each recorded one it lost
 * whose pin a wire still names, kept as gone. A gone layer back in the
 * canvas gives its pin again. */
export function recordCanvasLayers(
  current: readonly CanvasPinLayer[],
  saved: readonly CanvasPinLayer[],
  wiredPins: ReadonlySet<string>,
): CanvasPinLayer[] {
  const present = new Set(current.map(canvasPinId));
  const gone = saved
    .filter((layer) => !present.has(canvasPinId(layer)) && wiredPins.has(canvasPinId(layer)))
    .map(({ id, name, kind }) => ({ id, name, kind, gone: true as const }));
  return [...current, ...gone];
}

/** The ids of the image layers whose pins on the node `nodeId` have a wire:
 * a run draws another picture in their place, so it never reads theirs. */
export function wiredImageLayers(
  edges: readonly { target: string; targetPort: string }[],
  nodeId: string,
): Set<string> {
  const ids = new Set<string>();
  for (const edge of edges) {
    const pin = edge.target === nodeId ? readCanvasPinId(edge.targetPort) : undefined;
    if (pin?.setting === "image") ids.add(pin.id);
  }
  return ids;
}

/** An empty optional picker supplies no image, through an adjustment or not.
 * Its wire still has a pin, but the canvas will draw the layer's own file
 * under its usual grant. */
export function replacedImageLayers(
  graph: Pick<FlowGraph, "nodes" | "edges">,
  nodeId: string,
  picked?: { has(id: string): boolean },
): Set<string> {
  const empty = new Set<string>();
  for (const node of graph.nodes) {
    if (node.type !== "loadImage" || node.config.optional !== "true" || node.config.imagePath || picked?.has(node.id))
      continue;
    if (!graph.edges.some((edge) => edge.target === node.id && edge.targetPort === "path")) empty.add(node.id);
  }
  return wiredImageLayers(
    graph.edges.filter((edge) => !empty.has(pictureSource(graph, edge.source))),
    nodeId,
  );
}

/** A wired image replaces only the image file. The layer's own LUTs
 * share its id and still apply to the replacement. */
export function canvasReadsForRun(
  reads: readonly CanvasLayerRead[],
  replaced?: ReadonlySet<string>,
): readonly CanvasLayerRead[] {
  if (!replaced?.size) return reads;
  return reads.filter(({ id, path }) => id === undefined || !replaced.has(id) || !imageMediaTypeForPath(path));
}

/** What the card says of the layers that give no pin, or nothing. */
export function describePinlessLayers({ solid, unnamed, shared }: PinlessLayers): string {
  const lines: string[] = [];
  if (solid.length === 1) lines.push(`${solid[0]} is 3D, so it has no pin.`);
  else if (solid.length > 1) lines.push(`${listed(solid)} are 3D, so they have no pins.`);
  if (unnamed.length === 1) lines.push(`${unnamed[0]} has no id, so it has no pin.`);
  else if (unnamed.length > 1) lines.push(`${listed(unnamed)} have no id, so they have no pins.`);
  if (shared.length > 0) lines.push(`${listed(shared)} share an id, so they have no pins.`);
  return lines.join(" ");
}

function listed(names: readonly string[]): string {
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}
