// A canvas's layers as the editor walks and changes them: a tree, groups
// holding their own layers, each place a path of indexes from the top of the
// canvas. Every change returns new lists and keeps every layer it didn't
// touch, so a save patches only what changed.
import type { BlendMode, CanvasFillLayer, CanvasGroup, CanvasLayer } from "../../src/protocol/canvasFile.ts";
import { copyName, entryNameKey } from "../../src/protocol/entryName.ts";

export type LayerPath = readonly number[];

/** A layer by its id, and by its place for one with no id or gone since. */
export interface LayerSpot {
  id?: string;
  at: LayerPath;
}

/** A layer with where it sits: its path and how many groups hold it. */
export interface LayerNode {
  layer: CanvasLayer;
  path: LayerPath;
  depth: number;
}

/** Every layer, each group before its own layers, as the list shows them;
 * a group `folded` names keeps its layers out. */
export function layerNodes(
  layers: readonly CanvasLayer[],
  folded: (group: CanvasGroup) => boolean = () => false,
  parent: LayerPath = [],
): LayerNode[] {
  return layers.flatMap((layer, index) => {
    const path = [...parent, index];
    const node = { layer, path, depth: parent.length };
    if (layer.kind !== "group" || folded(layer)) return [node];
    return [node, ...layerNodes(layer.layers, folded, path)];
  });
}

export function layerAtPath(layers: readonly CanvasLayer[], path: LayerPath): CanvasLayer | undefined {
  let list = layers;
  let found: CanvasLayer | undefined;
  for (const index of path) {
    found = list[index];
    if (!found) return undefined;
    list = found.kind === "group" ? found.layers : [];
  }
  return found;
}

/** Whether a layer fills the canvas, with no box of its own. */
export function isFillLayer(layer: CanvasLayer | undefined): layer is CanvasFillLayer {
  return layer?.kind === "gradient" || layer?.kind === "solid";
}

/** Whether `layer` shows anything by itself. An adjustment only changes what
 * lies beneath it. */
export function showsAlone(layer: CanvasLayer): boolean {
  if (layer.hidden || layer.kind === "adjustment" || layer.kind === "unsupported") return false;
  return layer.kind !== "group" || layer.layers.some(showsAlone);
}

export function hasUnsupportedLayer(layer: CanvasLayer): boolean {
  return layer.kind === "unsupported" || (layer.kind === "group" && layer.layers.some(hasUnsupportedLayer));
}

/** The label color of the nearest colored group around `path`. */
export function groupLabelColor(layers: readonly CanvasLayer[], path: LayerPath): string | undefined {
  let list = layers;
  let color: string | undefined;
  for (const index of path.slice(0, -1)) {
    const group = list[index];
    if (group?.kind !== "group") break;
    color = group.labelColor ?? color;
    list = group.layers;
  }
  return color;
}

export function samePath(a: LayerPath | undefined, b: LayerPath | undefined): boolean {
  return a !== undefined && b !== undefined && a.length === b.length && a.every((index, at) => index === b[at]);
}

export function sameSpot(a: LayerSpot, b: LayerSpot): boolean {
  return a.id === undefined && b.id === undefined ? samePath(a.at, b.at) : a.id === b.id;
}

/** Whether `path` is `within` or one of the layers inside it. */
export function isWithin(path: LayerPath, within: LayerPath): boolean {
  return within.length <= path.length && within.every((index, at) => index === path[at]);
}

// The list at `parent`, changed by `change`, with each group above it copied.
function changeList(
  layers: readonly CanvasLayer[],
  parent: LayerPath,
  change: (list: CanvasLayer[]) => void,
): CanvasLayer[] {
  const next = [...layers];
  if (parent.length === 0) {
    change(next);
    return next;
  }
  const [index, ...rest] = parent;
  const group = next[index];
  if (group?.kind !== "group") throw new Error(`No group at ${parent.join(".")}`);
  next[index] = { ...group, layers: changeList(group.layers, rest, change) };
  return next;
}

export function replaceAt(
  layers: readonly CanvasLayer[],
  path: LayerPath,
  layer: CanvasLayer,
  count = 1,
): CanvasLayer[] {
  return changeList(layers, path.slice(0, -1), (list) => {
    list.splice(path[path.length - 1], count, layer);
  });
}

export function removeAt(layers: readonly CanvasLayer[], path: LayerPath): CanvasLayer[] {
  return changeList(layers, path.slice(0, -1), (list) => {
    list.splice(path[path.length - 1], 1);
  });
}

/** `layer` put at `path`, the layers from there on moving down one. */
export function insertAt(layers: readonly CanvasLayer[], path: LayerPath, layer: CanvasLayer): CanvasLayer[] {
  return changeList(layers, path.slice(0, -1), (list) => {
    list.splice(path[path.length - 1], 0, layer);
  });
}

