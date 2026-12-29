import { describe, expect, it } from "vitest";
import { carryColors, outlinesOf } from "../../../web/lib/imageCut.ts";
import { loopArea } from "../../../web/lib/outlineLoops.ts";

const [WIDTH, HEIGHT] = [60, 40];
const RED = 0x0000ff;
const BLUE = 0xff0000;

// Pixels as a canvas holds them, alpha in their highest byte.
function image(at: (x: number, y: number) => { color?: number; alpha: number }): Uint32Array {
  const pixels = new Uint32Array(WIDTH * HEIGHT);
  for (let y = 0; y < HEIGHT; y++)
    for (let x = 0; x < WIDTH; x++) {
      const { color = RED, alpha } = at(x, y);
      pixels[y * WIDTH + x] = ((alpha << 24) | color) >>> 0;
    }
  return pixels;
}
const colorOf = (pixels: Uint32Array, x: number, y: number) => pixels[y * WIDTH + x] & 0xffffff;

describe("the outline of an image", () => {
  it("goes around what it shows, about its middle with y pointing up", () => {
    const loops = outlinesOf(
      image((x, y) => ({ alpha: x >= 10 && x < 30 && y < 10 ? 255 : 0 })),
      WIDTH,
      HEIGHT,
    );
    expect(loops).toHaveLength(1);
    const [xs, ys] = [loops[0].map(({ x }) => x), loops[0].map(({ y }) => y)];
    expect([Math.min(...xs), Math.max(...xs)].map(Math.round)).toEqual([-20, 0]);
    expect([Math.min(...ys), Math.max(...ys)].map(Math.round)).toEqual([10, 20]);
    expect(Math.abs(loopArea(loops[0]))).toBeCloseTo(200, -1);
  });

  it("lies where a soft edge is half as opaque, and leaves out specks", () => {
    const soft = outlinesOf(
      image((x) => ({ alpha: Math.max(0, Math.min(255, (x - 20) * 25.5)) })),
      WIDTH,
      HEIGHT,
    );
    expect(Math.min(...soft[0].map(({ x }) => x))).toBeCloseTo(-4.5, 0);
    expect(
      outlinesOf(
        image((x, y) => ({ alpha: x === 5 && y === 5 ? 60 : 0 })),
        WIDTH,
        HEIGHT,
      ),
    ).toEqual([]);
  });
});

describe("the colors past an outline", () => {
  it("are those beside it, over a soft edge that kept some of its background", () => {
    // Red up to a soft edge with blue in it, then nothing.
    const pixels = image((x) =>
      x < 20 ? { alpha: 255 } : x < 22 ? { color: BLUE, alpha: 140 } : { alpha: 0, color: 0 },
    );
    carryColors(pixels, WIDTH);
    for (const x of [19, 20, 21, 25, 30]) expect(colorOf(pixels, x, 20)).toBe(RED);
    expect(pixels.every((pixel) => pixel >>> 24 === 255)).toBe(true);
  });

  it("keep what is only partly clear all over", () => {
    const pixels = image((x) => ({ color: x < 30 ? RED : BLUE, alpha: 180 }));
    carryColors(pixels, WIDTH);
    expect([colorOf(pixels, 3, 3), colorOf(pixels, 50, 3)]).toEqual([RED, BLUE]);
  });
});
