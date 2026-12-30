import { describe, expect, it } from "vitest";
import { CLONE_STAMP_DEFAULTS } from "../../../web/lib/brushSettings.ts";
import { beginStroke, paintedImage, readPixels } from "../../../web/lib/paint.ts";
import { boxOnImage, cloneOffset, clonePixels, NEW_PAINT, placePaint, regrown } from "../../../web/lib/paintPlace.ts";

const frame = (width: number, height: number, left = 0, top = 0) => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
});

describe("the Clone Stamp preview", () => {
  it("matches a single dab on clear pixels, including source alpha, opacity and the soft edge", () => {
    const source = new Uint32Array(24 * 12);
    for (let y = 0; y < 12; y++) source.fill(0x80ef6712, y * 24, y * 24 + 12);
    const image = paintedImage(source, 24, 12);
    const brush = { ...CLONE_STAMP_DEFAULTS, size: 10, hardness: 35, opacity: 65 };
    const point = { x: 18, y: 6 };
    const offset = { x: -12.25, y: 0 };
    const preview = clonePixels(10, image, NEW_PAINT, { point, offset, brush, bounds: image.frame });
    const stroke = beginStroke(image, {
      clone: offset,
      color: [0, 0, 0],
      erase: false,
      pitch: NEW_PAINT.pitch,
      bounds: image.frame,
      hardness: brush.hardness / 100,
      opacity: brush.opacity / 100,
    });
    stroke.move({ ...point, radius: brush.size / 2 });
    stroke.draw();
    expect(preview[55]).toBe(0x53ef6712);
    expect(preview).toEqual(readPixels(stroke.live, frame(10, 10, 13, 1)));
  });

  it("follows a rotated, stretched source and clips to the destination selection", () => {
    const source = Uint32Array.from({ length: 144 }, (_, i) => 0xff000000 + i);
    const image = paintedImage(source, 12, 12);
    const place = placePaint({ x: 40, y: 60, width: 24, height: 12 }, 90, image.frame, true);
    const offset = { x: 2, y: -3.8 };
    const preview = clonePixels(9, image, place, {
      point: { x: 51.5, y: 67 },
      brush: { ...CLONE_STAMP_DEFAULTS, size: 9, hardness: 100 },
      bounds: image.frame,
      offset,
      selection: { kind: "rectangle", x: 51, y: 60, width: 10, height: 20 },
    });
    expect(cloneOffset(place, offset).x).toBeCloseTo(-1.9);
    expect(preview[4 * 9 + 3]).toBe(0);
    expect(preview[4 * 9 + 4]).toBe(source[4 * 12 + 4]);
    expect(preview[4 * 9 + 5]).toBe(source[3 * 12 + 4]);
    expect(preview[6 * 9 + 4]).toBe(source[4 * 12 + 5]);
  });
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
});
