import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { crc32, deflateSync } from "node:zlib";
import sharp from "sharp";
import { FloatType } from "three";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { bundled } from "../../src/config/bundled.ts";
import { adjustmentMatrices, filterMatrix, type LayerStroke } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import type { LayerGradient } from "../../src/protocol/canvasGradient.ts";
import type { PictureStack, StackImage, StackShape } from "../../src/protocol/pictureStack.ts";
import { drawingTurns } from "../../src/server/drawingTurns.ts";
import type { DeepExport } from "../../src/server/imageProcessor.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { avif } from "../support/avif.ts";
import { variableFont } from "../support/fonts.ts";
import { tempDir } from "../support/isolation.ts";

const processor = createSharpImageProcessor();
const sizeOf = async (data: Uint8Array) => {
  const { width, height } = await sharp(data).metadata();
  return [width, height];
};
const still = (format: "jpeg" | "png") =>
  sharp({ create: { width: 1600, height: 900, channels: 3, background: "#1b2440" } })
    [format]()
    .toBuffer();
// Half clear, and stored wide but shown tall.
const turnedAvif = () => avif({ width: 160, height: 90, alpha: true, orientation: 6 });

const solid = (background: string, width = 4, height = 4) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();
const pixelsOf = async (data: Uint8Array) => {
  const { data: raw, info } = await sharp(data).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return (x: number, y: number) => [...raw.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
};
// sharp blends premultiplied, so a channel may be off from the browser's by
// a rounding or two.
const near = (got: number[], want: number[]) => {
  for (const [at, value] of got.entries()) expect(Math.abs(value - want[at])).toBeLessThanOrEqual(2);
};

const contrast = (percent: number) => ({
  matrices: adjustmentMatrices({ filter: "brightness-contrast", brightness: 100, contrast: percent }) ?? [],
});

describe("a canvas card preview", () => {
  const rectangle = (width: number, height: number, color: string): StackShape => ({
    kind: "shape",
    shape: "rectangle",
    x: 0,
    y: 0,
    width,
    height,
    color,
    opacity: 1,
  });

  it("shrinks a fitted image, its mask and a turned shape with their effects", async () => {
    const mask = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="240" height="480" fill="white"/></svg>';
    const stack: PictureStack = {
      width: 960,
      height: 480,
      layers: [
        {
          ...rectangle(240, 120, "#0000ff"),
          x: 120,
          y: 180,
          rotation: 90,
          effects: { stroke: { position: "outside", width: 20, color: "#ffffff" } },
        },
        {
          picture: { mediaType: "image/png", data: await solid("#ff0000") },
          frame: { width: 960, height: 480, fit: "fit", anchor: [1, 0] },
          x: 0,
          y: 0,
          opacity: 1,
          mask: {
            picture: { mediaType: "image/svg+xml", data: Buffer.from(mask) },
            x: 480,
            y: 0,
            width: 480,
            height: 480,
            blur: 0,
            opacity: 1,
          },
          effects: { shadow: { x: 40, y: 0, blur: 0, opacity: 1, color: "#00ff00" } },
        },
      ],
    };
    const preview = await processor.flatten(stack, { preview: true });
    expect(await sizeOf(preview.data)).toEqual([480, 240]);
    const at = await pixelsOf(preview.data);
    expect(at(120, 70)).toEqual([0, 0, 255, 255]);
    expect(at(85, 120)).toEqual([255, 255, 255, 255]);
    expect(at(75, 120)[3]).toBe(0);
    expect(at(235, 120)[3]).toBe(0);
    expect(at(245, 120)).toEqual([255, 0, 0, 255]);
    expect(at(370, 120)).toEqual([0, 255, 0, 255]);
    expect(at(385, 120)[3]).toBe(0);
    expect(await sizeOf((await processor.flatten(stack)).data)).toEqual([960, 480]);
  });

  it("lays out the text before scaling its glyphs", async () => {
    const stack: PictureStack = {
      width: 680,
      height: 960,
      layers: [
        {
          kind: "text",
          text: "HELLO WORLD",
          fonts: [{ data: readFileSync("web/public/fonts/dinish/DINish-Regular.woff2") }],
          size: 100,
          lineHeight: 1.5,
          width: 400,
          color: "#ff0000",
          align: "center",
          x: 140,
          y: 330,
          opacity: 1,
          effects: { stroke: { position: "outside", width: 8, color: "#0000ff" } },
        },
      ],
    };
    const preview = await processor.flatten(stack, { preview: true });
    expect(await sizeOf(preview.data)).toEqual([340, 480]);
    const at = await pixelsOf(preview.data);
    for (const y of [205, 280]) {
      const row = Array.from({ length: 340 }, (_, x) => at(x, y));
      expect(row).toContainEqual([255, 0, 0, 255]);
      expect(row).toContainEqual([0, 0, 255, 255]);
    }
    expect(Array.from({ length: 340 }, (_, x) => at(x, 240)[3]).every((alpha) => !alpha)).toBe(true);
  });

  it("scales Film's light with the preview and leaves smaller pictures alone", async () => {
    const stack = (scale: number): PictureStack => ({
      width: 960 * scale,
      height: 120 * scale,
      layers: [
        {
          kind: "adjustment",
          change: { film: { ...DEFAULT_FILM, softness: 0, grain: 0, radius: 24 * scale, bloomRadius: 48 * scale } },
          opacity: 1,
        },
        rectangle(480 * scale, 120 * scale, "#ffffff"),
        rectangle(960 * scale, 120 * scale, "#000000"),
      ],
    });
    const preview = await processor.flatten(stack(1), { preview: true });
    const small = await processor.flatten(stack(0.5));
    expect(Buffer.compare(preview.data, small.data)).toBe(0);
    expect(await sizeOf((await processor.flatten(stack(0.25), { preview: true })).data)).toEqual([240, 30]);
  });
});

describe("scaling an image to the canvas", () => {
  const red = [255, 0, 0, 255];
  const green = [0, 255, 0, 255];
  const blue = [0, 0, 255, 255];
  const clear = [0, 0, 0, 0];
  const frame = { width: 6, height: 6, anchor: [0.5, 0.5] } as const;
  const draw = async (
    image: Pick<StackImage, "picture" | "width" | "height">,
    fit: NonNullable<StackImage["frame"]>["fit"],
    fields: Partial<StackImage> = {},
  ) => {
    const layer = { ...image, x: 1, y: 1, opacity: 1, frame: { ...frame, fit }, ...fields };
    const flat = await processor.flatten({ width: 8, height: 8, layers: [layer] });
    return pixelsOf(flat.data);
  };

  for (const kind of ["raster", "vector"]) {
    it(`fills, fits and stretches a ${kind} image before clipping to the canvas`, async () => {
      const svg =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 6"><rect width="6" height="6" fill="red"/><rect x="6" width="6" height="6" fill="lime"/><rect x="12" width="6" height="6" fill="blue"/></svg>';
      const image =
        kind === "vector"
          ? { width: 18, height: 6, picture: { mediaType: "image/svg+xml" as const, data: Buffer.from(svg) } }
          : { picture: { mediaType: "image/png" as const, data: await sharp(Buffer.from(svg)).png().toBuffer() } };
      const fill = await draw(image, "fill");
      expect([fill(0, 3), fill(1, 3), fill(6, 3), fill(7, 3)]).toEqual([red, green, green, blue]);
      const right = await draw(image, "fill", { frame: { ...frame, fit: "fill", anchor: [1, 0] } });
      expect([right(1, 3), right(6, 3)]).toEqual([blue, blue]);
      const fitted = await draw(image, "fit");
      expect([fitted(3, 2), fitted(3, 3)[3], fitted(3, 4)[3], fitted(3, 5)]).toEqual([clear, 255, 255, clear]);
      const stretch = await draw(image, "stretch");
      expect(stretch(1, 1)[0]).toBeGreaterThan(240);
      expect(stretch(6, 6)[2]).toBeGreaterThan(240);
      expect(stretch(0, 3)).toEqual(clear);
    });
  }

  it("crops at native size, leaving space around a smaller image and clipping a larger one", async () => {
    const data = await sharp(Buffer.from([...red, ...blue, ...green, ...clear]), {
      raw: { width: 2, height: 2, channels: 4 },
    })
      .png()
      .toBuffer();
    const image = { picture: { mediaType: "image/png" as const, data } };
    const at = await draw(image, "crop");
    expect([at(2, 3), at(3, 3), at(4, 3), at(3, 4), at(4, 4), at(5, 4)]).toEqual([
      clear,
      red,
      blue,
      green,
      clear,
      clear,
    ]);
    const crop = await draw(image, "crop", { frame: { width: 1, height: 1, fit: "crop", anchor: [1, 0] } });
    expect([crop(1, 1), crop(2, 1)]).toEqual([blue, clear]);
  });

  it("fits after orientation and turns around the center of the drawn image", async () => {
    const data = await sharp(await solid("#ff0000", 6, 3))
      .withMetadata({ orientation: 6 })
      .png()
      .toBuffer();
    const at = await draw({ picture: { mediaType: "image/png", data } }, "fit", {
      frame: { ...frame, fit: "fit", anchor: [0, 0] },
      rotation: 90,
    });
    expect([at(1, 1), at(1, 3), at(4, 4), at(6, 6)]).toEqual([clear, red, red, clear]);
  });
});

describe("a shape", () => {
  const box = { shape: "rectangle", x: 4, y: 4, width: 8, height: 8, color: "#ff0000", opacity: 1 } as const;
  const draw = async (fields: Partial<StackShape>, size = 16) =>
    pixelsOf(
      (await processor.flatten({ width: size, height: size, layers: [{ kind: "shape", ...box, ...fields }] })).data,
    );
  const clear = [0, 0, 0, 0];
  const red = [255, 0, 0, 255];
  const white = [255, 255, 255, 255];

  it("fills its box in its color, an ellipse clear at the box's corners, one off the picture drawing nothing", async () => {
    const square = await draw({});
    expect([square(3, 3), square(4, 4), square(11, 11), square(12, 12)]).toEqual([clear, red, red, clear]);
    const round = await draw({ shape: "ellipse" });
    expect([round(4, 4)[3] < 128, round(7, 7)]).toEqual([true, red]);
    expect((await draw({ x: 40 }))(8, 8)).toEqual(clear);
  });

  it("rounds every corner of a triangle, its top point drawn short of its box", async () => {
    const flag = { shape: "triangle", x: 2, y: 2, width: 40, height: 20 } as const;
    const sharp = await draw(flag, 44);
    const round = await draw({ ...flag, cornerRadius: 6 }, 44);
    expect([sharp(22, 3)[3] > 200, round(22, 3)[3], round(22, 8), round(22, 20)]).toEqual([true, 0, red, red]);
  });

  it("rounds each of a rectangle's corners by its own radius", async () => {
    const leaf = await draw({ cornerRadii: [8, 0, 4, 0] });
    expect([leaf(4, 4), leaf(11, 5), leaf(11, 11)[3] < 128, leaf(5, 11)]).toEqual([clear, red, true, red]);
  });

  it("fills along its gradient's line, turned with it, and draws no stroke through a clear stop", async () => {
    const halves = (opacity: number): StackShape["gradient"] => ({
      type: "linear",
      from: { x: 0, y: 50 },
      to: { x: 100, y: 50 },
      stops: [
        { color: "#ff0000", opacity: 1, place: 50 },
        { color: "#0000ff", opacity, place: 50 },
      ],
    });
    const blue = [0, 0, 255, 255];
    const flat = await draw({ gradient: halves(1) });
    expect([flat(3, 8), flat(4, 8), flat(7, 8), flat(8, 8), flat(11, 8)]).toEqual([clear, red, red, blue, blue]);
    const turned = await draw({ gradient: halves(1), rotation: 90 });
    expect([turned(8, 4), turned(5, 7), turned(5, 8), turned(8, 11)]).toEqual([red, red, blue, blue]);
    const stroke = { width: 2, color: "#ffffff", position: "outside" } as const;
    const faded = await draw({ gradient: halves(0), effects: { stroke } });
    expect([faded(3, 8), faded(6, 8), faded(9, 8)[3], faded(13, 8)]).toEqual([white, red, 0, white]);
  });

  it("draws its stroke along its outline, past its box outside and within it inside", async () => {
    const stroke = { width: 2, color: "#ffffff" } as const;
    const outside = await draw({ effects: { stroke: { ...stroke, position: "outside" } } });
    expect([outside(1, 8), outside(2, 8), outside(3, 8), outside(4, 8)]).toEqual([clear, white, white, red]);
    const inside = await draw({ effects: { stroke: { ...stroke, position: "inside" } } });
    expect([inside(3, 8), inside(4, 8), inside(5, 8), inside(6, 8)]).toEqual([clear, white, white, red]);
    const outline = await draw({ color: "none", effects: { stroke: { ...stroke, position: "outside" } } });
    expect([outline(3, 8), outline(4, 8), outline(8, 8)]).toEqual([white, clear, clear]);
  });
});

describe("a line", () => {
  const line = { shape: "line", x: 4, y: 20, width: 40, height: 1, color: "#ff0000", opacity: 1 } as const;
  const draw = async (fields: Partial<StackShape>) =>
    pixelsOf(
      (await processor.flatten({ width: 48, height: 40, layers: [{ kind: "shape", ...line, ...fields }] })).data,
    );
  const clear = [0, 0, 0, 0];
  const red = [255, 0, 0, 255];
  const white = [255, 255, 255, 255];

  it("draws past its box by its thickness, its heads and its stroke", async () => {
    const thick = await draw({ thickness: 8 });
    expect([thick(20, 15), thick(20, 16), thick(20, 23), thick(20, 24)]).toEqual([clear, red, red, clear]);
    const headed = await draw({ thickness: 4, arrowheads: { start: "none", end: "bar", size: 200 } });
    expect([headed(41, 4), headed(41, 35), headed(38, 6)]).toEqual([red, red, clear]);
    const stroke = { width: 2, color: "#ffffff", position: "outside" } as const;
    const stroked = await draw({ thickness: 8, effects: { stroke } });
    expect([stroked(20, 13), stroked(20, 14), stroked(20, 16)]).toEqual([clear, white, red]);
  });

  it("leaves the gaps of a dashed one clear, and its corners off its own way", async () => {
    const dashed = await draw({ thickness: 4, lineStyle: "dashed" });
    expect([dashed(5, 20), dashed(18, 20), dashed(42, 20)]).toEqual([red, clear, red]);
    const slanted = await draw({ y: 4, height: 32, direction: "up-right", thickness: 6 });
    expect([slanted(24, 20), slanted(6, 6), slanted(42, 34)]).toEqual([red, clear, clear]);
  });
});

describe("a path", () => {
  const path = { shape: "path", x: 10, y: 10, width: 20, height: 20, color: "#ff0000", opacity: 1 } as const;
  const draw = async (fields: Partial<StackShape>) =>
    pixelsOf(
      (await processor.flatten({ width: 40, height: 40, layers: [{ kind: "shape", ...path, ...fields }] })).data,
    );
  const clear = [0, 0, 0, 0];
  const red = [255, 0, 0, 255];
  const white = [255, 255, 255, 255];
  const stroke = { width: 4, color: "#ffffff" };

  it("fills what an open one goes around, its stroke round at its ends and only along its line", async () => {
    const open = await draw({
      path: "M0 0 L100 0 L100 100",
      effects: { stroke: { ...stroke, position: "outside" } },
    });
    expect([open(20, 9), open(20, 10), open(26, 15), open(15, 22)]).toEqual([white, white, red, clear]);
    const wide = await draw({ path: "M0 0 L100 0", effects: { stroke: { ...stroke, width: 8, position: "center" } } });
    // The end's round cap, clear in the corner a square one would fill.
    expect([wide(7, 10), wide(6, 6)]).toEqual([white, clear]);
  });

  it("fills one that crosses itself wherever it goes around, an outside stroke off all of it", async () => {
    // Twice around the same square, whose middle an even count would leave out.
    const twice = "M0 0 L100 0 L100 100 L0 100 L0 0 L100 0 L100 100 L0 100 Z";
    const filled = await draw({ path: twice });
    expect([filled(20, 20), filled(9, 20)]).toEqual([red, clear]);
    const outline = await draw({ path: twice, color: "none", effects: { stroke: { ...stroke, position: "outside" } } });
    expect([outline(20, 20), outline(11, 20), outline(8, 20), outline(5, 20)]).toEqual([clear, clear, white, clear]);
    const inside = await draw({ path: twice, effects: { stroke: { ...stroke, position: "inside" } } });
    expect([inside(9, 20), inside(11, 20), inside(20, 20)]).toEqual([clear, white, red]);
  });

  it("draws a line that leaves its box whole, a turned one too", async () => {
    const past = await draw({ path: "M0 0 L150 0 L150 100 L0 100 Z" });
    expect([past(38, 20), past(20, 32)]).toEqual([red, clear]);
    const turned = await draw({ path: "M0 0 L150 0 L150 100 L0 100 Z", rotation: 90 });
    expect([turned(20, 38), turned(38, 20)]).toEqual([red, clear]);
  });
});

describe("a shape's stroke wider than the shape", () => {
  const SIDE = 60;
  const OFF = 40;
  const curved: Partial<StackShape>[] = [
    { shape: "ellipse" },
    { shape: "ellipse", height: 20 },
    { shape: "rectangle", cornerRadii: [30, 30, 30, 30] },
    { shape: "rectangle", cornerRadii: [8, 8, 8, 8] },
    { shape: "triangle", cornerRadius: 12 },
    { shape: "polygon", cornerRadius: 12 },
    { shape: "star", cornerRadius: 6 },
  ];
  const draw = async (fields: Partial<StackShape>, width: number, position: "inside" | "outside" | "center") => {
    const size = SIDE + 2 * OFF;
    const box = { shape: "ellipse", x: OFF, y: OFF, width: SIDE, height: SIDE, color: "#ff0000", opacity: 1 } as const;
    const stroke = { width, color: "#0000ff", position } as const;
    const layer = { kind: "shape", ...box, ...fields, effects: { stroke } } as const;
    const { data } = await sharp((await processor.flatten({ width: size, height: size, layers: [layer] })).data)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let [red, blue, clear] = [0, 0, 0];
    for (let at = 0; at < data.length; at += 4) {
      if (data[at + 3] < 128) clear++;
      else if (data[at] > 128) red++;
      else blue++;
    }
    return { red, blue, clear };
  };

  it("covers all of a curved shape inside it or centered, with no hole", async () => {
    for (const each of curved) {
      for (const [width, position] of [
        [45, "inside"],
        [100, "inside"],
        [250, "inside"],
        [250, "center"],
      ] as const) {
        const { red, blue } = await draw(each, width, position);
        expect([red, blue > 0], `${JSON.stringify(each)} ${width} ${position}`).toEqual([0, true]);
      }
    }
  });

  it("starts at the shape's edge outside it, with no gap around it", async () => {
    for (const each of curved) {
      const { red, clear } = await draw(each, 250, "outside");
      expect([red > 0, clear], JSON.stringify(each)).toEqual([true, 0]);
    }
  });
});

describe("a file of more than 8 bits a channel", () => {
  const values = async (stack: PictureStack) =>
    sharp((await processor.flatten(stack)).data)
      .raw()
      .toBuffer();
  const layer = (data: Buffer, fields: Partial<StackImage> = {}): StackImage => ({
    picture: { mediaType: "image/png", data },
    x: 0,
    y: 0,
    opacity: 1,
    ...fields,
  });
  // Colors as a file holds them, at its depth.
  const stored = (colors: Uint8Array | Uint16Array, width: number, channels: 1 | 3 | 4) => {
    const height = colors.length / channels / width;
    const image = sharp(colors, { raw: { width, height, channels } });
    const deep = colors instanceof Uint16Array;
    return image.toColourspace(channels === 1 ? (deep ? "grey16" : "b-w") : deep ? "rgb16" : "srgb");
  };
  const deeper = (colors: Uint8Array) => Uint16Array.from(colors, (value) => value * 257);
  const word = (value: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(value);
    return bytes;
  };
  // The library can only add a profile by changing the colors to fit it.
  const tagged = (png: Buffer, profile: Buffer | undefined) => {
    if (!profile) return png;
    const chunk = Buffer.concat([Buffer.from("iCCPicc\0\0", "latin1"), deflateSync(profile)]);
    const header = png.subarray(0, 33);
    return Buffer.concat([header, word(chunk.length - 4), chunk, word(crc32(chunk)), png.subarray(header.length)]);
  };
  const profileOf = async (name: string) => {
    const file = await sharp(await solid("#ff0000"))
      .withIccProfile(name)
      .png()
      .toBuffer();
    return (await sharp(file).metadata()).icc;
  };
  // Gray of gamma 1.8, lighter in sRGB than the same values without a profile.
  const grayProfile = () => {
    const white = Buffer.concat([0.9642, 1, 0.8249].map((value) => word(Math.round(value * 65536))));
    const tags = {
      wtpt: Buffer.concat([Buffer.from("XYZ \0\0\0\0", "latin1"), white]),
      kTRC: Buffer.concat([Buffer.from("curv\0\0\0\0", "latin1"), word(1), Buffer.from([1, 205, 0, 0, 0, 0, 0, 0])]),
    };
    const table = Object.keys(tags).map((name, i) => Buffer.concat([Buffer.from(name), word(156 + i * 20), word(20)]));
    const header = Buffer.alloc(128);
    word(196).copy(header);
    header.write("\x02\x10\0\0mntrGRAYXYZ ", 8, "latin1");
    header.write("acsp", 36);
    white.copy(header, 68);
    return Buffer.concat([header, word(2), ...table, ...Object.values(tags)]);
  };

  it("shows the colors it would at 8 bits, whatever their profile", async () => {
    const colors = ["ff0000", "00ff00", "0000ff", "e63c28", "28a0dc", "808080", "141414", "f0c83c"];
    const patches = Uint8Array.from(colors.flatMap((color) => [...Buffer.from(color, "hex")]));
    const grays = Uint8Array.of(0, 20, 60, 100, 128, 180, 230, 255);
    const shown = async (held: Uint8Array | Uint16Array, profile: Buffer | undefined) => {
      const file = tagged(
        await stored(held, 8, held.length === 8 ? 1 : 3)
          .png()
          .toBuffer(),
        profile,
      );
      const { depth, hasProfile } = await sharp(file).metadata();
      expect([depth, hasProfile]).toEqual([held instanceof Uint16Array ? "ushort" : "uchar", profile !== undefined]);
      return values({ width: 8, height: 1, layers: [layer(file)] });
    };
    for (const [held, profile, changes] of [
      [patches, undefined, false],
      [patches, await profileOf("srgb"), false],
      [patches, await profileOf("p3"), true],
      [grays, undefined, false],
      [grays, grayProfile(), true],
    ] as const) {
      const [right, deep] = [await shown(held, profile), await shown(deeper(held), profile)];
      for (const [i, value] of deep.entries()) expect(Math.abs(value - right[i])).toBeLessThanOrEqual(1);
      const plain = await shown(held, undefined);
      expect(right.some((value, i) => Math.abs(value - plain[i]) > 5)).toBe(changes);
    }
  });

  it("keeps its depth under adjustments, scaled or not, where one of 8 bits comes out in steps", async () => {
    // A fifth of the way from black to white, which these stretch all the way.
    const ramp = (white: number) => Array.from({ length: 1000 }, (_, x) => Math.round(((400 + x / 5) / 1000) * white));
    const stretch = contrast(500);
    const levels = async (held: Uint8Array | Uint16Array, fields: Partial<StackImage>) => {
      const image = layer(await stored(held, 1000, 1).png().toBuffer(), fields);
      const dim = { kind: "adjustment" as const, change: { matrices: [filterMatrix("invert", 100)] }, opacity: 1 };
      const layers = [{ ...dim, change: stretch }, dim, image];
      return new Set(await values({ width: image.width ?? 1000, height: 1, layers })).size;
    };
    for (const fields of [{}, { width: 700, height: 1 }]) {
      expect(await levels(Uint16Array.from(ramp(65535)), fields)).toBeGreaterThan(250);
      expect(await levels(Uint8Array.from(ramp(255)), fields)).toBeLessThan(60);
    }
  });

  it("reads white as white from 10 bits, whose values the library pads with zeros", async () => {
    const white = Uint16Array.from({ length: 16 * 16 * 4 }, () => 65535);
    const file = await stored(white, 16, 4).avif({ bitdepth: 10, lossless: true }).toBuffer();
    expect(await sharp(file).metadata()).toMatchObject({ depth: "ushort", bitsPerSample: 10, channels: 4 });
    // Blue beneath, and ten steps of 255 stretched over all of them.
    const beneath = layer(await solid("#0000ff", 16, 16));
    const steep = (x: number) => Math.max(0, (x - 245) / 10) * 255;
    const curve = Float64Array.from({ length: 256 }, (_, x) => steep(x));
    const layers = [
      { kind: "adjustment" as const, change: { curves: [[curve, curve, curve]] as const }, opacity: 1 },
      { ...layer(file), picture: { mediaType: "image/avif" as const, data: file } },
      beneath,
    ];
    expect(new Set(await values({ width: 16, height: 16, layers }))).toEqual(new Set([255]));
  });

  it("is turned, filmed and masked as the same colors in bytes are", async () => {
    const colors = Uint8Array.from({ length: 60 * 40 * 4 }, (_, i) => (i * 7919) >> 5);
    const smooth = Uint8Array.from({ length: 60 * 40 }, (_, i) => (i % 60) * 4);
    const drawn = async (hold: (colors: Uint8Array) => Uint8Array | Uint16Array) => {
      const [picture, mask] = [layer(await stored(hold(colors), 60, 4).png().toBuffer()), hold(smooth)];
      const shown = { mediaType: "image/png" as const, data: await stored(mask, 60, 1).png().toBuffer() };
      const look: Partial<StackImage> = {
        changes: [{ film: DEFAULT_FILM }],
        mask: { picture: shown, x: 10, y: 10, width: 60, height: 40, rotation: 20, blur: 2, opacity: 0.9 },
      };
      const layers = [layer(picture.picture.data as Buffer, { ...look, x: 10, y: 10, rotation: 30 }), picture];
      return values({ width: 80, height: 70, layers });
    };
    const [bytes, deep] = [await drawn((held) => held), await drawn(deeper)];
    expect(new Set(bytes).size).toBeGreaterThan(200);
    expect(Math.max(...deep.map((value, i) => Math.abs(value - bytes[i])))).toBeLessThanOrEqual(1);
  });

  it("leaves an image of 8 bits as it is", async () => {
    const colors = Uint8Array.from({ length: 256 * 3 * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * 7919) >> 5));
    const drawn = await values({
      width: 64,
      height: 12,
      layers: [layer(await stored(colors, 64, 4).png().toBuffer())],
    });
    expect(Buffer.compare(drawn, colors)).toBe(0);
  });
});

