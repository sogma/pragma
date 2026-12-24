import { describe, expect, it } from "vitest";
import { areaRect, boxOnImage, NEW_PAINT, placePaint, regrown } from "../../../web/lib/paintPlace.ts";

const frame = (width: number, height: number, left = 0, top = 0) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("where a brush lands on an image", () => {
  it("follows the layer's place and scale", () => {
    const place = placePaint({ x: 100, y: 50, width: 200, height: 100 }, 0, frame(400, 200), true);
    expect(place.pitch).toEqual({ x: 0.5, y: 0.5 });
    expect(place.toBrush({ x: 110, y: 60 })).toEqual({ x: 10, y: 10 });
    expect(boxOnImage(place, { x: 100, y: 50, width: 20, height: 10 })).toEqual(frame(40, 20));
  });

  it("counts from the first version's corner once the frame grew left and up", () => {
    const place = placePaint({ x: 80, y: 40, width: 120, height: 60 }, 0, frame(120, 60, -20, -10), true);
    expect(place.toBrush({ x: 80, y: 40 })).toEqual({ x: -20, y: -10 });
  });

  it("turns with the layer", () => {
    const place = placePaint({ x: 0, y: 0, width: 200, height: 100 }, 90, frame(200, 100), true);
    // A quarter turn about the center: its left end points up.
    const { x, y } = place.toBrush({ x: 100, y: -50 });
    expect([Math.round(x), Math.round(y)]).toEqual([0, 50]);
    const [a, b, c, d, e, f] = place.matrix;
    expect([a * 100 + c * -50 + e, b * 100 + d * -50 + f].map(Math.round)).toEqual([0, 50]);
    expect(place.step).toBeUndefined();
  });

  it("grows a scaled image only by steps that keep the layer's size whole", () => {
    const rect = { x: 0, y: 0, width: 300, height: 100 };
    expect(placePaint(rect, 0, frame(300, 100), true).step).toEqual({ x: 1, y: 1 });
    expect(placePaint(rect, 0, frame(900, 200), true).step).toEqual({ x: 3, y: 2 });
    expect(placePaint(rect, 0, frame(1001, 100), true).step).toBeUndefined();
    expect(placePaint(rect, 0, frame(300, 100), false).step).toBeUndefined();
  });

  it("keeps what is painted where it was as the frame grows", () => {
    const rect = { x: 30, y: 10, width: 300, height: 100 };
    const place = placePaint(rect, 0, frame(900, 200), true);
    const after = { left: -30, top: 0, right: 930, bottom: 220 };
    expect(regrown(rect, place, frame(900, 200), after)).toEqual({ x: 20, y: 10, width: 320, height: 110 });
    expect(regrown({ x: 0, y: 0, width: 0, height: 0 }, NEW_PAINT, frame(0, 0), frame(40, 30, 5, 6))).toEqual({
      x: 5,
      y: 6,
      width: 40,
      height: 30,
    });
  });

  it("names the part of the canvas an area lies in", () => {
    const points = [
      { x: 10, y: 40 },
      { x: 60, y: 5 },
      { x: 30, y: 80 },
    ];
    expect(areaRect({ kind: "polygon", points })).toEqual({ x: 10, y: 5, width: 50, height: 75 });
  });
});
