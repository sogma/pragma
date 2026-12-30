import { describe, expect, it } from "vitest";
import type { CanvasGroup, CanvasImageLayer, CanvasLayer } from "../../../src/protocol/canvasFile.ts";
import {
  afterInsertion,
  afterRemoval,
  blendName,
  duplicateLayers,
  freshCopy,
  groupLabelColor,
  insertAt,
  isWithin,
  layerAtPath,
  layerNodes,
  moveLayer,
  removeAt,
  replaceAt,
} from "../../../web/core/canvasLayerTree.ts";

const image = (name: string, key?: number): CanvasImageLayer => ({
  name,
  src: `${name}.png`,
  x: 0,
  y: 0,
  opacity: 1,
  key,
});
const group = (name: string, layers: CanvasLayer[], key?: number): CanvasGroup => ({
  kind: "group",
  name,
  opacity: 1,
  isolation: "pass-through",
  layers,
  key,
});
const names = (layers: readonly CanvasLayer[]): unknown[] =>
  layers.map((layer) => (layer.kind === "group" ? [layer.name, names(layer.layers)] : layer.name));

// Title over a group holding Logo and an inner group holding Shade, over Sky.
const tree = (): CanvasLayer[] => [
  image("Title"),
  group("Things", [image("Logo"), group("Inner", [image("Shade")])]),
  image("Sky"),
];

