// @vitest-environment jsdom
// What texts and images are made solid from, and when another size of one needs
// its solid made anew.
import { describe, expect, it, vi } from "vitest";
import type { CanvasTextOutlinesResponse } from "../../../src/protocol/api.ts";
import type { CanvasTextLayer } from "../../../src/protocol/canvasFile.ts";
import type { ImageCut } from "../../../web/lib/imageCut.ts";
import { createLayerSolids } from "../../../web/services/layerSolids.ts";

const TITLE: CanvasTextLayer = {
  ...{ kind: "text", name: "Title", text: "I", x: 0, y: 0, opacity: 1, size: 190, lineHeight: 1.2 },
  ...{ color: "#f6e3c2", align: "left", stroke: { width: 4, color: "#000000", position: "outside" } },
};
const FONT = { path: "fonts/Anton.ttf", version: "1" };
// One square letter, 40 a side, 10 in from the box's left and top.
const OUTLINES: NonNullable<CanvasTextOutlinesResponse> = {
  ...{ boxWidth: 100, boxHeight: 60, frame: { x: 0, y: 0, width: 100, height: 60 } },
  ...{ left: 0, top: 0, width: 100, height: 60 },
  svg: '<svg><path transform="matrix(1 0 0 1 10 10)" d="M0 0L0 40L40 40L40 0Z"/></svg>',
};

function setup() {
  const fetchOutlines = vi.fn(async (): Promise<CanvasTextOutlinesResponse> => OUTLINES);
  const loadImage = vi.fn(async () => ({ naturalWidth: 1200, naturalHeight: 800 }) as HTMLImageElement);
  const cut = vi.fn(
    (_source: unknown, width: number, height: number): ImageCut => ({
      loops: [[-1, -1, 1, 1].map((sign, i) => ({ x: (sign * width) / 2, y: ((i % 3 ? 1 : -1) * height) / 2 }))],
      cover: { width, height } as HTMLCanvasElement,
    }),
  );
  return { solids: createLayerSolids({ fetchOutlines, loadImage, cut }), fetchOutlines, loadImage, cut };
}

describe("a text", () => {
  it("is made of the outlines its flat layer is drawn with, its stroke left out", async () => {
    const { solids, fetchOutlines } = setup();
    const heavy = { ...TITLE, font: "Anton.ttf", weight: 700, thicken: 1.5 };
    const { shape, flat } = await solids.text("a.canvas.html", heavy, FONT).read();
    expect(fetchOutlines).toHaveBeenCalledWith(
      {
        path: "a.canvas.html",
        layer: {
          ...{ text: "I", font: "Anton.ttf", size: 190, lineHeight: 1.2, align: "left", color: "#000000" },
          ...{ fontFamily: undefined, weight: 700, thicken: 1.5, tracking: undefined, width: undefined },
        },
      },
      expect.any(AbortSignal),
    );
    expect(flat).toEqual({ width: 100, height: 60 });
    // Small letters are meshed twice as large as they are here.
    expect(shape).toMatchObject({ width: 200, height: 120 });
    expect(shape.cover).toBeUndefined();
    expect(shape.loops[0].map(({ x, y }) => [x, y])).toEqual(
      expect.arrayContaining([
        [-80, 40],
        [0, -40],
      ]),
    );
  });

  it("needs new letters for new words or another font, not for a new color", () => {
    const { solids } = setup();
    const source = (over: Partial<CanvasTextLayer> = {}, version = "1") =>
      solids.text("a.canvas.html", { ...TITLE, ...over }, { ...FONT, version });
    const { key, like } = source();
    expect(source({ color: "#ff0000", x: 40, opacity: 0.5 })).toMatchObject({ key, like });
    const set = [{ text: "J" }, { weight: 700 }, { thicken: 1 }, { tracking: 20 }, { align: "right" as const }];
    for (const other of [source({}, "2"), ...set.map((each) => source(each))])
      expect([other.key === key, other.like === like]).toEqual([false, false]);
    // Another size is drawn from this one meanwhile.
    expect(source({ size: 95 })).toMatchObject({ like, flat: { letters: 95 } });
    expect(source({ size: 95 }).key).not.toBe(key);
  });

  it("has nothing to draw when it says nothing, and keeps its line's height", async () => {
    const { solids, fetchOutlines } = setup();
    fetchOutlines.mockResolvedValue(null);
    const { shape, flat } = await solids.text("a.canvas.html", { ...TITLE, text: " " }, undefined).read();
    expect(shape.loops).toEqual([]);
    expect(flat).toEqual({ width: 1, height: 228 });
  });
});

describe("an image", () => {
  const PHOTO = { version: "photo-1", from: "/photo" };

  it("is cut out once for every size it is drawn at, and stretched to each", async () => {
    const { solids, cut } = setup();
    const { shape, flat } = await solids.image("Photo", PHOTO, { width: 600, height: 400 }, 8).read();
    expect(flat).toEqual({ width: 600, height: 400 });
    expect([shape.width, Math.round(shape.height)]).toEqual([1000, 667]);
    expect(shape.loops[0][0]).toMatchObject({ x: -500 });
    const wide = await solids.image("Photo", PHOTO, { width: 600, height: 200 }, 8).read();
    expect(Math.round(wide.shape.height)).toBe(333);
    expect(cut).toHaveBeenCalledExactlyOnceWith(expect.anything(), 1200, 800);
  });

  it("is meshed anew only past a step of size, or for a bevel too wide for its mesh", () => {
    const { solids } = setup();
    const source = (width: number, bevel = 8) => solids.image("Photo", PHOTO, { width, height: width / 2 }, bevel);
    const { key, like } = source(600);
    expect(source(300).key).toBe(key);
    expect(source(990).key).toBe(key);
    expect(source(1200).key).not.toBe(key);
    expect(source(600, 40).key).not.toBe(key);
    for (const other of [source(1200), source(600, 40), source(8000)]) expect(other.like).toBe(like);
    expect(solids.image("Photo", { ...PHOTO, version: "photo-2" }, { width: 600, height: 300 }, 8).like).not.toBe(like);
  });

  it("never asks for a bevel wider than its mesh takes", async () => {
    const { solids } = setup();
    for (const width of [10, 60, 150, 700, 2600]) {
      const { shape } = await solids.image("Photo", PHOTO, { width, height: width }, Math.min(40, width / 4)).read();
      expect((Math.min(40, width / 4) * shape.width) / width).toBeLessThanOrEqual(64);
    }
  });

  it("draws a vector image as large as its solid needs, whatever its own size is", async () => {
    const { solids, cut } = setup();
    const logo = { version: "logo", from: "/logo.svg", vector: { width: 24, height: 12 } };
    await solids.image("Logo", logo, { width: 300, height: 150 }, 4).read();
    await solids.image("Logo", logo, { width: 3000, height: 1500 }, 4).read();
    expect(cut.mock.calls.map(([, width, height]) => [width, height])).toEqual([
      [2048, 1024],
      [4096, 2048],
    ]);
  });

  it("is asked for again after it failed to load", async () => {
    const { solids, loadImage } = setup();
    loadImage.mockRejectedValueOnce(new Error("offline"));
    const source = solids.image("Photo", PHOTO, { width: 600, height: 400 }, 8);
    await expect(source.read()).rejects.toThrow("offline");
    expect((await source.read()).shape.width).toBe(1000);
  });
});
