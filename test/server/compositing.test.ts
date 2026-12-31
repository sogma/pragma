import { describe, expect, it } from "vitest";
import {
  type AdjustmentFilter,
  adjustmentMatrices,
  type BlendMode,
  filterMatrix,
  hueSaturationMatrices,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import type { ChannelMixer } from "../../src/protocol/channelMixer.ts";
import type { ChannelCurves } from "../../src/protocol/curves.ts";
import { lookMatrix } from "../../src/protocol/looks.ts";
import type { Lut } from "../../src/protocol/lutFile.ts";
import {
  drawnLayer,
  effectNeeds,
  effectReach,
  maskCoverage,
  type PixelAdjustment,
  type PixelGroup,
  type PixelLayer,
  type PixelMask,
} from "../../src/server/compositing.ts";
import { type Channels, clip, grow, type Pixels } from "../../src/server/pixels.ts";
import { composite } from "../../src/server/stackDrawing.ts";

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

  it("leaves no color in a pixel too faint to show", async () => {
    expect(await pixel([image([200, 100, 50, 255], { opacity: 0.002 })])).toEqual([200, 100, 50, 1]);
    expect(await pixel([image([200, 100, 50, 255], { opacity: 0.001 })])).toEqual([0, 0, 0, 0]);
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
    change: { matrices: [filterMatrix(filter, amount)] },
    opacity: 1,
    ...fields,
  });
  const adjusted = (filter: AdjustmentFilter, amount: number) => pixel([adjustment(filter, amount), image(BASE)]);
  const paired = (brightness: number, contrast: number, fields: Partial<PixelAdjustment> = {}): PixelAdjustment => ({
    kind: "adjustment",
    change: { matrices: adjustmentMatrices({ filter: "brightness-contrast", brightness, contrast }) ?? [] },
    opacity: 1,
    ...fields,
  });
  const toned = (hue: number, saturation: number, lightness: number): PixelAdjustment => ({
    kind: "adjustment",
    change: { matrices: hueSaturationMatrices({ hue, saturation, lightness }) },
    opacity: 1,
  });

  it("changes what lies beneath it by each filter function's own formula, in sRGB", async () => {
    expect(await pixel([paired(140, 100), image(BASE)])).toEqual([224, 112, 67, 255]);
    expect(await pixel([paired(100, 60), image(BASE)])).toEqual([147, 99, 80, 255]);
    expect(await pixel([toned(0, 100, 0), image(BASE)])).toEqual([225, 65, 1, 255]);
    expect(await pixel([toned(-40, 0, 0), image(BASE)])).toEqual([175, 70, 101, 255]);
    expect(await adjusted("grayscale", 100)).toEqual([95, 95, 95, 255]);
    expect(await adjusted("grayscale", 40)).toEqual([134, 86, 67, 255]);
    expect(await adjusted("sepia", 100)).toEqual([133, 119, 93, 255]);
    expect(await adjusted("invert", 30)).toEqual([141, 109, 96, 255]);
  });

  // Black over white, each pixel by its place: 116 is the outer pixel's in a
  // row of four and 234 the inner's.
  const oval = { vignette: { color: "#000000", amount: 100, size: 50, softness: 100 } } as const;
  const reds = async (layers: Parameters<typeof composite>[2]) => {
    const data = await composite(4, 1, layers);
    return [0, 4, 8, 12].map((at) => (data[at + 3] ? data[at] : undefined));
  };
  const white = (width: number, fields: Partial<PixelLayer> = {}): PixelLayer => ({
    ...image([255, 255, 255, 255], fields),
    pixels: solid([255, 255, 255, 255], width),
  });

  it("frames a vignette by the canvas for an adjustment, in an isolated group too, and for a group", async () => {
    const over: PixelAdjustment = { kind: "adjustment", change: oval, opacity: 1 };
    expect(await reds([over, white(4)])).toEqual([116, 234, 234, 116]);
    const group: PixelGroup = { kind: "group", isolated: true, opacity: 1, layers: [over, white(2, { x: 2 })] };
    expect(await reds([group])).toEqual([undefined, undefined, 234, 116]);
    const changed: PixelGroup = { ...group, layers: [white(2, { x: 2 })], changes: [oval] };
    expect(await reds([changed])).toEqual([undefined, undefined, 234, 116]);
  });

  it("rounds a vignette toward a circle or a rectangle in a frame that isn't square", async () => {
    const wide = async (roundness: number) => {
      const change = { vignette: { color: "#000000", amount: 100, size: 60, softness: 60, roundness } };
      const layer = { ...image([255, 255, 255, 255]), pixels: solid([255, 255, 255, 255], 9, 3), changes: [change] };
      const data = await composite(9, 3, [layer]);
      // The outer pixel of the middle row, then of the middle column.
      return [data[9 * 4], data[4 * 4]];
    };
    const [oval, circle, box] = [await wide(0), await wide(100), await wide(-100)];
    expect(circle[0]).toBeLessThan(oval[0]);
    expect(circle[1]).toBe(oval[1]);
    expect(box[0]).toBeLessThan(oval[0]);
    expect(box[1]).toBeLessThan(oval[1]);
  });

  it("frames a layer's own vignette by its whole box, not the part drawn, and keeps its alpha", async () => {
    expect(await reds([white(4, { changes: [oval] })])).toEqual([116, 234, 234, 116]);
    const frame = { left: -2, top: 0, right: 2, bottom: 1 };
    expect(await reds([white(2, { changes: [oval], frame })])).toEqual([234, 116, undefined, undefined]);
    const light = { vignette: { ...oval.vignette, color: "#ffffff" } };
    const clear = image([0, 0, 0, 128], { changes: [light], frame: { left: 0, top: 0, right: 2, bottom: 2 } });
    expect(await pixel([clear])).toEqual([128, 128, 128, 128]);
  });

  it("mixes a vignette's color into each edge pixel without changing coverage", async () => {
    const pixels = { width: 3, height: 1, data: Uint8Array.of(64, 64, 64, 128, 128, 128, 128, 255, 192, 192, 192, 0) };
    const vignette = { color: "#2080e0", amount: 50, size: 20, softness: 1 };
    const ramp = image([], { pixels, changes: [{ vignette }] });
    expect([...(await composite(3, 1, [ramp]))]).toEqual([48, 96, 144, 128, 128, 128, 128, 255, 0, 0, 0, 0]);
  });

  it("holds brightness at white before contrast reads it", async () => {
    expect(await pixel([paired(150, 50), image([255, 200, 100, 255])])).toEqual([191, 191, 139, 255]);
  });

  it("holds hue and saturation to white and black before lightness moves them", async () => {
    expect(await pixel([toned(0, 100, -50), image([255, 120, 40, 255])])).toEqual([128, 49, 0, 255]);
    expect(await pixel([toned(0, 0, 50), image(BASE)])).toEqual([208, 168, 152, 255]);
  });

  it("mixes each channel from the three it is given, held to white and black, and keeps alpha", async () => {
    const mixed = (mixer: ChannelMixer, fields: Partial<PixelLayer> = {}) => {
      const change = { matrices: adjustmentMatrices({ filter: "channel-mixer", mixer }) ?? [] };
      return pixel([image([200, 100, 40, 255], { ...fields, changes: [change] })]);
    };
    // Green reads the red it was given, not the blue that takes red's place.
    const swapped: ChannelMixer = { r: [0, 0, 100, 0], g: [50, 50, 0, 0], b: [100, 0, 0, 0] };
    expect(await mixed(swapped)).toEqual([40, 150, 200, 255]);
    expect(await mixed({ r: [200, 0, 0, 0], g: [-100, 100, 0, 0], b: [0, 0, 100, 20] })).toEqual([255, 0, 91, 255]);
    expect(await mixed({ ...swapped, gray: [40, 40, 20, 0] })).toEqual([128, 128, 128, 255]);
    const clear = image([200, 100, 40, 128]).pixels;
    expect(await mixed({ r: [0, 0, 100, 0] }, { pixels: clear })).toEqual([40, 100, 40, 128]);
  });

  it("draws over what lies beneath it as a layer of those pixels would, in its mode at its opacity", async () => {
    const contrast = { blend: "luminosity" } as const;
    expect(await pixel([paired(100, 200, contrast), image(BASE)])).toEqual([136, 56, 24, 255]);
    expect(await pixel([paired(100, 200, { ...contrast, opacity: 0.5 }), image(BASE)])).toEqual([148, 68, 36, 255]);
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

  it("maps each channel by its own curve before applying opacity and coverage", async () => {
    const red = Float64Array.from({ length: 256 }, (_, i) => 255 - i);
    const green = Float64Array.from({ length: 256 }, (_, i) => i);
    const blue = new Float64Array(256).fill(102);
    const curves: PixelAdjustment = { kind: "adjustment", change: { curves: [[red, green, blue]] }, opacity: 1 };
    expect(await pixel([curves, image(BASE)])).toEqual([95, 80, 102, 255]);
    expect(await pixel([{ ...curves, opacity: 0.25 }, image(BASE)])).toEqual([144, 80, 62, 255]);
    expect(await pixel([curves, image([255, 80, 0, 128])])).toEqual([85, 80, 68, 192]);
    expect(await pixel([curves])).toEqual([0, 0, 0, 0]);
  });

  it("goes through each set of curves in turn, straight between two whole inputs", async () => {
    const curve = (output: (input: number) => number): ChannelCurves => {
      const samples = Float64Array.from({ length: 256 }, (_, i) => output(i));
      return [samples, samples, samples];
    };
    const halved = curve((input) => input / 2);
    const above80 = curve((input) => (input > 80 ? 200 : 0));
    const over = (curves: ChannelCurves[]) =>
      pixel([{ kind: "adjustment", change: { curves }, opacity: 1 }, image([160, 161, 162, 255])]);
    // 161 comes out of the first halfway between 80 and 81.
    expect(await over([halved, above80])).toEqual([0, 100, 200, 255]);
    expect(await over([above80, halved])).toEqual([100, 100, 100, 255]);
  });

  it("passes on what each kind of step leaves between two whole values", async () => {
    const black = image([], { pixels: solid([0, 0, 0, 255], 256) });
    const ramp = image([], { pixels: solid([0, 0, 0, 255], 256) });
    for (let x = 0; x < 256; x++) ramp.pixels.data.fill(x, x * 4, x * 4 + 3);
    const changed = (change: PixelAdjustment["change"]) => [{ kind: "adjustment" as const, change, opacity: 1 }, ramp];
    const tenth = Float64Array.from({ length: 256 }, (_, i) => i / 10);
    // The dark corner of a far larger layer.
    const frame = { left: -2000, top: -2000, right: 256, bottom: 1 };
    const vignette = { color: "#000000", amount: 90, size: 0, softness: 1 };
    const innerGlow = { size: 4, spread: 100, color: "#000000", opacity: 0.9 };
    // Each leaves a tenth of every gray. Rounded, only 26 of the 256 would be
    // there to brighten again.
    const tenths: Record<string, Parameters<typeof composite>[2]> = {
      opacity: [{ ...ramp, opacity: 0.1 }, black],
      blend: [{ ...ramp, opacity: 0.1, blend: "screen" }, black],
      matrix: [paired(10, 100), ramp],
      curve: changed({ curves: [[tenth, tenth, tenth]] }),
      lut: changed({ lut: cube(2, (r, g, b) => [r / 10, g / 10, b / 10]) }),
      vignette: [{ ...ramp, frame, changes: [{ vignette }] }],
      effect: [{ ...ramp, effects: { innerGlow } }],
    };
    for (const [step, layers] of Object.entries(tenths)) {
      expect(await composite(256, 1, [paired(1000, 100), ...layers]), step).toEqual(ramp.pixels.data);
    }
    const blur = { radius: 8, edges: "keep" } as const;
    const edge = image([], { pixels: solid([10, 10, 10, 255], 64), effects: { blur } });
    for (let x = 32; x < 64; x++) edge.pixels.data.fill(11, x * 4, x * 4 + 3);
    expect(new Set(await composite(64, 1, [paired(1000, 100), edge])).size).toBeGreaterThan(6);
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

describe("a Film adjustment", () => {
  const change = { film: DEFAULT_FILM };
  const film: PixelAdjustment = { kind: "adjustment", change, opacity: 1 };

  it("runs Film in order between color mappings without changing coverage or the original pixels", async () => {
    const pixels = solid([112, 88, 63, 128], 24, 16);
    const plain = image([], { pixels });
    const invert = { matrices: [filterMatrix("invert", 100)] };
    const graded = { ...plain, changes: [change] };
    const drawn = await composite(24, 16, [graded]);
    expect(drawn).not.toEqual(pixels.data);
    expect(drawn.every((v, i) => i % 4 !== 3 || v === 128)).toBe(true);
    const group: PixelGroup = { kind: "group", layers: [plain], isolated: false, opacity: 1, changes: [change] };
    expect(await composite(24, 16, [group])).toEqual(drawn);
    const mask = { picture: solid([128, 128, 128, 255], 24, 16), x: 0, y: 0, blur: 0, opacity: 1 };
    const masked = await composite(24, 16, [{ ...graded, mask }]);
    expect(masked.every((v, i) => (i % 4 === 3 ? v === 64 : v === drawn[i]))).toBe(true);
    const reversed = image([], { pixels: solid([143, 167, 192, 128], 24, 16), changes: [invert, change, invert] });
    const inverted = drawn.map((v, i) => (i % 4 === 3 ? v : 255 - v));
    expect(await composite(24, 16, [reversed])).toEqual(inverted);
    const twice = { ...plain, changes: [change, invert, change] };
    const again: PixelGroup = { ...group, layers: [{ ...group, changes: [change, invert] }] };
    expect(await composite(24, 16, [twice])).toEqual(await composite(24, 16, [again]));
    expect(pixels.data).toEqual(solid([112, 88, 63, 128], 24, 16).data);
  });

  it("lets halation cross a layer boundary on the backdrop and respects isolation and a mask", async () => {
    const change = { film: { ...DEFAULT_FILM, grain: 0, softness: 0, bloom: 0, radius: 4 } };
    const over = { ...film, change };
    const light = image([], { pixels: solid([255, 255, 255, 255], 12, 16) });
    const dark = image([], { pixels: solid([40, 40, 40, 255], 12, 16), x: 12 });
    const scene = await composite(24, 16, [over, light, dark]);
    const edge = (8 * 24 + 12) * 4;
    expect(scene[edge]).toBeGreaterThan(100);
    expect(scene[edge]).toBeGreaterThan(scene[edge + 1]);
    const group: PixelGroup = { kind: "group", isolated: true, opacity: 1, layers: [over, light] };
    expect((await composite(24, 16, [group, dark]))[edge]).toBe(40);
    expect(await composite(24, 16, [{ ...group, isolated: false }, dark])).toEqual(scene);
    const picture = solid([0, 0, 0, 255], 24, 16);
    picture.data.fill(255, edge, edge + 4);
    const mask = { picture, x: 0, y: 0, blur: 0, opacity: 1 };
    const part = await composite(24, 16, [{ ...over, mask }, light, dark]);
    expect(part[edge]).toBe(scene[edge]);
    expect(part[edge + 4]).toBe(40);
  });

  it("anchors grain to the canvas and keeps the transparent edges of a cropped group dark", async () => {
    const layers = [
      image([], { pixels: solid([255, 255, 255, 255], 8, 4), x: 6, y: 14 }),
      image([], { pixels: solid([40, 40, 40, 255], 8, 4), x: 14, y: 14 }),
    ];
    const group: PixelGroup = { kind: "group", isolated: true, opacity: 1, layers };
    const inside = { ...group, isolated: false, layers: [film] };
    const expected = await composite(32, 32, [film, ...layers]);
    expect(await composite(32, 32, [{ ...group, changes: [change] }])).toEqual(expected);
    expect(await composite(32, 32, [{ ...group, layers: [inside, ...layers] }])).toEqual(expected);
  });

  it("blends an adjustment layer's copy over the original at its opacity", async () => {
    const under = image([112, 88, 63, 128]);
    const mix = { blend: "screen", opacity: 0.5 } as const;
    const copy = { ...under, ...mix, changes: [change] };
    expect(await pixel([{ ...film, ...mix }, under])).toEqual(await pixel([copy, under]));
    expect(await pixel([film])).toEqual([0, 0, 0, 0]);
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
      { kind: "adjustment", change: { matrices: [lookMatrix("panchromatic")] }, opacity: 1 },
      image(BASE),
    ]);
    expect(look).toEqual([95, 95, 95, 255]);
  });
});

describe("a layer's effects", () => {
  const RED = [255, 0, 0, 255];
  const BLUE = "#0000ff";
  const block = (size: number, x: number, y: number, fields: Partial<PixelLayer> = {}): PixelLayer => ({
    pixels: solid(RED, size, size),
    x,
    y,
    opacity: 1,
    ...fields,
  });
  // Each pixel's color as a letter, row by row: r red, b blue, k black at
  // any coverage, . clear.
  const drawn = async (width: number, height: number, layers: (PixelLayer | PixelGroup)[]) => {
    const data = await composite(width, height, layers);
    return Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => {
        const [r, g, b, a] = data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
        if (a === 0) return ".";
        return r === 255 && g === 0 && b === 0
          ? "r"
          : r === 0 && g === 0 && b === 255
            ? "b"
            : r + g + b === 0
              ? "k"
              : "?";
      }).join(""),
    );
  };
  const stroke = (width: number, position: "outside" | "center" | "inside") => ({
    stroke: { width, color: BLUE, position },
  });

  it("glows around the layer beneath it, and along the inside of its edge over it, a full spread as a hard band", async () => {
    const glow = (size: number, spread: number) => ({ size, spread, color: BLUE, opacity: 1 });
    expect(await drawn(6, 6, [block(2, 2, 2, { effects: { outerGlow: glow(1, 100) } })])).toEqual([
      "......",
      ".bbbb.",
      ".brrb.",
      ".brrb.",
      ".bbbb.",
      "......",
    ]);
    expect(await drawn(6, 6, [block(4, 1, 1, { effects: { innerGlow: glow(1, 100) } })])).toEqual([
      "......",
      ".bbbb.",
      ".brrb.",
      ".brrb.",
      ".bbbb.",
      "......",
    ]);
    // A blurred glow fades: beneath the layer it shows only past its edge,
    // over it most at the edge and least at its middle.
    const soft = await composite(20, 20, [block(4, 8, 8, { effects: { outerGlow: glow(2, 0) } })]);
    const alpha = (x: number, y: number) => soft[(y * 20 + x) * 4 + 3];
    expect(alpha(7, 9)).toBeGreaterThan(alpha(5, 9));
    expect(alpha(5, 9)).toBeGreaterThan(0);
    expect(alpha(1, 9)).toBe(0);
    expect(Array.from(soft.subarray((9 * 20 + 9) * 4, (9 * 20 + 9) * 4 + 4))).toEqual(RED);
    const lit = await composite(12, 12, [block(8, 2, 2, { effects: { innerGlow: glow(2, 0) } })]);
    const blue = (x: number, y: number) => lit[(y * 12 + x) * 4 + 2];
    expect(blue(2, 5)).toBeGreaterThan(blue(4, 5));
    expect(blue(4, 5)).toBeGreaterThan(blue(5, 5));
    expect(lit[(5 * 12 + 1) * 4 + 3]).toBe(0);
  });

  it("reaches as far as an outer glow draws past a stroke, and reads as far as each effect reads", () => {
    const glow = { size: 10, spread: 20, color: BLUE, opacity: 1 };
    // A spread of 20% grows by 2 and blurs by 8: three boxes of 7 each way.
    const out = 2 + 2 + 21;
    expect(effectReach({ stroke: { width: 2, color: BLUE, position: "outside" }, outerGlow: glow })).toEqual({
      left: out,
      top: out,
      right: out,
      bottom: out,
    });
    const reads = 2 * (2 + 21) + 2;
    expect(
      effectNeeds({ innerGlow: glow, stroke: { width: 2, color: BLUE, position: "outside" }, outerGlow: glow }),
    ).toEqual({ left: reads, top: reads, right: reads, bottom: reads });
  });

  it("strokes outside the layer's edge beneath it, and inside or centered on it over it, on a square", async () => {
    expect(await drawn(6, 6, [block(2, 2, 2, { effects: stroke(1, "outside") })])).toEqual([
      "......",
      ".bbbb.",
      ".brrb.",
      ".brrb.",
      ".bbbb.",
      "......",
    ]);
    expect(await drawn(6, 6, [block(4, 1, 1, { effects: stroke(1, "inside") })])).toEqual([
      "......",
      ".bbbb.",
      ".brrb.",
      ".brrb.",
      ".bbbb.",
      "......",
    ]);
    expect(await drawn(6, 6, [block(4, 1, 1, { effects: stroke(2, "center") })])).toEqual([
      "bbbbbb",
      "bbbbbb",
      "bbrrbb",
      "bbrrbb",
      "bbbbbb",
      "bbbbbb",
    ]);
  });

  it("lays a shadow beneath the layer and its stroke, moved and at its opacity", async () => {
    const shadow = { x: 2, y: 1, blur: 0, color: "#000000", opacity: 0.4 };
    const data = await composite(5, 4, [block(2, 0, 0, { effects: { ...stroke(1, "outside"), shadow } })]);
    const at = (x: number, y: number) => [...data.subarray((y * 5 + x) * 4, (y * 5 + x) * 4 + 4)];
    expect(at(0, 0)).toEqual(RED);
    expect(at(2, 0)).toEqual([0, 0, 255, 255]);
    expect(at(4, 3)).toEqual([0, 0, 0, 102]);
    expect(at(0, 3)).toEqual([0, 0, 0, 0]);
  });

  it("blurs a shadow evenly each way, keeping its coverage", async () => {
    // A white dot whose shadow, beneath it, spreads round it.
    const shadow = { x: 0, y: 0, blur: 3, color: "#000000", opacity: 1 };
    const dot: PixelLayer = { pixels: solid([255, 255, 255, 255]), x: 10, y: 10, opacity: 1, effects: { shadow } };
    const data = await composite(21, 21, [dot]);
    const alpha = (x: number, y: number) => (x === 10 && y === 10 ? 0 : data[(y * 21 + x) * 4 + 3]);
    let total = 0;
    for (let y = 0; y < 21; y++) for (let x = 0; x < 21; x++) total += alpha(x, y);
    expect(Math.abs(total - 255)).toBeLessThan(20);
    for (const step of [1, 3, 6]) {
      expect(alpha(10 + step, 10)).toBe(alpha(10 - step, 10));
      expect(alpha(10, 10 + step)).toBe(alpha(10, 10 - step));
    }
    expect(alpha(11, 10)).toBeGreaterThan(alpha(14, 10));
  });

  // A picture's pixel at x, y.
  const at = (data: Channels, width: number, x: number, y: number) => [
    ...data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4),
  ];
  const twoTone = (size: number): PixelLayer["pixels"] => {
    const pixels = solid(RED, size, size);
    for (let y = 0; y < size; y++)
      for (let x = size / 2; x < size; x++) pixels.data.set([0, 0, 255, 255], (y * size + x) * 4);
    return pixels;
  };

  it("blurs a layer softly past its edge, its color never darkened by the clear around it", async () => {
    const data = await composite(40, 40, [block(10, 15, 15, { effects: { blur: { radius: 3, edges: "soft" } } })]);
    let total = 0;
    for (let y = 0; y < 40; y++) {
      for (let x = 0; x < 40; x++) {
        const [r, g, b, a] = at(data, 40, x, y);
        total += a;
        if (a > 0) expect([r, g, b]).toEqual([255, 0, 0]);
      }
    }
    expect(Math.abs(total / 255 - 100)).toBeLessThan(1);
    const alpha = (x: number) => at(data, 40, x, 20)[3];
    expect(alpha(20)).toBeGreaterThan(alpha(15));
    expect(alpha(15)).toBeGreaterThan(alpha(12));
    expect(alpha(12)).toBeGreaterThan(0);
  });

  it("keeps a blurred layer's own coverage, mixing its colors up to an edge that stays opaque", async () => {
    const blur = { radius: 3, edges: "keep" } as const;
    const data = await composite(20, 20, [{ pixels: twoTone(20), x: 0, y: 0, opacity: 1, effects: { blur } }]);
    for (let i = 3; i < data.length; i += 4) expect(data[i]).toBe(255);
    expect(at(data, 20, 0, 0)).toEqual([255, 0, 0, 255]);
    const [r, , b] = at(data, 20, 9, 10);
    expect(r).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(80);
    expect(at(data, 20, 9, 0)).toEqual(at(data, 20, 9, 10));
    // A layer far smaller than its blur keeps its color, not vanishing.
    const dot = await composite(3, 3, [block(1, 1, 1, { effects: { blur: { radius: 100, edges: "keep" } } })]);
    expect(at(dot, 3, 1, 1)).toEqual(RED);
    expect(at(dot, 3, 0, 1)).toEqual([0, 0, 0, 0]);
  });

  it("fades a soft blur in from its layer in normal blending, past its edge too", async () => {
    const over = async (opacity: number) => {
      const blur = { radius: 3, edges: "soft", opacity } as const;
      return composite(40, 40, [block(10, 15, 15, { effects: { blur } })]);
    };
    const [none, half, full] = [await over(0), await over(0.5), await over(1)];
    expect(none).toEqual(await composite(40, 40, [block(10, 15, 15)]));
    for (const [x, own] of [
      [12, 0],
      [15, 255],
      [20, 255],
    ]) {
      const [r, g, b, a] = at(half, 40, x, 20);
      expect([r, g, b]).toEqual([255, 0, 0]);
      expect(Math.abs(a - (at(full, 40, x, 20)[3] + own) / 2)).toBeLessThanOrEqual(1);
    }
  });

  it("draws a soft blur over its layer in any other mode, the layer whole beneath it", async () => {
    const own = [153, 102, 0, 255];
    const pixels = solid(own, 20, 20);
    const effects = { blur: { radius: 2, edges: "soft", opacity: 0.5, blend: "multiply" } } as const;
    const data = await composite(40, 40, [{ pixels, x: 10, y: 10, opacity: 1, effects }]);
    // Halfway to the color multiplied by itself, and past the edge the
    // blur's own color at half its coverage.
    expect(at(data, 40, 20, 20)).toEqual([122, 71, 0, 255]);
    expect(at(data, 40, 10, 20)[3]).toBe(255);
    const plain = { blur: { radius: 2, edges: "soft" } } as const;
    const blurred = await composite(40, 40, [{ pixels, x: 10, y: 10, opacity: 1, effects: plain }]);
    const [r, g, b, a] = at(data, 40, 8, 20);
    expect([r, g, b]).toEqual([153, 102, 0]);
    expect(Math.abs(a - at(blurred, 40, 8, 20)[3] / 2)).toBeLessThanOrEqual(1);
  });

  it("blends a kept blur with its layer's colors as if both were opaque, leaving the layer's coverage", async () => {
    const kept = (blend: BlendMode, opacity: number) =>
      ({ blur: { radius: 2, edges: "keep", opacity, blend } }) as const;
    const glass = async (blend: BlendMode, opacity: number) => {
      const pixels = solid([153, 102, 0, 102], 20, 20);
      const data = await composite(20, 20, [{ pixels, x: 0, y: 0, opacity: 1, effects: kept(blend, opacity) }]);
      expect(at(data, 20, 0, 0)).toEqual(at(data, 20, 10, 10));
      return at(data, 20, 10, 10);
    };
    expect(await glass("normal", 0.5)).toEqual([153, 102, 0, 102]);
    expect(await glass("multiply", 0.5)).toEqual([122, 71, 0, 102]);
    expect(await glass("plus-lighter", 0.4)).toEqual([214, 143, 0, 102]);
    // Where the blur fades to nothing the layer stays as it was, not blended
    // with itself.
    const far = { blur: { radius: 100, edges: "keep", blend: "multiply" } } as const;
    const dot = await composite(3, 3, [{ pixels: solid([153, 102, 0, 255]), x: 1, y: 1, opacity: 1, effects: far }]);
    expect(at(dot, 3, 1, 1)).toEqual([153, 102, 0, 255]);
    expect(at(dot, 3, 0, 1)).toEqual([0, 0, 0, 0]);
  });

  it("draws the other effects around what a blur leaves", async () => {
    const kept = { blur: { radius: 2, edges: "keep" }, ...stroke(1, "outside") } as const;
    expect(await drawn(4, 4, [block(2, 1, 1, { effects: kept })])).toEqual(["bbbb", "brrb", "brrb", "bbbb"]);
    const shadow = { x: 0, y: 20, blur: 0, color: "#000000", opacity: 1 };
    const soft = { blur: { radius: 2, edges: "soft" }, shadow } as const;
    const data = await composite(20, 40, [block(6, 7, 7, { effects: soft })]);
    for (const x of [3, 5, 10]) expect(at(data, 20, x, 30)).toEqual([0, 0, 0, at(data, 20, x, 10)[3]]);
  });

  it("draws a part of a layer as the whole does, reading and reaching as far as every effect together", async () => {
    const glow = { size: 3, spread: 50, color: BLUE, opacity: 0.8 };
    const effects = {
      ...stroke(2, "center"),
      innerGlow: glow,
      outerGlow: glow,
      shadow: { x: 5, y: -4, blur: 2, color: "#00ff00", opacity: 0.7 },
    };
    for (const blur of [
      { radius: 3, edges: "soft" },
      { radius: 3, edges: "keep" },
      { radius: 3, edges: "soft", opacity: 0.6 },
      { radius: 3, edges: "soft", opacity: 0.6, blend: "screen" },
      { radius: 3, edges: "keep", opacity: 0.6, blend: "screen" },
    ] as const) {
      const layer = { pixels: twoTone(24), x: 40, y: 40, opacity: 1 };
      const all = { ...effects, blur };
      const whole = await drawnLayer(layer, all, { left: 0, top: 0, right: 110, bottom: 110 });
      const reach = effectReach(all);
      expect([whole?.x, whole?.y]).toEqual([40 - reach.left, 40 - reach.top]);
      const within = { left: 36, top: 44, right: 52, bottom: 60 };
      const read = clip({ left: 40, top: 40, right: 64, bottom: 64 }, grow(within, effectNeeds(all)));
      expect(read).toBeDefined();
      if (!whole || !read) return;
      const width = read.right - read.left;
      const data = new Uint8Array(width * (read.bottom - read.top) * 4);
      for (let y = read.top; y < read.bottom; y++)
        for (let x = read.left; x < read.right; x++)
          data.set(at(layer.pixels.data, 24, x - 40, y - 40), ((y - read.top) * width + x - read.left) * 4);
      const cut = { pixels: { width, height: read.bottom - read.top, data }, x: read.left, y: read.top, opacity: 1 };
      const part = await drawnLayer(cut, all, within);
      for (let y = within.top; y < within.bottom; y++)
        for (let x = within.left; x < within.right; x++)
          expect(at(part?.pixels.data ?? data, 16, x - within.left, y - within.top)).toEqual(
            at(whole.pixels.data, whole.pixels.width, x - whole.x, y - whole.y),
          );
    }
  });

  it("draws a group's effects around what it draws, as one picture", async () => {
    const pair: PixelGroup = {
      kind: "group",
      isolated: false,
      opacity: 1,
      effects: stroke(1, "outside"),
      layers: [block(1, 1, 1), block(1, 4, 1)],
    };
    expect(await drawn(6, 3, [pair])).toEqual(["bbbbbb", "brbbrb", "bbbbbb"]);
  });

  it("counts a layer's effects in its isolated group's size, and reads past the canvas for a group's own", async () => {
    const isolated: PixelGroup = {
      kind: "group",
      isolated: true,
      opacity: 1,
      layers: [block(1, 1, 1, { effects: stroke(1, "outside") })],
    };
    expect(await drawn(3, 3, [isolated])).toEqual(["bbb", "brb", "bbb"]);
    const shadow = { x: 4, y: 0, blur: 0, color: "#000000", opacity: 1 };
    expect(await drawn(3, 1, [block(1, -3, 0, { effects: { shadow } })])).toEqual([".k."]);
    const thrown: PixelGroup = {
      kind: "group",
      isolated: true,
      opacity: 1,
      effects: { shadow },
      layers: [block(1, -3, 0)],
    };
    expect(await drawn(3, 1, [thrown])).toEqual([".k."]);
  });
});

