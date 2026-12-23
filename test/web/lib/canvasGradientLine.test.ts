// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  alongLine,
  boxToCanvas,
  canvasToBox,
  createGradientLine,
  snapLine,
} from "../../../web/lib/canvasGradientLine.ts";

const near = (point: { x: number; y: number }, x: number, y: number) => {
  expect(point.x).toBeCloseTo(x, 6);
  expect(point.y).toBeCloseTo(y, 6);
};

describe("a gradient's line between its box and the canvas", () => {
  it("is in percent of the box, to two decimals, on or off it", () => {
    const box = { x: 100, y: 50, width: 300, height: 100 };
    expect(boxToCanvas(box, { x: 50, y: 0 })).toEqual({ x: 250, y: 50 });
    expect(canvasToBox(box, { x: 250, y: 50 })).toEqual({ x: 50, y: 0 });
    expect(canvasToBox(box, { x: 0, y: 200 })).toEqual({ x: -33.33, y: 150 });
  });

  it("turns with the box", () => {
    const box = { x: 0, y: 0, width: 200, height: 100, rotation: 90 };
    // The top's middle, a quarter turn clockwise about 100, 50.
    near(boxToCanvas(box, { x: 50, y: 0 }), 150, 50);
    near(canvasToBox(box, { x: 150, y: 50 }), 50, 0);
  });
});

describe("a line snapped with Shift", () => {
  it("ends on the nearest eighth of a turn, level with the pointer along it", () => {
    const from = { x: 10, y: 10 };
    expect(snapLine(from, { x: 60, y: 18 })).toEqual({ x: 60, y: 10 });
    expect(snapLine(from, { x: 12, y: -40 })).toEqual({ x: 10, y: -40 });
    expect(snapLine(from, { x: -30, y: 12 })).toEqual({ x: -30, y: 10 });
    near(snapLine(from, { x: 50, y: 40 }), 45, 45);
    near(snapLine(from, { x: -20, y: -30 }), -25, -25);
    expect(snapLine(from, from)).toEqual(from);
  });
});

describe("a place beside the line", () => {
  it("is a percent of the way along it, past either end too, and how far off it lies", () => {
    const line = { from: { x: 10, y: 10 }, to: { x: 10, y: 210 } };
    expect(alongLine(line, { x: 40, y: 60 })).toEqual({ place: 25, beside: 30 });
    expect(alongLine(line, { x: 0, y: 310 })).toEqual({ place: 150, beside: 10 });
    expect(alongLine(line, { x: 10, y: -90 })).toEqual({ place: -50, beside: 0 });
  });
});

describe("the line over the canvas", () => {
  const stop = (color: string, place: number) => ({ color, opacity: 1, place });
  const TWO = [stop("#ff0000", 0), stop("#0000ff", 100)];

  it("runs between its two handles, named for the type, and hides without one", () => {
    const line = createGradientLine();
    expect(line.element.hidden).toBe(true);
    const [from, to] = line.element.querySelectorAll<HTMLElement>(".canvas-handle");
    line.show({ from: { x: 4, y: 8 }, to: { x: 40.5, y: -2 } }, { type: "linear", stops: TWO });
    expect(line.element.hidden).toBe(false);
    expect([from.style.left, from.style.top, to.style.left, to.style.top]).toEqual(["4px", "8px", "40.5px", "-2px"]);
    for (const stroke of line.element.querySelectorAll("line")) {
      expect(["x1", "y1", "x2", "y2"].map((name) => stroke.getAttribute(name))).toEqual(["4", "8", "40.5", "-2"]);
    }
    expect(from.dataset.tooltip).toBe("Start · Hold Shift for 45° steps");
    line.show({ from: { x: 0, y: 0 }, to: { x: 1, y: 1 } }, { type: "radial", stops: TWO });
    expect(to.dataset.tooltip).toBe("Edge · Hold Shift for 45° steps");
    expect([line.gripAt(from), line.gripAt(to), line.gripAt(line.element)]).toEqual([
      { end: "from" },
      { end: "to" },
      undefined,
    ]);
    line.show();
    expect(line.element.hidden).toBe(true);
  });

  it("holds a handle for each stop at its place, the one selected marked, and takes a press between them", () => {
    const line = createGradientLine();
    const handles = () => [...line.element.querySelectorAll<HTMLElement>(".canvas-gradient-stop")];
    const ends = { from: { x: 0, y: 100 }, to: { x: 200, y: 300 } };
    const stops = [TWO[0], stop("#00ff00", 25), TWO[1]];
    line.show(ends, { type: "linear", stops }, 1);
    expect(handles().map(({ style }) => [style.left, style.top, style.getPropertyValue("--tone")])).toEqual([
      ["0px", "100px", "#ff0000"],
      ["50px", "150px", "#00ff00"],
      ["200px", "300px", "#0000ff"],
    ]);
    expect(handles().map((handle) => handle.classList.contains("current"))).toEqual([false, true, false]);
    expect(handles()[1].dataset.tooltip).toBe("Stop 2 · Pull it off the line to remove it");
    expect(line.gripAt(handles()[2])).toEqual({ stop: 2 });
    const press = line.element.querySelector(".canvas-gradient-press");
    expect(line.gripAt(press)).toBe("line");
    // Two stops are the fewest, sixteen the most.
    line.show(ends, { type: "linear", stops: TWO });
    expect(handles().map((handle) => handle.dataset.tooltip)).toEqual(["Stop 1", "Stop 2"]);
    line.show(ends, { type: "linear", stops: Array.from({ length: 16 }, (_, i) => stop("#ffffff", i)) });
    expect(line.gripAt(press)).toBeUndefined();
  });
});
