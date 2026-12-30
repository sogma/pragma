// How a change made from one read of a canvas lands on the canvas as it is
// now: a three-way merge of the canvas read (`base`), the changed canvas
// (`theirs`) and the live one (`live`), and what tells two canvases apart.
//
// The live canvas's later edit wins. A value both changed keeps the live one;
// a layer the live canvas touched since the read stays, though `theirs`
// removed it; one the live canvas removed stays removed. One it locked since
// takes nothing of the change.
//
// A layer is known by its id. One without an id of its own (none, or one
// another layer repeats) is known by its kind and name, in order.
import { extrusionOf, SHAPE_SOLID_FIELDS } from "./canvasExtrusion.ts";
import type { CanvasFile, CanvasGroup, CanvasLayer } from "./canvasFile.ts";
import { movedMask } from "./canvasMask.ts";
import { SHAPE_SETTINGS } from "./canvasShape.ts";
import { decide, keysOf, same } from "./mergeValues.ts";

/** What two canvases are compared by. */
export type CanvasContent = Pick<CanvasFile, "metadata" | "width" | "height" | "ppi" | "infinite" | "light" | "layers">;

/** A setting of the canvas itself, merged on its own. */
export type CanvasField = "size" | "ppi" | "extent" | "light" | "metadata";

/** One way a canvas differs from the one it was. `keys` are the layer's
 * fields that differ; `moved`, that it lies in another group or order. */
export type CanvasChange =
  | { kind: "added"; layer: CanvasLayer }
  | { kind: "removed"; was: CanvasLayer }
  | { kind: "changed"; layer: CanvasLayer; was: CanvasLayer; keys: string[]; moved?: "group" | "order" }
  | { kind: "canvas"; field: CanvasField };

export interface CanvasComparison {
  /** The changed and added layers in list order, then the removed ones. */
  changes: CanvasChange[];
  /** How far an infinite canvas's refits moved every layer, which counts as
   * no change to any of them. */
  shift: { x: number; y: number };
}

/** What the live canvas kept over the change. `layer`: one the change
 * removed, touched since the read. `gone`: one the change changes, removed
 * since. `place`: a layer both moved. */
export type KeptCanvasEdit =
  | { kind: "value"; layer: CanvasLayer; keys: string[] }
  | { kind: "layer"; layer: CanvasLayer }
  | { kind: "gone"; layer: CanvasLayer }
  | { kind: "place"; layer: CanvasLayer }
  | { kind: "canvas"; field: CanvasField };

export interface CanvasMerge {
  /** Its layers keep the live ones' `key`, so a save patches their elements.
   * An added layer has no key and no id: the save gives it one. */
  canvas: CanvasContent;
  changes: CanvasChange[];
  kept: KeptCanvasEdit[];
  /** Each live layer that stays, and the one it is in `canvas`. */
  nowOf: ReadonlyMap<CanvasLayer, CanvasLayer>;
}

const kindOf = (layer: CanvasLayer): string => layer.kind ?? "image";

const everyLayer = (layers: readonly CanvasLayer[]): CanvasLayer[] =>
  layers.flatMap((layer) => (layer.kind === "group" ? [layer, ...everyLayer(layer.layers)] : [layer]));

function inverse<T>(map: ReadonlyMap<T, T>): Map<T, T> {
  return new Map([...map].map(([from, to]) => [to, from]));
}

// ---- Which layer is which ----

function soleIds(layers: readonly CanvasLayer[]): Map<string, CanvasLayer> {
  const counts = new Map<string, number>();
  for (const { id } of layers) if (id !== undefined) counts.set(id, (counts.get(id) ?? 0) + 1);
  return new Map(
    layers.flatMap((layer) => (layer.id !== undefined && counts.get(layer.id) === 1 ? [[layer.id, layer]] : [])),
  );
}