describe("a layer's mask", () => {
  const AREA = { left: 0, top: 0, right: 6, bottom: 2 };
  const row = async (picture: Pixels | undefined, mask: PixelMask, area = AREA) => {
    const values = await maskCoverage({ ...mask, picture }, area);
    return [...values.subarray(0, area.right - area.left)].map((value) => Math.round(value * 100) / 100);
  };
  // White on the left half, black on the right.
  const half: Pixels = {
    width: 4,
    height: 2,
    data: Uint8Array.from({ length: 32 }, (_, i) => (i % 4 === 3 || (i >> 2) % 4 < 2 ? 255 : 0)),
  };

  it("shows a layer by the picture's brightness and alpha, its edge run on past it", async () => {
    expect(await row(half, { x: 1, y: 0, blur: 0, opacity: 1 })).toEqual([255, 255, 255, 0, 0, 0]);
    const red = await row(solid([255, 0, 0, 255], 2, 2), { x: 0, y: 0, blur: 0, opacity: 1 });
    expect(red).toEqual(Array(6).fill(54.21));
    expect(await row(solid([255, 255, 255, 51], 2, 2), { x: 0, y: 0, blur: 0, opacity: 1 })).toEqual(Array(6).fill(51));
  });

  it("hides less at a lower opacity, never showing less", async () => {
    expect(await row(half, { x: 1, y: 0, blur: 0, opacity: 0.6 })).toEqual([255, 255, 255, 102, 102, 102]);
    expect(await row(undefined, { x: 0, y: 0, blur: 0, opacity: 0.6 })).toEqual(Array(6).fill(102));
  });

  it("softens evenly about an edge, and leaves what is flat as it is", async () => {
    const wide = { left: -30, top: 0, right: 34, bottom: 1 };
    const soft = await row(half, { x: 0, y: 0, blur: 4, opacity: 1 }, wide);
    expect([soft[0], soft.at(-1)]).toEqual([255, 0]);
    expect(Math.abs(soft[31] + soft[32] - 255)).toBeLessThanOrEqual(1);
    expect(soft).toEqual([...soft].sort((a, b) => b - a));
    expect(await row(solid([255, 255, 255, 255], 2, 2), { x: 0, y: 0, blur: 4, opacity: 1 })).toEqual(
      Array(6).fill(255),
    );
  });

  it("leaves nothing of what a wide blur's sums don't quite take off again", async () => {
    // A soft edge, then black far past it.
    const picture: Pixels = { width: 400, height: 20, data: new Uint8Array(400 * 20 * 4) };
    for (let i = 0; i < 400 * 20; i++) {
      const gray = i % 400 < 40 ? 250 - (i % 97) : 0;
      picture.data.set([gray, gray, gray, 255], i * 4);
    }
    const area = { left: 0, top: 0, right: 400, bottom: 20 };
    const shown = await maskCoverage({ picture, x: 0, y: 0, blur: 90, opacity: 1 }, area);
    expect(shown[0]).toBeGreaterThan(50);
    expect(shown.filter((value) => value !== 0 && value < 0.001)).toHaveLength(0);
  });

  it("reads a turned picture where the turn puts it", async () => {
    const place = { x: 0, y: 0, width: 4, height: 2, rotation: 180, drawn: { width: 4, height: 2 } };
    expect(await row(half, { x: 0, y: 0, blur: 0, opacity: 1, place })).toEqual([0, 0, 255, 255, 255, 255]);
  });
});