// `path` with its step in the list holding `changed` moved by `by`, where it
// passes through that list at all.
function stepped(path: LayerPath, changed: LayerPath, by: 1 | -1, moves: (step: number) => boolean): LayerPath {
  const last = changed.length - 1;
  if (path.length <= last || !isWithin(path, changed.slice(0, last)) || !moves(path[last])) return path;
  return path.map((index, at) => (at === last ? index + by : index));
}

/** Where the place `path` names is once the layer at `removed` is taken out. */
export function afterRemoval(path: LayerPath, removed: LayerPath): LayerPath {
  return stepped(path, removed, -1, (step) => step > removed[removed.length - 1]);
}

/** Where the layer at `path` is once another is put at `added`. */
export function afterInsertion(path: LayerPath, added: LayerPath): LayerPath {
  return stepped(path, added, 1, (step) => step >= added[added.length - 1]);
}

/** The layer at `from` moved to `to`, a place counted before it was taken
 * out; the place it lands at. */
export function moveLayer(
  layers: readonly CanvasLayer[],
  from: LayerPath,
  to: LayerPath,
): { layers: CanvasLayer[]; at: LayerPath } {
  const moved = layerAtPath(layers, from);
  if (!moved || isWithin(to, from)) return { layers: [...layers], at: from };
  const at = afterRemoval(to, from);
  return { layers: insertAt(removeAt(layers, from), at, moved), at };
}

/** A copy of `layer`, its groups' layers too, written as new elements,
 * each given a new id. */
export function freshCopy(layer: CanvasLayer): CanvasLayer {
  if (layer.kind === "unsupported") throw new Error("Can't give an unsupported layer a new ID.");
  const { key: _key, id: _id, ...rest } = layer;
  return rest.kind === "group" ? { ...rest, layers: rest.layers.map(freshCopy) } : rest;
}

/** Insert one block of copies above the first selected sibling in each
 * group. A selected group already brings all its children with it. */
export function duplicateLayers(layers: readonly CanvasLayer[], paths: readonly LayerPath[]) {
  const taken = new Set(layerNodes(layers).map(({ layer }) => entryNameKey(layer.name)));
  const picked = new Set(paths.map((at) => layerAtPath(layers, at)));
  const copies: LayerPath[] = [];
  for (const layer of picked) {
    if (layer && hasUnsupportedLayer(layer)) return { layers: [...layers], copies };
  }
  function duplicate(list: readonly CanvasLayer[], parent: LayerPath): CanvasLayer[] {
    const siblings = list.filter((layer) => picked.has(layer));
    const next: CanvasLayer[] = [];
    for (const layer of list) {
      if (layer === siblings[0]) {
        for (const source of siblings) {
          const name = copyName(source.name, "", taken);
          taken.add(entryNameKey(name));
          copies.push([...parent, next.length]);
          next.push({ ...freshCopy(source), name });
        }
      }
      if (layer.kind === "group" && !picked.has(layer)) {
        const before = copies.length;
        const children = duplicate(layer.layers, [...parent, next.length]);
        next.push(copies.length === before ? layer : { ...layer, layers: children });
      } else next.push(layer);
    }
    return next;
  }
  return { layers: duplicate(layers, []), copies };
}

/** The blend modes as a picker groups them. */
export const BLEND_GROUPS: readonly (readonly [string, readonly (readonly [BlendMode, string])[]])[] = [
  ["Normal", [["normal", "Normal"]]],
  [
    "Darken",
    [
      ["darken", "Darken"],
      ["multiply", "Multiply"],
      ["color-burn", "Color burn"],
    ],
  ],
  [
    "Lighten",
    [
      ["lighten", "Lighten"],
      ["screen", "Screen"],
      ["color-dodge", "Color dodge"],
      ["plus-lighter", "Linear dodge (Add)"],
    ],
  ],
  [
    "Contrast",
    [
      ["overlay", "Overlay"],
      ["soft-light", "Soft light"],
      ["hard-light", "Hard light"],
    ],
  ],
  [
    "Inversion",
    [
      ["difference", "Difference"],
      ["exclusion", "Exclusion"],
    ],
  ],
  [
    "Component",
    [
      ["hue", "Hue"],
      ["saturation", "Saturation"],
      ["color", "Color"],
      ["luminosity", "Luminosity"],
    ],
  ],
];

export function blendName(blend: BlendMode | undefined): string {
  const mode = blend ?? "normal";
  return BLEND_GROUPS.flatMap(([, modes]) => modes).find(([value]) => value === mode)?.[1] ?? mode;
}
