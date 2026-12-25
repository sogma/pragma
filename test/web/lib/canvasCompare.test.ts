// @vitest-environment jsdom
// What the original side of a compared canvas leaves out, and where its line
// lies as the view moves.
import { describe, expect, it } from "vitest";
import type { CanvasGroup, CanvasLayer } from "../../../src/protocol/canvasFile.ts";
import { createCompareLine, layersWithout } from "../../../web/lib/canvasCompare.ts";

const layer = (name: string, over: object = {}) =>
  ({ name, src: `${name}.png`, x: 0, y: 0, opacity: 1, ...over }) as CanvasLayer;
const LOOKS = [
  { filter: "grayscale", amount: 100 },
  { filter: "invert", amount: 100, hidden: true },
];
const BLUR = { radius: 4, edges: "soft" };
const MASK = { src: "mask.png", x: 0, y: 0, width: 1, height: 1 };

describe("the original of a layer", () => {
  const under = layer("under");

  it("is the canvas without it, for one with nothing of its own to take off", () => {
    const warm = { kind: "adjustment", name: "warm", filter: "sepia", amount: 50, opacity: 1 } as CanvasLayer;
    expect(layersWithout([warm, under], [0])).toEqual([under]);
    expect(layersWithout([layer("fill"), under], [0])).toEqual([under]);
    const group = {
      kind: "group",
      name: "set",
      opacity: 1,
      isolation: "isolate",
      layers: [warm, under],
    } as CanvasGroup;
    expect(layersWithout([group], [0, 0])).toEqual([{ ...group, layers: [under] }]);
  });

  it("is the layer without all its adjustments and effects, hidden ones included", () => {
    expect(layersWithout([layer("sky", { adjustments: LOOKS, blur: BLUR }), under], [0])).toEqual([
      layer("sky"),
      under,
    ]);
    expect(layersWithout([layer("sky", { adjustments: [LOOKS[1]] })], [0])).toEqual([layer("sky")]);
  });

  it("is the layer without the one part selected", () => {
    const sky = layer("sky", { adjustments: LOOKS, blur: BLUR, mask: MASK });
    expect(layersWithout([sky], [0], { adjust: 0 })).toEqual([{ ...sky, adjustments: [LOOKS[1]] }]);
    expect(layersWithout([sky], [0], { effect: "blur" })).toEqual([{ ...sky, blur: undefined }]);
    expect(layersWithout([sky], [0], "mask")).toEqual([{ ...sky, mask: undefined }]);
  });

  it("changes none of the layers it is given", () => {
    const layers = [layer("sky", { adjustments: LOOKS }), under];
    const before = structuredClone(layers);
    layersWithout(layers, [0]);
    layersWithout(layers, [0], { adjust: 1 });
    expect(layers).toEqual(before);
  });
});

describe("the line", () => {
  // The stage is 500 wide, its left edge `x` screen pixels off the canvas's.
  function setup() {
    const view = { x: 0, zoom: 1, shift: 0, size: { width: 1000, height: 400 } };
    const viewport = document.createElement("div");
    const line = createCompareLine(viewport, {
      size: () => view.size,
      edges: () => ({
        left: -view.x / view.zoom,
        top: 0,
        right: (500 - view.x) / view.zoom,
        bottom: 400 / view.zoom,
      }),
      shift: () => view.shift,
      zoom: () => view.zoom,
      toCanvas: (clientX) => (clientX - view.x) / view.zoom,
    });
    return { view, line, at: () => Number.parseFloat(viewport.style.getPropertyValue("--canvas-compare")) };
  }

  it("shows in the middle of the canvas, or of what shows of it", () => {
    const whole = setup();
    whole.view.zoom = 0.5;
    whole.line.show(true);
    expect(whole.at()).toBe(500);

    const part = setup();
    part.line.show(true);
    expect(part.at()).toBe(250);
  });

  it("stays on the picture through a pan, and comes back once one leaves it out of sight", () => {
    const { view, line, at } = setup();
    line.show(true);
    view.x = -100;
    line.place();
    line.settle();
    expect(at()).toBe(250);

    view.x = -400;
    line.place();
    expect(at()).toBe(250);
    line.settle();
    expect(at()).toBe(650);
  });

  it("keeps its place on the picture as the canvas grows to the left", () => {
    const { view, line, at } = setup();
    // All in sight, so nothing but the canvas's own growth moves the line.
    view.zoom = 0.25;
    line.show(true);
    expect(at()).toBe(500);
    view.shift = 40;
    view.size = { width: 1040, height: 400 };
    line.place();
    expect(at()).toBe(540);
  });

  it("stays put with no part of the canvas in sight", () => {
    const { view, line, at } = setup();
    line.show(true);
    view.x = 900;
    line.settle();
    expect(at()).toBe(250);
  });
});