/** Each layer of `was` and the layer of `now` it is, where `now` has it. */
export function matchLayers(was: readonly CanvasLayer[], now: readonly CanvasLayer[]): Map<CanvasLayer, CanvasLayer> {
  const [before, after] = [everyLayer(was), everyLayer(now)];
  const [beforeIds, afterIds] = [soleIds(before), soleIds(after)];
  const matched = new Map<CanvasLayer, CanvasLayer>();
  for (const [id, layer] of beforeIds) {
    const found = afterIds.get(id);
    if (found && kindOf(found) === kindOf(layer)) matched.set(layer, found);
  }
  const taken = new Set(matched.values());
  const unnamed = after.filter((layer) => !taken.has(layer));
  for (const layer of before) {
    if (matched.has(layer)) continue;
    const at = unnamed.findIndex(
      (each) =>
        kindOf(each) === kindOf(layer) &&
        each.name === layer.name &&
        !(beforeIds.get(layer.id ?? "") === layer && afterIds.get(each.id ?? "") === each),
    );
    if (at >= 0) matched.set(layer, unnamed.splice(at, 1)[0]);
  }
  return matched;
}

// ---- What a layer sets ----

const OWN_KEYS = new Set(["kind", "key", "id", "layers"]);
const SHARED_KEYS = new Set(["name", "opacity", "blend", "hidden", "locked", "labelColor", "mask"]);
const PLACE = ["x", "y"];
const SIZE = ["width", "height"];
const SNAPSHOT = ["snapshot", "mark"];
const OBJECT = ["model", "view", "light", "unlit", "shine", "groundShadow", ...SIZE, "rotation", ...SNAPSHOT];
const SCALING = [...SIZE, "replacementFit", "replacementAlign", "scaleX", "scaleY", "scaleCanvas"];
const SOURCE = ["src", "srcDigest"];
const FONT = ["font", "fontFamily"];
const TYPE = ["text", ...FONT, "weight", "thicken", "size", "lineHeight", "tracking", "width", "color", "align"];
const SOLID_SHAPE = ["extrusion", "rotation", ...SHAPE_SOLID_FIELDS];
// Values that mean something only together, merged as one.
const COUPLED: Record<string, readonly (readonly string[])[]> = {
  image: [PLACE, SOURCE, SCALING],
  text: [PLACE, FONT],
  // A snapshot must stay with everything it shows.
  object: [PLACE, OBJECT],
  solidImage: [PLACE, ["extrusion", "src", "rotation", ...SCALING]],
  solidText: [PLACE, ["extrusion", "rotation", ...TYPE]],
  solidShape: [PLACE, SOLID_SHAPE],
  shape: [PLACE, SIZE, ["shape", ...new Set(Object.values(SHAPE_SETTINGS).flat())]],
  // A line's ends or a path's points. Moving one moves the box around them
  // all, so half of each edit would put them where neither had them.
  drawn: [[...PLACE, ...SIZE, "shape", "direction", "path"]],
  solidDrawn: [[...PLACE, ...SOLID_SHAPE]],
};
const isDrawn = (layer: CanvasLayer) => layer.kind === "shape" && (layer.shape === "line" || layer.shape === "path");
const solidKind = (layer: CanvasLayer) =>
  layer.kind === "text" ? "solidText" : layer.kind === "shape" ? "solidShape" : "solidImage";

function mergeKind(layers: readonly CanvasLayer[]): string {
  const solid = layers.some(extrusionOf);
  if (layers.some(isDrawn)) return solid ? "solidDrawn" : "drawn";
  return solid ? solidKind(layers[0]) : kindOf(layers[0]);
}

type Fields = Record<string, unknown>;
const fieldsOf = (layer: CanvasLayer): Fields => layer as unknown as Fields;

// A layer's fields as the merge decides on them, each a list of keys. An
// adjustment's look is one value: another look has other keys.
function units(layers: readonly CanvasLayer[]): string[][] {
  const keys = keysOf(layers).filter((key) => !OWN_KEYS.has(key));
  const kind = mergeKind(layers);
  const coupled = kind === "adjustment" ? [keys.filter((key) => !SHARED_KEYS.has(key))] : (COUPLED[kind] ?? []);
  const alone = keys.filter((key) => !coupled.some((unit) => unit.includes(key)));
  return [...coupled.map((unit) => [...unit]), ...alone.map((key) => [key])];
}