describe("a canvas's layer tree", () => {
  it("moves unsupported layers intact and refuses to duplicate their groups", () => {
    const unsupported: CanvasLayer = {
      kind: "unsupported",
      name: "Unknown",
      opacity: 1,
      key: 1,
      references: [],
      markup: '<li data-type="unknown"></li>',
      problem: "Unknown layer",
    };
    const layers = [group("Things", [unsupported]), image("Sky")];
    expect(duplicateLayers(layers, [[0], [1]])).toEqual({ layers, copies: [] });
    expect(duplicateLayers(layers, [[0, 0]])).toEqual({ layers, copies: [] });
    expect(moveLayer(layers, [0, 0], [2]).layers[2]).toBe(unsupported);
  });

  it("lists every layer with its path and depth, leaving out a folded group's", () => {
    const rows = layerNodes(tree()).map(({ layer, path, depth }) => [layer.name, path.join("."), depth]);
    expect(rows).toEqual([
      ["Title", "0", 0],
      ["Things", "1", 0],
      ["Logo", "1.0", 1],
      ["Inner", "1.1", 1],
      ["Shade", "1.1.0", 2],
      ["Sky", "2", 0],
    ]);
    const folded = layerNodes(tree(), (each) => each.name === "Inner").map(({ layer }) => layer.name);
    expect(folded).toEqual(["Title", "Things", "Logo", "Inner", "Sky"]);
  });

  it("finds a layer by its path, and nothing past the end or inside an image", () => {
    expect(layerAtPath(tree(), [1, 1, 0])?.name).toBe("Shade");
    expect(layerAtPath(tree(), [1, 2])).toBeUndefined();
    expect(layerAtPath(tree(), [0, 0])).toBeUndefined();
    expect(isWithin([1, 1, 0], [1])).toBe(true);
    expect(isWithin([1], [1, 1])).toBe(false);
  });

  it("changes a list inside groups, copying each group above it and keeping every other layer", () => {
    const before = tree();
    const after = replaceAt(before, [1, 1, 0], image("Shadow"));
    expect(names(after)).toEqual(["Title", ["Things", ["Logo", ["Inner", ["Shadow"]]]], "Sky"]);
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
    expect((after[1] as CanvasGroup).layers[0]).toBe((before[1] as CanvasGroup).layers[0]);
    expect(names(before)).toEqual(["Title", ["Things", ["Logo", ["Inner", ["Shade"]]]], "Sky"]);
    expect(names(removeAt(before, [1, 0]))).toEqual(["Title", ["Things", [["Inner", ["Shade"]]]], "Sky"]);
    expect(names(insertAt(before, [1, 1, 1], image("Glow")))).toEqual([
      "Title",
      ["Things", ["Logo", ["Inner", ["Shade", "Glow"]]]],
      "Sky",
    ]);
  });

  it("moves a layer into a group, out of one, and never into itself", () => {
    expect(names(moveLayer(tree(), [0], [1, 1, 0]).layers)).toEqual([
      ["Things", ["Logo", ["Inner", ["Title", "Shade"]]]],
      "Sky",
    ]);
    expect(moveLayer(tree(), [0], [1, 1, 0]).at).toEqual([0, 1, 0]);
    const out = moveLayer(tree(), [1, 1, 0], [3]);
    expect(names(out.layers)).toEqual(["Title", ["Things", ["Logo", ["Inner", []]]], "Sky", "Shade"]);
    expect(out.at).toEqual([3]);
    const inside = moveLayer(tree(), [1], [1, 1, 0]);
    expect(names(inside.layers)).toEqual(names(tree()));
    expect(inside.at).toEqual([1]);
  });

  it("finds the label color of the nearest colored group around a layer, never the layer's own", () => {
    const inner = group("Inner", [{ ...image("Logo"), labelColor: "#0189d2" }]);
    const layers = [{ ...group("Outer", [inner, image("Sky")]), labelColor: "#0db14c" }, image("Shade")];
    expect(groupLabelColor(layers, [0, 0, 0])).toBe("#0db14c");
    expect(groupLabelColor(layers, [0, 1])).toBe("#0db14c");
    expect(groupLabelColor(layers, [0])).toBeUndefined();
    expect(groupLabelColor(layers, [1])).toBeUndefined();
    inner.labelColor = "#ecb72b";
    expect(groupLabelColor(layers, [0, 0, 0])).toBe("#ecb72b");
    expect(groupLabelColor(layers, [0, 0])).toBe("#0db14c");
  });

  it("counts a place again once a layer above it, or above a group holding it, is taken out", () => {
    expect(afterRemoval([3], [1])).toEqual([2]);
    expect(afterRemoval([1, 2], [1, 0])).toEqual([1, 1]);
    expect(afterRemoval([1, 2], [0])).toEqual([0, 2]);
    expect(afterRemoval([1, 2], [0, 0])).toEqual([1, 2]);
    expect(afterRemoval([0], [1])).toEqual([0]);
  });

  it("counts a place again once a layer is put at it, above it, or above a group holding it", () => {
    expect(afterInsertion([1], [1])).toEqual([2]);
    expect(afterInsertion([3], [1])).toEqual([4]);
    expect(afterInsertion([1, 2], [1, 0])).toEqual([1, 3]);
    expect(afterInsertion([1, 2], [0])).toEqual([2, 2]);
    expect(afterInsertion([1, 2], [0, 0])).toEqual([1, 2]);
    expect(afterInsertion([0], [1])).toEqual([0]);
  });

  it("copies a layer without its keys, so the copy is written as new elements", () => {
    const copy = freshCopy(group("Things", [image("Logo", 2)], 1));
    expect(copy.key).toBeUndefined();
    expect((copy as CanvasGroup).layers[0].key).toBeUndefined();
    expect(copy).toEqual(group("Things", [image("Logo")]));
  });

  it("keeps copies in stack order with fresh names and leaves other groups alone", () => {
    const before = [image("Sky", 1), group("Clouds", []), image("Sky", 2), image("Sky 2")];
    const { layers, copies } = duplicateLayers(before, [[2], [0]]);
    expect(copies).toEqual([[0], [1]]);
    expect(names(layers)).toEqual(["Sky 3", "Sky 4", "Sky", ["Clouds", []], "Sky", "Sky 2"]);
    expect(layers[3]).toBe(before[1]);
    expect(layers.slice(0, 2).map((layer) => layer.key)).toEqual([undefined, undefined]);
  });

  it("names each blend mode as the picker does", () => {
    expect(blendName(undefined)).toBe("Normal");
    expect(blendName("plus-lighter")).toBe("Linear dodge (Add)");
    expect(blendName("color-burn")).toBe("Color burn");
  });
});
