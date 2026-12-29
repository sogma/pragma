import { describe, expect, it, vi } from "vitest";
import {
  type CanvasAssets,
  type CanvasFile,
  type CanvasImageLayer,
  type CanvasLayer,
  canvasSources,
  compileCanvas,
  type Lut,
  pictureSrc,
  prepareCanvas,
  RefusedReplacement,
  renderCanvas,
  UndrawableCanvas,
} from "../../src/protocol/canvasLibrary.ts";
import { EXTRUSION } from "../support/extrusion.ts";

const path = "cards/poster.canvas.html";
const image: CanvasImageLayer = {
  id: "photo",
  name: "Photo",
  src: "old.png",
  x: 10,
  y: 20,
  width: 80,
  height: 75,
  opacity: 0.8,
  rotation: 30,
};
const canvas = (...layers: CanvasLayer[]): CanvasFile => ({
  version: "1.0",
  metadata: [],
  width: 320,
  height: 180,
  layers,
});
const assets = () => ({
  image: vi.fn<CanvasAssets["image"]>(),
  fonts: vi.fn<CanvasAssets["fonts"]>(),
  lut: vi.fn<CanvasAssets["lut"]>(),
  mask: vi.fn<CanvasAssets["mask"]>(),
});
const photo = { id: "photo", name: "Photo" };

