import { describe, expect, it } from "vitest";
import { type AdjustmentFilter, type BlendMode, filterMatrix } from "../../src/protocol/canvasFile.ts";
import { lookMatrix } from "../../src/protocol/looks.ts";
import type { Lut } from "../../src/protocol/lutFile.ts";
import {
  composite,
  type PixelAdjustment,
  type PixelGroup,
  type PixelLayer,
  type Pixels,
} from "../../src/server/compositing.ts";

// Channel values as shares of 255 that land between whole steps, so a
// rounding at the half never decides a test: 51 is 0.2, 102 is 0.4.
const solid = (rgba: readonly number[], width = 1, height = 1): Pixels => ({
  width,
  height,
  data: Uint8Array.from({ length: width * height * 4 }, (_, i) => rgba[i % 4]),
});
const image = (rgba: readonly number[], fields: Partial<PixelLayer> = {}): PixelLayer => ({
  pixels: solid(rgba),
  x: 0,
  y: 0,
  opacity: 1,
  ...fields,
});
const pixel = async (layers: (PixelLayer | PixelGroup | PixelAdjustment)[]) => [...(await composite(1, 1, layers))];

// The source over the backdrop, both opaque: the blend function's own value.
const blended = (blend: BlendMode, backdrop: readonly number[], source: readonly number[]) =>
  pixel([image([...source, 255], { blend }), image([...backdrop, 255])]);

describe("compositing a canvas", () => {
  it("lays a layer over another at its opacity, and over nothing as it is", async () => {
    expect(await pixel([image([255, 0, 0, 255], { opacity: 0.25 }), image([255, 255, 255, 255])])).toEqual([
      255, 191, 191, 255,
    ]);
    expect(await pixel([image([255, 0, 0, 255], { opacity: 0.5 })])).toEqual([255, 0, 0, 128]);
    expect(await pixel([image([0, 0, 255, 255], { blend: "multiply" })])).toEqual([0, 0, 255, 255]);
  });

  it("blends with each separable mode's W3C function", async () => {
    const b = [153, 153, 153];
    const s = [102, 102, 102];
    expect(await blended("normal", b, s)).toEqual([102, 102, 102, 255]);
    expect(await blended("multiply", b, s)).toEqual([61, 61, 61, 255]);
    expect(await blended("screen", b, s)).toEqual([194, 194, 194, 255]);
    expect(await blended("overlay", b, s)).toEqual([133, 133, 133, 255]);
    expect(await blended("darken", b, s)).toEqual([102, 102, 102, 255]);
    expect(await blended("lighten", b, s)).toEqual([153, 153, 153, 255]);
    expect(await blended("hard-light", b, s)).toEqual([122, 122, 122, 255]);
    expect(await blended("difference", b, s)).toEqual([51, 51, 51, 255]);
    expect(await blended("exclusion", b, s)).toEqual([133, 133, 133, 255]);
    expect(await blended("color-dodge", [51, 0, 255], [102, 102, 102])).toEqual([85, 0, 255, 255]);
    expect(await blended("color-burn", [204, 255, 0], [153, 153, 153])).toEqual([170, 255, 0, 255]);
    // Soft light's three branches: a dark source, and a light one over a
    // backdrop above and below a quarter.
    expect(await blended("soft-light", [153, 153, 51], [102, 204, 204])).toEqual([141, 180, 89, 255]);
  });

  it("blends with each non-separable mode's W3C function", async () => {
    const warm = [204, 102, 51];
    expect(await blended("hue", warm, [51, 102, 204])).toEqual([80, 131, 233, 255]);
    expect(await blended("saturation", warm, [102, 102, 102])).toEqual([127, 127, 127, 255]);
    expect(await blended("color", [153, 153, 153], [255, 0, 0])).toEqual([255, 109, 109, 255]);
    expect(await blended("luminosity", [255, 0, 0], [102, 102, 102])).toEqual([255, 36, 36, 255]);
  });

  it("adds with plus-lighter, alpha too", async () => {
    expect(await blended("plus-lighter", [102, 102, 204], [102, 204, 204])).toEqual([204, 255, 255, 255]);
    expect(await pixel([image([255, 0, 0, 255], { opacity: 0.5, blend: "plus-lighter" })])).toEqual([255, 0, 0, 128]);
  });

  // The nested fixture: a Multiply layer in a group, over red outside it.
  const shade = image([102, 102, 102, 255], { blend: "multiply" });
  const red = image([255, 0, 0, 255]);
  const group = (fields: Partial<PixelGroup>): PixelGroup => ({
    kind: "group",
    isolated: false,
    opacity: 1,
    layers: [shade],
    ...fields,
  });

  it("blends a pass-through group's layers with what lies beneath the group", async () => {
    expect(await pixel([group({}), red])).toEqual([102, 0, 0, 255]);
  });

  it("draws an isolated group's layers as one picture first, then lays it over at its opacity and blend", async () => {
    expect(await pixel([group({ isolated: true }), red])).toEqual([102, 102, 102, 255]);
    const light = group({
      isolated: true,
      opacity: 0.25,
      layers: [image([204, 204, 204, 255], { blend: "multiply" })],
    });
    expect(await pixel([light, red])).toEqual([242, 51, 51, 255]);
    expect(await pixel([group({ isolated: true, blend: "multiply" }), red])).toEqual([102, 0, 0, 255]);
  });

  it("hands the thread back while it draws a large canvas", async () => {
    let answered = false;
    setImmediate(() => {
      answered = true;
    });
    const large = { pixels: solid([0, 0, 255, 255], 2048, 1024), x: 0, y: 0, opacity: 1 };
    expect(await composite(2048, 1024, [large]).then(() => answered)).toBe(true);
  });

  it("clips a layer to the canvas and an isolated group to what it draws", async () => {
    const wide = { pixels: solid([0, 0, 255, 255], 3, 1), x: -1, y: 0, opacity: 1 };
    const out = await composite(3, 2, [{ kind: "group", isolated: true, opacity: 1, layers: [wide] }]);
    expect([...out]).toEqual([0, 0, 255, 255, 0, 0, 255, 255, 0, 0, 0, 0, ...Array(12).fill(0)]);
  });
});

