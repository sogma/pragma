import { describe, expect, it } from "vitest";
import type {
  CanvasGroup,
  CanvasLayer,
  CanvasObjectLayer,
  CanvasShapeLayer,
  CanvasTextLayer,
} from "../../src/protocol/canvasFile.ts";
import {
  brokenLocks,
  type CanvasContent,
  compareCanvases,
  mergeCanvasChange,
  objectsToDraw,
} from "../../src/protocol/canvasMerge.ts";
import { EXTRUSION } from "../support/extrusion.ts";

const text = (id: string | undefined, name: string, extra: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
  kind: "text",
  ...(id ? { id } : {}),
  name,
  opacity: 1,
  text: name,
  x: 0,
  y: 0,
  size: 48,
  lineHeight: 1.2,
  color: "#000000",
  align: "left",
  ...extra,
});

const image = (id: string, name: string, extra: object = {}): CanvasLayer => ({
  id,
  name,
  opacity: 1,
  src: `${name}.png`,
  x: 0,
  y: 0,
  ...extra,
});

const group = (id: string, name: string, layers: CanvasLayer[], extra: Partial<CanvasGroup> = {}): CanvasGroup => ({
  kind: "group",
  id,
  name,
  opacity: 1,
  isolation: "isolate",
  layers,
  ...extra,
});

const canvas = (layers: CanvasLayer[], extra: Partial<CanvasContent> = {}): CanvasContent => ({
  metadata: [],
  width: 480,
  height: 320,
  layers,
  ...extra,
});

const title = text("t", "Title");
const birds = image("b", "Birds");
const sun = image("s", "Sun", { x: 300, y: 90 });
const sky = image("k", "Sky");
const light = group("g", "Light", [sun]);
const BASE = canvas([title, birds, light, sky]);

/** The layers' names, a group's own in brackets. */
const names = (layers: readonly CanvasLayer[]): string =>
  layers.map((layer) => (layer.kind === "group" ? `${layer.name}[${names(layer.layers)}]` : layer.name)).join(" ");

const layerNamed = (layers: readonly CanvasLayer[], name: string): CanvasLayer | undefined => {
  for (const layer of layers) {
    if (layer.name === name) return layer;
    const inner = layer.kind === "group" && layerNamed(layer.layers, name);
    if (inner) return inner;
  }
  return undefined;
};

const chair: CanvasObjectLayer = {
  kind: "object",
  id: "o",
  name: "Chair",
  opacity: 1,
  model: "chair.glb",
  snapshot: "one.png",
  mark: "1",
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  view: { turn: 0, tilt: 0, lens: 50 },
};