const pick = (layer: CanvasLayer, keys: readonly string[]): Fields =>
  Object.fromEntries(keys.map((key) => [key, fieldsOf(layer)[key]]));

// The fields that differ. A fitted image's own size is read from its file on
// every save, so it alone is no change to the layer.
function changedKeys(was: CanvasLayer, now: CanvasLayer): string[] {
  const fitted = "replacementFit" in was && was.replacementFit && "replacementFit" in now && now.replacementFit;
  return units([was, now])
    .flat()
    .filter((key) => !same(fieldsOf(was)[key], fieldsOf(now)[key]) && !(fitted && SIZE.includes(key)));
}

// ---- Where a layer lies ----

function parentsOf(layers: readonly CanvasLayer[]): Map<CanvasLayer, CanvasGroup | undefined> {
  const parents = new Map<CanvasLayer, CanvasGroup | undefined>();
  const walk = (list: readonly CanvasLayer[], parent?: CanvasGroup) => {
    for (const layer of list) {
      parents.set(layer, parent);
      if (layer.kind === "group") walk(layer.layers, layer);
    }
  };
  walk(layers);
  return parents;
}

// The places in `order` of one of its longest rising runs.
function longestRise(order: readonly number[]): Set<number> {
  const best = order.map(() => ({ length: 1, from: -1 }));
  order.forEach((value, at) => {
    for (let before = 0; before < at; before++) {
      if (order[before] < value && best[before].length >= best[at].length) {
        best[at] = { length: best[before].length + 1, from: before };
      }
    }
  });
  let at = best.reduce((top, each, index) => (each.length > (best[top]?.length ?? 0) ? index : top), -1);
  const rise = new Set<number>();
  for (; at >= 0; at = best[at].from) rise.add(at);
  return rise;
}

// The layers of `now` that lie elsewhere than in `was`: in another group, or
// past the fewest layers whose moving gives the new order.
function movedLayers(
  was: readonly CanvasLayer[],
  now: readonly CanvasLayer[],
  nowOf: ReadonlyMap<CanvasLayer, CanvasLayer>,
): Map<CanvasLayer, "group" | "order"> {
  const [wasOf, wasParents] = [inverse(nowOf), parentsOf(was)];
  const moved = new Map<CanvasLayer, "group" | "order">();
  const walk = (list: readonly CanvasLayer[], parent?: CanvasGroup) => {
    const stayed: { layer: CanvasLayer; at: number }[] = [];
    for (const layer of list) {
      const before = wasOf.get(layer);
      if (before) {
        const home = wasParents.get(before);
        if ((home && nowOf.get(home)) !== parent || (home === undefined) !== (parent === undefined)) {
          moved.set(layer, "group");
        } else stayed.push({ layer, at: (home?.layers ?? was).indexOf(before) });
      }
      if (layer.kind === "group") walk(layer.layers, layer);
    }
    const kept = longestRise(stayed.map(({ at }) => at));
    stayed.forEach(({ layer }, index) => {
      if (!kept.has(index)) moved.set(layer, "order");
    });
  };
  walk(now);
  return moved;
}

// ---- Locks ----

// Each layer a lock holds, and the outermost locked one around it or itself:
// a group's lock holds every layer in it.
function lockHolders(layers: readonly CanvasLayer[]): Map<CanvasLayer, CanvasLayer> {
  const holders = new Map<CanvasLayer, CanvasLayer>();
  const walk = (list: readonly CanvasLayer[], around?: CanvasLayer) => {
    for (const layer of list) {
      const holder = around ?? (layer.locked ? layer : undefined);
      if (holder) holders.set(layer, holder);
      if (layer.kind === "group") walk(layer.layers, holder);
    }
  };
  walk(layers);
  return holders;
}

// Whether a field changed only as a snapshot does that follows its model, its
// image or the canvas's light.
function isRedrawn(was: CanvasLayer, now: CanvasLayer, key: string): boolean {
  if (was.kind === "object") return SNAPSHOT.includes(key);
  const [before, after] = [extrusionOf(was), extrusionOf(now)];
  if (key !== "extrusion" || !before || !after) return false;
  const { snapshot, mark, box } = after;
  return same({ ...before, snapshot, mark, box }, after);
}

