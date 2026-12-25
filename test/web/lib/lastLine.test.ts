// What a new line starts like: the last line's look, kept as a canvas's text.
import { describe, expect, it } from "vitest";
import * as format from "../../../src/protocol/canvasFile.ts";
import { gradientAs } from "../../../web/lib/canvasGradient.ts";
import { type LineLayer, placeBetween } from "../../../web/lib/canvasLine.ts";
import { isRestyled, lastLineText, lookAt, readLastLine } from "../../../web/lib/lastLine.ts";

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
const kept = (line: LineLayer) => readLastLine(format, lastLineText(format, line));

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
    expect(readLastLine(format, "")).toBeUndefined();
    expect(readLastLine(format, "{}")).toBeUndefined();
    const text = lastLineText(format, { ...LINE, ...LOOK });
    expect(text).toContain('data-arrowheads="bar triangle 150"');
    expect(readLastLine(format, text.replace("bar triangle 150", "bar comet 150"))).toBeUndefined();
    const { direction, ...box } = LINE;
    const ellipse = format.newCanvasHtml({ width: 9, height: 9, layers: [{ ...box, shape: "ellipse" as const }] }, "");
    expect(readLastLine(format, ellipse)).toBeUndefined();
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
