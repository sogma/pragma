// @vitest-environment jsdom
// What the original side of a compared canvas leaves out, and where its line
// lies as the view moves.
import { describe, expect, it, onTestFinished } from "vitest";
import type { CanvasGroup, CanvasLayer, CanvasTextLayer } from "../../../src/protocol/canvasFile.ts";
import { createCompareLine, layersWithout } from "../../../web/lib/canvasCompare.ts";
import { EXTRUSION } from "../../support/extrusion.ts";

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

  it("is the flat layer, for one in 3D", () => {
    const title = layer("title", { kind: "text", text: "Harbor", extrusion: EXTRUSION });
    const { extrusion: _, ...flat } = title as CanvasTextLayer;
    expect(layersWithout([title, under], [0])).toEqual([flat, under]);
    const blurred = { ...title, blur: BLUR } as CanvasLayer;
    expect(layersWithout([blurred], [0], { effect: "extrusion" })).toEqual([{ ...flat, blur: BLUR }]);
    expect(layersWithout([blurred], [0], { effect: "blur" })).toEqual([title]);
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
    const view = { x: 0, y: 0, zoom: 1, shift: 0, size: { width: 1000, height: 400 }, column: 0 };
    const viewport = document.createElement("div");
    const line = createCompareLine(viewport, {
      size: () => view.size,
      edges: () => ({
        left: -view.x / view.zoom,
        top: -view.y / view.zoom,
        right: (500 - view.x) / view.zoom,
        bottom: (400 - view.y) / view.zoom,
      }),
      clear: () => ({ top: (60 - view.y) / view.zoom, right: (500 - view.column - view.x) / view.zoom }),
      shift: () => view.shift,
      zoom: () => view.zoom,
      toCanvas: (clientX) => (clientX - view.x) / view.zoom,
    });
    // Each side's label, with the least room its text has in screen pixels.
    const labels = () =>
      [...line.element.querySelectorAll<HTMLElement>(".canvas-compare-label")].map((label) =>
        label.hidden ? undefined : `${label.textContent} ${Number.parseFloat(label.style.maxWidth)}`,
      );
    return { view, line, labels, at: () => Number.parseFloat(viewport.style.getPropertyValue("--canvas-compare")) };
  }

  it("names each side in the corners of what shows, and drops a name its side has no room for", () => {
    const { view, line, labels } = setup();
    line.show("Film");
    expect(labels()).toEqual(["Original 226", "Film 226"]);
    const [before, after] = line.element.querySelectorAll<HTMLElement>(".canvas-compare-label");
    // From the line, which lies at 250 of the 500 that show.
    expect([before.style.left, after.style.right]).toEqual(["-238px", "-238px"]);

    view.x = -200;
    line.place();
    expect(labels()).toEqual([undefined, "Film 426"]);

    view.x = -400;
    line.place();
    expect(labels()).toEqual([undefined, "Film 476"]);

    line.show("Mask");
    expect(labels()).toEqual([undefined, "Mask 476"]);
    line.show(undefined);
    expect(line.element.hidden).toBe(true);
  });

  it("keeps the names clear of the toolbar and the Tools column, and hides them with no canvas under it", () => {
    const { view, line, labels } = setup();
    view.y = 100;
    line.show("Film");
    const after = line.element.querySelector<HTMLElement>(".is-after");
    const place = () => [after?.style.right, after?.style.top];
    expect(place()).toEqual(["-238px", "12px"]);

    // Scrolled up under the toolbar, with the Tools column open.
    view.y = -40;
    view.column = 63;
    line.place();
    expect(place()).toEqual(["-187px", "100px"]);
    expect(labels()).toEqual(["Original 226", "Film 175"]);

    view.y = -330;
    line.place();
    expect(labels()).toEqual([undefined, undefined]);
  });

  it("shows in the middle of the canvas, or of what shows of it", () => {
    const whole = setup();
    whole.view.zoom = 0.5;
    whole.line.show("Film");
    expect(whole.at()).toBe(500);

    const part = setup();
    part.line.show("Film");
    expect(part.at()).toBe(250);
  });

  it("stays on the picture through a pan, and comes back once one leaves it out of sight", () => {
    const { view, line, at } = setup();
    line.show("Film");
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
    line.show("Film");
    expect(at()).toBe(500);
    view.shift = 40;
    view.size = { width: 1040, height: 400 };
    line.place();
    expect(at()).toBe(540);
  });

  it("fades while a drag goes further than placing it takes, and is back once it ends", () => {
    const { line, at } = setup();
    document.body.append(line.element);
    onTestFinished(() => line.element.remove());
    line.show("Film");
    const send = (type: string, clientX: number) =>
      line.element.dispatchEvent(new PointerEvent(type, { pointerId: 1, button: 0, clientX }));
    const faded = () => line.element.classList.contains("is-comparing");
    // 500 across are in view.
    send("pointerdown", 250);
    send("pointermove", 264);
    expect([at(), faded()]).toEqual([264, false]);
    send("pointermove", 266);
    expect(faded()).toBe(true);
    send("pointermove", 250);
    expect([at(), faded()]).toEqual([250, true]);
    send("pointerup", 250);
    expect(faded()).toBe(false);

    send("pointerdown", 250);
    send("pointermove", 100);
    send("pointercancel", 100);
    expect(faded()).toBe(false);

    line.element.dispatchEvent(new KeyboardEvent("keydown", { key: "End" }));
    expect([at(), faded()]).toEqual([500, false]);
  });

  it("stays put with no part of the canvas in sight", () => {
    const { view, line, at } = setup();
    line.show("Film");
    view.x = 900;
    line.settle();
    expect(at()).toBe(250);
  });
});