/** The locked layers and groups of `was` that `now` doesn't leave as they
 * were, its lock, its group and whether it shows included. Other layers may
 * be added, or moved past a locked one, but none into a locked group. A
 * locked layer's snapshot may change, as it follows what it shows and the
 * canvas's light. */
export function brokenLocks(was: readonly CanvasLayer[], now: readonly CanvasLayer[]): CanvasLayer[] {
  const holders = lockHolders(was);
  if (holders.size === 0) return [];
  const nowOf = matchLayers(was, now);
  const wasOf = inverse(nowOf);
  const [wasParents, nowParents] = [parentsOf(was), parentsOf(now)];
  const order = new Map(everyLayer(now).map((layer, at) => [layer, at]));
  const hides = (layer: CanvasLayer | undefined, parents: ReadonlyMap<CanvasLayer, CanvasGroup | undefined>): boolean =>
    layer !== undefined && (layer.hidden === true || hides(parents.get(layer), parents));
  // How far down each list its locked layers reach so far.
  const reached = new Map<CanvasGroup | undefined, number>();
  const broken = new Set<CanvasLayer>();
  for (const [layer, holder] of holders) {
    const after = nowOf.get(layer);
    const home = wasParents.get(layer);
    const at = after ? (order.get(after) ?? 0) : 0;
    const stays =
      after !== undefined &&
      changedKeys(layer, after).every((key) => isRedrawn(layer, after, key)) &&
      (home === undefined || nowOf.has(home)) &&
      nowParents.get(after) === (home && nowOf.get(home)) &&
      hides(layer, wasParents) === hides(after, nowParents) &&
      at >= (reached.get(home) ?? 0);
    if (!stays) broken.add(holder);
    reached.set(home, Math.max(at, reached.get(home) ?? 0));
  }
  for (const [layer, parent] of nowParents) {
    const home = parent && wasOf.get(parent);
    const holder = home && holders.get(home);
    const before = wasOf.get(layer);
    if (holder && !(before && wasParents.get(before) === home)) broken.add(holder);
  }
  return [...broken];
}

/** A change to a layer in 3D that takes a host that draws 3D: an object or an
 * extrusion that is new, one its snapshot may no longer show, or an object
 * that is none any more. */
export interface ObjectToDraw {
  layer: CanvasLayer;
  how: "added" | "changed" | "converted";
}

export function objectsToDraw(was: readonly CanvasLayer[], now: readonly CanvasLayer[]): ObjectToDraw[] {
  const wasOf = inverse(matchLayers(was, now));
  const objects = new Set(everyLayer(was).flatMap(({ kind, id }) => (kind === "object" && id ? [id] : [])));
  return everyLayer(now).flatMap((layer): ObjectToDraw[] => {
    if (layer.kind !== "object" && layer.id !== undefined && objects.has(layer.id))
      return [{ layer, how: "converted" }];
    const before = wasOf.get(layer);
    const how = layer.kind === "object" ? objectChange(before, layer) : extrusionChange(before, layer);
    return how ? [{ layer, how }] : [];
  });
}

function objectChange(was: CanvasLayer | undefined, now: CanvasLayer): ObjectToDraw["how"] | undefined {
  if (!was) return "added";
  return changedKeys(was, now).some((key) => OBJECT.includes(key)) ? "changed" : undefined;
}

// One switched off draws its layer flat, so what that layer shows may change.
// Switched on, it needs a snapshot that shows what the layer has become.
function extrusionChange(was: CanvasLayer | undefined, now: CanvasLayer): ObjectToDraw["how"] | undefined {
  const [before, after] = [was && extrusionOf(was), extrusionOf(now)];
  if (!after) return undefined;
  if (!was || !before) return "added";
  if (!same({ ...before, hidden: after.hidden }, after)) return "changed";
  if (after.hidden) return undefined;
  const [, solid] = COUPLED[solidKind(now)];
  return before.hidden || changedKeys(was, now).some((key) => solid.includes(key)) ? "changed" : undefined;
}

