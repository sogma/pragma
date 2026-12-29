// A canvas change as the pane shows it: Original, the canvas as it was;
// Changes, the new one with each layer the change took out put back in its
// place and every change marked; Edited, the new one plain. Each stands in for
// the open canvas and takes no edit, so what is drawn is what was compared.
import type { CanvasLayer } from "../src/protocol/canvasFile.ts";
import {
  type CanvasChange,
  type CanvasContent,
  compareCanvases,
  type KeptCanvasEdit,
  matchLayers,
  shifted,
} from "../src/protocol/canvasMerge.ts";
import { layerNodes } from "./core/canvasLayerTree.ts";
import type { ProposalLine, ProposalShowing } from "./editProposal.ts";
import {
  CANVAS_FIELDS,
  fieldNames,
  type LayerFacts,
  type SaidChange,
  sayCanvas,
  sayLayer,
} from "./lib/canvasChangeText.ts";

export type LayerMarkKind = "added" | "changed" | "removed" | "kept";

/** What the change did to one layer. */
export interface LayerMark {
  readonly kind: LayerMarkKind;
  readonly said: readonly SaidChange[];
  /** A changed layer as it was, where it would lie on the canvas shown. */
  readonly was?: CanvasLayer;
}

export interface CanvasStandIn {
  readonly canvas: Omit<CanvasContent, "layers">;
  /** The layers as the list shows them, and as the stage draws them, a
   * removed one faint: alike in every place. */
  readonly layers: CanvasLayer[];
  readonly stage: CanvasLayer[];
  /** By the layer in `layers`. */
  readonly marks: ReadonlyMap<CanvasLayer, LayerMark>;
  /** The groups with a marked layer in them. */
  readonly holding: ReadonlySet<CanvasLayer>;
  /** What changed of the canvas itself. */
  readonly said: readonly SaidChange[];
  /** How far its layers lie from where Edited has them, which an infinite
   * canvas's refits move without moving anything on it. */
  readonly shift: { readonly x: number; readonly y: number };
  /** What the line picked in the chat names. */
  readonly picked?: CanvasLayer | "canvas";
}

export interface CanvasDrawing {
  readonly standIn: CanvasStandIn;
  /** The canvas's own line, then the layers' as the list shows them, then
   * what no layer shows. */
  readonly lines: ProposalLine[];
  readonly count: number;
}

/** What the canvas's own line is known by, where a layer's is by its id. */
export const CANVAS_TARGET = "canvas";

const FADED = 0.45;
const STILL = { x: 0, y: 0 };

type Changed = Extract<CanvasChange, { kind: "changed" }>;

// Whether a moved layer lies above or below where it did among the layers
// both canvases hold in its list.
function moveOf(
  { layer, was }: Changed,
  before: readonly CanvasLayer[],
  after: readonly CanvasLayer[],
  nowOf: ReadonlyMap<CanvasLayer, CanvasLayer>,
): SaidChange {
  const stayed = new Set(before.flatMap((each) => nowOf.get(each) ?? []).filter((each) => after.includes(each)));
  const from = before.slice(0, before.indexOf(was)).filter((each) => stayed.has(nowOf.get(each) ?? each)).length;
  const to = after.slice(0, after.indexOf(layer)).filter((each) => stayed.has(each)).length;
  return { label: "Order", to: to < from ? "Moved up" : "Moved down" };
}

const siblingsOf = (layers: readonly CanvasLayer[], layer: CanvasLayer): readonly CanvasLayer[] =>
  layerNodes(layers).reduce<readonly CanvasLayer[]>(
    (found, node) => (node.layer.kind === "group" && node.layer.layers.includes(layer) ? node.layer.layers : found),
    layers,
  );

const groupName = (layers: readonly CanvasLayer[], layer: CanvasLayer): string =>
  layerNodes(layers).find((node) => node.layer.kind === "group" && node.layer.layers.includes(layer))?.layer.name ??
  "None";

function fade(layer: CanvasLayer): CanvasLayer {
  // An adjustment reaches past its own box, so one taken out draws nothing.
  return layer.kind === "adjustment" ? { ...layer, hidden: true } : { ...layer, opacity: layer.opacity * FADED };
}

// Named one by one: a parsed canvas carries its text and source besides, and
// what isn't set must unset the open canvas's own.
const contentOf = ({ metadata, width, height, ppi, infinite, light }: CanvasContent): CanvasStandIn["canvas"] => ({
  metadata,
  width,
  height,
  ppi,
  infinite,
  light,
});

const plain = (canvas: CanvasContent, shift = STILL): CanvasStandIn => ({
  canvas: contentOf(canvas),
  layers: [...canvas.layers],
  stage: [...canvas.layers],
  marks: new Map(),
  holding: new Set(),
  said: [],
  shift,
});

export interface DrawnChange {
  was: CanvasContent;
  now: CanvasContent;
  /** Which layer of `now` each of `was` is, where more is known of it than
   * their ids say. */
  nowOf?: ReadonlyMap<CanvasLayer, CanvasLayer>;
  /** What stayed the user's, on `was`. */
  kept?: readonly KeptCanvasEdit[];
}

/** Draws the change from `was` to `now` as `showing`, line `current` of it
 * picked. */
