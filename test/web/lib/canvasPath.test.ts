import { describe, expect, it } from "vitest";
import { type PathLine, parsePath } from "../../../src/protocol/canvasPath.ts";
import { areaIn, boxAround, isOnPath, isPath, lineOf, type PathLayer } from "../../../web/lib/canvasPath.ts";

const layer = (over: Partial<PathLayer> = {}): PathLayer => ({
  ...{ kind: "shape", shape: "path", name: "Path", color: "none", opacity: 1 },
  ...{ x: 100, y: 50, width: 200, height: 100, path: "M0 100 C20 0 80 0 100 100", ...over },
});
const LINE: PathLine = {
  closed: false,
  points: [
    { x: 40, y: 200, out: { x: 60, y: -150 } },
    { x: 251, y: 90 },
    { x: 300, y: 217, in: { x: -20, y: -40 } },
  ],
};

describe("a path layer's line", () => {
  it("lies where the canvas draws it, a turned one around its box's middle", () => {
    expect(lineOf(layer())?.points).toEqual([
      { x: 100, y: 150, out: { x: 40, y: -100 } },
      { x: 300, y: 150, in: { x: -40, y: -100 } },
    ]);
    expect(lineOf(layer({ rotation: 180 }))?.points.map(({ x, y }) => [x, y])).toEqual([
      [300, 50],
      [100, 50],
    ]);
  });

  it("is put in a whole-pixel box around the line itself, its handles outside", () => {
    const box = boxAround(LINE);
    expect(box).toMatchObject({ x: 40, y: 85, width: 260, height: 132 });
    expect(
      boxAround({
        closed: false,
        points: [
          { x: 5, y: 5 },
          { x: 90, y: 5 },
        ],
      }),
    ).toMatchObject({
      ...{ x: 5, y: 5, width: 85, height: 1 },
      path: "M0 0 L100 0",
    });
  });

  it("comes back to a hair of where it was from any turn", () => {
    for (const rotation of [0, 30, 90, 137.5, 180, 270, 359]) {
      const back = lineOf(layer({ rotation, ...boxAround(LINE, rotation) }));
      expect(back?.points).toHaveLength(3);
      for (const [i, point] of (back?.points ?? []).entries()) {
        const was = LINE.points[i];
        expect(Math.hypot(point.x - was.x, point.y - was.y), `${rotation}`).toBeLessThan(0.02);
        for (const side of ["in", "out"] as const) {
          expect(point[side]?.x ?? 0).toBeCloseTo(was[side]?.x ?? 0, 1);
          expect(point[side]?.y ?? 0).toBeCloseTo(was[side]?.y ?? 0, 1);
        }
      }
    }
  });

  it("keeps its box from moving however often it is written", () => {
    let box = { ...boxAround(LINE, 30) };
    for (let i = 0; i < 20; i++) box = boxAround(lineOf(layer({ rotation: 30, ...box })) as PathLine, 30);
    expect(box).toMatchObject({ x: boxAround(LINE, 30).x, width: boxAround(LINE, 30).width });
  });

  it("is a path's alone", () => {
    expect([isPath(layer()), isPath({ kind: "shape", shape: "star" }), isPath(undefined)]).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe("a press on a path", () => {
  const stroke = { width: 20, color: "#000000", position: "center" } as const;
  it("counts on its line, its stroke and its color, and not in the empty box", () => {
    expect(isOnPath(layer(), { x: 100, y: 150 }, 3)).toBe(true);
    expect(isOnPath(layer(), { x: 200, y: 140 }, 3)).toBe(false);
    expect(isOnPath(layer({ color: "#ff0000" }), { x: 200, y: 140 }, 3)).toBe(true);
    expect(isOnPath(layer(), { x: 200, y: 66 }, 3)).toBe(false);
    expect(isOnPath(layer({ stroke }), { x: 200, y: 66 }, 3)).toBe(true);
    expect(isOnPath(layer({ stroke: { ...stroke, hidden: true } }), { x: 200, y: 66 }, 3)).toBe(false);
  });

  it("reaches as far as an outside stroke on a closed one, and half on an open one", () => {
    const outside = { ...stroke, position: "outside" } as const;
    const ring = layer({ path: "M0 0 L100 0 L100 100 L0 100 Z", stroke: outside });
    expect(isOnPath(ring, { x: 200, y: 32 }, 3)).toBe(true);
    expect(isOnPath(layer({ path: "M0 0 L100 0 L100 100", stroke: outside }), { x: 200, y: 32 }, 3)).toBe(false);
  });
});

describe("a path as a selection", () => {
  const line = (text: string) => parsePath(text) as PathLine;
  it("is what it goes around, cut off at the canvas's edges", () => {
    expect(areaIn(line("M10 10 L60 10 L60 60 L10 60 Z"), { width: 100, height: 100 })).toEqual({
      kind: "polygon",
      points: [
        { x: 10, y: 10 },
        { x: 60, y: 10 },
        { x: 60, y: 60 },
        { x: 10, y: 60 },
      ],
    });
    const cut = areaIn(line("M-50 20 L150 20 L150 80 L-50 80 Z"), { width: 100, height: 100 });
    expect(cut).toMatchObject({ kind: "polygon" });
    const places = cut && "points" in cut ? cut.points.map(({ x, y }) => `${x} ${y}`) : [];
    expect(new Set(places)).toEqual(new Set(["0 20", "100 20", "100 80", "0 80"]));
    // An infinite canvas has no edges.
    expect(areaIn(line("M-50 20 L150 20 L150 80 Z"))).toMatchObject({ points: [{ x: -50 }, { x: 150 }, { x: 150 }] });
  });

  it("closes an open one, and is none for a straight line or one off the canvas", () => {
    expect(areaIn(line("M0 0 L50 0 L50 50"), { width: 100, height: 100 })).toMatchObject({ kind: "polygon" });
    expect(areaIn(line("M0 0 L50 0"), { width: 100, height: 100 })).toBeUndefined();
    expect(areaIn(line("M-50 -50 L-10 -50 L-10 -10 Z"), { width: 100, height: 100 })).toBeUndefined();
  });
});