describe("a picture trimmed to what shows", () => {
  // A blur and a shadow fade out around it, the top edge cutting off some.
  const soft: StackShape = {
    ...{ kind: "shape", shape: "ellipse", x: 30, y: 4, width: 40, height: 24, color: "#3060c0", opacity: 0.7 },
    effects: {
      blur: { radius: 6, edges: "soft" },
      shadow: { x: 9, y: 14, blur: 5, color: "#201000", opacity: 0.6 },
    },
  };
  const stack: PictureStack = { width: 120, height: 90, layers: [soft] };

  interface Read {
    width: number;
    height: number;
    channels: number;
    /** From the top, each value as the file holds it. */
    rows: number[][];
  }

  async function read(file: Uint8Array): Promise<Read> {
    const readAs = (values: ArrayLike<number>, width: number, height: number, channels: number): Read => {
      const row = (y: number) => Array.from({ length: width * channels }, (_, i) => values[y * width * channels + i]);
      return { width, height, channels, rows: Array.from({ length: height }, (_, y) => row(y)) };
    };
    // Its magic number: OpenEXR's rows come from the bottom.
    if (file[0] === 0x76) {
      const image = new EXRLoader().setDataType(FloatType).parse(Uint8Array.from(file).buffer);
      const picture = readAs(image.data ?? [], image.width ?? 0, image.height ?? 0, 4);
      return { ...picture, rows: picture.rows.reverse() };
    }
    const deep = (await sharp(file).metadata()).depth === "ushort";
    const { data, info } = await sharp(file)
      .toColourspace(deep ? "rgb16" : "srgb")
      .raw({ depth: deep ? "ushort" : "uchar" })
      .toBuffer({ resolveWithObject: true });
    const values = deep ? new Uint16Array(data.buffer, data.byteOffset, data.length / 2) : data;
    return readAs(values, info.width, info.height, info.channels);
  }

  function boxOf({ width, height, channels, rows }: Read, least: number) {
    const shown = rows.flatMap((row, y) =>
      Array.from({ length: width }, (_, x) => ({ x, y })).filter(({ x }) => row[x * channels + 3] >= least),
    );
    const xs = shown.map(({ x }) => x);
    const ys = shown.map(({ y }) => y);
    const [left, top] = [Math.min(...xs), Math.min(...ys)];
    const box = { left, top, width: Math.max(...xs) + 1 - left, height: Math.max(...ys) + 1 - top };
    expect(box.width).toBeLessThan(width);
    expect(box.height).toBeLessThan(height);
    return box;
  }

  const drawn = async (format?: DeepExport, trimmed = false) =>
    read(
      format
        ? ((await processor.exportDeep?.(stack, format, { trimmed })) ?? new Uint8Array())
        : (await processor.flatten(stack, { trimmed })).data,
    );

  it("holds the whole picture's own pixels, at every depth and over white too", async () => {
    const depths: { least: number; formats: (DeepExport | undefined)[] }[] = [
      { least: 1, formats: [undefined] },
      { least: 1, formats: [false, true].map((opaque) => ({ type: "png", opaque })) },
      { least: 0.5 / 0xffff, formats: [false, true].map((opaque) => ({ type: "exr", depth: 32, opaque })) },
    ];
    const boxes: ReturnType<typeof boxOf>[] = [];
    for (const { least, formats } of depths) {
      const box = boxOf(await drawn(formats[0]), least);
      boxes.push(box);
      for (const format of formats) {
        const [whole, cut] = [await drawn(format), await drawn(format, true)];
        const label = JSON.stringify(format);
        expect([cut.width, cut.height, cut.channels], label).toEqual([box.width, box.height, whole.channels]);
        const [from, to] = [box.left * whole.channels, (box.left + box.width) * whole.channels];
        const same = whole.rows.slice(box.top, box.top + box.height).map((row) => row.slice(from, to));
        expect(cut.rows, label).toEqual(same);
      }
    }
    // Sixteen bits hold more of what fades out, and floats no more than that.
    const [bytes, sixteen, floats] = boxes;
    expect(bytes.top).toBe(0);
    expect(bytes.width).toBeLessThan(sixteen.width);
    expect(floats).toEqual(sixteen);
  });

  it("has no bytes where nothing shows", async () => {
    const layers = [{ ...soft, y: -200 }];
    for (const picture of [
      (await processor.flatten({ ...stack, layers }, { trimmed: true })).data,
      await processor.exportDeep?.({ ...stack, layers }, { type: "png", opaque: true }, { trimmed: true }),
      await processor.exportDeep?.({ ...stack, layers }, { type: "exr", depth: 16, opaque: false }, { trimmed: true }),
    ])
      expect(picture?.length).toBe(0);
  });
});