describe("an object in a merged change", () => {
  const LAMP = { setup: "neon", right: 0, up: 0, key: 100, fill: 100 } as const;
  const land = (theirs: Partial<CanvasObjectLayer>, live: Partial<CanvasObjectLayer>) =>
    mergeCanvasChange(canvas([chair]), canvas([{ ...chair, ...theirs }]), canvas([{ ...chair, ...live }])).canvas
      .layers[0];

  it("keeps its picture beside the settings it was drawn from", () => {
    const turned = { view: { turn: 90, tilt: 0, lens: 50 }, snapshot: "two.png", mark: "2" };
    expect(land({ x: 40, opacity: 0.5 }, turned)).toEqual({ ...chair, ...turned, x: 40, opacity: 0.5 });
    // Both redrew it: the user's stays whole.
    expect(land({ rotation: 30, snapshot: "three.png", mark: "3" }, turned)).toEqual({ ...chair, ...turned });
    expect(land({ unlit: true, snapshot: "three.png", mark: "3" }, turned)).toEqual({ ...chair, ...turned });
    expect(land({ shine: -75, snapshot: "three.png", mark: "3" }, turned)).toEqual({ ...chair, ...turned });
    expect(objectsToDraw([chair], [{ ...chair, unlit: true }])).toMatchObject([{ how: "changed" }]);
    expect(objectsToDraw([chair], [{ ...chair, shine: 50 }])).toMatchObject([{ how: "changed" }]);
    expect(land({ light: LAMP, snapshot: "three.png", mark: "3" }, { name: "Seat" })).toEqual({
      ...chair,
      name: "Seat",
      light: LAMP,
      snapshot: "three.png",
      mark: "3",
    });
  });

  it("carries the canvas's light, one the user set since staying", () => {
    const lit = canvas([chair], { light: LAMP });
    const other = canvas([chair], { light: { ...LAMP, setup: "sunset" } });
    expect(mergeCanvasChange(canvas([chair]), lit, canvas([chair])).canvas.light).toEqual(LAMP);
    expect(mergeCanvasChange(canvas([chair]), lit, other).canvas.light).toEqual(other.light);
    expect(mergeCanvasChange(lit, canvas([chair]), lit).canvas).not.toHaveProperty("light");
    expect(compareCanvases(canvas([chair]), lit).changes).toEqual([{ kind: "canvas", field: "light" }]);
  });

  it("follows a new light while locked, its settings held", () => {
    const locked = { ...chair, locked: true };
    const holds = (change: Partial<CanvasObjectLayer>) =>
      brokenLocks([locked], [{ ...locked, ...change }]).length === 0;
    expect(holds({ snapshot: "two.png", mark: "2" })).toBe(true);
    expect(holds({ snapshot: "two.png", mark: "2", x: 4 })).toBe(false);
    expect(holds({ view: { turn: 9, tilt: 0, lens: 50 } })).toBe(false);
    expect(holds({ unlit: true })).toBe(false);
    expect(holds({ shine: -50 })).toBe(false);
    const inside = (snapshot: string) => [group("g", "Set", [{ ...chair, snapshot }], { locked: true })];
    expect(brokenLocks(inside("one.png"), inside("two.png"))).toEqual([]);
  });
});

