import { describe, expect, it } from "vitest";
import {
  addedBytes,
  beginStroke,
  boxHeight,
  boxWidth,
  changedBox,
  EMPTY_IMAGE,
  isPaintableSize,
  MAX_HALVINGS,
  meanPixels,
  type PaintedImage,
  paintedImage,
  readPixels,
  type StrokeOptions,
  shrunkPixels,
  TILE,
  wholeCells,
} from "../../../web/lib/paint.ts";

const WIDE = { left: -1000, top: -1000, right: 3000, bottom: 3000 };
const RED = 0xff0000ff;
const options = (change: Partial<StrokeOptions> = {}): StrokeOptions => ({
  erase: false,
  color: [255, 0, 0],
  opacity: 1,
  hardness: 1,
  pitch: { x: 1, y: 1 },
  bounds: WIDE,
  ...change,
});

function paint(
  before: PaintedImage,
  points: [x: number, y: number, radius: number][],
  change?: Partial<StrokeOptions>,
) {
  const stroke = beginStroke(before, options(change));
  for (const [x, y, radius] of points) stroke.move({ x, y, radius });
  return stroke.end();
}

function must(image: PaintedImage | undefined): PaintedImage {
  if (!image) throw new Error("nothing painted");
  return image;
}

const at = (image: PaintedImage, x: number, y: number) =>
  readPixels(image, { left: x, top: y, right: x + 1, bottom: y + 1 })[0];
const alphaAt = (image: PaintedImage, x: number, y: number) => at(image, x, y) >>> 24;
const plain = (width: number, height: number, pixel: number) =>
  paintedImage(new Uint32Array(width * height).fill(pixel), width, height);

describe("a painted image", () => {
  it("gives back the pixels it was made of", () => {
    const data = Uint32Array.from({ length: 150 * 70 }, (_, i) => (i * 2654435761) >>> 0);
    const image = paintedImage(data, 150, 70);
    expect(readPixels(image, image.frame)).toEqual(data);
    const part = { left: 60, top: 10, right: 140, bottom: 68 };
    const read = readPixels(image, part);
    expect(read[0]).toBe(data[10 * 150 + 60]);
    expect(read.at(-1)).toBe(data[67 * 150 + 139]);
  });

  it("shrinks to a thumbnail, clear pixels left out of the color", () => {
    const image = plain(400, 200, RED);
    const small = shrunkPixels(image, 40);
    expect([small.width, small.height]).toEqual([40, 20]);
    expect([...small.data.slice(0, 4)]).toEqual([255, 0, 0, 255]);
    const dot = must(paint(EMPTY_IMAGE, [[50, 50, 20]]));
    const { data } = shrunkPixels(dot, 10);
    const inked = Array.from({ length: 100 }, (_, i) => [...data.slice(i * 4, i * 4 + 4)]).filter(
      ([, , , alpha]) => alpha,
    );
    expect(inked.length).toBeLessThan(100);
    expect(inked.every(([red, green, blue]) => red === 255 && !green && !blue)).toBe(true);
  });
});

describe("a painted image halved for a small view", () => {
  const mean = (image: PaintedImage, halvings: number) => {
    const side = 1 << halvings;
    return meanPixels(image, wholeCells(image.frame, side), halvings);
  };

  it("is the mean of each cell, a thin line kept", () => {
    const data = new Uint32Array(128 * 128).fill(0xffffffff);
    for (let x = 0; x < 128; x++) data[70 * 128 + x] = 0xff000000;
    const quarter = mean(paintedImage(data, 128, 128), 2);
    expect(quarter).toHaveLength(32 * 32);
    expect(quarter[17 * 32 + 5]).toBe(0xffbfbfbf);
    expect(quarter[16 * 32 + 5]).toBe(0xffffffff);
  });

  it("holds the brightest cell of the most halvings without running over", () => {
    expect([...new Set(mean(plain(128, 64, 0xffffffff), MAX_HALVINGS))]).toEqual([0xffffffff]);
    expect([...new Set(mean(plain(128, 64, 0xff3264c8), MAX_HALVINGS))]).toEqual([0xff3264c8]);
  });

  it("leaves clear pixels out of the color, and reads whole cells left of the first corner", () => {
    const dot = must(paint(EMPTY_IMAGE, [[-70, -3, 9]]));
    const half = mean(dot, 1);
    const inked = [...half].filter((pixel) => pixel >>> 24);
    expect(inked.length).toBeGreaterThan(40);
    expect(inked.every((pixel) => (pixel & 0xffffff) === 0xff)).toBe(true);
    expect(mean(dot, 0)).toEqual(readPixels(dot, dot.frame));
  });
});