describe("a gradient layer", () => {
  const stops = (opacity: number): LayerGradient["stops"] => [
    { color: "#0b1a33", opacity: 1, place: 10 },
    { color: "#c86428", opacity, place: 60 },
    { color: "#2a4a78", opacity: 1, place: 90 },
  ];
  const size = { width: 120, height: 90 };
  const drawn = async (layers: PictureStack["layers"]) =>
    sharp((await processor.flatten({ ...size, layers })).data)
      .ensureAlpha()
      .raw()
      .toBuffer();

  it("lies within a step of the library's own", async () => {
    for (const type of ["linear", "radial"] as const) {
      for (const opacity of [1, 0.3]) {
        const gradient = { type, from: { x: 20, y: 10 }, to: { x: 75, y: 120 }, stops: stops(opacity) };
        const shape = {
          kind: "shape" as const,
          shape: "rectangle" as const,
          ...size,
          color: "none",
          gradient,
          x: 0,
          y: 0,
        };
        const [ours, theirs] = [
          await drawn([{ kind: "gradient", gradient, opacity: 1 }]),
          await drawn([{ ...shape, opacity: 1 }]),
        ];
        // What it puts over what lies beneath, or a faint color's rounding would
        // count as much as a solid one's.
        const laid = (data: Buffer, i: number) => (i % 4 === 3 ? data[i] : (data[i] * data[i - (i % 4) + 3]) / 255);
        for (let i = 0; i < ours.length; i++)
          expect(Math.abs(laid(ours, i) - laid(theirs, i))).toBeLessThanOrEqual(opacity === 1 ? 1 : 2);
      }
    }
  });

  it("passes on what lies between two steps of 255", async () => {
    // Four steps over the whole canvas, spread out to all of them.
    const [from, to] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ];
    const ends = ["#7e7e7e", "#828282"].map((color, i) => ({ color, opacity: 1, place: i * 100 }));
    const change = contrast(6000);
    const shades = await drawn([
      { kind: "adjustment", change, opacity: 1 },
      { kind: "gradient", gradient: { type: "linear", from, to, stops: ends }, opacity: 1 },
    ]);
    expect(new Set(shades).size).toBeGreaterThan(100);
  });
});