describe("a layer given depth in a merged change", () => {
  const solid = text("t", "Title", { extrusion: EXTRUSION });
  const box = image("b", "Birds", { extrusion: EXTRUSION });
  const redrawn = { snapshot: "two.png", mark: "2", box: { left: 0, top: 0, width: 9, height: 9 } };
  const land = <Layer extends CanvasLayer>(layer: Layer, theirs: Partial<Layer>, live: Partial<Layer>) =>
    mergeCanvasChange(canvas([layer]), canvas([{ ...layer, ...theirs }]), canvas([{ ...layer, ...live }])).canvas
      .layers[0];

  it("keeps its picture beside the words, the type or the image it was drawn from", () => {
    const retyped = { text: "Dusk", extrusion: { ...EXTRUSION, ...redrawn } };
    expect(land(solid, { x: 40, opacity: 0.5 }, retyped)).toEqual({ ...solid, ...retyped, x: 40, opacity: 0.5 });
    const types = [
      { color: "#ffffff" },
      { size: 60 },
      { rotation: 30 },
      { width: 200 },
      { weight: 700 },
      { thicken: 1 },
    ];
    for (const change of types) expect(land(solid, change, retyped)).toEqual({ ...solid, ...retyped });
    const swapped = { src: "Gulls.png", extrusion: { ...EXTRUSION, ...redrawn } };
    for (const change of [{ width: 9, height: 9 }, { rotation: 30 }, { extrusion: undefined }])
      expect(land(box, change, swapped)).toEqual({ ...box, ...swapped });
    // Made 3D since the read: other words would leave it out of date.
    expect(land(title, { text: "Dusk", y: 7 }, { extrusion: EXTRUSION })).toEqual({ ...solid, y: 7 });
  });

  it("keeps a shape's snapshot with its fill, stroke and outline, including both ends of a line", () => {
    const star: CanvasShapeLayer = {
      ...{ kind: "shape", shape: "star", id: "s", name: "Star", color: "#ffffff", opacity: 1 },
      ...{ x: 10, y: 20, width: 60, height: 60, points: 8, extrusion: EXTRUSION },
    };
    const changed = { extrusion: { ...EXTRUSION, ...redrawn } };
    const stroke = { width: 3, color: "#ffcc00", position: "center" } as const;
    for (const change of [{ color: "none" }, { stroke }, { points: 5 }, { rotation: 9 }, { height: 42 }]) {
      expect(land(star, { ...change, x: 5 }, changed)).toEqual({ ...star, ...changed, x: 5 });
      expect(objectsToDraw([star], [{ ...star, ...change }])).toMatchObject([{ how: "changed" }]);
    }
    const line: CanvasShapeLayer = { ...star, shape: "line", points: undefined, height: 1 };
    const pulled = { x: 15, width: 55, opacity: 0.6 };
    expect(land(line, pulled, changed)).toEqual({ ...line, ...changed, opacity: 0.6 });
    expect(objectsToDraw([line], [{ ...line, x: 0 }])).toEqual([]);
    expect(objectsToDraw([line], [{ ...line, thickness: 9 }])).toMatchObject([{ how: "changed" }]);
  });

  it("follows a new light while locked, its settings held", () => {
    const locked = { ...solid, locked: true };
    const holds = (change: Partial<CanvasTextLayer>) => brokenLocks([locked], [{ ...locked, ...change }]).length === 0;
    expect(holds({ extrusion: { ...EXTRUSION, ...redrawn } })).toBe(true);
    for (const change of [{ depth: 61 }, { hidden: true }, { view: { turn: 0, tilt: 0, lens: 50 } }])
      expect(holds({ extrusion: { ...EXTRUSION, ...redrawn, ...change } })).toBe(false);
    expect(holds({ extrusion: undefined })).toBe(false);
    expect(brokenLocks([{ ...title, locked: true }], [locked])).toHaveLength(1);
  });

  it("takes a host that draws 3D for what its picture shows, and for nothing else", () => {
    const off = { ...EXTRUSION, hidden: true };
    const asks = (was: CanvasLayer[], now: CanvasLayer[]) => objectsToDraw(was, now).map(({ how }) => how);
    expect(asks([], [solid])).toEqual(["added"]);
    expect(asks([title, birds], [solid, box])).toEqual(["added", "added"]);
    const redraws = [{ text: "Dusk" }, { color: "#ffffff" }, { weight: 700 }, { thicken: 1 }];
    for (const change of [...redraws, { extrusion: { ...EXTRUSION, depth: 9 } }])
      expect(asks([solid], [{ ...solid, ...change }])).toEqual(["changed"]);
    expect(asks([box], [{ ...box, src: "Gulls.png" } as CanvasLayer])).toEqual(["changed"]);
    for (const change of [{ x: 5 }, { opacity: 0.5 }, { hidden: true }, { extrusion: undefined }, { extrusion: off }])
      expect(asks([solid], [{ ...solid, ...change }])).toEqual([]);
    // Off, it draws flat, whatever the words. On again, its picture may show others.
    const flat = { ...solid, extrusion: off };
    expect(asks([flat], [{ ...flat, text: "Dusk" }])).toEqual([]);
    expect(asks([flat], [solid])).toEqual(["changed"]);
    expect(asks([solid, chair], [chair])).toEqual([]);
  });
});