// ---- An infinite canvas's frame ----

const isPlaced = (layer: CanvasLayer): layer is Extract<CanvasLayer, { x: number }> => "x" in layer;

interface Shift {
  x: number;
  y: number;
}

function mostOf(shifts: readonly Shift[]): Shift | undefined {
  const counts = new Map<string, { shift: Shift; count: number }>();
  for (const shift of shifts) {
    const key = `${shift.x},${shift.y}`;
    counts.set(key, { shift, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  return [...counts.values()].find(({ count }) => count * 2 > shifts.length)?.shift;
}

// How far most layers moved alike, on canvases whose bounds start at 0, 0
// wherever their layers lie. `anchored` goes by the locked layers first: an
// assistant never moves one, so where it moved most of the others alike, the
// locked ones still tell that the canvas stayed.
function shiftBetween(
  was: CanvasContent,
  now: CanvasContent,
  nowOf: ReadonlyMap<CanvasLayer, CanvasLayer>,
  anchored: boolean,
): Shift {
  if (!was.infinite || !now.infinite) return { x: 0, y: 0 };
  const [wasHeld, nowHeld] = [lockHolders(was.layers), lockHolders(now.layers)];
  const moves = [...nowOf].flatMap(([before, after]) =>
    isPlaced(before) && isPlaced(after)
      ? [{ x: after.x - before.x, y: after.y - before.y, held: wasHeld.has(before) && nowHeld.has(after) }]
      : [],
  );
  const { x, y } = (anchored && mostOf(moves.filter(({ held }) => held))) || mostOf(moves) || { x: 0, y: 0 };
  return { x, y };
}

/** The layers moved by `x`, `y`, those in groups and every mask too. */
export function shifted(layers: readonly CanvasLayer[], by: { x: number; y: number }): CanvasLayer[] {
  return layers.map((layer) => {
    const moved = laidAt(layer, by);
    return moved.kind === "group" ? { ...moved, layers: shifted(moved.layers, by) } : moved;
  });
}

function laidAt(layer: CanvasLayer, by: { x: number; y: number }): CanvasLayer {
  const placed = isPlaced(layer) ? { ...layer, x: layer.x + by.x, y: layer.y + by.y } : layer;
  return placed.mask ? { ...placed, mask: movedMask(placed.mask, by) } : placed;
}

// ---- Comparing ----

const sizeOf = ({ width, height }: CanvasContent) => ({ width, height });

const FIELDS: Record<CanvasField, (canvas: CanvasContent) => unknown> = {
  size: sizeOf,
  ppi: ({ ppi }) => ppi,
  extent: ({ infinite }) => infinite === true,
  light: ({ light }) => light,
  metadata: ({ metadata }) => metadata,
};

/** What `now` changes of `was`. `nowOf` says which layer is which where the
 * caller knows better than the ids do. */
export function compareCanvases(
  was: CanvasContent,
  now: CanvasContent,
  nowOf: ReadonlyMap<CanvasLayer, CanvasLayer> = matchLayers(was.layers, now.layers),
): CanvasComparison {
  const wasOf = inverse(nowOf);
  const moved = movedLayers(was.layers, now.layers, nowOf);
  const shift = shiftBetween(was, now, nowOf, true);
  const changes: CanvasChange[] = [];
  for (const layer of everyLayer(now.layers)) {
    const before = wasOf.get(layer);
    if (!before) {
      changes.push({ kind: "added", layer });
      continue;
    }
    const lies = laidAt(before, shift);
    const keys = changedKeys(lies, layer);
    const place = moved.get(layer);
    if (keys.length || place) {
      changes.push({ kind: "changed", layer, was: before, keys, ...(place && { moved: place }) });
    }
  }
  for (const layer of everyLayer(was.layers)) if (!nowOf.has(layer)) changes.push({ kind: "removed", was: layer });
  for (const field of ["size", "ppi", "extent", "light", "metadata"] as const) {
    // An infinite canvas's size follows its layers.
    if (field === "size" && was.infinite && now.infinite) continue;
    if (!same(FIELDS[field](was), FIELDS[field](now))) changes.push({ kind: "canvas", field });
  }
  return { changes, shift };
}

// ---- Merging ----

// A layer of the merged canvas, while its place is still being decided.
interface Place {
  layer: CanvasLayer;
  live: boolean;
  parent?: Place;
  children: Place[];
}

const isInside = (place: Place | undefined, within: Place): boolean =>
  place !== undefined && (place === within || isInside(place.parent, within));

export function mergeCanvasChange(read: CanvasContent, changed: CanvasContent, live: CanvasContent): CanvasMerge {
  // On an infinite canvas all three are read in the live one's own frame.
  const moves = shiftBetween(read, live, matchLayers(read.layers, live.layers), false);
  const own = shiftBetween(read, changed, matchLayers(read.layers, changed.layers), true);
  const base = { ...read, layers: shifted(read.layers, moves) };
  const theirs = { ...changed, layers: shifted(changed.layers, { x: moves.x - own.x, y: moves.y - own.y }) };

  const [theirOf, liveOf] = [matchLayers(base.layers, theirs.layers), matchLayers(base.layers, live.layers)];
  const [baseOfTheirs, baseOfLive] = [inverse(theirOf), inverse(liveOf)];
  const theirMoves = movedLayers(base.layers, theirs.layers, theirOf);
  const liveMoves = movedLayers(base.layers, live.layers, liveOf);
  const kept: KeptCanvasEdit[] = [];
  const [baseHeld, liveHeld] = [lockHolders(base.layers), lockHolders(live.layers)];
  // Locked since the read. One locked at the read is the change's own to undo.
  const isHeld = (layer: CanvasLayer): boolean => {
    const before = baseOfLive.get(layer);
    return liveHeld.has(layer) && !(before && baseHeld.has(before));
  };

  // The live canvas's layers in their places, then the change's moves,
  // additions and removals over them.
  const places = new Map<CanvasLayer, Place>();
  const root: Place[] = [];
  const lay = (layers: readonly CanvasLayer[], siblings: Place[], parent?: Place) => {
    for (const layer of layers) {
      const place: Place = { layer, live: true, parent, children: [] };
      places.set(layer, place);
      siblings.push(place);
      if (layer.kind === "group") lay(layer.layers, place.children, place);
    }
  };
  lay(live.layers, root);
  const all = [...places.values()];
  const siblingsIn = (parent: Place | undefined) => parent?.children ?? root;
  const detach = (place: Place) => {
    const siblings = siblingsIn(place.parent);
    siblings.splice(siblings.indexOf(place), 1);
  };
  const put = (place: Place, parent: Place | undefined, after: Place | undefined) => {
    place.parent = parent;
    const siblings = siblingsIn(parent);
    siblings.splice(after ? siblings.indexOf(after) + 1 : 0, 0, place);
  };
  // A group locked since takes no new layer: it lies right above, past every
  // locked group around.
  const putAbove = (place: Place, group: Place) => {
    let outer = group;
    while (outer.parent?.live && isHeld(outer.parent.layer)) outer = outer.parent;
    place.parent = outer.parent;
    const siblings = siblingsIn(outer.parent);
    siblings.splice(siblings.indexOf(outer), 0, place);
  };

  // A layer the live canvas added the same way is there already.
  const liveIds = soleIds(everyLayer(live.layers).filter((layer) => !baseOfLive.has(layer)));
  const counterpart = (layer: CanvasLayer): Place | undefined => {
    const before = baseOfTheirs.get(layer);
    const now = before ? liveOf.get(before) : liveIds.get(layer.id ?? "");
    return now && kindOf(now) === kindOf(layer) ? places.get(now) : undefined;
  };

  // Lays a list of the change's in `parent`, each layer after the one it
  // follows there, and gives the last one that lies in it.
  const settle = (layers: readonly CanvasLayer[], parent?: Place, start?: Place): Place | undefined => {
    let after = start;
    for (const layer of layers) {
      const before = baseOfTheirs.get(layer);
      let place = counterpart(layer);
      if (!place && before) {
        if (changedKeys(before, layer).length > 0) kept.push({ kind: "gone", layer });
        if (layer.kind === "group") after = settle(layer.layers, parent, after);
        continue;
      }
      const shut = parent?.live && isHeld(parent.layer);
      if (!place) {
        place = { layer, live: false, children: [] };
        if (shut) putAbove(place, parent);
        else put(place, parent, after);
      } else if (theirMoves.has(layer) && !isInside(parent, place)) {
        const siblings = siblingsIn(parent);
        const there = place.parent === parent && siblings[siblings.indexOf(place) - 1] === after;
        const stays = liveMoves.has(place.layer) || shut || (place.parent !== parent && isHeld(place.layer));
        if (!there && stays) kept.push({ kind: "place", layer: place.layer });
        else if (!there) {
          detach(place);
          put(place, parent, after);
        }
      }
      if (place.parent === parent) after = place;
      if (layer.kind === "group") settle(layer.layers, place);
    }
    return after;
  };
  settle(theirs.layers);

  // Inner layers first, so a group goes only once nothing is left in it.
  for (const place of all.toReversed()) {
    const before = baseOfLive.get(place.layer);
    if (!before || theirOf.has(before)) continue;
    if (place.children.length > 0 || isHeld(place.layer) || changedKeys(before, place.layer).length > 0) {
      kept.push({ kind: "layer", layer: place.layer });
    } else detach(place);
  }

  const liveToMerged = new Map<CanvasLayer, CanvasLayer>();
  const values = (layer: CanvasLayer): CanvasLayer => {
    const before = baseOfLive.get(layer);
    const wants = before && theirOf.get(before);
    if (!before || !wants) return layer;
    const taken: Fields = {};
    const dropped: string[] = [];
    for (const keys of units([before, wants, layer])) {
      let decision = decide(pick(before, keys), pick(wants, keys), pick(layer, keys));
      // Hiding a group hides the locked layers in it.
      const held = isHeld(layer) || (keys.includes("hidden") && everyLayer([layer]).some(isHeld));
      if (decision === "take" && held) decision = "kept";
      if (decision === "take") Object.assign(taken, pick(wants, keys));
      if (decision === "kept") dropped.push(...changedKeys(before, wants).filter((key) => keys.includes(key)));
    }
    if (dropped.length) kept.push({ kind: "value", layer, keys: dropped });
    if (Object.keys(taken).length === 0) return layer;
    const next = { ...layer, ...taken } as unknown as Fields;
    for (const key of Object.keys(taken)) if (next[key] === undefined) delete next[key];
    return next as unknown as CanvasLayer;
  };
  const built = ({ layer, live: held, children }: Place): CanvasLayer => {
    const { key: _key, id: _id, ...fresh } = layer;
    let made = held ? values(layer) : (fresh as CanvasLayer);
    if (made.kind === "group") {
      const { layers } = made;
      const inner = children.map(built);
      const unchanged = inner.length === layers.length && inner.every((each, index) => each === layers[index]);
      if (!unchanged) made = { ...made, layers: inner };
    }
    if (held) liveToMerged.set(layer, made);
    return made;
  };
  const layers = root.map(built);

  const taken = (field: CanvasField): boolean => {
    const decision = decide(FIELDS[field](base), FIELDS[field](theirs), FIELDS[field](live));
    if (decision === "kept") kept.push({ kind: "canvas", field });
    return decision === "take";
  };
  const infinite = (taken("extent") ? theirs : live).infinite;
  const ppi = (taken("ppi") ? theirs : live).ppi;
  const light = (taken("light") ? theirs : live).light;
  const canvas: CanvasContent = {
    metadata: (taken("metadata") ? theirs : live).metadata,
    ...sizeOf(!(infinite && live.infinite) && taken("size") ? theirs : live),
    ...(ppi === undefined ? {} : { ppi }),
    ...(infinite ? { infinite } : {}),
    ...(light ? { light } : {}),
    layers,
  };
  return { canvas, changes: compareCanvases(live, canvas, liveToMerged).changes, kept, nowOf: liveToMerged };
}