describe("the image processor on sharp", () => {
  it("cuts a region at full resolution, in the picture's own format", async () => {
    const crop = await processor.crop({ mediaType: "image/jpeg", data: await still("jpeg") }, [0.55, 0.62, 0.25, 0.18]);
    expect(crop.mediaType).toBe("image/jpeg");
    expect(await sizeOf(crop.data)).toEqual([400, 162]);
  });

  it("measures a region on the picture as it shows, its orientation applied", async () => {
    // Stored wide, shown tall: orientation 6 turns it a quarter clockwise.
    const turned = await sharp(await still("jpeg"))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const crop = await processor.crop({ mediaType: "image/jpeg", data: turned }, [0, 0, 0.5, 1]);
    expect(await sizeOf(crop.data)).toEqual([450, 1600]);
  });

  it("draws the boxes on a copy no longer than asked, and never enlarges one", async () => {
    const boxes = [{ name: "@red_car", box: [0.55, 0.62, 0.25, 0.18] as const }];
    const png = { mediaType: "image/png" as const, data: await still("png") };
    const marked = await processor.markBoxes(png, boxes, 800);
    expect(marked.mediaType).toBe("image/png");
    expect(await sizeOf(marked.data)).toEqual([800, 450]);
    expect(await sizeOf((await processor.markBoxes(png, boxes, 4000)).data)).toEqual([1600, 900]);
  });

  it("fits a picture inside the longest side asked, in its own type, and never enlarges one", async () => {
    const jpeg = await processor.fit({ mediaType: "image/jpeg", data: await still("jpeg") }, 800);
    expect(jpeg.mediaType).toBe("image/jpeg");
    expect(await sizeOf(jpeg.data)).toEqual([800, 450]);
    const png = await processor.fit({ mediaType: "image/png", data: await still("png") }, 4000);
    expect(png.mediaType).toBe("image/png");
    expect(await sizeOf(png.data)).toEqual([1600, 900]);
  });

  it("fits a picture in the type asked for, keeping its clear parts", async () => {
    const clear = await sharp({ create: { width: 40, height: 20, channels: 4, background: "#ff000000" } })
      .png()
      .toBuffer();
    const webp = await processor.fit({ mediaType: "image/png", data: clear }, 20, "image/webp");
    expect(webp.mediaType).toBe("image/webp");
    const { format, width, height, hasAlpha } = await sharp(webp.data).metadata();
    expect({ format, width, height, hasAlpha }).toEqual({ format: "webp", width: 20, height: 10, hasAlpha: true });
  });

  it("fits an AVIF as a WebP, its orientation applied", async () => {
    const webp = await processor.fit({ mediaType: "image/avif", data: await turnedAvif() }, 80);
    expect(webp.mediaType).toBe("image/webp");
    expect(await sizeOf(webp.data)).toEqual([45, 80]);
  });

  it("converts an AVIF to the WebP asked for, as it shows and keeping its clear parts", async () => {
    const webp = await processor.convert({ mediaType: "image/avif", data: await turnedAvif() }, "image/webp");
    expect(webp.mediaType).toBe("image/webp");
    const { format, width, height, hasAlpha } = await sharp(webp.data).metadata();
    expect({ format, width, height, hasAlpha }).toEqual({ format: "webp", width: 90, height: 160, hasAlpha: true });
  });

  it("lays clear parts over white in a JPEG", async () => {
    const half = await sharp({ create: { width: 16, height: 16, channels: 4, background: "#ff000080" } })
      .png()
      .toBuffer();
    const clear = await sharp({ create: { width: 16, height: 16, channels: 4, background: "#ff000000" } })
      .png()
      .toBuffer();
    for (const [data, expected] of [
      [clear, [255, 255, 255]],
      [half, [255, 127, 127]],
    ] as const) {
      const jpeg = await processor.convert({ mediaType: "image/png", data }, "image/jpeg");
      expect(jpeg.mediaType).toBe("image/jpeg");
      const pixels = await sharp(jpeg.data).raw().toBuffer();
      for (const [at, channel] of expected.entries()) expect(Math.abs(pixels[at] - channel)).toBeLessThan(4);
    }
  });

  it("leaves the alpha channel out of an opaque PNG or WebP, over white", async () => {
    const clear = await sharp({ create: { width: 16, height: 16, channels: 4, background: "#ff000000" } })
      .png()
      .toBuffer();
    for (const type of ["image/png", "image/webp"] as const) {
      const kept = await processor.convert({ mediaType: "image/png", data: clear }, type);
      expect((await sharp(kept.data).metadata()).hasAlpha, type).toBe(true);
      const opaque = await processor.convert({ mediaType: "image/png", data: clear }, type, { opaque: true });
      expect((await sharp(opaque.data).metadata()).hasAlpha, type).toBe(false);
      expect([...(await sharp(opaque.data).raw().toBuffer()).subarray(0, 3)], type).toEqual([255, 255, 255]);
    }
  });

  it("encodes a JPEG and a WebP at the quality asked for, 90 without one", async () => {
    // Noise, since a flat graphic can come out larger at a lower quality.
    const noise = { type: "gaussian" as const, mean: 128, sigma: 40 };
    const data = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#888", noise } })
      .png()
      .toBuffer();
    const picture = { mediaType: "image/png" as const, data };
    for (const type of ["image/jpeg", "image/webp"] as const) {
      const size = async (quality?: number) => (await processor.convert(picture, type, { quality })).data.byteLength;
      const [low, usual, unset] = [await size(20), await size(90), await size()];
      expect(low, type).toBeLessThan(usual);
      expect(unset, type).toBe(usual);
    }
  });

  it("cuts a region from an AVIF as a WebP, a type a model takes", async () => {
    const crop = await processor.crop({ mediaType: "image/avif", data: await turnedAvif() }, [0, 0, 1, 0.5]);
    expect(crop.mediaType).toBe("image/webp");
    expect(await sizeOf(crop.data)).toEqual([90, 80]);
  });

  it("rejects what isn't a picture", async () => {
    await expect(
      processor.crop({ mediaType: "image/png", data: new TextEncoder().encode("not a png") }, [0, 0, 1, 1]),
    ).rejects.toThrow();
  });
});

