import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type CanvasImageLayer, type CanvasLayer, newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { canvasLayerReads, canvasPicture, findCanvas, UndrawableCanvas } from "../../src/server/canvasPicture.ts";
import { createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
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

beforeEach(() => {
  isolateConfig();
  root = tempDir("pragma-canvas-picture-");
});

describe("a canvas's picture version", () => {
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
    const listless = await put("a.canvas.html", '<html data-format="canvas"><body></body></html>');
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
