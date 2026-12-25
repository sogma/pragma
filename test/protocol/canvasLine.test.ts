import { describe, expect, it } from "vitest";
import {
  ARROWHEADS,
  LINE_DIRECTIONS,
  LINE_STYLES,
  type LineDirection,
  type LineSettings,
  lineBetween,
  lineEnds,
  lineOutline,
  outlineFrame,
} from "../../src/protocol/canvasLine.ts";

const LEVEL = { width: 200, height: 1 };
const heads = (start: string, end: string, size = 100) => ({ start, end, size }) as LineSettings["arrowheads"];
const frameOf = (line: Parameters<typeof lineOutline>[0]) => outlineFrame(lineOutline(line));
// Where each piece starts and stops along a level line.
const spans = (line: LineSettings, box = LEVEL) =>
  lineOutline({ ...box, ...line })
    .map((piece) => outlineFrame([piece]))
    .map(({ x, width }) => [x, x + width]);

describe("a line's ends and its box", () => {
  it("run from corner to corner, or through the middle of a side a pixel wide", () => {
    expect(lineEnds({ width: 30, height: 20, direction: "up-left" })).toEqual({
      from: { x: 30, y: 20 },
      to: { x: 0, y: 0 },
    });
    expect(lineEnds(LEVEL)).toEqual({ from: { x: 0, y: 0 }, to: { x: 200, y: 0 } });
    expect(lineEnds({ width: 9, height: 40, direction: "up" })).toEqual({ from: { x: 4, y: 40 }, to: { x: 4, y: 0 } });
  });

  it("make the same two ends again, whichever way the line runs", () => {
    for (const [name, { x, y }] of Object.entries(LINE_DIRECTIONS)) {
      const ends = { from: { x: 50, y: 60 }, to: { x: 50 + 30 * x, y: 60 + 20 * y } };
      const box = lineBetween(ends);
      expect(box?.direction).toBe(name as LineDirection);
      const { from, to } = lineEnds(box as NonNullable<typeof box>);
      const at = (end: typeof from) => ({ x: (box?.x ?? 0) + end.x, y: (box?.y ?? 0) + end.y });
      expect({ from: at(from), to: at(to) }).toEqual(ends);
    }
    expect(lineBetween({ from: { x: 5, y: 5 }, to: { x: 5, y: 5 } })).toBeUndefined();
  });
});

describe("a line's outline", () => {
  it("is as thick as it says, an odd one too, its edges on whole pixels while it is level or upright", () => {
    expect(frameOf({ ...LEVEL, thickness: 4 })).toEqual({ x: 0, y: -2, width: 200, height: 4 });
    expect(frameOf({ ...LEVEL, thickness: 3 })).toEqual({ x: 0, y: -1, width: 200, height: 3 });
    const upright = { width: 1, height: 50, direction: "down", thickness: 5 } as const;
    expect(frameOf(upright)).toEqual({ x: -2, y: 0, width: 5, height: 50 });
  });

  it("ends its heads at its ends, as wide as 4 times its thickness by their size", () => {
    for (const head of ["triangle", "circle", "bar"]) {
      expect(frameOf({ ...LEVEL, arrowheads: heads("none", head) })).toEqual({ x: 0, y: -8, width: 200, height: 16 });
      const large = { ...LEVEL, arrowheads: heads(head, head, 200) };
      expect(frameOf(large)).toEqual({ x: 0, y: -16, width: 200, height: 32 });
    }
    // An open one is half as wide again.
    expect(frameOf({ ...LEVEL, arrowheads: heads("none", "open") })).toEqual({ x: 0, y: -12, width: 200, height: 24 });
  });

  it("stays between its ends, however short it is for its heads", () => {
    for (const lineStyle of LINE_STYLES)
      for (const start of ARROWHEADS)
        for (const end of ARROWHEADS)
          for (const width of [1, 7, 40]) {
            const line = { width, height: 1, thickness: 20, lineStyle, arrowheads: heads(start, end, 300) };
            const { x, width: wide } = frameOf(line);
            expect([x >= 0, x + wide <= width], `${lineStyle} ${start} ${end} ${width}`).toEqual([true, true]);
          }
  });

  it("is one piece while it is solid, whatever its heads", () => {
    for (const start of ARROWHEADS)
      for (const end of ARROWHEADS) expect(lineOutline({ ...LEVEL, arrowheads: heads(start, end) })).toHaveLength(1);
  });

  it("starts and ends with a dash, of 3 times its thickness, the gaps alike", () => {
    const dashes = spans({ lineStyle: "dashed", thickness: 10 }, { width: 230, height: 1 });
    expect(dashes).toEqual([
      [0, 30],
      [50, 80],
      [100, 130],
      [150, 180],
      [200, 230],
    ]);
    const [first, ...rest] = spans({ lineStyle: "dashed", thickness: 4, arrowheads: heads("triangle", "none") });
    // The first dash is one with its head.
    expect(first).toEqual([0, 28]);
    expect(rest.at(-1)?.[1]).toBe(200);
  });

  it("leaves a gap to see between its dashes at any length", () => {
    for (let width = 1; width < 300; width++) {
      const dashes = spans({ lineStyle: "dashed", thickness: 10 }, { width, height: 1 });
      for (const [i, [from]] of dashes.entries()) if (i) expect(from - dashes[i - 1][1]).toBeGreaterThan(6);
      expect(dashes.length > 1, `${width}`).toBe(width >= 70);
    }
  });

  it("draws round dots from end to end, apart from its heads", () => {
    const dots = spans({ lineStyle: "dotted", thickness: 10 }, { width: 210, height: 1 });
    expect(dots).toHaveLength(11);
    expect([dots[0], dots[1], dots.at(-1)]).toEqual([
      [0, 10],
      [20, 30],
      [200, 210],
    ]);
    const [head, dot] = spans({ lineStyle: "dotted", thickness: 10, arrowheads: heads("circle", "none") });
    expect([head, dot]).toEqual([
      [0, 40],
      [50, 60],
    ]);
  });

  it("is solid where it is too short for two dashes or a dot", () => {
    const short = { width: 8, height: 1, thickness: 10 };
    for (const lineStyle of ["dashed", "dotted"] as const)
      expect(lineOutline({ ...short, lineStyle })).toEqual(lineOutline(short));
  });
});
