// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createMaskSheet,
  flatMask,
  invertedMask,
  maskPixels,
  onCanvasGrid,
  type PlacedMask,
  shownBy,
  withArea,
} from "../../../web/lib/maskPixels.ts";
import { type PaintedImage, paintedImage, readPixels, TILE } from "../../../web/lib/paint.ts";

const CANVAS = { width: 100, height: 80 };
const pixel = (red: number, green = red, blue = red, alpha = 255) =>
  ((alpha << 24) | (blue << 16) | (green << 8) | red) >>> 0;
// The grey at a point of the mask's picture, past its frame too.
const at = ({ tiles }: PaintedImage, x: number, y: number) =>
  readPixels(
    { frame: { left: x, top: y, right: x + 1, bottom: y + 1 }, tiles },
    {
      left: x,
      top: y,
      right: x + 1,
      bottom: y + 1,
    },
  )[0] & 255;
const picture = (width: number, height: number, value: (x: number, y: number) => number) =>
  paintedImage(
    Uint32Array.from({ length: width * height }, (_, index) => value(index % width, Math.floor(index / width))),
    width,
    height,
  );
const area = (x: number, y: number, width: number, height: number) =>
  ({ kind: "rectangle", x, y, width, height }) as Parameters<typeof withArea>[1];

describe("a mask's pixels", () => {
  it("shows a layer by brightness, less what is clear", () => {
    expect([pixel(255), pixel(0), pixel(255, 255, 255, 0), pixel(255, 255, 255, 128)].map(shownBy)).toEqual([
      255, 0, 0, 128,
    ]);
    expect([pixel(255, 0, 0), pixel(0, 255, 0), pixel(0, 0, 255)].map(shownBy)).toEqual([54, 182, 18]);
  });

  it("reads a picture as greys, its edge run on past it", () => {
    const image = maskPixels(picture(70, 10, (x) => (x === 69 ? pixel(0, 255, 0) : pixel(255, 255, 255, 51))));
    expect([at(image, 0, 0), at(image, 69, 9), at(image, 100, 40)]).toEqual([51, 182, 182]);
  });

  it("holds one tile for all that is flat, and the same tiles where nothing changed", () => {
    const { image } = flatMask({ width: 1000, height: 1000 }, true);
    expect(new Set(image.tiles.values()).size).toBe(1);
    const read = maskPixels(picture(TILE, TILE, (x) => pixel(x)));
    expect([...maskPixels(read).tiles.values()][0]).toBe([...read.tiles.values()][0]);
  });

  it("exchanges what shows and what is hidden", () => {
    const { image } = flatMask(CANVAS, true);
    const half = maskPixels(picture(4, 4, (x) => pixel(x < 2 ? 200 : 0)));
    expect(at(invertedMask(image), 5, 5)).toBe(0);
    expect([at(invertedMask(half), 0, 0), at(invertedMask(half), 3, 0)]).toEqual([55, 255]);
    expect(at(invertedMask(invertedMask(half)), 0, 0)).toBe(200);
  });

  it("shows or hides an area, and nothing beside it", () => {
    // jsdom has no 2D context to draw an area's shape: its box says it all here.
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const none = flatMask(CANVAS, false);
    const shown = withArea(none, area(10, 20, 30, 40), true) as PaintedImage;
    expect([at(shown, 10, 20), at(shown, 39, 59), at(shown, 9, 20), at(shown, 40, 59)]).toEqual([255, 255, 0, 0]);
    const back = withArea({ image: shown, box: none.box }, area(10, 20, 10, 40), false) as PaintedImage;
    expect([at(back, 12, 30), at(back, 25, 30)]).toEqual([0, 255]);
  });
});

describe("a mask on the canvas's grid", () => {
  const placed = (box: Partial<PlacedMask["box"]>, value = (x: number) => pixel(x < 5 ? 0 : 255)): PlacedMask => ({
    image: maskPixels(picture(10, 10, value)),
    box: { x: 20, y: 30, width: 10, height: 10, ...box },
  });

  it("keeps the pixels of one that fits it, its edge run on over the rest of the canvas", () => {
    const { image, box } = onCanvasGrid(placed({}), CANVAS);
    expect(box).toEqual({ x: 0, y: 0, ...CANVAS });
    const { left, top } = image.frame;
    const on = (x: number, y: number) => at(image, left + x, top + y);
    expect([on(24, 35), on(25, 35), on(0, 0), on(99, 79)]).toEqual([0, 255, 0, 255]);
  });

  it("reaches past the canvas as far as the mask does", () => {
    expect(onCanvasGrid(placed({ x: -4, y: 75 }), CANVAS).box).toEqual({ x: -4, y: 0, width: 104, height: 85 });
  });

  it("draws one that is scaled or turned anew, as the canvas shows it", () => {
    const wide = onCanvasGrid(placed({ x: 0, y: 0, width: 100, height: 80 }), CANVAS);
    expect(wide.box).toEqual({ x: 0, y: 0, ...CANVAS });
    expect([at(wide.image, 40, 40), at(wide.image, 60, 40)]).toEqual([0, 255]);
    // A quarter turn puts what was its right half at the bottom.
    const turned = onCanvasGrid(placed({ x: 0, y: 0, width: 80, height: 80, rotation: 90 }), CANVAS);
    expect([at(turned.image, 40, 20), at(turned.image, 40, 60)]).toEqual([0, 255]);
  });

  it("covers a canvas too large to paint with coarser pixels", () => {
    const { image, box } = flatMask({ width: 20_001, height: 8000 }, true);
    expect(image.frame.right).toBeLessThan(20_001);
    expect(box.width).toBeGreaterThanOrEqual(20_001);
    expect(box.width / image.frame.right).toBe(box.height / image.frame.bottom);
  });
});

describe("the bitmap a browser draws", () => {
  const rowsOf = async (blob: Blob, across: number) => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const view = new DataView(bytes.buffer);
    const line = Math.ceil(across / 4) * 4;
    const down = -view.getInt32(22, true);
    expect([bytes[0], bytes[1], view.getInt32(18, true), bytes.length]).toEqual([
      0x42,
      0x4d,
      across,
      1078 + line * down,
    ]);
    return Array.from({ length: down }, (_, y) => [...bytes.subarray(1078 + y * line, 1078 + y * line + across)]);
  };

  it("holds the greys top row first, and takes a changed part alone", async () => {
    const image = maskPixels(picture(5, 2, (x, y) => pixel(x * 10 + y)));
    const sheet = createMaskSheet(image.frame, 1);
    sheet.write(image);
    expect(await rowsOf(sheet.bitmap(), 5)).toEqual([
      [0, 10, 20, 30, 40],
      [1, 11, 21, 31, 41],
    ]);
    sheet.write(flatMask({ width: 5, height: 2 }, true).image, { left: 1, top: 1, right: 3, bottom: 2 });
    expect((await rowsOf(sheet.bitmap(), 5))[1]).toEqual([1, 255, 255, 31, 41]);
  });

  it("means the pixels one of its own stands for", async () => {
    const image = maskPixels(picture(4, 2, (x) => pixel(x < 2 ? 0 : x * 40)));
    const sheet = createMaskSheet(image.frame, 2);
    sheet.write(image);
    expect(await rowsOf(sheet.bitmap(), 2)).toEqual([[0, 100]]);
  });
});