// Each value is the one a browser drew through backdrop-filter, to a step of
// a channel; test/e2e/canvas.spec.ts compares the two through the file.
describe("an adjustment", () => {
  const BASE = [160, 80, 48, 255];
  const adjustment = (
    filter: AdjustmentFilter,
    amount: number,
    fields: Partial<PixelAdjustment> = {},
  ): PixelAdjustment => ({
    kind: "adjustment",
    change: { matrix: filterMatrix(filter, amount) },
    opacity: 1,
    ...fields,
  });
  const adjusted = (filter: AdjustmentFilter, amount: number) => pixel([adjustment(filter, amount), image(BASE)]);

  it("changes what lies beneath it by each filter function's own formula, in sRGB", async () => {
    expect(await adjusted("brightness", 140)).toEqual([224, 112, 67, 255]);
    expect(await adjusted("contrast", 60)).toEqual([147, 99, 80, 255]);
    expect(await adjusted("saturate", 250)).toEqual([255, 58, 0, 255]);
    expect(await adjusted("hue-rotate", -40)).toEqual([175, 70, 101, 255]);
    expect(await adjusted("grayscale", 100)).toEqual([95, 95, 95, 255]);
    expect(await adjusted("grayscale", 40)).toEqual([134, 86, 67, 255]);
    expect(await adjusted("sepia", 100)).toEqual([133, 119, 93, 255]);
    expect(await adjusted("invert", 30)).toEqual([141, 109, 96, 255]);
  });

  it("draws over what lies beneath it as a layer of those pixels would, in its mode at its opacity", async () => {
    const contrast = { blend: "luminosity" } as const;
    expect(await pixel([adjustment("contrast", 200, contrast), image(BASE)])).toEqual([137, 57, 25, 255]);
    expect(await pixel([adjustment("contrast", 200, { ...contrast, opacity: 0.5 }), image(BASE)])).toEqual([
      148, 68, 36, 255,
    ]);
    expect(await pixel([adjustment("invert", 100, { opacity: 0.5 }), image([255, 0, 0, 255])])).toEqual([
      128, 128, 128, 255,
    ]);
  });

  it("keeps a clear part clear, and lays its filtered copy over a part that shows through", async () => {
    expect(await pixel([adjustment("invert", 100)])).toEqual([0, 0, 0, 0]);
    expect(await pixel([adjustment("invert", 100), image([255, 0, 0, 128])])).toEqual([85, 170, 170, 192]);
    expect(await pixel([adjustment("invert", 100, { opacity: 0.5 }), image([255, 0, 0, 128])])).toEqual([
      153, 102, 102, 160,
    ]);
  });

  it("reaches beneath a group that passes through, and stops at one that is isolated", async () => {
    const drawn = (isolated: boolean) =>
      composite(2, 1, [
        { kind: "group", isolated, opacity: 1, layers: [adjustment("invert", 100), image([255, 0, 0, 255])] },
        { pixels: solid([0, 0, 255, 255], 2), x: 0, y: 0, opacity: 1 },
      ]);
    expect([...(await drawn(false))]).toEqual([0, 255, 255, 255, 255, 255, 0, 255]);
    expect([...(await drawn(true))]).toEqual([0, 255, 255, 255, 0, 0, 255, 255]);
  });
});