// Only the default implementation names an image library: every feature goes
// through the installed interface (docs/architecture.md).
describe("ratchet: image library", () => {
  it("is imported by the sharp image processor alone", () => {
    const root = path.join(import.meta.dirname, "../..");
    const importers = ["src", "bin", "electron", "web"].flatMap((dir) =>
      readdirSync(path.join(root, dir), { recursive: true, encoding: "utf8" })
        .filter((file) => /\.(ts|mts|js|mjs)$/.test(file))
        .map((file) => path.join(dir, file))
        .filter((file) => /from "sharp"|import\("sharp"\)/.test(readFileSync(path.join(root, file), "utf8"))),
    );
    expect(importers).toEqual([path.join("src", "server", "sharpImageProcessor.ts")]);
  });

  const MB = 1024 ** 2;
  // Canvases may use half of a computer this small.
  const computerOf = (memory: number) => {
    const mocked = vi.spyOn(process, "constrainedMemory").mockReturnValue(memory);
    onTestFinished(() => mocked.mockRestore());
  };
  // Its header is whole, and its pixels are cut short.
  const broken = async () => ({ mediaType: "image/png" as const, data: (await still("png")).subarray(0, 400) });

  it("waits for its memory before it reads an image", async () => {
    const picture = await broken();
    computerOf(200 * MB);
    const place = await drawingTurns.enter({ threads: 0, bytes: 100 * MB, threadBytes: 0 });
    const failed = vi.fn();
    const drawn = processor
      .flatten({ width: 8, height: 8, layers: [{ picture, x: 0, y: 0, opacity: 1 }] })
      .catch(failed);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(failed).not.toHaveBeenCalled();
    place.leave();
    await drawn;
    expect(failed).toHaveBeenCalledTimes(1);
  });

  it("refuses a canvas there is too little memory for before it reads an image", async () => {
    const layers = [{ picture: await broken(), x: 0, y: 0, opacity: 1 }];
    computerOf(20 * MB);
    await expect(processor.flatten({ width: 1600, height: 900, layers })).rejects.toThrow(
      /^It takes about \d+ MB of memory to draw, and only 10 MB can be used on this computer\.$/,
    );
  });

  it("flattens a stack top first, each layer over what lies beneath at its opacity, cropped to the stack", async () => {
    const flat = await processor.flatten({
      width: 6,
      height: 6,
      layers: [
        { picture: { mediaType: "image/png", data: await solid("#0000ff") }, x: 2, y: 2, opacity: 0.5 },
        { picture: { mediaType: "image/png", data: await solid("#ff0000") }, x: -1, y: -1, opacity: 1 },
        { picture: { mediaType: "image/png", data: await solid("#00ff00") }, x: 9, y: 0, opacity: 1 },
      ],
    });
    expect(flat.mediaType).toBe("image/png");
    expect(await sizeOf(flat.data)).toEqual([6, 6]);
    const at = await pixelsOf(flat.data);
    expect(at(0, 0)).toEqual([255, 0, 0, 255]);
    near(at(2, 2), [127, 0, 128, 255]);
    near(at(5, 5), [0, 0, 255, 128]);
    expect(at(5, 0)).toEqual([0, 0, 0, 0]);
  });

  it("draws a layer turned as its orientation says, and the first frame of one that moves", async () => {
    const turned = await sharp(await solid("#ffffff", 4, 2))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const frames = [await solid("#ff0000"), await solid("#0000ff")];
    const moving = await sharp(frames, { join: { animated: true } })
      .gif()
      .toBuffer();
    const flat = await processor.flatten({
      width: 8,
      height: 4,
      layers: [
        { picture: { mediaType: "image/jpeg", data: turned }, x: 0, y: 0, opacity: 1 },
        { picture: { mediaType: "image/gif", data: moving }, x: 4, y: 0, opacity: 1 },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(1, 3)[3]).toBe(255);
    expect(at(3, 0)[3]).toBe(0);
    near(at(5, 1), [255, 0, 0, 255]);
  });

  it("draws an SVG at its layer's size as a browser draws one in an image that size", async () => {
    const svg = (text: string) => ({ mediaType: "image/svg+xml" as const, data: Buffer.from(text) });
    // A half-inch square of red, 48 pixels to a browser, in a viewBox; and a
    // 10 × 10 square with no viewBox, stretched as a browser stretches it.
    const inch = svg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><rect width="0.5in" height="0.5in" fill="#f00"/></svg>',
    );
    const boxless = svg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="10" fill="#00f"/></svg>',
    );
    const flat = await processor.flatten({
      width: 40,
      height: 20,
      layers: [
        { picture: inch, x: 0, y: 0, width: 20, height: 20, opacity: 1 },
        { picture: boxless, x: 20, y: 0, width: 20, height: 10, opacity: 1 },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(8, 8)).toEqual([255, 0, 0, 255]);
    expect(at(12, 12)).toEqual([0, 0, 0, 0]);
    expect(at(29, 9)).toEqual([0, 0, 255, 255]);
    expect(at(31, 1)).toEqual([0, 0, 0, 0]);
    expect(at(25, 15)).toEqual([0, 0, 0, 0]);
  });

  it("draws an SVG loading nothing it names, beside it, on disk or on the web", async () => {
    const dir = tempDir("pragma-svg-");
    writeFileSync(path.join(dir, "dot.png"), await solid("#ff0000"));
    // The picture it carries in itself draws, at the right.
    const carried = `data:image/png;base64,${(await solid("#ff0000")).toString("base64")}`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4">
      <image href="dot.png" width="4" height="4"/>
      <image href="file://${dir}/dot.png" width="4" height="4"/>
      <image href="https://example.com/dot.png" width="4" height="4"/>
      <image href="${carried}" x="4" width="4" height="4"/>
    </svg>`;
    const flat = await processor.flatten({
      width: 8,
      height: 4,
      layers: [
        {
          picture: { mediaType: "image/svg+xml", data: Buffer.from(svg) },
          x: 0,
          y: 0,
          width: 8,
          height: 4,
          opacity: 1,
        },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(2, 2)).toEqual([0, 0, 0, 0]);
    expect(at(6, 2)).toEqual([255, 0, 0, 255]);
  });

  it("resamples a layer to its size, its orientation applied first, and cuts it to the stack after", async () => {
    // Stored 4 wide and 2 tall, shown 2 wide and 4 tall: drawn at 6 × 12.
    const turned = await sharp(await solid("#ffffff", 4, 2))
      .withMetadata({ orientation: 6 })
      .png()
      .toBuffer();
    const flat = await processor.flatten({
      width: 8,
      height: 8,
      layers: [
        {
          picture: { mediaType: "image/png", data: await solid("#ff0000", 2, 2) },
          x: -2,
          y: 4,
          width: 6,
          height: 3,
          opacity: 1,
        },
        { picture: { mediaType: "image/png", data: turned }, x: 5, y: -4, width: 6, height: 12, opacity: 1 },
      ],
    });
    const at = await pixelsOf(flat.data);
    near(at(0, 4), [255, 0, 0, 255]);
    near(at(3, 6), [255, 0, 0, 255]);
    expect(at(4, 6)).toEqual([0, 0, 0, 0]);
    expect(at(3, 7)).toEqual([0, 0, 0, 0]);
    near(at(7, 7), [255, 255, 255, 255]);
    expect(at(4, 0)).toEqual([0, 0, 0, 0]);
  });

  it("copies pixels exactly on quarter turns, snapping an intrinsic odd by even image to the grid", async () => {
    const values = [17, 50, 90, 123, 188, 241];
    const colors = values.flatMap((v) => [v, 0, 255 - v, v]);
    const data = await sharp(Buffer.from(colors), { raw: { width: 3, height: 2, channels: 4 } })
      .png()
      .toBuffer();
    const picture = { mediaType: "image/png" as const, data };
    const turns = [
      {
        rotation: 90,
        left: 2,
        rows: [
          [3, 0],
          [4, 1],
          [5, 2],
        ],
      },
      {
        rotation: 180,
        left: 1,
        rows: [
          [5, 4, 3],
          [2, 1, 0],
        ],
      },
      {
        rotation: 270,
        left: 2,
        rows: [
          [2, 5],
          [1, 4],
          [0, 3],
        ],
      },
    ];
    for (const { rotation, left, rows } of turns) {
      const flat = await processor.flatten({
        width: 5,
        height: 5,
        layers: [{ picture, x: 1, y: 1, opacity: 1, rotation }],
      });
      const at = await pixelsOf(flat.data);
      for (let y = 0; y < 5; y++) {
        for (let x = 0; x < 5; x++) {
          const i = rows[y - 1]?.[x - left];
          expect(at(x, y)).toEqual(i === undefined ? [0, 0, 0, 0] : colors.slice(i * 4, i * 4 + 4));
        }
      }
    }
  });

  it("averages single-pixel stripes when shrinking and turning, ignoring RGB in transparent pixels", async () => {
    const raw = Buffer.alloc(128 * 128 * 4);
    for (let i = 0; i < raw.length; i += 8) raw.set([255, 0, 0, 255, 0, 255, 0, 0], i);
    const data = await sharp(raw, { raw: { width: 128, height: 128, channels: 4 } })
      .png()
      .toBuffer();
    const picture = { mediaType: "image/png" as const, data };
    const flat = await processor.flatten({
      width: 32,
      height: 32,
      layers: [{ picture, x: 0, y: 0, width: 32, height: 32, rotation: 28.25, opacity: 1 }],
    });
    const at = await pixelsOf(flat.data);
    for (let y = 9; y < 23; y++) {
      for (let x = 9; x < 23; x++) near(at(x, y), [255, 0, 0, 128]);
    }
  });

  it("reduces a one-pixel checkerboard to gray at an oblique angle", async () => {
    const raw = Buffer.alloc(128 * 128);
    for (let i = 0; i < raw.length; i++) raw[i] = (i + Math.floor(i / 128)) % 2 ? 255 : 0;
    const data = await sharp(raw, { raw: { width: 128, height: 128, channels: 1 } })
      .png()
      .toBuffer();
    const picture = { mediaType: "image/png" as const, data };
    const flat = await processor.flatten({
      width: 64,
      height: 64,
      layers: [{ picture, x: 0, y: 0, width: 64, height: 64, rotation: 32.5, opacity: 1 }],
    });
    const at = await pixelsOf(flat.data);
    for (let y = 18; y < 46; y += 2) {
      for (let x = 18; x < 46; x += 2) near(at(x, y), [128, 128, 128, 255]);
    }
  });

  it("holds what a turn samples to black and white, and passes on what lies between two steps of 255", async () => {
    // Two grays side by side, drawn larger, turned and changed.
    const turned = async (grays: [number, number], matrices: number[][][]) => {
      const data = await sharp(Buffer.from(grays), { raw: { width: 2, height: 1, channels: 1 } })
        .resize(16, 16, { kernel: "nearest" })
        .png()
        .toBuffer();
      const picture = { mediaType: "image/png" as const, data };
      const flat = await processor.flatten({
        width: 64,
        height: 64,
        layers: [
          { kind: "adjustment", change: { matrices }, opacity: 1 },
          { picture, x: 0, y: 0, width: 64, height: 64, rotation: 30, opacity: 1 },
        ],
      });
      const at = await pixelsOf(flat.data);
      return Array.from({ length: 28 * 28 }, (_, i) => at(18 + (i % 28), 18 + Math.floor(i / 28))[0]);
    };
    // One matrix alone, which reads the samples as they come.
    const edge = await turned([0, 255], [filterMatrix("invert", 25)]);
    expect([Math.min(...edge), Math.max(...edge)]).toEqual([64, 191]);
    expect(new Set(await turned([127, 128], contrast(3000).matrices)).size).toBeGreaterThan(6);
  });

  it("samples the same photograph pixels when clipped during a turn at half and double size", async () => {
    const data = readFileSync(path.join(bundled.space, "projects/getting-started/images/sky.jpg"));
    const picture = { mediaType: "image/jpeg" as const, data };
    const viewport = { width: 86, height: 68 };
    for (const scale of [0.5, 2]) {
      const width = 480 * scale;
      const height = 320 * scale;
      const layer = { picture, width, height, rotation: 23.75, opacity: 1 };
      const whole = await processor.flatten({
        width: width * 2,
        height: height * 2,
        layers: [{ ...layer, x: width / 2, y: height / 2 }],
      });
      const cropped = await processor.flatten({
        ...viewport,
        layers: [{ ...layer, x: 17 - width / 2, y: 9 - height / 2 }],
      });
      const expected = await sharp(whole.data)
        .extract({ left: width - 17, top: height - 9, ...viewport })
        .raw()
        .toBuffer();
      const actual = await sharp(cropped.data).raw().toBuffer();
      expect(actual[3]).toBe(255);
      expect(actual.every((v, i) => Math.abs(v - expected[i]) <= 1)).toBe(true);
    }
  });

  it("keeps clear oblique edges free of fringes and clips after transforming, including an extreme enlargement", async () => {
    const picture = { mediaType: "image/png" as const, data: await solid("#fe2703", 4, 4) };
    const turned = { picture, x: 2, y: 2, width: 12, height: 12, rotation: 45, opacity: 1 };
    const flat = await processor.flatten({ width: 16, height: 16, layers: [turned] });
    const at = await pixelsOf(flat.data);
    expect(at(0, 0)).toEqual([0, 0, 0, 0]);
    expect(at(7, 1)).toEqual([254, 39, 3, 255]);
    near(at(7, 0), [254, 39, 3, 221]);
    near(at(6, 0), [254, 39, 3, 30]);
    const enlarged = { ...turned, x: -6000, y: -4800, width: 12000, height: 9600 };
    const crop = await processor.flatten({ width: 2, height: 2, layers: [enlarged] });
    expect((await pixelsOf(crop.data))(1, 1)).toEqual([254, 39, 3, 255]);
  });

  it("turns the sized SVG with its own viewBox before clipping to the output", async () => {
    const svg =
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" style="width:5px; height:10px" viewBox="10 5 4 2"><rect x="10" y="5" width="2" height="2" fill="#00f"/></svg>';
    const picture = { mediaType: "image/svg+xml" as const, data: Buffer.from(svg) };
    const flat = await processor.flatten({
      width: 4,
      height: 4,
      layers: [{ picture, x: -2, y: 2, width: 8, height: 4, rotation: 90, opacity: 1 }],
    });
    const at = await pixelsOf(flat.data);
    expect(at(0, 0)).toEqual([0, 0, 255, 255]);
    expect(at(3, 3)).toEqual([0, 0, 255, 255]);
  });

  it("turns the stroke and shadow with the layer, including effects cast from outside the output", async () => {
    const picture = { mediaType: "image/png" as const, data: await solid("#ff0000", 2, 2) };
    const shadow = { x: 5, y: 0, blur: 0, opacity: 1, color: "#0000ff" };
    const stroke = { width: 1, color: "#00ff00", position: "outside" as const };
    const turned = { picture, x: 1, y: -4, rotation: 90, opacity: 1 };
    const flat = await processor.flatten({
      width: 10,
      height: 4,
      layers: [
        { ...turned, effects: { shadow } },
        { ...turned, x: 7, effects: { stroke, shadow } },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(0, 1)).toEqual([0, 0, 0, 0]);
    expect(at(1, 1)).toEqual([0, 0, 255, 255]);
    expect(at(2, 2)).toEqual([0, 0, 255, 255]);
    expect(at(5, 1)).toEqual([0, 0, 0, 0]);
    expect(at(6, 0)).toEqual([0, 0, 255, 255]);
    expect(at(9, 3)).toEqual([0, 0, 255, 255]);
  });

  it("reads a layer past the stack as far as its effects and its group's reach into it", async () => {
    const shadow = { x: 6, y: 0, blur: 0, color: "#000000", opacity: 1 };
    const red = { mediaType: "image/png" as const, data: await solid("#ff0000", 4, 2) };
    const flat = await processor.flatten({
      width: 8,
      height: 4,
      layers: [
        { picture: red, x: -5, y: 0, opacity: 1, effects: { shadow } },
        {
          kind: "group",
          isolated: true,
          opacity: 1,
          effects: { stroke: { width: 1, color: "#0000ff", position: "outside" } },
          layers: [{ picture: red, x: -4, y: 3, opacity: 1 }],
        },
      ],
    });
    const at = await pixelsOf(flat.data);
    // Both layers lie wholly past the stack's left edge: a shadow and a
    // stroke drawn from them land in it.
    expect(at(0, 0)).toEqual([0, 0, 0, 0]);
    expect(at(1, 0)).toEqual([0, 0, 0, 255]);
    expect(at(4, 0)).toEqual([0, 0, 0, 255]);
    expect(at(5, 0)).toEqual([0, 0, 0, 0]);
    expect(at(0, 2)).toEqual([0, 0, 255, 255]);
    expect(at(0, 3)).toEqual([0, 0, 255, 255]);
    expect(at(1, 3)).toEqual([0, 0, 0, 0]);
  });

  it("strokes text along its outlines, and inside it through its coverage", async () => {
    const font = { data: new Uint8Array(readFileSync("web/public/fonts/dinish/DINish-Regular.woff2")) };
    const text = (position: "outside" | "inside") => ({
      kind: "text" as const,
      text: "I",
      fonts: [font],
      size: 40,
      lineHeight: 1,
      color: "#ff0000",
      align: "left" as const,
      x: 10,
      y: 0,
      opacity: 1,
      effects: { stroke: { width: 3, color: "#0000ff", position } },
    });
    const row = async (position: "outside" | "inside") => {
      const at = await pixelsOf((await processor.flatten({ width: 40, height: 40, layers: [text(position)] })).data);
      return Array.from({ length: 40 }, (_, x) => at(x, 20));
    };
    const blue = (pixel: number[]) => pixel[2] > 200 && pixel[0] < 60 && pixel[3] > 200;
    const red = (pixel: number[]) => pixel[0] > 200 && pixel[2] < 60 && pixel[3] > 200;
    const outside = await row("outside");
    const firstInk = outside.findIndex((pixel) => pixel[3] > 0);
    expect(blue(outside[firstInk + 1])).toBe(true);
    expect(outside.some(red)).toBe(true);
    const inside = await row("inside");
    expect(inside.findIndex((pixel) => pixel[3] > 0)).toBeGreaterThan(firstInk + 2);
    expect(inside.some(blue)).toBe(true);
  });

  it("strokes thickened text around its letters as drawn, wherever the stroke lies", async () => {
    const font = { data: new Uint8Array(variableFont()) };
    // The letter is a bar half its size wide, from 12 to 32, and 2 more on
    // each side.
    const type = { size: 40, weight: 500, thicken: 5, lineHeight: 1, color: "#ff0000", align: "left" } as const;
    const row = async (stroke?: LayerStroke) => {
      const title = { kind: "text", text: "I", fonts: [font], x: 10, y: 0, opacity: 1, ...type } as const;
      const layers = [{ ...title, ...(stroke && { effects: { stroke } }) }];
      const at = await pixelsOf((await processor.flatten({ width: 44, height: 40, layers })).data);
      const letters = Array.from({ length: 44 }, (_, x) => {
        const [red, , blue, alpha] = at(x, 20);
        return !alpha ? "-" : blue > red ? "s" : "t";
      });
      return letters
        .join("")
        .replace(/(.)\1*/g, (run) => `${run[0]}${run.length} `)
        .trim();
    };
    const stroke = { width: 4, color: "#0000ff" };
    expect(await row()).toBe("-10 t24 -10");
    expect(await row({ ...stroke, position: "outside" })).toBe("-6 s4 t24 s4 -6");
    expect(await row({ ...stroke, position: "center" })).toBe("-8 s4 t20 s4 -8");
    expect(await row({ ...stroke, position: "inside" })).toBe("-10 s4 t16 s4 -10");
  });

  it("filters what lies beneath an adjustment, its clear parts left clear", async () => {
    const flat = await processor.flatten({
      width: 8,
      height: 4,
      layers: [
        { kind: "adjustment", change: { matrices: [filterMatrix("invert", 100)] }, opacity: 1 },
        { picture: { mediaType: "image/png", data: await solid("#ff0000") }, x: 0, y: 0, opacity: 1 },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(1, 1)).toEqual([0, 255, 255, 255]);
    expect(at(6, 1)).toEqual([0, 0, 0, 0]);
  });

  it("changes a layer's own pixels before its effects, turned with it, and nothing beneath", async () => {
    const red = { mediaType: "image/png" as const, data: await solid("#ff0000", 2, 2) };
    const blue = { mediaType: "image/png" as const, data: await solid("#0000ff", 10, 4) };
    const invert = [{ matrices: [filterMatrix("invert", 100)] }];
    const stroke = { width: 1, color: "#00ff00", position: "outside" as const };
    const flat = await processor.flatten({
      width: 10,
      height: 4,
      layers: [
        { picture: red, x: 1, y: 1, opacity: 1, changes: invert, effects: { stroke } },
        { picture: red, x: 7, y: 1, rotation: 90, opacity: 1, changes: invert },
        { picture: blue, x: 0, y: 0, opacity: 1 },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(1, 1)).toEqual([0, 255, 255, 255]);
    expect(at(0, 1)).toEqual([0, 255, 0, 255]);
    expect(at(7, 1)).toEqual([0, 255, 255, 255]);
    expect(at(5, 1)).toEqual([0, 0, 255, 255]);
  });

  it("turns a vignette with its layer, and frames one the canvas cuts by the whole layer", async () => {
    const picture = { mediaType: "image/png" as const, data: await solid("#ffffff", 4, 2) };
    const changes = [{ vignette: { color: "#000000", amount: 100, size: 50, softness: 100 } }];
    const layer = { picture, x: 0, y: 0, opacity: 1, changes };
    const upright = await processor.flatten({ width: 4, height: 4, layers: [{ ...layer, y: 1, rotation: 90 }] });
    const down = await pixelsOf(upright.data);
    for (const x of [1, 2]) expect([0, 1, 2, 3].map((y) => down(x, y)[0])).toEqual([76, 167, 167, 76]);
    const cut = await pixelsOf((await processor.flatten({ width: 2, height: 2, layers: [{ ...layer, x: -2 }] })).data);
    expect([cut(0, 0)[0], cut(1, 0)[0]]).toEqual([167, 76]);
  });

  it("preserves Film grain and reads light outside the crop before turning a layer", async () => {
    const data = await sharp(await solid("#303030", 128, 128))
      .composite([{ input: await solid("#ffffff", 64, 128), left: 0, top: 0 }])
      .png()
      .toBuffer();
    const changes = [{ film: { ...DEFAULT_FILM, radius: 4, bloom: 0, softness: 0 } }];
    const layer = { picture: { mediaType: "image/png" as const, data }, x: 0, y: 0, opacity: 1, changes };
    const full = await pixelsOf((await processor.flatten({ width: 128, height: 128, layers: [layer] })).data);
    expect(full(64, 32)[0]).toBeGreaterThan(100);
    for (const rotation of [0, 90]) {
      const shift = rotation ? { x: -80, y: -64 } : { x: -64, y: -32 };
      const cut = await processor.flatten({ width: 16, height: 16, layers: [{ ...layer, ...shift, rotation }] });
      const at = await pixelsOf(cut.data);
      for (let y = 0; y < 16; y++)
        for (let x = 0; x < 16; x++) expect(rotation ? at(15 - y, x) : at(x, y)).toEqual(full(x + 64, y + 32));
    }
  });

  it("blurs a turned layer as it would the layer unturned, keeping its edges or not", async () => {
    const halves = sharp({ create: { width: 8, height: 8, channels: 3, background: "#ff0000" } })
      .composite([{ input: await solid("#0000ff", 4, 8), left: 4, top: 0 }])
      .png();
    const picture = { mediaType: "image/png" as const, data: await halves.toBuffer() };
    for (const blur of [
      { radius: 2, edges: "soft" },
      { radius: 2, edges: "keep" },
      { radius: 2, edges: "soft", opacity: 0.6, blend: "screen" },
    ] as const) {
      const { edges } = blur;
      const drawn = async (rotation: number) => {
        const layer = { picture, x: 6, y: 6, rotation, opacity: 1, effects: { blur } };
        return pixelsOf((await processor.flatten({ width: 20, height: 20, layers: [layer] })).data);
      };
      const plain = await drawn(0);
      const turned = await drawn(90);
      expect(plain(9, 9)[2]).toBeGreaterThan(40);
      expect(plain(4, 9)[3] > 0).toBe(edges === "soft");
      for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) expect(turned(19 - y, x)).toEqual(plain(x, y));
    }
  });

  it("changes text with a stroke drawn along its outlines, but before one drawn inside it", async () => {
    const font = { data: new Uint8Array(readFileSync("web/public/fonts/dinish/DINish-Regular.woff2")) };
    const row = async (position: "outside" | "inside") => {
      const text = {
        kind: "text" as const,
        text: "I",
        fonts: [font],
        size: 40,
        lineHeight: 1,
        color: "#ff0000",
        align: "left" as const,
        x: 10,
        y: 0,
        opacity: 1,
        changes: [{ matrices: [filterMatrix("invert", 100)] }],
        effects: { stroke: { width: 1, color: "#0000ff", position } },
      };
      const at = await pixelsOf((await processor.flatten({ width: 40, height: 40, layers: [text] })).data);
      return Array.from({ length: 40 }, (_, x) => at(x, 20)).filter((pixel) => pixel[3] > 100);
    };
    // Red text turns cyan. An outside stroke turns from blue to yellow with
    // it; an inside one, mixed into the narrow stem, stays blue.
    const outside = await row("outside");
    expect(outside.some(([r, g, b]) => r > 200 && g > 200 && b < 60)).toBe(true);
    expect(outside.some(([r, g, b]) => r < 60 && g > 200 && b > 200)).toBe(true);
    const inside = await row("inside");
    expect(inside.length).toBeGreaterThan(1);
    for (const [r, , b] of inside) expect([r < 60, b > 200]).toEqual([true, true]);
  });

  it("changes an isolated group's picture as one, before its effects", async () => {
    const red = { mediaType: "image/png" as const, data: await solid("#ff0000", 2, 2) };
    const flat = await processor.flatten({
      width: 4,
      height: 4,
      layers: [
        {
          kind: "group",
          isolated: true,
          opacity: 1,
          changes: [{ matrices: [filterMatrix("invert", 100)] }],
          effects: { stroke: { width: 1, color: "#00ff00", position: "outside" } },
          layers: [{ picture: red, x: 1, y: 1, opacity: 1 }],
        },
      ],
    });
    const at = await pixelsOf(flat.data);
    expect(at(1, 1)).toEqual([0, 255, 255, 255]);
    expect(at(0, 1)).toEqual([0, 255, 0, 255]);
    expect(at(3, 3)).toEqual([0, 255, 0, 255]);
  });
});