describe("a canvas change merged with the live canvas", () => {
  it("lands whole on a canvas nobody else touched, and says what it did", () => {
    const theirs = canvas([
      text("new", "Date"),
      { ...title, text: "Dawn walk", size: 56 },
      group("g", "Light", [{ ...sun, x: 150, y: 40 } as CanvasLayer]),
      sky,
    ]);
    const { canvas: merged, changes, kept } = mergeCanvasChange(BASE, theirs, BASE);
    expect(names(merged.layers)).toBe("Date Title Light[Sun] Sky");
    expect(layerNamed(merged.layers, "Date")).not.toHaveProperty("id");
    expect(kept).toEqual([]);
    expect(changes).toEqual([
      { kind: "added", layer: merged.layers[0] },
      { kind: "changed", layer: merged.layers[1], was: title, keys: ["text", "size"] },
      { kind: "changed", layer: layerNamed(merged.layers, "Sun"), was: sun, keys: ["x", "y"] },
      { kind: "removed", was: birds },
    ]);
  });

  it("keeps the layers it leaves alone as they are, their keys with them", () => {
    const live = canvas([{ ...title, key: 0 } as CanvasLayer, { ...sky, key: 1 } as CanvasLayer]);
    const theirs = canvas([{ ...title, key: 0 } as CanvasLayer, { ...sky, key: 1, opacity: 0.5 } as CanvasLayer]);
    const { canvas: merged } = mergeCanvasChange(live, theirs, live);
    expect(merged.layers[0]).toBe(live.layers[0]);
    expect(merged.layers[1]).toEqual({ ...sky, key: 1, opacity: 0.5 });
  });

  it("keeps what the user set since, one value at a time", () => {
    const theirs = canvas([{ ...title, size: 56, color: "#ffffff" }, birds, light, sky]);
    const live = canvas([{ ...title, size: 60, x: 20 }, birds, light, sky]);
    const { canvas: merged, kept } = mergeCanvasChange(BASE, theirs, live);
    expect(merged.layers[0]).toMatchObject({ size: 60, x: 20, color: "#ffffff" });
    expect(kept).toEqual([{ kind: "value", layer: live.layers[0], keys: ["size"] }]);
  });

  it("takes values that go together as one", () => {
    const theirs = canvas([title, birds, group("g", "Light", [{ ...sun, y: 10 } as CanvasLayer]), sky]);
    const live = canvas([title, birds, group("g", "Light", [{ ...sun, x: 5 } as CanvasLayer]), sky]);
    const { canvas: merged, kept } = mergeCanvasChange(BASE, theirs, live);
    expect(layerNamed(merged.layers, "Sun")).toMatchObject({ x: 5, y: 90 });
    expect(kept).toEqual([{ kind: "value", layer: layerNamed(live.layers, "Sun"), keys: ["y"] }]);
  });

  it("takes an image's file and its digest as one", () => {
    const [was, now] = ["a", "b"].map((digit) => digit.repeat(64));
    const base = canvas([image("i", "Sky", { srcDigest: was })]);
    const accepted = canvas([image("i", "Sky", { srcDigest: now })]);
    const relinked = canvas([image("i", "Sky", { src: "dusk.png", srcDigest: undefined })]);
    expect(mergeCanvasChange(base, relinked, accepted).canvas.layers[0]).toMatchObject({
      src: "Sky.png",
      srcDigest: now,
    });
    expect(
      mergeCanvasChange(base, canvas([image("i", "Sky", { srcDigest: was, x: 9 })]), accepted).canvas.layers[0],
    ).toMatchObject({ x: 9, srcDigest: now });
  });

  it("takes a line's two ends as one, and what it looks like apart from them", () => {
    const line = (over: object = {}): CanvasLayer => ({
      ...{ kind: "shape", shape: "line", id: "l", name: "Line", color: "#000000", opacity: 1 },
      ...{ x: 10, y: 10, width: 90, height: 1, ...over },
    });
    const pulled = canvas([line({ y: 5, height: 5, direction: "up-right", thickness: 9 })]);
    const live = canvas([line({ width: 60 })]);
    const { canvas: merged, kept } = mergeCanvasChange(canvas([line()]), pulled, live);
    expect(merged.layers[0]).toMatchObject({ y: 10, width: 60, height: 1, thickness: 9 });
    expect(merged.layers[0]).not.toHaveProperty("direction");
    expect(kept).toEqual([{ kind: "value", layer: live.layers[0], keys: ["y", "height", "direction"] }]);
  });

  it("takes a path's points and the box around them as one", () => {
    const path = (over: object = {}): CanvasLayer => ({
      ...{ kind: "shape", shape: "path", id: "p", name: "Path", color: "none", opacity: 1 },
      ...{ x: 10, y: 10, width: 90, height: 40, path: "M0 0 L100 100", ...over },
    });
    const changed = canvas([path({ width: 120, path: "M0 0 L75 100 L100 0", color: "#ff0000" })]);
    const live = canvas([path({ y: 5, height: 45, path: "M0 100 L100 0" })]);
    const { canvas: merged, kept } = mergeCanvasChange(canvas([path()]), changed, live);
    expect(merged.layers[0]).toMatchObject({ y: 5, width: 90, height: 45, path: "M0 100 L100 0", color: "#ff0000" });
    expect(kept).toEqual([{ kind: "value", layer: live.layers[0], keys: ["width", "path"] }]);
  });

  it("drops a value the change clears", () => {
    const shadowed = { ...title, shadow: { angle: 0, distance: 4, blur: 4, color: "#000000", opacity: 1 } };
    const base = canvas([shadowed]);
    const { canvas: merged } = mergeCanvasChange(base, canvas([title]), base);
    expect(merged.layers[0]).not.toHaveProperty("shadow");
  });

  it("hides a layer, and a group whose layers aren't locked", () => {
    const theirs = canvas([title, { ...birds, hidden: true }, { ...light, hidden: true }, sky]);
    const { canvas: now, kept } = mergeCanvasChange(BASE, theirs, BASE);
    expect(now.layers).toEqual(theirs.layers);
    expect(kept).toEqual([]);
  });

  it("takes another look for an adjustment whole", () => {
    const tint = { kind: "adjustment", id: "a", name: "Look", opacity: 1, filter: "sepia", amount: 30 } as CanvasLayer;
    const hue = {
      kind: "adjustment",
      id: "a",
      name: "Look",
      opacity: 0.8,
      filter: "hue-saturation",
      hue: 0,
      saturation: 55,
      lightness: 0,
    } as CanvasLayer;
    const { canvas: merged } = mergeCanvasChange(canvas([tint]), canvas([hue]), canvas([tint]));
    expect(merged.layers[0]).toEqual(hue);
  });

  it("leaves a layer the user changed though the change removes it", () => {
    const live = canvas([title, { ...birds, x: 12 } as CanvasLayer, light, sky]);
    const { canvas: merged, changes, kept } = mergeCanvasChange(BASE, canvas([title, light, sky]), live);
    expect(names(merged.layers)).toBe("Title Birds Light[Sun] Sky");
    expect(changes).toEqual([]);
    expect(kept).toEqual([{ kind: "layer", layer: live.layers[1] }]);
  });

  it("leaves out a layer the user removed, and says so when the change set it", () => {
    const theirs = canvas([{ ...title, size: 56 }, birds, light, sky]);
    const { canvas: merged, kept } = mergeCanvasChange(BASE, theirs, canvas([birds, light, sky]));
    expect(names(merged.layers)).toBe("Birds Light[Sun] Sky");
    expect(kept).toEqual([{ kind: "gone", layer: theirs.layers[0] }]);
  });

  it("moves a layer into a group, and out of one it removes", () => {
    const into = canvas([title, group("g", "Light", [birds, sun]), sky]);
    const first = mergeCanvasChange(BASE, into, BASE);
    expect(names(first.canvas.layers)).toBe("Title Light[Birds Sun] Sky");
    expect(first.changes).toEqual([
      { kind: "changed", layer: layerNamed(first.canvas.layers, "Birds"), was: birds, keys: [], moved: "group" },
    ]);
    const second = mergeCanvasChange(into, canvas([title, sun, birds, sky]), into);
    expect(names(second.canvas.layers)).toBe("Title Sun Birds Sky");
    expect(second.changes.filter((change) => change.kind === "removed")).toEqual([
      { kind: "removed", was: into.layers[1] },
    ]);
  });

  it("keeps a group the user put a layer in", () => {
    const live = canvas([title, birds, group("g", "Light", [text("mine", "Mine"), sun]), sky]);
    const { canvas: merged } = mergeCanvasChange(BASE, canvas([title, birds, sky]), live);
    expect(names(merged.layers)).toBe("Title Birds Light[Mine] Sky");
  });

  it("names only the layer that moved in a new order", () => {
    const { canvas: merged, changes } = mergeCanvasChange(BASE, canvas([sky, title, birds, light]), BASE);
    expect(names(merged.layers)).toBe("Sky Title Birds Light[Sun]");
    expect(changes).toEqual([{ kind: "changed", layer: sky, was: sky, keys: [], moved: "order" }]);
  });

  it("keeps the user's order for a layer both moved", () => {
    const live = canvas([title, sky, birds, light]);
    const { canvas: merged, kept } = mergeCanvasChange(BASE, canvas([sky, title, birds, light]), live);
    expect(names(merged.layers)).toBe("Title Sky Birds Light[Sun]");
    expect(kept).toEqual([{ kind: "place", layer: sky }]);
  });

  it("leaves two groups as the user has them when each side moved one into the other", () => {
    const outer = group("o", "Outer", []);
    const inner = group("i", "Inner", [sun]);
    const theirs = canvas([{ ...inner, layers: [sun, outer] }]);
    const live = canvas([{ ...outer, layers: [inner] }]);
    expect(names(mergeCanvasChange(canvas([outer, inner]), theirs, live).canvas.layers)).toBe("Outer[Inner[Sun]]");
  });

  it("turns a group inside out", () => {
    const base = canvas([group("a", "A", [group("b", "B", [title])])]);
    const { canvas: merged } = mergeCanvasChange(base, canvas([group("b", "B", [group("a", "A", [title])])]), base);
    expect(names(merged.layers)).toBe("B[A[Title]]");
  });

  it("knows a layer without an id by its kind and name", () => {
    const plain = canvas([text(undefined, "Title"), text(undefined, "Title", { y: 40 }), sky]);
    const theirs = canvas([text(undefined, "Title"), text(undefined, "Title", { y: 40, size: 20 }), sky]);
    const { changes } = mergeCanvasChange(plain, theirs, plain);
    expect(changes).toMatchObject([{ kind: "changed", was: plain.layers[1], keys: ["size"] }]);
  });

  it("merges the canvas's own settings", () => {
    const theirs = canvas(BASE.layers, { width: 800, height: 600, ppi: 300 });
    const live = canvas(BASE.layers, { ppi: 72 });
    const { canvas: merged, changes, kept } = mergeCanvasChange(BASE, theirs, live);
    expect(merged).toMatchObject({ width: 800, height: 600, ppi: 72 });
    expect(changes).toEqual([{ kind: "canvas", field: "size" }]);
    expect(kept).toEqual([{ kind: "canvas", field: "ppi" }]);
  });

  it("reads an infinite canvas in the live one's frame, whose layers a refit moved", () => {
    const at = (x: number, y: number) =>
      canvas(
        [title, birds, sky].map((layer) => ({ ...layer, x, y }) as CanvasLayer),
        { infinite: true },
      );
    const theirs = canvas([{ ...title, x: 30, y: 0 }, birds, sky], { infinite: true });
    const { canvas: merged, changes, kept } = mergeCanvasChange(at(0, 0), theirs, at(100, 50));
    expect(merged.layers).toMatchObject([
      { x: 130, y: 50 },
      { x: 100, y: 50 },
      { x: 100, y: 50 },
    ]);
    expect(changes).toMatchObject([{ kind: "changed", keys: ["x"] }]);
    expect(kept).toEqual([]);
  });

  it("moves every mask with an infinite canvas's refit, and takes one a change adds as one value", () => {
    const mask = { src: "hide.png", x: 0, y: 0, width: 10, height: 10 };
    const look = { kind: "adjustment", id: "look", name: "Look", opacity: 1, filter: "invert", amount: 100 } as const;
    const at = (x: number, y: number) =>
      canvas(
        [title, birds, look].map((layer) => ({
          ...layer,
          ...("x" in layer ? { x, y } : {}),
          mask: { ...mask, x, y },
        })) as CanvasLayer[],
        { infinite: true },
      );
    expect(compareCanvases(at(0, 0), at(40, 5)).changes).toEqual([]);
    const theirs = canvas(
      at(0, 0).layers.map((layer) => ({ ...layer, mask: { ...mask, softness: 8 } })) as CanvasLayer[],
      { infinite: true },
    );
    const merged = mergeCanvasChange(at(0, 0), theirs, at(40, 5));
    expect(merged.canvas.layers.map((layer) => layer.mask)).toEqual(
      [0, 1, 2].map(() => ({ ...mask, x: 40, y: 5, softness: 8 })),
    );
    expect(merged.changes.map((change) => "keys" in change && change.keys)).toEqual([["mask"], ["mask"], ["mask"]]);
  });

  // A generator of its own, so a failure repeats.
  it("gives the change itself when nothing else changed, whatever it did", () => {
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const shuffled = <T>(items: readonly T[]) =>
      items
        .map((item) => ({ item, at: random(1000) }))
        .sort((a, b) => a.at - b.at)
        .map(({ item }) => item);
    const bare = (layers: readonly CanvasLayer[]): unknown[] =>
      layers.map(({ id: _id, key: _key, ...layer }) =>
        layer.kind === "group" ? { ...layer, layers: bare(layer.layers) } : layer,
      );
    for (let run = 0; run < 300; run++) {
      const leaves = Array.from({ length: 1 + random(7) }, (_, n) => text(`l${n}`, `L${n}`));
      const nest = (items: CanvasLayer[], prefix: string): CanvasLayer[] => {
        const top = shuffled(items);
        for (let n = 0; n < random(3); n++) {
          const at = random(top.length + 1);
          top.splice(at, 0, group(`${prefix}${n}`, `${prefix}${n}`, top.splice(at, random(4))));
        }
        return top;
      };
      const base = canvas(nest(leaves, "G"));
      const next = leaves.flatMap((leaf, n) => (random(4) === 0 ? [] : [random(3) ? leaf : { ...leaf, x: n + 1 }]));
      const theirs = canvas(nest([...next, text(undefined, `N${run}`)], random(2) ? "G" : "H"));
      const { canvas: merged, kept } = mergeCanvasChange(base, theirs, base);
      expect(bare(merged.layers)).toEqual(bare(theirs.layers));
      expect(kept).toEqual([]);
    }
  });
});

