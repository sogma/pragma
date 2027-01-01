import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdir, truncate, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { CanvasExportSettings } from "../../src/protocol/canvasExports.ts";
import {
  asImage,
  BLEND_MODES,
  type CanvasCurvesLayer,
  type CanvasImageLayer,
  type CanvasLayer,
  type CanvasLevelsLayer,
  type CanvasLutLayer,
  type CanvasObjectLayer,
  type CanvasPictureLayer,
  type CanvasShapeLayer,
  type CanvasTextLayer,
  newCanvasHtml,
} from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import { MAX_MODEL_BYTES } from "../../src/protocol/canvasObject.ts";
import { DEFAULT_GRADING } from "../../src/protocol/colorGrading.ts";
import {
  canvasCopy,
  canvasExport,
  canvasLayerExport,
  canvasLayerReads,
  canvasPicture,
  findCanvas,
  layerFiles,
  pictureOfLayer,
  UndrawableCanvas,
} from "../../src/server/canvasPicture.ts";
import { createDiskCanvasCopyStores, createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
import { type Asked, installImageProcessor } from "../../src/server/imageProcessor.ts";
import { resolveHeldPath } from "../../src/server/rootedFiles.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { createFolderFonts, installSystemFonts } from "../../src/server/systemFonts.ts";
import { EXTRUSION } from "../support/extrusion.ts";
import { variableFont } from "../support/fonts.ts";
import { isolateConfig, tempDir } from "../support/isolation.ts";

const solid = (background: string, width = 4, height = 4) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();

const layer = (src: string, fields: Partial<CanvasImageLayer> = {}): CanvasImageLayer => ({
  name: src,
  src,
  x: 0,
  y: 0,
  opacity: 1,
  ...fields,
});

let root: string;

async function put(relative: string, content: string | Buffer): Promise<string> {
  const absolute = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
  return absolute;
}

const canvasAt = (canvasPath: string, layers: CanvasLayer[], size = { width: 4, height: 4 }) =>
  put(canvasPath, newCanvasHtml({ ...size, layers }, canvasPath));

async function pixel(canvasPath: string, layers: CanvasLayer[]) {
  const file = await canvasAt(canvasPath, layers, { width: 1, height: 1 });
  const found = await findCanvas(root, canvasPath, file);
  if (!found) throw new Error("no canvas");
  const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
  const { data } = await sharp(await canvasPicture(found, root, file, store))
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { found, data: [...data] };
}

beforeEach(() => {
  isolateConfig();
  root = tempDir("pragma-canvas-picture-");
});

describe("a canvas's picture version", () => {
  const unmarkedVersion = (file: string) =>
    createHash("sha256").update(readFileSync(file)).update("\0floats:1").digest("hex").slice(0, 32);

  async function expectDistinctVersion(layer: CanvasLayer) {
    const file = await canvasAt("poster.canvas.html", [layer]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    expect(found?.version).toBeDefined();
    expect(found?.version).not.toBe(unmarkedVersion(file));
  }

  it("doesn't reuse a picture that drew a vignette without a color", async () => {
    const file = await put(
      "poster.canvas.html",
      '<html data-format="canvas" data-format-version="0.5"><ol data-role="layers" data-width="4" data-height="4">' +
        '<li data-type="vignette" data-name="Edges" data-settings="-50 75 50"></li></ol></html>',
    );
    const found = await findCanvas(root, "poster.canvas.html", file);
    expect(found?.canvas.undrawn).toEqual(["Edges"]);
    expect(found?.version).not.toBe(unmarkedVersion(file));
  });

  it("distinguishes a colored vignette from a picture that omitted it, including one inside a group", async () => {
    const look = { filter: "vignette", vignette: { color: "#2080e0", amount: 50, size: 75, softness: 50 } } as const;
    await expectDistinctVersion({ kind: "adjustment", name: "Oval", opacity: 1, ...look });
    const dot = { kind: "shape", name: "Dot", shape: "ellipse", x: 0, y: 0, width: 4, height: 4 } as const;
    await expectDistinctVersion({
      kind: "group",
      name: "Inside",
      isolation: "isolate",
      opacity: 1,
      layers: [{ ...dot, color: "#ffffff", opacity: 1, adjustments: [look] }],
    });
  });

  it("distinguishes color grading from a picture that omitted it", async () => {
    const look = { filter: "color-grading", grading: { ...DEFAULT_GRADING, temperature: 45 } } as const;
    await expectDistinctVersion({ kind: "adjustment", name: "Warm", opacity: 1, ...look });
    await expectDistinctVersion({
      kind: "group",
      name: "Warm",
      isolation: "isolate",
      opacity: 1,
      layers: [],
      adjustments: [look],
    });
  });

  it("distinguishes a flat shape with 3D switched off from a picture that omitted it", async () => {
    const shape: CanvasShapeLayer = {
      kind: "shape",
      shape: "rectangle",
      name: "Box",
      width: 2,
      height: 2,
      color: "#ff0000",
      x: 0,
      y: 0,
      opacity: 1,
      extrusion: { ...EXTRUSION, hidden: true },
    };
    await expectDistinctVersion(shape);
  });

  it("distinguishes an unlit layer from a picture that left it out", async () => {
    const image = layer("image.png", { extrusion: { ...EXTRUSION, unlit: true } });
    const file = await canvasAt("poster.canvas.html", [image]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    const missing = createHash("sha256").update(readFileSync(file)).update("\0floats:1").update("\0-");
    expect(found?.canvas.undrawn).toEqual([]);
    expect(found?.version).not.toBe(missing.digest("hex").slice(0, 32));
  });

  it("isn't the one of a picture whose steps were rounded", async () => {
    // A missing image is written as `\0-`, without which the two would differ
    // whatever else the version holds.
    const file = await canvasAt("poster.canvas.html", [layer("gone.png")]);
    const rounded = createHash("sha256").update(readFileSync(file)).update("\0-").digest("hex").slice(0, 32);
    expect((await findCanvas(root, "poster.canvas.html", file))?.version).not.toBe(rounded);
  });

  // A version that doesn't know a text's weight leaves the text out, and keeps
  // that picture under the version it works out.
  it("isn't the one of a picture without a text set at a weight, and stays as it was for one that sets none", async () => {
    const versions = async (fields: Partial<CanvasTextLayer>) => {
      const type = { size: 4, lineHeight: 1, color: "#000000", align: "left" } as const;
      const title: CanvasTextLayer = {
        kind: "text",
        name: "T",
        text: "Hi",
        x: 0,
        y: 0,
        opacity: 1,
        ...type,
        ...fields,
      };
      const file = await canvasAt("poster.canvas.html", [title]);
      const unaware = createHash("sha256").update(readFileSync(file)).update("\0floats:1").update("\0-");
      const found = await findCanvas(root, "poster.canvas.html", file);
      return [found?.version, unaware.digest("hex").slice(0, 32)];
    };
    for (const fields of [{ weight: 700 }, { thicken: 1 }]) {
      const [version, unaware] = await versions(fields);
      expect(version).not.toBe(unaware);
    }
    const [version, unaware] = await versions({});
    expect(version).toBe(unaware);
  });

  it("draws a rotated layer turned about its center", async () => {
    await put("bar.png", await solid("#ff0000", 4, 2));
    const name = "poster.canvas.html";
    const file = await canvasAt(name, [layer("bar.png", { y: 1, rotation: 90 })]);
    const found = await findCanvas(root, name, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const data = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer();
    expect([...data.subarray(4, 8)]).toEqual([255, 0, 0, 255]);
    expect([...data.subarray(16, 20)]).toEqual([0, 0, 0, 0]);
  });

  it("draws a shape in its box", async () => {
    const name = "poster.canvas.html";
    const file = await canvasAt(name, [
      { kind: "shape", name: "Dot", shape: "rectangle", x: 1, y: 1, width: 2, height: 2, color: "#ff0000", opacity: 1 },
    ]);
    const found = await findCanvas(root, name, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data, info } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
    expect([pixel(0, 0), pixel(1, 1), pixel(2, 2), pixel(3, 3)]).toEqual([
      [0, 0, 0, 0],
      [255, 0, 0, 255],
      [255, 0, 0, 255],
      [0, 0, 0, 0],
    ]);
  });

  it("draws a line at its thickness, past its box", async () => {
    const line = { kind: "shape", name: "Line", shape: "line", x: 0, y: 1, width: 4, height: 1 } as const;
    const file = await canvasAt("poster.canvas.html", [{ ...line, color: "#ff0000", opacity: 1, thickness: 2 }]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data, info } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Two pixels thick about y = 1, in a box of one.
    const alphas = [0, 1, 2, 3].map((y) => data[(y * info.width + 2) * 4 + 3]);
    expect(alphas).toEqual([255, 255, 0, 0]);
  });

  it("draws a path within its box", async () => {
    const path = { kind: "shape", name: "Path", shape: "path", x: 0, y: 0, width: 4, height: 4 } as const;
    const file = await canvasAt("poster.canvas.html", [
      { ...path, color: "#ff0000", opacity: 1, path: "M0 0 L50 0 L50 100 L0 100 Z" },
    ]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([0, 1, 2, 3].map((x) => data[x * 4 + 3])).toEqual([255, 255, 0, 0]);
  });

  it("draws a shape's gradient, the shape beneath showing where it is clear", async () => {
    const dot = {
      kind: "shape",
      shape: "rectangle",
      x: 0,
      y: 0,
      width: 4,
      height: 4,
      color: "#ff0000",
      opacity: 1,
    } as const;
    const line = { from: { x: 0, y: 0 }, to: { x: 100, y: 0 } };
    const stops = [
      { color: "#0000ff", opacity: 1, place: 50 },
      { color: "#00ff00", opacity: 0, place: 50 },
    ];
    const name = "poster.canvas.html";
    const file = await canvasAt(name, [
      { ...dot, name: "Fade", gradient: { type: "linear" as const, ...line, stops } },
      { ...dot, name: "Dot" },
    ]);
    const found = await findCanvas(root, name, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const data = await sharp(await canvasPicture(found, root, file, store))
      .ensureAlpha()
      .raw()
      .toBuffer();
    expect([[...data.subarray(0, 4)], [...data.subarray(12, 16)]]).toEqual([
      [0, 0, 255, 255],
      [255, 0, 0, 255],
    ]);
  });

  it("fills the whole canvas with a gradient layer, in a group of its own too", async () => {
    const stops = [
      { color: "#0000ff", opacity: 1, place: 50 },
      { color: "#00ff00", opacity: 1, place: 50 },
    ];
    const gradient = { type: "linear", from: { x: 0, y: 0 }, to: { x: 100, y: 0 }, stops } as const;
    const fade: CanvasLayer = { kind: "gradient", name: "Fade", opacity: 1, gradient };
    const group: CanvasLayer = { kind: "group", name: "Faded", isolation: "isolate", opacity: 0.5, layers: [fade] };
    const name = "poster.canvas.html";
    for (const layer of [{ ...fade, opacity: 0.5 }, group]) {
      const file = await canvasAt(name, [layer]);
      const found = await findCanvas(root, name, file);
      if (!found) throw new Error("no canvas");
      const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
      const { data, info } = await sharp(await canvasPicture(found, root, file, store))
        .raw()
        .toBuffer({ resolveWithObject: true });
      const pixel = (x: number, y: number) => [
        ...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4),
      ];
      const [right, bottom] = [info.width - 1, info.height - 1];
      expect([pixel(0, 0), pixel(right, 0), pixel(0, bottom), pixel(right, bottom)]).toEqual([
        [0, 0, 255, 128],
        [0, 255, 0, 128],
        [0, 0, 255, 128],
        [0, 255, 0, 128],
      ]);
    }
  });

  it("fills the canvas with a solid layer, clear parts included", async () => {
    await put("dot.png", await solid("#ff0000", 1, 1));
    const blue = { kind: "solid", name: "Blue", opacity: 1, color: "#3366cc" } as const;
    const name = "poster.canvas.html";
    const file = await canvasAt(name, [layer("dot.png"), blue]);
    const found = await findCanvas(root, name, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const drawn = sharp(await canvasPicture(found, root, file, store));
    const { data } = await drawn.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([[...data.subarray(0, 4)], [...data.subarray(-4)]]).toEqual([
      [255, 0, 0, 255],
      [51, 102, 204, 255],
    ]);
  });

  it("changes when the canvas does, and when an image it links does in another folder", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    const file = await canvasAt("projects/poster.canvas.html", [layer("../art/beach.png")]);
    const first = await findCanvas(root, "projects/poster.canvas.html", file);
    expect(first?.layers[0].image?.filePath).toBe(path.join(root, "art", "beach.png"));
    expect((await findCanvas(root, "projects/poster.canvas.html", file))?.version).toBe(first?.version);

    await put("art/beach.png", await solid("#00ff00", 5, 5));
    const relinked = await findCanvas(root, "projects/poster.canvas.html", file);
    expect(relinked?.version).not.toBe(first?.version);

    await canvasAt("projects/poster.canvas.html", [layer("../art/beach.png", { opacity: 0.5 })]);
    expect((await findCanvas(root, "projects/poster.canvas.html", file))?.version).not.toBe(relinked?.version);
  });

  it("finds no image for a path naming nothing there or a file that isn't an image", async () => {
    await put("notes/plan.md", "# Plan\n");
    const file = await canvasAt("poster.canvas.html", [layer("gone.png"), layer("notes/plan.md"), layer("../out.png")]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    expect(found?.layers.map((each) => each.image)).toEqual([undefined, undefined, undefined]);
  });

  it("reads a file that isn't a canvas as none", async () => {
    const file = await put("poster.canvas.html", "<p>Not a canvas</p>");
    expect(await findCanvas(root, "poster.canvas.html", file)).toBeUndefined();
  });
});

describe("a canvas's picture", () => {
  it("is drawn once and kept under its version, a missing layer drawn as nothing", async () => {
    await put("art/red.png", await solid("#ff0000", 2, 2));
    const file = await canvasAt("poster.canvas.html", [layer("missing.png"), layer("art/red.png", { x: 1, y: 1 })]);
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const write = vi.spyOn(store, "write");
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");

    const drawn = await canvasPicture(found, root, file, store);
    const { data, info } = await sharp(drawn).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height, info.channels]).toEqual([4, 4, 4]);
    expect([...data.subarray(0, 4)]).toEqual([0, 0, 0, 0]);
    expect([...data.subarray((1 * 4 + 1) * 4, (1 * 4 + 1) * 4 + 4)]).toEqual([255, 0, 0, 255]);

    expect(Buffer.from(await canvasPicture(found, root, file, store)).equals(Buffer.from(drawn))).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][0].version).toBe(found.version);
  });

  it("draws a version once for two asks at the same time", async () => {
    await put("art/red.png", await solid("#ff0000", 2, 2));
    const file = await canvasAt("poster.canvas.html", [layer("art/red.png")]);
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const write = vi.spyOn(store, "write");
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const [first, second] = await Promise.all([
      canvasPicture(found, root, file, store),
      canvasPicture(found, root, file, store),
    ]);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    expect(write).toHaveBeenCalledTimes(1);
  });

  it("goes ahead for what is on screen, also when an export already waits for it", async () => {
    const processor = createSharpImageProcessor();
    const asks: Asked[] = [];
    let finish = () => {};
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    installImageProcessor({
      ...processor,
      async flatten(stack, asked = {}) {
        asks.push(asked);
        await held;
        return processor.flatten(stack);
      },
    });
    onTestFinished(() => installImageProcessor(processor));
    const file = await canvasAt("poster.canvas.html", []);
    const pictures = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const copies = createDiskCanvasCopyStores(tempDir("pragma-canvas-copies-"));
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const exported = canvasExport({ type: "png" }, found, root, file, pictures);
    await vi.waitFor(() => expect(asks).toHaveLength(1));
    expect(asks[0].onScreen).toBeFalsy();
    const tile = canvasCopy("tile", found, root, file, { pictures, copies, find: async () => found });
    await vi.waitFor(() => expect(asks[0].onScreen).toBe(true));
    finish();
    await Promise.all([exported, tile]);
    expect(asks).toHaveLength(1);
  });

  it("leaves a hidden layer out, its image never read", async () => {
    await put("art/red.png", await solid("#ff0000", 2, 2));
    await put("art/blue.png", await solid("#0000ff", 2, 2));
    const file = await canvasAt("poster.canvas.html", [
      layer("art/red.png", { hidden: true }),
      layer("art/blue.png"),
      layer("art/gone.png", { hidden: true }),
    ]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    expect(canvasLayerReads(root, found).map((read) => read.name)).toEqual(["art/blue.png"]);

    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
  });

  it("blends each layer in its mode, a pass-through group's with what lies beneath the group", async () => {
    await put("art/red.png", await solid("#ff0000", 2, 1));
    await put("art/gray.png", await solid("#666666", 1, 1));
    // The same Multiply layer, in a pass-through group at x 0 and an
    // isolated one at x 1, over red.
    const shade = (x: number) => layer("art/gray.png", { x, blend: "multiply" });
    const file = await canvasAt(
      "poster.canvas.html",
      [
        { kind: "group", name: "Through", opacity: 1, isolation: "pass-through", layers: [shade(0)] },
        { kind: "group", name: "Isolated", opacity: 1, isolation: "isolate", layers: [shade(1)] },
        { kind: "group", name: "Off", opacity: 1, isolation: "isolate", hidden: true, layers: [layer("art/gone.png")] },
        layer("art/red.png"),
      ],
      { width: 2, height: 1 },
    );
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    expect(canvasLayerReads(root, found).map((read) => read.name)).toEqual([
      "art/gray.png",
      "art/gray.png",
      "art/red.png",
    ]);
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data]).toEqual([102, 0, 0, 255, 102, 102, 102, 255]);
  });

  it("refuses a canvas with no size to draw, an image it can't read, or a size too large to draw", async () => {
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const listless = await put(
      "a.canvas.html",
      '<html data-format="canvas" data-format-version="0.5"><body></body></html>',
    );
    const none = await findCanvas(root, "a.canvas.html", listless);
    if (!none) throw new Error("no canvas");
    await expect(canvasPicture(none, root, listless, store)).rejects.toThrow(UndrawableCanvas);

    await put("art/broken.png", "not a picture");
    const broken = await canvasAt("c.canvas.html", [layer("art/broken.png")]);
    const unreadable = await findCanvas(root, "c.canvas.html", broken);
    if (!unreadable) throw new Error("no canvas");
    await expect(canvasPicture(unreadable, root, broken, store)).rejects.toThrow(UndrawableCanvas);

    const huge = await canvasAt("b.canvas.html", [], { width: 20000, height: 20000 });
    const large = await findCanvas(root, "b.canvas.html", huge);
    if (!large) throw new Error("no canvas");
    await expect(canvasPicture(large, root, huge, store)).rejects.toThrow("too large");

    await put("art/red.png", await solid("#ff0000", 2, 2));
    const stretched = await canvasAt("d.canvas.html", [layer("art/red.png", { width: 20000, height: 20000 })]);
    const tooLarge = await findCanvas(root, "d.canvas.html", stretched);
    if (!tooLarge) throw new Error("no canvas");
    await expect(canvasPicture(tooLarge, root, stretched, store)).rejects.toThrow(
      `Layer "art/red.png" at 20000 × 20000 pixels is too large.`,
    );
  });

  it("finds an SVG layer with its own size, and draws one written without a size at it", async () => {
    await put(
      "art/mark.svg",
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><rect width="2" height="1" fill="#00f"/></svg>',
    );
    const file = await canvasAt("poster.canvas.html", [layer("art/mark.svg", { x: 1, y: 1 })]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    expect(found.layers[0].image).toMatchObject({ mediaType: "image/svg+xml", size: { width: 2, height: 1 } });
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => [...data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
    expect([pixel(1, 1), pixel(2, 1), pixel(3, 1), pixel(1, 2)]).toEqual([
      [0, 0, 255, 255],
      [0, 0, 255, 255],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ]);
  });

  it("draws a layer at the size it sets", async () => {
    await put("art/red.png", await solid("#ff0000", 2, 2));
    const file = await canvasAt("poster.canvas.html", [layer("art/red.png", { x: 1, width: 3, height: 1 })]);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const { data } = await sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => data[(y * 4 + x) * 4 + 3];
    expect([alpha(0, 0), alpha(1, 0), alpha(3, 0), alpha(1, 1)]).toEqual([0, 255, 255, 0]);
  });
});

describe("a canvas's 3D objects", () => {
  const CHAIR: CanvasObjectLayer = {
    kind: "object",
    name: "Chair",
    model: "models/chair.glb",
    snapshot: "poster.canvas/one.png",
    x: 1,
    y: 0,
    width: 6,
    height: 6,
    opacity: 0.8,
    view: { turn: 0, tilt: 0, lens: 50 },
    groundShadow: { amount: 40, softness: 40 },
  };
  const SIZE = { width: 8, height: 8 };
  const pixelsOf = async (name: string, layers: CanvasLayer[]) => {
    const file = await canvasAt(name, layers, SIZE);
    const found = await findCanvas(root, name, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    return sharp(await canvasPicture(found, root, file, store))
      .raw()
      .toBuffer();
  };
  // Half clear, as an object's picture is.
  const picture = () =>
    sharp({ create: { width: 3, height: 6, channels: 4, background: "#c06030" } })
      .extend({ right: 3, background: "#00000000" })
      .png()
      .toBuffer();

  it("distinguishes model shine from a cached picture that skipped the model", async () => {
    const name = "poster.canvas.html";
    const file = await canvasAt(name, [{ ...CHAIR, shine: -50 }], SIZE);
    const found = await findCanvas(root, name, file);
    const missing = createHash("sha256").update(readFileSync(file)).update("\0floats:1").update("\0-");
    expect(found?.canvas.undrawn).toEqual([]);
    expect(found?.version).not.toBe(missing.digest("hex").slice(0, 32));
  });

  it("draw as an image of their picture does, in every blend mode, with a mask, a turn and a look", async () => {
    await put("poster.canvas/one.png", await picture());
    await put("under.png", await solid("#40a0e0", 8, 8));
    await put("mask.png", await solid("#808080", 6, 6));
    const under = layer("under.png");
    const looks: Partial<CanvasObjectLayer>[] = [
      ...BLEND_MODES.map((blend) => ({ blend })),
      { unlit: true },
      { shine: -100 },
      { shine: 100 },
      { mask: { src: "mask.png", x: 1, y: 0, width: 6, height: 6 } },
      { rotation: 30, adjustments: [{ filter: "sepia", amount: 60 }] },
      { width: 4, height: 4, shadow: { angle: 90, distance: 1, blur: 1, color: "#000000", opacity: 1 } },
    ];
    const bare = await pixelsOf("bare.canvas.html", [under]);
    await Promise.all(
      looks.map(async (look, at) => {
        const object = { ...CHAIR, ...look };
        const drawn = await pixelsOf(`${at}.canvas.html`, [object, under]);
        expect(drawn.equals(await pixelsOf(`${at}-image.canvas.html`, [asImage(object, SIZE), under]))).toBe(true);
        expect(drawn.equals(bare)).toBe(false);
      }),
    );
  });

  it("ask a reader for their picture and never their model, and draw as nothing without it", async () => {
    const png = await picture();
    await put("poster.canvas/one.png", png);
    await put("models/chair.glb", "glTF");
    const file = await canvasAt("poster.canvas.html", [CHAIR], SIZE);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    expect(canvasLayerReads(root, found).map(({ path }) => path)).toEqual(["space:poster.canvas/one.png"]);
    // The model may go: only the picture is drawn.
    await put("models/chair.glb", "another");
    expect((await findCanvas(root, "poster.canvas.html", file))?.version).toBe(found.version);
    await put("poster.canvas/one.png", await solid("#ffffff"));
    expect((await findCanvas(root, "poster.canvas.html", file))?.version).not.toBe(found.version);
    expect((await pixelsOf("b.canvas.html", [{ ...CHAIR, snapshot: "gone.png" }])).some((byte) => byte > 0)).toBe(
      false,
    );
  });

  it("read and draw only the snapshot of a layer in 3D", async () => {
    await put("poster.canvas/one.png", await picture());
    await put("photo.png", await solid("#40a0e0", 4, 2));
    const extrusion = {
      ...EXTRUSION,
      snapshot: "poster.canvas/one.png",
      box: { left: -1, top: 0, width: 6, height: 4 },
    };
    const { model: _model, view: _view, snapshot: _snapshot, groundShadow: _shadow, ...shared } = CHAIR;
    const title: CanvasTextLayer = {
      ...{ ...shared, kind: "text", text: "Hi", size: 4, lineHeight: 1, color: "#000000", align: "left", width: 4 },
      ...{ rotation: 30, stroke: { width: 1, color: "#ff0000", position: "outside" }, extrusion },
    };
    const photo: CanvasImageLayer = { ...shared, kind: "image", src: "photo.png", width: 4, height: 2, extrusion };
    const shape: CanvasShapeLayer = {
      ...shared,
      kind: "shape",
      shape: "star",
      width: 4,
      height: 4,
      color: "#123456",
      stroke: title.stroke,
      extrusion,
    };
    for (const [at, each] of [title, photo, shape].entries()) {
      const name = `${at}.canvas.html`;
      const drawn = await pixelsOf(name, [each]);
      expect(drawn.some((byte) => byte > 0)).toBe(true);
      expect(drawn.equals(await pixelsOf(`${at}-image.canvas.html`, [asImage(each as CanvasPictureLayer, SIZE)]))).toBe(
        true,
      );
      const found = await findCanvas(root, name, path.join(root, name));
      if (!found) throw new Error("no canvas");
      expect(canvasLayerReads(root, found).map((read) => read.path)).toEqual(["space:poster.canvas/one.png"]);
    }
  });

  it("say where a model is, with a digest that only its contents change", async () => {
    await put("models/chair.glb", "glTF");
    await put("models/copy.glb", "glTF");
    await put("models/other.glb", "glTG");
    await put("models/huge.glb", "");
    await truncate(path.join(root, "models/huge.glb"), MAX_MODEL_BYTES + 1);
    const srcs = ["chair", "copy", "other", "huge", "gone"].map((name) => `../models/${name}.glb`);
    const canvas = resolveHeldPath(root, "posters/a.canvas.html", "read");
    const { models, images } = await layerFiles(root, canvas, [...srcs, "../models/chair.png"]);
    expect(images).toEqual({});
    expect(Object.keys(models)).toEqual(srcs.slice(0, 4));
    const [chair, copy, other, huge] = srcs.map((src) => models[src]);
    expect(chair).toEqual({
      path: "models/chair.glb",
      version: expect.any(String),
      bytes: 4,
      digest: expect.any(String),
    });
    expect(copy.digest).toBe(chair.digest);
    expect(other.digest).not.toBe(chair.digest);
    expect(huge).toEqual({ path: "models/huge.glb", version: expect.any(String), bytes: MAX_MODEL_BYTES + 1 });
    await put("models/chair.glb", "glTG");
    await utimes(path.join(root, "models/chair.glb"), 1, 1);
    const again = await layerFiles(root, canvas, srcs);
    expect(again.models[srcs[0]].digest).toBe(other.digest);
  });
});

describe("one layer of a canvas alone", () => {
  // The color at the top left and at the bottom right of a 4 × 4 canvas.
  async function corners(layers: CanvasLayer[], at: readonly number[]) {
    const file = await canvasAt("poster.canvas.html", layers);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const drawn = await pictureOfLayer(found, at);
    if (!drawn) return undefined;
    const { data, info } = await sharp(drawn).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([4, 4]);
    return [[...data.subarray(0, 4)], [...data.subarray(-4)]];
  }
  const clear = [0, 0, 0, 0];
  const red = [255, 0, 0, 255];
  const blue = [0, 0, 255, 255];
  const black = { filter: "solid-color", color: "#000000" } as const;
  const unlit = { filter: "brightness-contrast", brightness: 0, contrast: 100 } as const;
  const dark: CanvasLayer = { kind: "adjustment", name: "Dark", opacity: 1, ...unlit };

  beforeEach(async () => {
    await put("red.png", await solid("#ff0000", 2, 2));
    await put("blue.png", await solid("#0000ff", 4, 4));
  });

  it("leaves out what lies above, beneath and beside it", async () => {
    const layers = [dark, layer("red.png"), layer("blue.png")];
    expect(await corners(layers, [1])).toEqual([red, clear]);
    expect(await corners(layers, [2])).toEqual([blue, blue]);
    expect(await corners(layers, [0])).toEqual([clear, clear]);
  });

  it("shows it whole however faint it is and however it blends, with its own adjustments", async () => {
    const faint = layer("red.png", { opacity: 0.2, blend: "multiply" });
    expect(await corners([faint, layer("blue.png")], [0])).toEqual([red, clear]);
    const darkened = layer("red.png", { opacity: 0.2, adjustments: [black] });
    expect(await corners([darkened], [0])).toEqual([[0, 0, 0, 255], clear]);
    const words: CanvasLayer = {
      ...{ kind: "text", name: "Words", text: "H", x: -12, y: -40, size: 100, lineHeight: 1, align: "left" },
      ...{ color: "#ff0000", opacity: 0.2 },
    };
    expect((await corners([words, layer("blue.png")], [0]))?.[0]).toEqual(red);
  });

  it("draws a group with all it holds, and a layer in groups with what they do to it", async () => {
    const inside = [layer("red.png", { opacity: 0.2 }), dark, layer("blue.png")];
    const group = (over: object): CanvasLayer => ({
      ...{ kind: "group", name: "Group", opacity: 0.2, isolation: "pass-through", layers: inside, ...over },
    });
    expect(await corners([layer("blue.png"), group({})], [1])).toEqual([
      [51, 0, 0, 255],
      [0, 0, 0, 255],
    ]);
    expect(await corners([layer("blue.png"), group({})], [1, 0])).toEqual([red, clear]);
    expect(await corners([group({ hidden: true })], [0, 2])).toEqual([clear, clear]);
    expect(await corners([group({ adjustments: [black] })], [0, 0])).toEqual([[0, 0, 0, 255], clear]);
  });

  it("is nothing at a place the canvas doesn't have", async () => {
    for (const at of [[], [2], [0, 0]]) expect(await corners([layer("red.png")], at)).toBeUndefined();
  });
});

describe("the export of one layer of a canvas", () => {
  async function exported(
    layers: CanvasLayer[],
    at: readonly number[],
    settings: CanvasExportSettings = { type: "png", trimmed: true },
  ) {
    const file = await canvasAt("poster.canvas.html", layers);
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const made = await canvasLayerExport(settings, found, at);
    if (made === undefined || typeof made === "string") return made;
    const { data, info } = await sharp(made).raw().toBuffer({ resolveWithObject: true });
    const pixels = Array.from({ length: info.width * info.height }, (_, i) => [
      ...data.subarray(i * info.channels, (i + 1) * info.channels),
    ]);
    return { size: `${info.width}x${info.height}`, pixels };
  }
  const group = (layers: CanvasLayer[], over: object = {}): CanvasLayer => ({
    ...{ kind: "group", name: "Group", opacity: 1, isolation: "pass-through", layers, ...over },
  });
  const black = { filter: "solid-color", color: "#000000" } as const;
  const unlit = { filter: "brightness-contrast", brightness: 0, contrast: 100 } as const;
  const dark: CanvasLayer = { kind: "adjustment", name: "Dark", opacity: 1, ...unlit };
  const clear = [0, 0, 0, 0];

  beforeEach(async () => {
    await put("red.png", await solid("#ff0000", 2, 2));
    await put("blue.png", await solid("#0000ff", 4, 4));
    const half = sharp(Buffer.from([0, 255, 0, 255]), { raw: { width: 2, height: 2, channels: 1 } });
    await put("half.png", await half.toColourspace("b-w").png().toBuffer());
  });

  it("holds its own opacity, mask, adjustments and effects, and nothing of what is around it", async () => {
    const mask = { src: "half.png", x: 1, y: 1, width: 2, height: 2 };
    const shadow = { angle: 180, distance: 1, blur: 0, color: "#00ff00", opacity: 1 };
    const own = layer("red.png", { x: 1, y: 1, opacity: 0.2, blend: "multiply", mask, adjustments: [black], shadow });
    const around = {
      opacity: 0.5,
      blend: "screen",
      mask: { ...mask, x: -9 },
      adjustments: [{ ...black, color: "#ffffff" }],
    };
    // The mask keeps the right half, whose shadow falls a pixel further right.
    const alone = {
      size: "2x2",
      pixels: Array(2)
        .fill([
          [0, 0, 0, 51],
          [0, 255, 0, 51],
        ])
        .flat(),
    };
    expect(await exported([dark, group([own, layer("blue.png")], around)], [1, 0])).toEqual(alone);
    expect(await exported([own], [0])).toEqual(alone);
  });

  it("is a group with its layers as one image, its own look kept", async () => {
    const inside = [dark, layer("red.png", { x: 1 })];
    const look = { opacity: 0.4, blend: "multiply" };
    const shown = Array(4).fill([0, 0, 0, 102]);
    expect(await exported([layer("blue.png"), group(inside, look)], [1])).toEqual({ size: "2x2", pixels: shown });
  });

  it("looks the same in every blend mode, with nothing beneath to blend with", async () => {
    await put("teal.png", await solid("#2090a080", 2, 2));
    const plain = await exported([layer("teal.png"), layer("blue.png")], [0]);
    expect(plain).toMatchObject({ size: "2x2" });
    for (const blend of BLEND_MODES) {
      expect(await exported([layer("teal.png", { blend }), layer("blue.png")], [0]), blend).toEqual(plain);
      expect(await exported([group([layer("teal.png")], { blend }), layer("blue.png")], [0]), blend).toEqual(plain);
    }
  });

  it("shows a hidden layer, but not one hidden in the group it exports", async () => {
    const red = Array(4).fill([255, 0, 0, 255]);
    const hidden = layer("red.png", { hidden: true });
    expect(await exported([hidden], [0])).toEqual({ size: "2x2", pixels: red });
    expect(await exported([group([layer("red.png")], { hidden: true })], [0, 0])).toEqual({ size: "2x2", pixels: red });
    const nested = group([layer("blue.png", { hidden: true }), layer("red.png")], { hidden: true });
    expect(await exported([nested], [0])).toEqual({ size: "2x2", pixels: red });
  });

  it("is cut to what shows of it on the canvas, else as large as the canvas", async () => {
    const corner = layer("red.png", { x: 3, y: 1 });
    const red = [255, 0, 0, 255];
    expect(await exported([corner], [0])).toEqual({ size: "1x2", pixels: [red, red] });
    const whole = Array.from({ length: 16 }, (_, i) => (i === 7 || i === 11 ? red : clear));
    expect(await exported([corner], [0], { type: "png" })).toEqual({ size: "4x4", pixels: whole });
    const white = whole.map((pixel) => (pixel === red ? [255, 0, 0] : [255, 255, 255]));
    const opaque = { type: "png", depth: 16, opaque: true } as const;
    expect(await exported([corner], [0], opaque)).toEqual({ size: "4x4", pixels: white });
    const cut = { size: "1x2", pixels: [red.slice(0, 3), red.slice(0, 3)] };
    expect(await exported([corner], [0], { ...opaque, trimmed: true })).toEqual(cut);
    const jpeg = await exported([corner], [0], { type: "jpeg", quality: 100, trimmed: true });
    expect(jpeg).toMatchObject({ size: "1x2" });
  });

  it("is the picture of an extruded layer, past its own box", async () => {
    const extrusion = { ...EXTRUSION, snapshot: "blue.png", box: { left: -1, top: -1, width: 4, height: 4 } };
    const blue = { size: "3x3", pixels: Array(9).fill([0, 0, 255, 255]) };
    const set = { font: "gone.woff2", size: 1, lineHeight: 1, color: "#ff0000", align: "left" } as const;
    const place = { x: 2, y: 2, opacity: 1, extrusion };
    expect(await exported([{ kind: "text", name: "Title", text: "Hi", ...set, ...place }], [0])).toEqual(blue);
    expect(await exported([layer("gone.png", { width: 2, height: 2, ...place })], [0])).toEqual(blue);
    const shape = { kind: "shape", name: "Dot", shape: "ellipse", color: "#ff0000", width: 2, height: 2 } as const;
    expect(await exported([{ ...shape, ...place }], [0])).toEqual(blue);
  });

  it("says why there is none, and is nothing at a place the canvas doesn't have", async () => {
    const off = layer("red.png", { x: 9 });
    expect(await exported([dark], [0])).toBe("An adjustment layer has no picture of its own.");
    expect(await exported([off], [0])).toBe("Nothing of this layer shows on the canvas.");
    expect(await exported([group([off, dark])], [0])).toBe("Nothing of this group shows on the canvas.");
    expect(await exported([off], [0], { type: "exr", trimmed: true })).toBe(
      "Nothing of this layer shows on the canvas.",
    );
    expect(await exported([off], [0], { type: "png" })).toEqual({ size: "4x4", pixels: Array(16).fill(clear) });
    for (const at of [[], [1], [0, 0]]) expect(await exported([off], at)).toBeUndefined();
  });
});

describe("a canvas's masks", () => {
  // Black on its left half, white on its right.
  const half = () =>
    sharp(Buffer.from([0, 0, 255, 255]), { raw: { width: 4, height: 1, channels: 1 } })
      .toColourspace("b-w")
      .png()
      .toBuffer();
  const mask = { src: "hide.png", x: 0, y: 0, width: 4, height: 1 };
  const red = { kind: "shape", shape: "rectangle", x: 0, y: 0, width: 4, height: 1, color: "#ff0000" } as const;
  const drawn = async (layers: CanvasLayer[]) => {
    const file = await canvasAt("poster.canvas.html", layers, { width: 4, height: 1 });
    const found = await findCanvas(root, "poster.canvas.html", file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const picture = sharp(await canvasPicture(found, root, file, store)).ensureAlpha();
    const data = await picture.raw().toBuffer();
    return { found, alphas: [3, 7, 11, 15].map((at) => data[at]), data: [...data] };
  };

  it("show a layer where they are white, by their opacity, and hide it whole when their file is gone", async () => {
    await put("hide.png", await half());
    const at = async (fields: object) =>
      (await drawn([{ ...red, name: "Red", opacity: 1, mask: { ...mask, ...fields } }])).alphas;
    expect(await at({})).toEqual([0, 0, 255, 255]);
    expect(await at({ opacity: 0.6 })).toEqual([102, 102, 255, 255]);
    expect(await at({ x: -1 })).toEqual([0, 255, 255, 255]);
    expect(await at({ x: 3 })).toEqual([0, 0, 0, 0]);
    expect(await at({ rotation: 180 })).toEqual([255, 255, 0, 0]);
    expect(await at({ hidden: true })).toEqual([255, 255, 255, 255]);
    expect(await at({ src: "gone.png" })).toEqual([0, 0, 0, 0]);
  });

  it("draw one scaled far past the canvas with its layer", async () => {
    await put("hide.png", await half());
    const at = async (x: number) =>
      (await drawn([{ ...red, name: "Red", opacity: 1, mask: { ...mask, x, y: -9, width: 40_000, height: 30_000 } }]))
        .alphas[2];
    expect(await at(-12_000)).toBeLessThan(5);
    expect(Math.abs((await at(-19_998)) - 127)).toBeLessThan(5);
    expect(await at(-28_000)).toBeGreaterThan(250);
  });

  it("bound what a gradient layer lays over the canvas", async () => {
    await put("hide.png", await half());
    const [from, to] = [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ] as const;
    const stops = [0, 100].map((place) => ({ color: "#ff0000", opacity: 1, place }));
    const gradient = { type: "linear", from, to, stops } as const;
    const { alphas } = await drawn([{ kind: "gradient", name: "Fade", opacity: 1, gradient, mask }]);
    expect(alphas).toEqual([0, 0, 255, 255]);
  });

  it("bound what an adjustment and a group change", async () => {
    await put("hide.png", await half());
    const invert = { kind: "adjustment", name: "Invert", filter: "invert", amount: 100, opacity: 1 } as const;
    const beneath = { ...red, name: "Red", opacity: 1 };
    expect((await drawn([{ ...invert, mask }, beneath])).data).toEqual(
      [
        [255, 0, 0, 255],
        [255, 0, 0, 255],
        [0, 255, 255, 255],
        [0, 255, 255, 255],
      ].flat(),
    );
    const group = { kind: "group", name: "Both", isolation: "pass-through", opacity: 1, layers: [invert] } as const;
    expect((await drawn([{ ...group, layers: [invert, beneath], mask }])).data).toEqual(
      [
        [0, 0, 0, 0],
        [0, 0, 0, 0],
        [0, 255, 255, 255],
        [0, 255, 255, 255],
      ].flat(),
    );
  });

  it("count toward the flattened image's version and the files a reader is asked for, one switched off only the first", async () => {
    await put("hide.png", await half());
    const layer = { ...red, name: "Red", opacity: 1, mask };
    const { found } = await drawn([layer]);
    expect(canvasLayerReads(root, found).map(({ name, path }) => [name, path])).toEqual([["Red", "space:hide.png"]]);
    await put("hide.png", await solid("#ffffff", 4, 1));
    expect((await drawn([layer])).found.version).not.toBe(found.version);
    const off = await drawn([{ ...layer, mask: { ...mask, hidden: true } }]);
    expect(canvasLayerReads(root, off.found)).toEqual([]);
  });
});

describe("a canvas's Curves layers", () => {
  const adjustment: CanvasCurvesLayer = {
    kind: "adjustment",
    name: "Curves",
    filter: "curves",
    curves: {},
    opacity: 1,
  };

  it("draws the red curve followed by the master curve without a LUT file", async () => {
    await put("art.png", await solid("#c84020", 1, 1));
    const invert = [
      [0, 255],
      [255, 0],
    ] as const;
    const red = [
      [0, 0],
      [200, 127],
      [255, 255],
    ] as const;
    const { found, data } = await pixel("poster.canvas.html", [
      { ...adjustment, curves: { rgb: invert, r: red } },
      layer("art.png"),
    ]);
    expect(found.luts).toEqual([]);
    expect(data).toEqual([128, 191, 223, 255]);
  });

  it("leaves translucent pixels alone for neutral curves in Normal mode, but still blends in other modes", async () => {
    await put("art.png", await solid("#666666", 1, 1));
    const normal = await pixel("poster.canvas.html", [adjustment, layer("art.png", { opacity: 0.5 })]);
    expect(normal.found.canvas.undrawn).toEqual([]);
    expect(normal.data).toEqual([102, 102, 102, 128]);
    const dark = await pixel("poster.canvas.html", [{ ...adjustment, blend: "multiply" }, layer("art.png")]);
    expect(dark.data).toEqual([41, 41, 41, 255]);
  });
});

describe("a canvas's levels", () => {
  const adjustment: CanvasLevelsLayer = {
    kind: "adjustment",
    name: "Levels",
    filter: "levels",
    levels: {},
    opacity: 1,
  };

  it("applies each channel before RGB on an adjustment layer or on the image itself", async () => {
    await put("art.png", await solid("#c84600", 1, 1));
    const levels = {
      rgb: { black: 20, gamma: 2, white: 220, outBlack: 10, outWhite: 210 },
      r: { black: 0, gamma: 1, white: 200, outBlack: 255, outWhite: 20 },
    };
    const over = await pixel("poster.canvas.html", [{ ...adjustment, levels }, layer("art.png")]);
    expect(over.data).toEqual([10, 110, 10, 255]);
    const own = await pixel("poster.canvas.html", [
      layer("art.png", {
        opacity: 0.5,
        adjustments: [
          { filter: "levels", levels },
          { filter: "invert", amount: 100 },
        ],
      }),
    ]);
    expect(own.data).toEqual([245, 145, 245, 128]);
  });

  it("skips neutral levels over transparency unless the blend mode still changes the result", async () => {
    await put("art.png", await solid("#666666", 1, 1));
    const normal = await pixel("poster.canvas.html", [adjustment, layer("art.png", { opacity: 0.5 })]);
    expect(normal.found.canvas.undrawn).toEqual([]);
    expect(normal.data).toEqual([102, 102, 102, 128]);
    const levels = { rgb: { black: 0, gamma: 1, white: 255, outBlack: 255, outWhite: 0 } };
    const inverted = await pixel("poster.canvas.html", [{ ...adjustment, levels }, layer("art.png", { opacity: 0.5 })]);
    expect(inverted.data).toEqual([136, 136, 136, 191]);
    const dark = await pixel("poster.canvas.html", [{ ...adjustment, blend: "multiply" }, layer("art.png")]);
    expect(dark.data).toEqual([41, 41, 41, 255]);
  });
});

describe("a canvas's solid colors", () => {
  const look = { filter: "solid-color", color: "#3366cc" } as const;

  it("keeps the alpha of a layer's own pixels", async () => {
    await put("art.png", await solid("#ff000080", 1, 1));
    const own = await pixel("poster.canvas.html", [layer("art.png", { adjustments: [look] })]);
    expect(own.data).toEqual([51, 102, 204, 128]);
  });
});

describe("a canvas's vignettes", () => {
  // Half of one shows at the middle of its frame.
  const vignette = { color: "#ffffff", amount: 100, size: 0, softness: 1 };

  it("draws on an adjustment layer and on the image itself", async () => {
    await put("art.png", await solid("#c84600", 1, 1));
    const adjustment = { kind: "adjustment", name: "Oval", opacity: 1, filter: "vignette", vignette } as const;
    const over = await pixel("poster.canvas.html", [adjustment, layer("art.png")]);
    expect(over.data).toEqual([228, 163, 128, 255]);
    const own = await pixel("poster.canvas.html", [
      layer("art.png", { opacity: 0.5, adjustments: [{ filter: "vignette", vignette }] }),
    ]);
    expect(own.data).toEqual([228, 163, 128, 128]);
  });

  it("skips one of 0 over transparency unless the blend mode still changes the result", async () => {
    await put("art.png", await solid("#666666", 1, 1));
    const none = { filter: "vignette", vignette: { ...vignette, amount: 0 } } as const;
    const adjustment = { kind: "adjustment", name: "None", opacity: 1, ...none } as const;
    const normal = await pixel("poster.canvas.html", [adjustment, layer("art.png", { opacity: 0.5 })]);
    expect(normal.data).toEqual([102, 102, 102, 128]);
    const dark = await pixel("poster.canvas.html", [{ ...adjustment, blend: "multiply" }, layer("art.png")]);
    expect(dark.data).toEqual([41, 41, 41, 255]);
  });
});

describe("a canvas's color grading", () => {
  it("reads past the crop for each successive midtone detail pass", async () => {
    // Only the last pixel is visible. The white one reaches it through two
    // passes, each reading two pixels further left.
    const row = Buffer.from([255, 128, 128, 128, 128].flatMap((v) => [v, v, v]));
    await put(
      "stripe.png",
      await sharp(row, { raw: { width: 5, height: 1, channels: 3 } })
        .png()
        .toBuffer(),
    );
    const look = { filter: "color-grading", grading: { ...DEFAULT_GRADING, detail: 100 } } as const;
    const stripe = layer("stripe.png", { x: -4, opacity: 0.5 });
    const read = async (adjustments: (typeof look)[]) =>
      (await pixel("poster.canvas.html", [{ ...stripe, adjustments }])).data;
    expect(await read([look])).toEqual([128, 128, 128, 128]);
    expect(await read([look, look])).toEqual([129, 129, 129, 128]);
  });

  it("desaturates on an adjustment layer and on the image itself, retaining the image's alpha", async () => {
    await put("art.png", await solid("#ff0000", 1, 1));
    const grading = { ...DEFAULT_GRADING, global: { ...DEFAULT_GRADING.global, saturation: 0 } };
    const look = { filter: "color-grading", grading } as const;
    const over = await pixel("poster.canvas.html", [
      { kind: "adjustment", name: "Grade", opacity: 1, ...look },
      layer("art.png"),
    ]);
    expect(over.data).toEqual([54, 54, 54, 255]);
    const own = await pixel("poster.canvas.html", [layer("art.png", { opacity: 0.5, adjustments: [look] })]);
    expect(own.data).toEqual([54, 54, 54, 128]);
  });
});

describe("a canvas's Film adjustments", () => {
  const look = { filter: "film", film: { ...DEFAULT_FILM, grain: 100 } } as const;
  const adjustment = { kind: "adjustment", name: "Film", opacity: 1, ...look } as const;

  it("draws Film both on a layer and over it, skipping hidden and disabled adjustments", async () => {
    await put("art.png", await solid("#666666", 1, 1));
    const name = "poster.canvas.html";
    const art = layer("art.png");
    const own = await pixel(name, [{ ...art, adjustments: [look] }]);
    expect(own.data).not.toEqual([102, 102, 102, 255]);
    expect((await pixel(name, [adjustment, art])).data).toEqual(own.data);
    const none = { ...look.film, grain: 0, bloom: 0, softness: 0, halation: 0 };
    const hidden = { ...art, opacity: 0.5, adjustments: [{ ...look, hidden: true }] };
    const skipped = await pixel(name, [{ ...adjustment, film: none, blend: "multiply" }, hidden]);
    expect(skipped.data).toEqual([102, 102, 102, 128]);
  });
});

describe("a canvas's LUT layers", () => {
  // A 2-point cube, red running fastest, then green, then blue.
  const cube = (rows: string[], title = "") => [title, "LUT_3D_SIZE 2", ...rows].join("\n");
  const INVERT = cube(["1 1 1", "0 1 1", "1 0 1", "0 0 1", "1 1 0", "0 1 0", "1 0 0", "0 0 0"]);
  const IDENTITY = cube(["0 0 0", "1 0 0", "0 1 0", "1 1 0", "0 0 1", "1 0 1", "0 1 1", "1 1 1"], 'TITLE "Same"');
  const look = (lut: string, fields: Partial<CanvasLutLayer> = {}): CanvasLutLayer => ({
    kind: "adjustment",
    name: lut || "None",
    filter: "lut",
    lut,
    opacity: 1,
    ...fields,
  });

  it("looks each color up in its LUT file, in another folder, the picture's version following the file", async () => {
    await put("art/red.png", await solid("#ff0000", 1, 1));
    await put("looks/film.cube", INVERT);
    const layers = [look("../looks/film.cube", { name: "Film" }), layer("../art/red.png")];
    const first = await pixel("projects/poster.canvas.html", layers);
    expect(first.found.luts[0].file?.filePath).toBe(path.join(root, "looks", "film.cube"));
    expect(canvasLayerReads(root, first.found).map((read) => read.name)).toEqual(["../art/red.png", "Film"]);
    expect(first.data).toEqual([0, 255, 255, 255]);

    await put("looks/film.cube", IDENTITY);
    const second = await pixel("projects/poster.canvas.html", layers);
    expect(second.found.version).not.toBe(first.found.version);
    expect(second.data).toEqual([255, 0, 0, 255]);
  });

  it("draws one of Pragma's looks with no file to read", async () => {
    await put("art/red.png", await solid("#ff0000", 1, 1));
    const { found, data } = await pixel("poster.canvas.html", [look("panchromatic"), layer("art/red.png")]);
    expect(found.luts).toEqual([]);
    expect(data).toEqual([54, 54, 54, 255]);
  });

  it("changes nothing for none, a LUT file that isn't there or can't be read, or a hidden one, left unread", async () => {
    await put("art/red.png", await solid("#ff0000", 1, 1));
    await put("bad.cube", "LUT_3D_SIZE 2\n0 0 0\n");
    await put("film.cube", INVERT);
    for (const lut of [look(""), look("gone.cube"), look("bad.cube"), look("film.cube", { hidden: true })]) {
      const { found, data } = await pixel("poster.canvas.html", [lut, layer("art/red.png")]);
      expect(data).toEqual([255, 0, 0, 255]);
      const reads = canvasLayerReads(root, found).map((read) => read.name);
      expect(reads).toEqual(lut.lut === "bad.cube" ? ["art/red.png", "bad.cube"] : ["art/red.png"]);
    }
  });
});

describe("a layer's own adjustments", () => {
  // A 2-point cube that inverts, red running fastest, then green, then blue.
  const INVERT = ["LUT_3D_SIZE 2", "1 1 1", "0 1 1", "1 0 1", "0 0 1", "1 1 0", "0 1 0", "1 0 0", "0 0 0"].join("\n");

  it("changes the layer alone, in order, a LUT file found from the canvas's folder and read as the layer's", async () => {
    await put("art/red.png", await solid("#ff0000", 1, 1));
    await put("looks/film.cube", INVERT);
    const graded = layer("../art/red.png", {
      name: "Red",
      adjustments: [
        { filter: "grayscale", amount: 100, hidden: true },
        { filter: "lut", lut: "../looks/film.cube" },
      ],
    });
    const { found, data } = await pixel("projects/poster.canvas.html", [graded]);
    expect(found.luts.map(({ lut, file }) => [lut, file?.filePath])).toEqual([
      ["../looks/film.cube", path.join(root, "looks", "film.cube")],
    ]);
    expect(canvasLayerReads(root, found).map((read) => [read.name, read.path])).toEqual([
      ["Red", "space:art/red.png"],
      ["Red", "space:looks/film.cube"],
    ]);
    expect(data).toEqual([0, 255, 255, 255]);
    const ordered = await pixel("projects/poster.canvas.html", [
      {
        ...graded,
        adjustments: [
          { filter: "lut", lut: "../looks/film.cube" },
          { filter: "lut", lut: "panchromatic" },
        ],
      },
    ]);
    expect(ordered.data).toEqual([201, 201, 201, 255]);
  });

  it("leaves what lies beneath alone, and changes nothing for a hidden one or a LUT file that isn't there", async () => {
    await put("art/red.png", await solid("#ff0000", 1, 1));
    await put("art/blue.png", await solid("#0000ff", 1, 1));
    const over = layer("art/red.png", { opacity: 0.5, adjustments: [{ filter: "invert", amount: 100 }] });
    expect((await pixel("poster.canvas.html", [over, layer("art/blue.png")])).data).toEqual([0, 128, 255, 255]);
    for (const look of [
      { filter: "invert", amount: 100, hidden: true },
      { filter: "lut", lut: "gone.cube" },
    ] as const) {
      const { found, data } = await pixel("poster.canvas.html", [layer("art/red.png", { adjustments: [look] })]);
      expect(data).toEqual([255, 0, 0, 255]);
      expect(canvasLayerReads(root, found)).toHaveLength(1);
    }
  });
});

describe("a canvas's text", () => {
  const COURIER = readFileSync("web/public/fonts/courier-prime/CourierPrime-Regular.woff2");
  const DINISH = readFileSync("web/public/fonts/dinish/DINish-Regular.woff2");
  const text = (fields: Partial<CanvasTextLayer> = {}): CanvasTextLayer => ({
    kind: "text",
    name: "Title",
    text: "Hi",
    x: 10,
    y: 10,
    size: 40,
    lineHeight: 1.2,
    color: "#ff0000",
    align: "left",
    opacity: 1,
    ...fields,
  });
  const SIZE = { width: 120, height: 70 };

  async function draw(canvasPath: string, layers: CanvasLayer[]) {
    const file = await canvasAt(canvasPath, layers, SIZE);
    const found = await findCanvas(root, canvasPath, file);
    if (!found) throw new Error("no canvas");
    const store = createDiskCanvasPictureStore(tempDir("pragma-canvas-store-"));
    const picture = Buffer.from(await canvasPicture(found, root, file, store));
    const { data } = await sharp(picture).raw().toBuffer({ resolveWithObject: true });
    return { found, picture, pixels: data };
  }

  afterEach(() => installSystemFonts(createFolderFonts([])));

  it("draws its text in its color, set in the font file it links, which the picture's version follows", async () => {
    await put("fonts/Face.woff2", COURIER);
    const linked = await draw("poster.canvas.html", [text({ font: "fonts/Face.woff2" })]);
    expect(linked.found.texts[0].font?.path).toBe("fonts/Face.woff2");
    expect(canvasLayerReads(root, linked.found).map((read) => read.name)).toEqual(["Title"]);
    const inked = [];
    for (let at = 0; at < linked.pixels.length; at += 4) if (linked.pixels[at + 3] === 255) inked.push(at / 4);
    expect(inked.length).toBeGreaterThan(50);
    for (const pixel of inked) {
      expect([...linked.pixels.subarray(pixel * 4, pixel * 4 + 3)]).toEqual([255, 0, 0]);
      expect([pixel % SIZE.width >= 10, Math.floor(pixel / SIZE.width) >= 10]).toEqual([true, true]);
    }

    // Drawn alone, it keeps its font.
    const alone = await pictureOfLayer(linked.found, [0]);
    expect(alone && linked.picture.equals(alone)).toBe(true);

    await put("fonts/Face.woff2", DINISH);
    const swapped = await draw("poster.canvas.html", [text({ font: "fonts/Face.woff2" })]);
    expect(swapped.found.version).not.toBe(linked.found.version);
    expect(swapped.picture.equals(linked.picture)).toBe(false);
  });

  it("sets its text in an installed family, else in Pragma's default font", async () => {
    const courier = await put("installed/Courier.woff2", COURIER);
    installSystemFonts({
      families: async () => [],
      find: async (family) => (family === "Courier" ? { path: courier, version: "1" } : undefined),
    });
    await put("fonts/Courier.woff2", COURIER);
    await put("fonts/DINish.woff2", DINISH);
    const installed = await draw("a.canvas.html", [text({ fontFamily: "Courier" })]);
    expect(installed.found.texts[0].installed?.path).toBe(courier);
    expect(
      installed.picture.equals((await draw("b.canvas.html", [text({ font: "fonts/Courier.woff2" })])).picture),
    ).toBe(true);
    const fallback = (await draw("c.canvas.html", [text({ fontFamily: "Nope", font: "fonts/gone.woff2" })])).picture;
    expect(fallback.equals((await draw("d.canvas.html", [text({ font: "fonts/DINish.woff2" })])).picture)).toBe(true);
    expect(fallback.equals((await draw("e.canvas.html", [text()])).picture)).toBe(true);
  });

  it("sets its text at its weight, in the installed family's face for it, Pragma's own or a variable font", async () => {
    const bold = readFileSync("web/public/fonts/dinish/DINish-Bold.woff2");
    const installed = await put("installed/Bold.woff2", bold);
    const find = vi.fn(async (_family: string, weight?: number) =>
      weight === 700 ? { path: installed, version: "1" } : undefined,
    );
    installSystemFonts({ families: async () => [], find });
    await put("fonts/Bold.woff2", bold);
    const linked = (await draw("a.canvas.html", [text({ font: "fonts/Bold.woff2" })])).picture;
    for (const fields of [{}, { fontFamily: "Golf Sans" }, { font: "fonts/gone.ttf" }])
      expect((await draw("b.canvas.html", [text({ ...fields, weight: 700 })])).picture.equals(linked)).toBe(true);
    expect(find.mock.calls).toContainEqual(["Golf Sans", 700]);

    // Its one letter is as wide as its weight, in thousandths of the size.
    await put("fonts/Bar.ttf", variableFont());
    const across = async (fields: Partial<CanvasTextLayer>) => {
      const { pixels } = await draw("c.canvas.html", [text({ text: "I", font: "fonts/Bar.ttf", ...fields })]);
      const row = pixels.subarray(30 * SIZE.width * 4, 31 * SIZE.width * 4);
      return row.filter((value, at) => at % 4 === 3 && value === 255).length;
    };
    expect([await across({}), await across({ weight: 750 }), await across({ weight: 200, thicken: 5 })]).toEqual([
      ...[16, 30, 12],
    ]);
  });

  it("leaves a hidden text layer out, its font file never read", async () => {
    await put("fonts/Face.woff2", COURIER);
    const drawn = await draw("poster.canvas.html", [text({ font: "fonts/Face.woff2", hidden: true })]);
    expect(canvasLayerReads(root, drawn.found)).toEqual([]);
    expect(drawn.pixels.every((value) => value === 0)).toBe(true);
  });
});