describe("a clone stroke", () => {
  it("samples the version before the press, even across tiles and live draws", () => {
    const data = Uint32Array.from({ length: TILE * 2 }, (_, x) => 0xff112200 + x);
    const base = paintedImage(data, data.length, 1);
    const clone = { x: -1.2, y: 0 };
    const stroke = beginStroke(base, options({ clone }));
    stroke.move({ x: TILE - 1.5, y: 0.5, radius: 2 });
    stroke.draw();
    expect(at(stroke.live, TILE - 1, 0)).toBe(data[TILE - 2]);
    stroke.move({ x: TILE + 6.5, y: 0.5, radius: 2 });
    const next = must(stroke.end());
    for (let x = TILE - 2; x <= TILE + 6; x++) expect(at(next, x, 0)).toBe(data[x - 1]);
    expect(readPixels(base, base.frame)).toEqual(data);
    const again = must(paint(next, [[TILE + 0.5, 0.5, 1]], { clone }));
    expect(at(again, TILE, 0)).toBe(data[TILE - 2]);
  });

  it("lays a translucent source over the destination at the brush and selection coverage", () => {
    const blue = 0xffff0000;
    const data = new Uint32Array(20 * 20).fill(blue).fill(0x8000ff00, 0, 20 * 10);
    const base = paintedImage(data, 20, 20);
    const mask = new Uint8Array(TILE * TILE).fill(255, TILE * 10);
    mask[TILE * 15 + 10] = 128;
    mask[TILE * 15 + 11] = 0;
    const next = must(
      paint(base, [[10.5, 15.5, 4]], { clone: { x: 0, y: -10 }, opacity: 0.5, hardness: 0.5, mask: () => mask }),
    );
    expect(at(next, 9, 15)).toBe(0xffbf4000);
    expect(at(next, 10, 15)).toBe(0xffdf2000);
    expect(at(next, 11, 15)).toBe(blue);
    const edge = (at(next, 7, 15) >>> 8) & 255;
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(64);
  });

  it("ignores clear and out-of-frame samples without growing the preview or committing a stroke", () => {
    const base = paintedImage(new Uint32Array([RED, 0x00ff0000, 0]), 3, 1);
    for (const x of [1, 2, 3]) {
      const stroke = beginStroke(base, options({ clone: { x: x - 20, y: 0 } }));
      stroke.move({ x: 20.5, y: 0.5, radius: 0.5 });
      expect(stroke.draw()).toBeUndefined();
      expect(stroke.live.frame).toEqual(base.frame);
      expect(stroke.end()).toBeUndefined();
    }
    expect(paint(base, [[0.5, 0.5, 0.5]], { clone: { x: 1, y: 0 } })).toBeUndefined();
  });

  it("rounds the offset in image pixels and grows only where the source paints", () => {
    const base = must(paint(EMPTY_IMAGE, [[-4.5, -2.5, 0.5]], { opacity: 0.5 }));
    const next = must(paint(base, [[3, 1.75, 10]], { clone: { x: -5.9, y: -6.1 }, pitch: { x: 2, y: 0.5 } }));
    expect(at(next, 1, 3)).toBe(0x800000ff);
    expect(next.frame).toEqual({ left: -5, top: -3, right: 2, bottom: 4 });
  });
});