export function canvasDrawing(
  { was, now, nowOf = matchLayers(was.layers, now.layers), kept = [] }: DrawnChange,
  showing: ProposalShowing,
  facts: LayerFacts,
  current = -1,
): CanvasDrawing {
  const { changes, shift } = compareCanvases(was, now, nowOf);
  const lies = (layer: CanvasLayer): CanvasLayer => (shift.x || shift.y ? shifted([layer], shift)[0] : layer);

  // ---- What each layer's change says ----

  const marks = new Map<CanvasLayer, LayerMark>();
  const removed = new Set<CanvasLayer>();
  const own: SaidChange[] = [];
  for (const change of changes) {
    if (change.kind === "added") marks.set(change.layer, { kind: "added", said: [] });
    else if (change.kind === "removed") removed.add(change.was);
    else if (change.kind === "canvas") own.push(...sayCanvas(was, now, change.field));
    else {
      const before = lies(change.was);
      const said = sayLayer(before, change.layer, change.keys, facts);
      if (change.moved === "group") {
        const [from, to] = [groupName(was.layers, change.was), groupName(now.layers, change.layer)];
        said.push({ label: "Group", from, to });
      } else if (change.moved) {
        said.push(moveOf(change, siblingsOf(was.layers, change.was), siblingsOf(now.layers, change.layer), nowOf));
      }
      if (said.length) marks.set(change.layer, { kind: "changed", said, was: before });
    }
  }
  const others: ProposalLine[] = [];
  let ownKept = false;
  for (const edit of kept) {
    if (edit.kind === "canvas") {
      own.push({ label: CANVAS_FIELDS[edit.field], to: "Yours kept", kept: true });
      ownKept = true;
      continue;
    }
    const layer = nowOf.get(edit.layer);
    if (edit.kind === "gone" || !layer) {
      others.push({ name: edit.layer.name, kind: "kept", said: "removed by you" });
      continue;
    }
    const stayed: SaidChange =
      edit.kind === "layer"
        ? { label: "Kept", to: "You changed it", kept: true }
        : { label: edit.kind === "place" ? "Order" : fieldNames(edit.keys).join(", "), to: "Yours kept", kept: true };
    const mark = marks.get(layer);
    marks.set(layer, { ...mark, kind: "kept", said: [...(mark?.said ?? []), stayed] });
  }

  // ---- The layers with the removed ones put back ----

  const shownOf = new Map<CanvasLayer, CanvasLayer>();
  const shownMarks = new Map<CanvasLayer, LayerMark>();
  const gone = (layer: CanvasLayer): CanvasLayer => {
    const back =
      layer.kind === "group"
        ? { ...layer, layers: layer.layers.filter((each) => removed.has(each)).map(gone) }
        : { ...lies(layer) };
    shownMarks.set(back, { kind: "removed", said: [] });
    return back;
  };
  const wasOf = new Map([...nowOf].map(([before, after]) => [after, before]));
  const shown = (layer: CanvasLayer): CanvasLayer => {
    const before = wasOf.get(layer);
    const copy =
      layer.kind === "group"
        ? { ...layer, layers: placed(layer.layers, before?.kind === "group" ? before.layers : []) }
        : { ...layer };
    const mark = marks.get(layer);
    if (mark) shownMarks.set(copy, mark);
    shownOf.set(layer, copy);
    return copy;
  };
  // Each removed layer goes after the one it followed, or the nearest above
  // that still lies in the list.
  function placed(after: readonly CanvasLayer[], before: readonly CanvasLayer[]): CanvasLayer[] {
    const list = after.map(shown);
    let last: CanvasLayer | undefined;
    for (const layer of before) {
      if (removed.has(layer)) {
        const back = gone(layer);
        list.splice(last ? list.indexOf(last) + 1 : 0, 0, back);
        last = back;
        continue;
      }
      const there = shownOf.get(nowOf.get(layer) ?? layer);
      if (there && list.includes(there)) last = there;
    }
    return list;
  }
  const layers = placed(now.layers, was.layers);

  // ---- The chat card's lines ----

  const lines: ProposalLine[] = [];
  const targets: (CanvasLayer | "canvas")[] = [];
  const line = (name: string, kind: LayerMarkKind, said: readonly SaidChange[], target: string) => {
    const changed = said.filter((each) => !each.kept);
    const [one] = changed;
    const words =
      kind === "kept"
        ? changed.length > 0
          ? "changed, yours kept"
          : "yours kept"
        : !one
          ? kind
          : changed.length > 1
            ? changed.map(({ label }) => label).join(", ")
            : one.from === undefined
              ? one.to.toLowerCase()
              : `${one.from} → ${one.to}`;
    const alone = said.length === 1 && said[0].label !== "Kept";
    lines.push({ name: alone ? `${name} · ${said[0].label}` : name, kind, said: words, target });
  };
  if (own.length) {
    line("Canvas", ownKept ? "kept" : "changed", own, CANVAS_TARGET);
    targets.push("canvas");
  }
  const nodes = layerNodes(layers);
  for (const { layer } of nodes) {
    const mark = shownMarks.get(layer);
    if (!mark) continue;
    line(layer.name, mark.kind, mark.said, layer.id ?? layer.name);
    targets.push(layer);
  }
  lines.push(...others);
  const drawn = { lines, count: lines.filter(({ kind }) => kind !== "kept").length };
  if (showing === "original") return { ...drawn, standIn: plain(was, { x: -shift.x, y: -shift.y }) };
  if (showing === "edited") return { ...drawn, standIn: plain(now) };

  const holding = new Set(
    nodes.flatMap(({ layer }) =>
      layer.kind === "group" && layerNodes(layer.layers).some((node) => shownMarks.has(node.layer)) ? [layer] : [],
    ),
  );
  const staged = (list: readonly CanvasLayer[]): CanvasLayer[] =>
    list.map((layer) => {
      if (shownMarks.get(layer)?.kind === "removed") return fade(layer);
      return layer.kind === "group" ? { ...layer, layers: staged(layer.layers) } : layer;
    });
  return {
    ...drawn,
    standIn: {
      canvas: contentOf(now),
      layers,
      stage: staged(layers),
      marks: shownMarks,
      holding,
      said: own,
      shift: STILL,
      picked: targets[current],
    },
  };
}