describe("two canvases compared", () => {
  it("finds nothing between a canvas and itself", () => {
    expect(compareCanvases(BASE, structuredClone(BASE)).changes).toEqual([]);
  });

  it("counts a fitted image's own size as no change", () => {
    const fitted = (width: number) => canvas([image("i", "I", { replacementFit: "crop", width, height: 10 })]);
    expect(compareCanvases(fitted(10), fitted(20)).changes).toEqual([]);
  });

  it("counts layers a refit moved alike as no change", () => {
    const spread = (dx: number) =>
      canvas(
        [title, birds, sky].map((layer) => ({ ...layer, x: dx }) as CanvasLayer),
        { infinite: true },
      );
    expect(compareCanvases(spread(0), spread(40))).toEqual({ changes: [], shift: { x: 40, y: 0 } });
  });
});

describe("a locked layer", () => {
  const lock = <T extends CanvasLayer>(layer: T): T => ({ ...layer, locked: true });
  const held = lock(sky);
  const box = lock(light);
  const inner = group("g", "Light", [lock(sun)]);
  const broken = (was: CanvasLayer[], now: CanvasLayer[]) => brokenLocks(was, now).map(({ name }) => name);

  it("is left alone by a change to the layers around it", () => {
    const now = [text("d", "Date"), image("b", "Birds", { x: 5 }), held, title];
    expect(broken([title, birds, held], now)).toEqual([]);
    expect(broken([title, inner], [{ ...inner, name: "Glow", opacity: 0.5 }, title])).toEqual([]);
  });

  it.each<[string, CanvasLayer[], CanvasLayer[], string]>([
    ["a value of it", [title, held], [title, { ...held, opacity: 0.5 }], "Sky"],
    ["its name", [held], [{ ...held, name: "Night" }], "Sky"],
    ["its lock", [held], [sky], "Sky"],
    ["whether it shows", [held], [{ ...held, hidden: true }], "Sky"],
    ["whether the group around it shows", [inner], [{ ...inner, hidden: true }], "Sun"],
    ["that it is there", [title, held], [title], "Sky"],
    ["the group it is in", [title, held], [title, group("n", "New", [held])], "Sky"],
    ["that it has a group", [title, inner], [title, lock(sun)], "Sun"],
    ["its order among the locked", [held, lock(title)], [lock(title), held], "Title"],
    ["a layer in a locked group", [box], [{ ...box, layers: [image("s", "Sun")] }], "Light"],
    ["what a locked group holds", [box], [{ ...box, layers: [birds, sun] }], "Light"],
    ["what a locked group held", [box, title], [{ ...box, layers: [sun, title] }], "Light"],
  ])("is broken by a change to %s", (_what, was, now, name) => {
    expect(broken(was, now)).toEqual([name]);
  });

  it("tells an infinite canvas's frame, so moving every other layer moves none of it", () => {
    const was = canvas([title, birds, held], { infinite: true });
    const now = canvas([{ ...title, x: 20 }, image("b", "Birds", { x: 20 }), held], { infinite: true });
    const merged = mergeCanvasChange(was, now, was);
    expect(merged.canvas.layers).toEqual(now.layers);
    expect(merged.changes.map((change) => (change.kind === "changed" ? change.layer.name : change.kind))).toEqual([
      "Title",
      "Birds",
    ]);
  });

  describe("since the change was read", () => {
    const land = (read: CanvasLayer[], changed: CanvasLayer[], live: CanvasLayer[]) =>
      mergeCanvasChange(canvas(read), canvas(changed), canvas(live));

    it("stays as it is, and the rest of the change lands", () => {
      const { canvas: now, kept } = land(
        [title, sky],
        [
          { ...title, size: 60 },
          { ...sky, opacity: 0.5 },
        ],
        [title, held],
      );
      expect(now.layers).toEqual([{ ...title, size: 60 }, held]);
      expect(kept).toEqual([{ kind: "value", layer: held, keys: ["opacity"] }]);
    });

    it("isn't removed, hidden with its group or taken out of it", () => {
      const live = [title, inner];
      expect(names(land([title, light], [title], live).canvas.layers)).toBe("Title Light[Sun]");
      expect(land([title, light], [title, { ...light, hidden: true }], live).canvas.layers).toEqual(live);
      const out = land([title, light], [title, sun, group("g", "Light", [])], live);
      expect([names(out.canvas.layers), out.kept]).toEqual([
        "Title Light[Sun]",
        [{ kind: "place", layer: inner.layers[0] }],
      ]);
    });

    it("takes no layer into a locked group: a new one lies right above it, in order", () => {
      const more = [text("d", "Date"), text("e", "Time"), sun];
      const { canvas: now } = land([title, light], [title, { ...light, layers: more }], [title, box]);
      expect(names(now.layers)).toBe("Title Date Time Light[Sun]");
      const moved = land([title, light], [{ ...light, layers: [title, sun] }], [title, box]);
      expect(names(moved.canvas.layers)).toBe("Title Light[Sun]");
    });

    // Undo merges the same way, with the change itself as what was read.
    it("goes as any other when the lock came with the change being undone", () => {
      const now = land([title, held], [title], [{ ...title, x: 3 }, held]).canvas;
      expect(names(now.layers)).toBe("Title");
    });
  });
});