describe("a stroke", () => {
  it("makes a frame that hugs its paint, left and above the first corner too", () => {
    const image = must(paint(EMPTY_IMAGE, [[-20, -10, 5]]));
    expect(image.frame.left).toBeGreaterThanOrEqual(-26);
    expect(image.frame.right).toBeLessThanOrEqual(-14);
    expect(boxWidth(image.frame)).toBe(boxHeight(image.frame));
    expect(at(image, -20, -10)).toBe(RED);
    expect(alphaAt(image, -30, -10)).toBe(0);
  });

  it("grows the frame of the image it paints on, and an eraser never does", () => {
    const base = plain(100, 100, RED);
    expect(must(paint(base, [[120, 50, 10]])).frame).toMatchObject({ left: 0, top: 0, bottom: 100 });
    expect(must(paint(base, [[120, 50, 10]])).frame.right).toBeGreaterThan(129);
    expect(must(paint(base, [[95, 50, 10]], { erase: true })).frame).toEqual(base.frame);
  });

  it("covers a pixel once, however often it crosses it", () => {
    const back: [number, number, number][] = [
      [20, 20, 8],
      [80, 20, 8],
      [20, 20, 8],
      [80, 20, 8],
    ];
    const image = must(paint(EMPTY_IMAGE, back, { opacity: 0.5 }));
    expect(alphaAt(image, 50, 20)).toBe(128);
    expect(alphaAt(must(paint(image, back, { opacity: 0.5 })), 50, 20)).toBeGreaterThan(185);
  });

  it("lays its color over what is there, and erases by taking alpha alone", () => {
    const blue = plain(64, 64, 0xffff0000);
    const half = at(must(paint(blue, [[32, 32, 10]], { opacity: 0.5 })), 32, 32);
    expect([half & 255, (half >>> 16) & 255, half >>> 24]).toEqual([128, 128, 255]);
    const gone = must(paint(blue, [[32, 32, 10]], { erase: true, opacity: 0.25 }));
    expect(at(gone, 32, 32) >>> 0).toBe(0xbfff0000);
    expect(at(must(paint(blue, [[32, 32, 10]], { erase: true })), 32, 32)).toBe(0);
  });

  it("fades from the hard part of the brush to its edge", () => {
    const soft = must(paint(EMPTY_IMAGE, [[100, 100, 50]], { hardness: 0.2 }));
    const line = [0, 9, 20, 30, 40, 48].map((x) => alphaAt(soft, 100 + x, 100));
    expect(line[0]).toBe(255);
    expect(line[1]).toBe(255);
    expect(line).toEqual([...line].sort((a, b) => b - a));
    expect(line[5]).toBeLessThan(10);
    const hard = must(paint(EMPTY_IMAGE, [[100, 100, 50]]));
    expect(alphaAt(hard, 148, 100)).toBe(255);
    expect(alphaAt(hard, 151, 100)).toBe(0);
  });

  it("draws a large brush's solid tiles as it draws the rest", () => {
    const image = must(
      paint(EMPTY_IMAGE, [
        [500, 500, 300],
        [700, 500, 300],
      ]),
    );
    const pixels = readPixels(image, { left: 500, top: 300, right: 700, bottom: 700 });
    expect(pixels.every((pixel) => pixel === RED)).toBe(true);
  });

  it("stays round on the canvas when the layer is stretched", () => {
    const image = must(paint(EMPTY_IMAGE, [[100, 100, 40]], { pitch: { x: 0.5, y: 2 } }));
    expect(boxWidth(image.frame) / boxHeight(image.frame)).toBeCloseTo(4, 0);
    expect(at(image, 200, 50)).toBe(RED);
  });

  it("stays inside its bounds and its mask", () => {
    const bounds = { left: 0, top: 0, right: 50, bottom: 50 };
    const image = must(paint(EMPTY_IMAGE, [[50, 50, 20]], { bounds }));
    expect(image.frame).toMatchObject({ right: 50, bottom: 50 });
    const mask = () => Uint8Array.from({ length: TILE * TILE }, (_, i) => (i % TILE < 30 ? 255 : 0));
    const masked = must(paint(EMPTY_IMAGE, [[30, 30, 20]], { mask }));
    expect(alphaAt(masked, 29, 30)).toBe(255);
    expect(alphaAt(masked, 30, 30)).toBe(0);
    expect(masked.frame.right).toBe(30);
  });

  it("is nothing when it changed no pixel", () => {
    const bounds = { left: 0, top: 0, right: 50, bottom: 50 };
    expect(paint(EMPTY_IMAGE, [[90, 90, 10]], { bounds })).toBeUndefined();
    expect(paint(EMPTY_IMAGE, [[10, 10, 10]], { erase: true })).toBeUndefined();
    expect(paint(plain(64, 64, RED), [[10, 10, 10]])).toBeUndefined();
    expect(paint(EMPTY_IMAGE, [[10, 10, 10]], { mask: () => new Uint8Array(TILE * TILE) })).toBeUndefined();
  });

  it("leaves the version before as it was, and shares the tiles it didn't touch", () => {
    const base = plain(640, 640, 0xffff0000);
    const next = must(paint(base, [[32, 32, 10]]));
    expect(at(base, 32, 32)).toBe(0xffff0000);
    expect(addedBytes(next, base)).toBe(TILE * TILE * 4);
    expect(changedBox(base, next)).toEqual({ left: 0, top: 0, right: TILE, bottom: TILE });
    expect(changedBox(next, next)).toBeUndefined();
  });

  it("drops a tile it erased clean", () => {
    const dot = must(paint(EMPTY_IMAGE, [[32, 32, 5]]));
    const clean = must(paint(dot, [[32, 32, 20]], { erase: true }));
    expect(clean.tiles.size).toBe(0);
    expect(clean.frame).toEqual(dot.frame);
  });

  it("shows what changed as it goes", () => {
    const stroke = beginStroke(EMPTY_IMAGE, options());
    stroke.move({ x: 32, y: 32, radius: 10 });
    expect(stroke.draw()).toEqual({ left: 0, top: 0, right: 64, bottom: 64 });
    expect(alphaAt(stroke.live, 32, 32)).toBe(255);
    expect(stroke.draw()).toBeUndefined();
  });

  it("stops at the largest image there can be", () => {
    expect(isPaintableSize(8000, 5000)).toBe(true);
    expect(isPaintableSize(8000, 5001)).toBe(false);
    expect(isPaintableSize(20000, 10)).toBe(false);
    const far = { left: 0, top: 0, right: 40000, bottom: 40000 };
    const stroke = beginStroke(EMPTY_IMAGE, options({ bounds: far }));
    stroke.move({ x: 10, y: 10, radius: 5 });
    expect(stroke.cut).toBe(false);
    stroke.move({ x: 35000, y: 10, radius: 5 });
    expect(stroke.cut).toBe(true);
    expect(boxWidth(must(stroke.end()).frame)).toBeLessThanOrEqual(16384);
  });
});