// A cube of `size` points a side whose red, green and blue at each point
// `at` gives, red changing fastest as a .cube file lists them.
function cube(size: number, at: (r: number, g: number, b: number) => readonly number[], domainMax = 1): Lut {
  const table = new Float32Array(size ** 3 * 3);
  let i = 0;
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        table.set(at(r / (size - 1), g / (size - 1), b / (size - 1)), i);
        i += 3;
      }
  return { size, table, domainMin: [0, 0, 0], domainMax: [domainMax, domainMax, domainMax] };
}

describe("a LUT adjustment", () => {
  const BASE = [160, 80, 48, 255];
  const looked = (lut: Lut, fields: Partial<PixelAdjustment> = {}, under = BASE) =>
    pixel([{ kind: "adjustment", change: { lut }, opacity: 1, ...fields }, image(under)]);

  it("looks each color up in the cube, between its points as a GPU reads it", async () => {
    expect(await looked(cube(2, (r, g, b) => [r, g, b]))).toEqual(BASE);
    expect(await looked(cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b]))).toEqual([95, 175, 207, 255]);
    // Red squared, sampled at 0, 0.5 and 1: straight lines between them.
    const squared = cube(3, (r) => [r * r, 0, 0]);
    expect(await looked(squared, {}, [102, 0, 0, 255])).toEqual([51, 0, 0, 255]);
    expect(await looked(squared, {}, [153, 0, 0, 255])).toEqual([102, 0, 0, 255]);
  });

  it("places a color in the cube's input range first, one past it taking the edge's", async () => {
    expect(await looked(cube(2, (r, g, b) => [r, g, b], 0.5))).toEqual([255, 160, 96, 255]);
  });

  it("keeps a clear part clear, and blends in its mode at its opacity", async () => {
    const invert = cube(2, (r, g, b) => [1 - r, 1 - g, 1 - b]);
    expect(await pixel([{ kind: "adjustment", change: { lut: invert }, opacity: 1 }])).toEqual([0, 0, 0, 0]);
    expect(await looked(invert, { opacity: 0.5 }, [255, 0, 0, 255])).toEqual([128, 128, 128, 255]);
  });

  it("draws one of Pragma's looks as its matrix, a gray of its mix", async () => {
    const look = await pixel([
      { kind: "adjustment", change: { matrix: lookMatrix("panchromatic") }, opacity: 1 },
      image(BASE),
    ]);
    expect(look).toEqual([95, 95, 95, 255]);
  });
});