describe("a host preparing a canvas", () => {
  it("scales linked and wired images to the canvas without reading the replaced file", async () => {
    const source = canvas({ ...image, replacementFit: "fill", replacementAlign: "bottom" });
    const host = assets();
    const png = { mediaType: "image/png" as const, data: "AAAA" };
    const run = prepareCanvas(source, path, [{ ...photo, image: png }]);
    expect(canvasSources(run).images).toEqual([]);
    const stack = await compileCanvas(run, host);
    expect(stack.layers[0]).toMatchObject({
      x: 10,
      y: 20,
      rotation: 30,
      width: undefined,
      height: undefined,
      frame: { width: 320, height: 180, fit: "fill", anchor: [0.5, 1] },
    });
    expect(host.image).not.toHaveBeenCalled();
    host.image.mockResolvedValue({ mediaType: png.mediaType, data: new Uint8Array() });
    const original = await compileCanvas(prepareCanvas(source, path), host);
    expect(original.layers[0]).toMatchObject({
      width: undefined,
      height: undefined,
      frame: { width: 320, height: 180, fit: "fill", anchor: [0.5, 1] },
    });
    const defaults = await compileCanvas(prepareCanvas(canvas({ ...image, replacementFit: "crop" }), path), host);
    expect(defaults.layers[0]).toMatchObject({
      width: undefined,
      height: undefined,
      frame: { width: 320, height: 180, fit: "crop", anchor: [0.5, 0.5] },
    });
    const oversized = canvas({ ...image, width: 50000, height: 50000, replacementFit: "crop" });
    await expect(compileCanvas(prepareCanvas(oversized, path, [{ ...photo, image: png }]), host)).rejects.toThrow(
      /too large/,
    );
  });

  it("keeps a wired image's adjustments, effects and placement but leaves its original file out of the reads", async () => {
    const source = canvas({
      kind: "group",
      name: "Front",
      isolation: "pass-through",
      opacity: 1,
      adjustments: [{ filter: "invert", amount: 100 }],
      layers: [
        {
          ...image,
          adjustments: [
            { filter: "lut", lut: "unused.cube", hidden: true },
            { filter: "lut", lut: "looks/warm.cube" },
            { filter: "brightness-contrast", brightness: 120, contrast: 100 },
          ],
          shadow: { angle: 90, distance: 4, blur: 1, color: "#000000", opacity: 1 },
        },
        { ...image, id: "back", src: "back.png" },
      ],
    });
    const run = prepareCanvas(source, path, [{ ...photo, image: { mediaType: "image/png", data: "AP+A" } }]);
    const reads = canvasSources(run);
    expect(reads.images.map(({ layer }) => pictureSrc(layer))).toEqual(["back.png"]);
    expect(reads.luts.map(({ lut, drawn }) => [lut, drawn])).toEqual([
      ["unused.cube", false],
      ["looks/warm.cube", true],
    ]);
    const host = assets();
    const lut: Lut = { size: 2, table: new Float32Array(24), domainMin: [0, 0, 0], domainMax: [1, 1, 1] };
    host.lut.mockResolvedValue(lut);
    host.image.mockResolvedValue(undefined);
    const stack = await compileCanvas(run, host);
    expect(host.image).toHaveBeenCalledExactlyOnceWith(reads.images[0].layer);
    expect(host.lut).toHaveBeenCalledExactlyOnceWith("looks/warm.cube");
    expect(stack.layers).toMatchObject([
      {
        kind: "group",
        isolated: true,
        changes: [{ matrices: expect.any(Array) }],
        layers: [
          {
            picture: { mediaType: "image/png", data: new Uint8Array([0, 255, 128]) },
            x: 10,
            y: 20,
            rotation: 30,
            opacity: 0.8,
            width: undefined,
            height: undefined,
            changes: [{ lut }, { matrices: expect.any(Array) }],
            effects: { shadow: { x: 0, y: 4, blur: 1 } },
          },
        ],
      },
    ]);
    expect(canvasSources(prepareCanvas(source, path)).images.map(({ layer }) => pictureSrc(layer))).toEqual([
      "old.png",
      "back.png",
    ]);
  });

  it("takes a new picture and its own box for each wired 3D layer, leaving saved pictures alone", async () => {
    const title: CanvasLayer = {
      ...{ kind: "text", id: "title", name: "Title", opacity: 1, text: "Dawn", x: 10, y: 20, align: "left" },
      ...{ size: 48, lineHeight: 1.2, color: "#000000", rotation: 30, extrusion: EXTRUSION },
      ...{ weight: 700, thicken: 1.5 },
    };
    const photograph = { ...image, replacementFit: "fit" as const, extrusion: EXTRUSION };
    const source = canvas(title, photograph);
    const run = prepareCanvas(source, path);
    const reads = canvasSources(run);
    expect(reads.texts).toEqual([]);
    expect(reads.images.map(({ layer }) => pictureSrc(layer))).toEqual([EXTRUSION.snapshot, EXTRUSION.snapshot]);
    const host = assets();
    host.image.mockResolvedValue({ mediaType: "image/png", data: new Uint8Array() });
    const drawn = { width: 670, height: 280, frame: undefined, rotation: 30 };
    // Fit to 320 by 180, the photograph is 192 by 180 and starts 64 across.
    expect((await compileCanvas(run, host)).layers).toMatchObject([
      { picture: { mediaType: "image/png" }, x: -25, y: 0, ...drawn },
      { picture: { mediaType: "image/png" }, x: 39, y: 0, ...drawn },
    ]);
    expect(host.fonts).not.toHaveBeenCalled();
    const [words, picture] = [{ text: "Dusk" }, { image: { mediaType: "image/png", data: "AAAA" } }];
    const wired = prepareCanvas(source, path, [
      { id: "title", name: "Title", ...words },
      { ...photo, ...picture },
    ]);
    expect(canvasSources(wired).images).toEqual([]);
    expect(canvasSources(wired).texts).toEqual([{ layer: title, drawn: true }]);
    await expect(compileCanvas(wired, host)).rejects.toThrow(`This host can't draw "Title" in 3D`);
    const solid = vi.fn<NonNullable<CanvasAssets["solid"]>>(async (layer) => ({
      picture: { mediaType: "image/png" as const, data: Uint8Array.of(1) },
      box: { left: -2, top: -4, width: 94, height: 188 },
      native: layer.kind === "text" ? undefined : { width: 25, height: 50 },
    }));
    // The new image fits 90 by 180 and starts 115 across, before the offsets.
    expect((await compileCanvas(wired, { ...host, solid })).layers).toMatchObject([
      { x: 8, y: 16, width: 94, height: 188, rotation: 30, opacity: 1 },
      { x: 123, y: 16, width: 94, height: 188, rotation: 30, opacity: 0.8 },
    ]);
    expect(solid).toHaveBeenCalledWith(title, words);
    expect((await compileCanvas(wired, { ...host, solid: async () => null })).layers).toEqual([]);
    expect(canvasSources(run)).toEqual(reads);

    const flat = canvas(
      ...[title, photograph].map((layer) => ({ ...layer, extrusion: { ...EXTRUSION, hidden: true } }) as CanvasLayer),
    );
    const flatRun = prepareCanvas(flat, path, [{ id: "title", name: "Title", ...words }]);
    expect(canvasSources(flatRun).images.map(({ layer }) => pictureSrc(layer))).toEqual(["old.png"]);
    expect((await compileCanvas(flatRun, host)).layers).toMatchObject([
      { kind: "text", text: "Dusk", x: 10, y: 20, weight: 700, thicken: 1.5 },
      { x: 10, y: 20, frame: { fit: "fit" } },
    ]);
  });

  it("draws a shape's 3D picture without a second stroke, and its SVG when switched off", async () => {
    const stroke = { width: 3, color: "#ffaa55", position: "center" } as const;
    const blur = { radius: 1, edges: "soft" } as const;
    const line: CanvasLayer = {
      ...{ kind: "shape", shape: "line", id: "line", name: "Line", color: "#111111", opacity: 1 },
      ...{ x: 10, y: 25, width: 600, height: 1, thickness: 6, stroke, blur, extrusion: EXTRUSION },
    };
    const flat = { ...line, id: "copy", extrusion: { ...EXTRUSION, hidden: true } };
    const run = prepareCanvas(canvas(line, flat), path);
    expect(canvasSources(run).images).toEqual([{ layer: line, drawn: true }]);
    const host = assets();
    const picture = { mediaType: "image/png" as const, data: new Uint8Array() };
    host.image.mockResolvedValue(picture);
    const { layers } = await compileCanvas(run, host);
    expect(layers).toMatchObject([
      { picture, x: -25, y: 5, width: 670, height: 280 },
      { kind: "shape", shape: "line", x: 10, y: 25, thickness: 6, effects: { stroke, blur } },
    ]);
    expect(layers[0]).toHaveProperty("effects", { blur });
    expect(host.image).toHaveBeenCalledExactlyOnceWith(line);
  });

  it("lists hidden sources for versioning without asking a host for their bytes", async () => {
    const run = prepareCanvas(
      canvas({
        kind: "group",
        name: "Hidden",
        opacity: 1,
        isolation: "isolate",
        hidden: true,
        layers: [image, { name: "Look", opacity: 1, kind: "adjustment", filter: "lut", lut: "look.cube" }],
      }),
      path,
    );
    expect(canvasSources(run)).toMatchObject({ images: [{ drawn: false }], luts: [{ drawn: false }] });
    const host = assets();
    expect((await compileCanvas(run, host)).layers).toEqual([]);
    expect(host.image).not.toHaveBeenCalled();
    expect(host.lut).not.toHaveBeenCalled();
  });

  it("sizes wired and linked vectors from the same SVG root", async () => {
    const svg = '<svg viewBox="0 0 33 18"/>';
    const mediaType = "image/svg+xml";
    const host = assets();
    host.image.mockResolvedValue({ mediaType, data: new TextEncoder().encode(svg) });
    const source = canvas(image, { ...image, id: "logo", src: "logo.svg", width: undefined, height: undefined });
    const run = prepareCanvas(source, path, [{ ...photo, image: { mediaType, data: btoa(svg) } }]);
    const { layers } = await compileCanvas(run, host);
    expect(layers).toMatchObject([
      { width: 33, height: 18 },
      { width: 33, height: 18 },
    ]);
    expect(host.image).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized layers before requesting the full image", async () => {
    const host = assets();
    const size = { width: 20_000, height: 20_000 };
    const data = vi.fn<() => Promise<Uint8Array>>();
    host.image.mockResolvedValueOnce({ mediaType: "image/png", data });
    host.image.mockResolvedValueOnce({ mediaType: "image/svg+xml", size, data });
    for (const layer of [
      { ...image, ...size },
      { ...image, width: undefined, height: undefined },
    ]) {
      await expect(compileCanvas(prepareCanvas(canvas(layer), path), host)).rejects.toThrow(/too large/);
    }
    expect(data).not.toHaveBeenCalled();
  });

  it("asks for each shown mask, and draws one that isn't there without a picture", async () => {
    const mask = { src: "hide.png", x: 5, y: 6, width: 30, height: 20, softness: 9, opacity: 0.5 };
    const text = { kind: "text", text: "Hi", size: 20, lineHeight: 1, color: "#000000", align: "left" } as const;
    const off = { ...text, name: "Off", opacity: 1, x: 0, y: 0, mask: { ...mask, hidden: true } };
    const source = canvas({ ...image, mask }, off, {
      kind: "adjustment",
      name: "Invert",
      opacity: 1,
      filter: "invert",
      amount: 100,
      mask: { ...mask, src: "gone.png" },
    });
    const prepared = prepareCanvas(source, path);
    expect(canvasSources(prepared).masks.map(({ mask, drawn }) => [mask.src, drawn])).toEqual([
      ["hide.png", true],
      ["hide.png", false],
      ["gone.png", true],
    ]);
    const host = assets();
    host.image.mockResolvedValue({ mediaType: "image/png", data: new Uint8Array() });
    host.fonts.mockResolvedValue([]);
    const picture = { mediaType: "image/png" as const, data: new Uint8Array([7]) };
    host.mask.mockImplementation(async ({ src }) => (src === "hide.png" ? picture : undefined));
    const box = { x: 5, y: 6, width: 30, height: 20, blur: 4.5, opacity: 0.5 };
    const { layers } = await compileCanvas(prepared, host);
    expect(layers.map((layer) => layer.mask)).toEqual([{ ...box, picture }, undefined, box]);
  });

  it("refuses an ambiguous pin, the wrong kind or an invalid image before the host reads a file", () => {
    const png = { mediaType: "image/png", data: "AAAA" };
    expect(() => prepareCanvas(canvas(image, image), path, [{ ...photo, image: png }])).toThrow(/share the id/);
    expect(() => prepareCanvas(canvas(image), path, [{ ...photo, text: "" }])).toThrow(RefusedReplacement);
    expect(() => prepareCanvas(canvas(image), path, [{ ...photo, image: { ...png, data: "!" } }])).toThrow(
      RefusedReplacement,
    );
    expect(() => prepareCanvas(canvas(image), path, [{ ...photo, image: { ...png, mediaType: "text/html" } }])).toThrow(
      RefusedReplacement,
    );
  });

  it("keeps a host's asset refusal distinct from a failed renderer", async () => {
    const run = prepareCanvas(canvas(image), path);
    const host = assets();
    const denied = new Error("Image denied");
    host.image.mockRejectedValueOnce(denied);
    const renderer = { flatten: vi.fn().mockRejectedValue(new Error("Image broken")) };
    await expect(renderCanvas(run, host, renderer)).rejects.toBe(denied);
    expect(renderer.flatten).not.toHaveBeenCalled();
    host.image.mockResolvedValue({ mediaType: "image/png", data: new Uint8Array() });
    await expect(renderCanvas(run, host, renderer)).rejects.toThrow(UndrawableCanvas);
  });
});
