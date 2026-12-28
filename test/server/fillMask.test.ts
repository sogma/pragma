import { describe, expect, it } from "vitest";
import { layerAlpha } from "../../src/server/fillArea.ts";
import { changedPixels } from "../../src/server/fillMask.ts";
import type { Pixels } from "../../src/server/pixels.ts";

// What a model adds is told from what it redrew: every picture here comes
// back with the noise of one, rougher inside the area, as real ones do.

const WIDTH = 360;
const HEIGHT = 300;
type Rgb = [number, number, number];
type Draw = (x: number, y: number) => Rgb | undefined;

/** Numbers from -1 to 1, the same ones each time. */
function noise(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return (((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * 2 - 1;
  };
}

// Ground with a texture and a slope of light, as a road has.
const ground: Draw = (x, y) => {
  const at = 90 + x / 8 + 14 * Math.sin(x / 3) * Math.cos(y / 5);
  return [at, at - 8, at - 20];
};
const picture = (draw: Draw): Pixels => {
  const data = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let i = 0; i < WIDTH * HEIGHT; i++)
    data.set([...(draw(i % WIDTH, Math.floor(i / WIDTH)) ?? [0, 0, 0]), 255], i * 4);
  return { width: WIDTH, height: HEIGHT, data };
};
const over =
  (...layers: Draw[]): Draw =>
  (x, y) =>
    layers.reduceRight<Rgb | undefined>((drawn, layer) => drawn ?? layer(x, y), undefined);

const AREA = { left: 70, top: 60, right: 290, bottom: 240 };
const inArea = (x: number, y: number) => x >= AREA.left && x < AREA.right && y >= AREA.top && y < AREA.bottom;

/** The mask for `made` drawn where `sent` was, and how much shows at a place. */
function maskOf(made: Draw, sent: Draw = ground, outside: Draw = sent) {
  const covered = new Float32Array(WIDTH * HEIGHT);
  for (let i = 0; i < covered.length; i++) covered[i] = inArea(i % WIDTH, Math.floor(i / WIDTH)) ? 1 : 0;
  const answer = picture((x, y) => (inArea(x, y) ? made(x, y) : outside(x, y)));
  const random = noise(7);
  for (let i = 0; i < covered.length; i++) {
    const rough = covered[i] ? 6 : 3;
    for (let c = 0; c < 3; c++)
      answer.data[i * 4 + c] = Math.max(0, Math.min(255, Math.round(answer.data[i * 4 + c] + random() * rough)));
  }
  const window = { x: 0, y: 0, width: WIDTH, height: HEIGHT, sent: { width: WIDTH, height: HEIGHT } };
  const mask = changedPixels({
    sent: picture(sent),
    made: answer,
    covered,
    alpha: layerAlpha(covered, new Uint8Array(covered.length).fill(255), window),
  });
  return { mask, at: (x: number, y: number) => mask?.[y * WIDTH + x] };
}

const disc =
  (cx: number, cy: number, radius: number, color: Rgb): Draw =>
  (x, y) =>
    Math.hypot(x - cx, y - cy) <= radius ? color : undefined;
const BLUE: Rgb = [30, 60, 190];

describe("what a fill changed", () => {
  it("shows an object to its edge and hides the ground around it", () => {
    const { mask, at } = maskOf(over(ground, disc(180, 150, 40, BLUE)));
    expect(at(180, 150)).toBe(255);
    expect(at(180 + 38, 150)).toBe(255);
    expect(at(180 + 43, 150)).toBe(0);
    expect(at(100, 90)).toBe(0);
    // Past the area too, where the layer fades out over what was sent.
    expect(at(AREA.left - 10, 150)).toBe(0);
    const shown = [...(mask ?? [])].reduce((sum, each) => sum + each / 255, 0);
    expect(shown / (Math.PI * 40 ** 2)).toBeCloseTo(1, 1);
  });

  it("keeps an object across the selection edge but drops a separate change outside", () => {
    const made = over(ground, disc(75, 150, 16, BLUE), disc(180, 150, 16, BLUE), disc(50, 90, 10, BLUE));
    const { at } = maskOf(made, ground, made);
    expect([at(65, 150), at(75, 150), at(180, 150)]).toEqual([255, 255, 255]);
    expect(at(50, 90)).toBe(0);
  });

  it("still hides a change outside when none or all of the selection changed", () => {
    const outside = over(ground, disc(50, 90, 10, BLUE));
    expect(maskOf(ground, ground, outside).mask?.some((opacity) => opacity > 0)).toBe(false);
    const { at } = maskOf(() => BLUE, ground, outside);
    expect([at(50, 90), at(180, 150)]).toEqual([0, 255]);
  });

  it("keeps a one-pixel line sharp", () => {
    const line: Draw = (x, y) => (y === 150 && x >= 110 && x < 250 ? BLUE : undefined);
    const { at } = maskOf(over(ground, line));
    expect([at(180, 149), at(180, 150), at(180, 151)]).toEqual([0, 255, 0]);
  });

  it("ignores strands of hair redrawn a pixel over beside an object and its shadow", () => {
    const hair =
      (offset: number): Draw =>
      (x, y) => {
        if (x < 100 || x >= 150 || y < 90 || y >= 210) return;
        return (x + offset) % 2 ? [110, 90, 70] : [40, 20, 0];
      };
    const shadow: Draw = (x, y) => {
      if (x < 160 || x >= 230 || y < 165 || y >= 215) return;
      const [r, g, b] = ground(x, y) as Rgb;
      return [r - 10, g - 10, b - 10];
    };
    const arm: Draw = (x, y) => (y === 150 && x >= 110 && x < 160 ? BLUE : undefined);
    const made = over(ground, hair(1), shadow, disc(180, 150, 30, BLUE), arm);
    const { at } = maskOf(made, over(ground, hair(0)));
    expect([at(180, 150), at(195, 190), at(120, 150)]).toEqual([255, 255, 255]);
    expect([at(120, 149), at(121, 149)]).toEqual([0, 0]);
  });

  it("keeps texture added to a plain surface or removed from it even when the mean color stays the same", () => {
    const plain: Draw = () => [120, 120, 120];
    const stripes: Draw = (x, y) =>
      x >= 125 && x < 235 && y >= 90 && y < 210 ? (x % 2 ? [190, 190, 190] : [50, 50, 50]) : undefined;
    const patterned = over(plain, stripes);
    for (const { at } of [maskOf(patterned, plain), maskOf(plain, patterned)]) {
      expect([at(180, 150), at(181, 150), at(100, 150)]).toEqual([255, 255, 0]);
    }
  });

  it("shows a shadow too faint to tell from grain pixel by pixel, but no ripples", () => {
    const shadow: Draw = (x, y) => {
      const [r, g, b] = ground(x, y) as Rgb;
      const near = Math.hypot((x - 180) / 60, (y - 195) / 22) < 1;
      return near ? [r - 10, g - 10, b - 10] : undefined;
    };
    const ripples: Draw = (x, y) => {
      const by = y < 95 ? 5 * Math.sin((x + y) / 2) : 0;
      return (ground(x, y) as Rgb).map((each) => each + by) as Rgb;
    };
    const { at } = maskOf(over(ripples, shadow, disc(180, 150, 40, BLUE)));
    expect(at(140, 195)).toBe(255);
    expect(at(140, 80)).toBe(0);
    expect(at(220, 85)).toBe(0);
  });

  it("fills the gaps where an object has the ground's own colors, but not ground seen through it", () => {
    const eye: Draw = (x, y) => (Math.hypot(x - 180, y - 150) < 5 ? ground(x, y) : undefined);
    expect(maskOf(over(ground, disc(180, 150, 50, BLUE), eye)).at(180, 150)).toBe(255);
    const hole: Draw = (x, y) => (Math.hypot(x - 180, y - 150) < 34 ? ground(x, y) : undefined);
    const ring = maskOf(over(ground, disc(180, 150, 50, BLUE), hole));
    expect(ring.at(180, 150)).toBe(0);
    expect(ring.at(180 + 42, 150)).toBe(255);
  });

  it("keeps several small objects, and drops a speck beside a large one", () => {
    const birds = maskOf(over(ground, disc(120, 100, 6, BLUE), disc(180, 120, 5, BLUE), disc(230, 90, 7, BLUE)));
    expect([birds.at(120, 100), birds.at(180, 120), birds.at(230, 90)]).toEqual([255, 255, 255]);
    const speck = maskOf(over(ground, disc(180, 160, 45, BLUE), disc(90, 80, 2, BLUE)));
    expect([speck.at(180, 160), speck.at(90, 80)]).toEqual([255, 0]);
  });

  it("shows the ground put back where an object was", () => {
    const { at } = maskOf(ground, over(ground, disc(180, 150, 40, BLUE)));
    expect([at(180, 150), at(100, 90)]).toEqual([255, 0]);
  });

  it("is none when nothing changed, or all of the area did", () => {
    expect(maskOf(ground).mask).toBeUndefined();
    expect(maskOf(() => [200, 210, 240]).mask).toBeUndefined();
    const warmer: Draw = (x, y) => {
      const [r, g, b] = ground(x, y) as Rgb;
      return [r + 25, g + 6, b - 18];
    };
    expect(maskOf(warmer).mask).toBeUndefined();
  });
});
