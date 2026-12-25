// What a new line or path starts like: the last one's look, kept as a canvas's
// text.
import { describe, expect, it } from "vitest";
import * as format from "../../../src/protocol/canvasFile.ts";
import { gradientAs } from "../../../web/lib/canvasGradient.ts";
import { isLine, type LineLayer, placeBetween } from "../../../web/lib/canvasLine.ts";
import { isPath, type PathLayer } from "../../../web/lib/canvasPath.ts";
import { isRestyled, lastText, lookAt, lookFrom, readLast } from "../../../web/lib/lastLook.ts";

const LINE: LineLayer = {
  kind: "shape",
  shape: "line",
  name: "Arrow",
  x: -40,
  y: 50,
  width: 200,
  height: 100,
  direction: "up-right",
  color: "#c0392b",
  opacity: 1,
};
const LOOK = {
  color: "#c0392b",
  stroke: { width: 6, color: "#ffffff", position: "outside" },
  thickness: 12,
  lineStyle: "dashed",
  arrowheads: { start: "bar", end: "triangle", size: 150 },
} as const;
const PLACE = placeBetween({ from: { x: 0, y: 0 }, to: { x: 50, y: 0 } });
const kept = (line: LineLayer) => readLast(format, lastText(format, line), isLine);

describe("the last line", () => {
  it("keeps its look and place through its text, and nothing that is the one layer's own", () => {
    const shadow = { angle: 90, distance: 4, blur: 4, color: "#000000", opacity: 0.5 };
    const own = { opacity: 0.5, blend: "multiply", locked: true, hidden: true, labelColor: "#ff0000", shadow } as const;
    const read = kept({ ...LINE, ...LOOK, ...own });
    expect(read).toMatchObject({ ...LINE, ...LOOK, name: "Line" });
    for (const key of ["blend", "locked", "hidden", "labelColor", "shadow"]) expect(read).not.toHaveProperty(key);
    expect(lookAt(read as LineLayer, PLACE)).toEqual(LOOK);
  });

  it("is a plain one where nothing is kept or this version can't draw it", () => {
    expect(readLast(format, "", isLine)).toBeUndefined();
    expect(readLast(format, "{}", isLine)).toBeUndefined();
    const text = lastText(format, { ...LINE, ...LOOK });
    expect(text).toContain('data-arrowheads="bar triangle 150"');
    expect(readLast(format, text.replace("bar triangle 150", "bar comet 150"), isLine)).toBeUndefined();
    const { direction, ...box } = LINE;
    const ellipse = format.newCanvasHtml({ width: 9, height: 9, layers: [{ ...box, shape: "ellipse" as const }] }, "");
    expect(readLast(format, ellipse, isLine)).toBeUndefined();
  });

  it("lays its gradient along the new line, one that was moved as far along as it was", () => {
    const gradient = gradientAs("linear", LINE);
    expect([gradient.from, gradient.to]).toEqual([
      { x: 0, y: 100 },
      { x: 100, y: 0 },
    ]);
    const first = lookAt(kept({ ...LINE, gradient }) as LineLayer, PLACE).gradient;
    expect(first).toEqual({ ...gradient, from: { x: 0, y: 50 }, to: { x: 100, y: 50 } });
    const late = { ...gradient, from: { x: 50, y: 50 } };
    const moved = lookAt(kept({ ...LINE, gradient: late }) as LineLayer, PLACE).gradient;
    expect(moved?.from.x).toBeCloseTo(50, 0);
    expect(moved?.to.x).toBeCloseTo(100, 0);
  });

  it("counts a new look, not a move, an end pulled or a gradient that follows one", () => {
    const filled = { ...LINE, gradient: gradientAs("linear", LINE) };
    expect(isRestyled(LINE, { ...LINE, thickness: 5 })).toBe(true);
    expect(isRestyled(LINE, filled)).toBe(true);
    // As a thicker line makes an infinite canvas grow, moving every layer.
    expect(isRestyled(LINE, { ...LINE, thickness: 5, x: 0, y: 90 })).toBe(true);
    expect(isRestyled(LINE, { ...LINE, x: 0, opacity: 0.5, name: "Other" })).toBe(false);
    const pulled = { ...filled, height: 1, direction: undefined };
    expect(isRestyled(filled, { ...pulled, gradient: gradientAs("linear", pulled) })).toBe(false);
    expect(isRestyled(undefined, LINE)).toBe(false);
    expect(isRestyled({ ...LINE, name: "Line 2" }, { ...LINE, thickness: 5 })).toBe(false);
  });
});

describe("the last path", () => {
  const PATH: PathLayer = {
    kind: "shape",
    shape: "path",
    name: "Coast",
    path: "M0 0 L100 0 L100 100",
    x: 10,
    y: 20,
    width: 60,
    height: 40,
    color: "none",
    stroke: { width: 8, color: "#ff0000", position: "outside" },
    opacity: 1,
  };

  it("keeps its color or gradient and its stroke through its text, and nothing that is the one layer's own", () => {
    const text = lastText(format, { ...PATH, opacity: 0.5, blend: "multiply", rotation: 30, locked: true });
    const read = readLast(format, text, isPath) as PathLayer;
    expect(lookFrom(read)).toEqual({ color: "none", stroke: PATH.stroke });
    for (const key of ["blend", "rotation", "locked"]) expect(read).not.toHaveProperty(key);
    const gradient = gradientAs("radial", PATH);
    const filled = lastText(format, { ...PATH, gradient, stroke: undefined });
    expect(lookFrom(readLast(format, filled, isPath) as PathLayer)).toMatchObject({ gradient });
    expect(readLast(format, text, isLine)).toBeUndefined();
  });

  it("counts a new look, not a point moved or another layer in its place", () => {
    const blue = { ...PATH, color: "#0000ff" };
    expect(isRestyled(PATH, blue)).toBe(true);
    expect(isRestyled(PATH, { ...PATH, path: "M0 0 L50 100 L100 100", width: 90 })).toBe(false);
    expect(isRestyled({ ...LINE, name: PATH.name }, blue)).toBe(false);
  });

  it("is never one that draws nothing, which would start the next one unseen", () => {
    const off = { width: 4, color: "#ff0000", position: "center", hidden: true } as const;
    for (const stroke of [undefined, off]) expect(isRestyled(PATH, { ...PATH, stroke })).toBe(false);
    expect(isRestyled({ ...PATH, color: "#0000ff" }, { ...PATH, color: "#0000ff", stroke: undefined })).toBe(true);
    expect(isRestyled(LINE, { ...LINE, color: "none" })).toBe(false);
  });
});
