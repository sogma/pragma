import { availableParallelism } from "node:os";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Worker } from "node:worker_threads";
import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { BLEND_MODES, filterMatrix, hueSaturationMatrices } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import type { LayerGradient } from "../../src/protocol/canvasGradient.ts";
import { DEFAULT_GRADING } from "../../src/protocol/colorGrading.ts";
import { channelCurves, curveSamples, IDENTITY_CURVE } from "../../src/protocol/curves.ts";
import type { Effects, StackAdjustment } from "../../src/protocol/pictureStack.ts";
import {
  lookBox,
  type PixelAdjustment,
  type PixelGradient,
  type PixelGroup,
  type PixelLayer,
  type PixelNode,
  type TurnedLayer,
} from "../../src/server/compositing.ts";
import type { Pixels } from "../../src/server/pixels.ts";
import { layerTurn, sourceBounds, turnedBounds } from "../../src/server/rotateLayer.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { composite, drawingCost } from "../../src/server/stackDrawing.ts";

// The threads started, those that haven't exited, and the most there were at
// any one time. `stopNext` stops the next one that is given work.
const threads = vi.hoisted(() => ({ started: 0, running: new Set<Worker>(), most: 0, stopNext: false }));
vi.mock("node:worker_threads", async (load) => {
  const real = await load<typeof import("node:worker_threads")>();
  class WatchedWorker extends real.Worker {
    constructor(url: URL) {
      super(url);
      threads.started++;
      threads.running.add(this);
      threads.most = Math.max(threads.most, threads.running.size);
      this.once("exit", () => threads.running.delete(this));
    }
    postMessage(job: unknown) {
      super.postMessage(job);
      if (threads.stopNext) void this.terminate();
      threads.stopNext = false;
    }
  }
  return { ...real, Worker: WatchedWorker };
});
vi.mock("node:os", async (load) => {
  return { ...(await load<typeof import("node:os")>()), availableParallelism: vi.fn(() => 16) };
});

// Whether every value of the pictures this thread finished lay from 0 to 255,
// before it was rounded into bytes, which can't tell.
const finished = vi.hoisted(() => ({ pictures: 0, inRange: true }));
vi.mock("../../src/server/pixels.ts", async (load) => {
  const real = await load<typeof import("../../src/server/pixels.ts")>();
  return {
    ...real,
    roundPixels: (from: Float32Array, to: Uint8Array) => {
      finished.pictures++;
      finished.inRange &&= from.every((value) => value >= 0 && value <= 255);
      real.roundPixels(from, to);
    },
  };
});

// Each thread starts cold, so on a busy computer this takes a while.
vi.setConfig({ testTimeout: 30_000 });

const WIDTH = 80;
const HEIGHT = 400;
const CANVAS = { left: 0, top: 0, right: WIDTH, bottom: HEIGHT };
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

// One of each kind of layer, their sizes, places and order set by the seed. The
// images hold the same colors at 16 bits as in bytes.
function stackOf(seed: number, deep = false): PixelNode[] {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  const between = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const noise = (width: number, height: number): Pixels<Uint8Array | Uint16Array> => {
    const data = Uint8Array.from({ length: width * height * 4 }, () => between(0, 255));
    return { width, height, data: deep ? Uint16Array.from(data, (value) => value * 257) : data };
  };
  const mix = () => ({ opacity: between(4, 10) / 10, blend: BLEND_MODES[between(0, BLEND_MODES.length - 1)] });
  const image = (look: Partial<PixelLayer> = {}): PixelLayer => ({
    pixels: noise(between(40, 70), between(200, HEIGHT)),
    x: between(-20, 30),
    y: between(-60, 150),
    ...mix(),
    ...look,
  });
  const group = (layers: PixelNode[], look: Partial<PixelGroup> = {}): PixelGroup => ({
    kind: "group",
    isolated: true,
    ...mix(),
    layers,
    ...look,
  });
  const adjustment = (change: PixelAdjustment["change"], look: Partial<PixelAdjustment> = {}): PixelAdjustment => ({
    kind: "adjustment",
    change,
    ...mix(),
    ...look,
  });
  const mask = () => ({ picture: noise(70, 300), x: between(0, 20), y: between(0, 90), blur: 8, opacity: 0.9 });
  const film = () => ({ film: { ...DEFAULT_FILM, seed: between(1, 99) } });
  const grade = { grading: { ...DEFAULT_GRADING, detail: 70, temperature: -25 } };
  const vignette = { vignette: { color: "#000000", amount: 70, size: 40, softness: 60 } };
  const points = {
    rgb: [
      [0, 20],
      [90, 140],
      [255, 240],
    ],
    r: [
      [0, 0],
      [90, 120],
      [255, 255],
    ],
  } as const;
  const curves = { curves: channelCurves(points, IDENTITY_CURVE, curveSamples) };
  const toned = { matrices: hueSaturationMatrices({ hue: 40, saturation: 20, lightness: -10 }) };
  const color = "#336699";
  const glow = { size: 5, spread: 30, color, opacity: 0.8 };
  const near = (): Effects => ({
    blur: { radius: between(1, 3), edges: "soft", opacity: 0.7, blend: "screen" },
    innerGlow: glow,
    stroke: { width: 3, color, position: "center" },
    outerGlow: glow,
    shadow: { x: 6, y: between(-30, 30), blur: 3, color, opacity: 0.6 },
  });
  // Its shadow reads further past a band than a band is high.
  const far: Effects = { shadow: { x: 4, y: 90, blur: 170, color, opacity: 0.8 } };
  const turnedLook = (): TurnedLayer => {
    const { opacity, blend, ...own } = image({ changes: [toned, grade, film()], mask: mask(), effects: near() });
    const layer = { ...own, opacity: 1 };
    const turn = layerTurn(layer, layer.pixels.width, layer.pixels.height, between(10, 80), false);
    const box = lookBox(layer, sourceBounds(CANVAS, turn)) ?? CANVAS;
    return {
      kind: "turned",
      layer,
      box,
      turned: { turn, scaleX: 1, scaleY: 1, area: turnedBounds(box, turn) },
      opacity,
      blend,
    };
  };
  const turned = (): PixelLayer => {
    const layer = image({ effects: { shadow: { x: 9, y: 4, blur: 3, color, opacity: 1 } } });
    const { width, height } = layer.pixels;
    const turn = layerTurn(layer, width, height, between(10, 80), false);
    const box = { left: layer.x, top: layer.y, right: layer.x + width, bottom: layer.y + height };
    return { ...layer, turned: { turn, scaleX: 1, scaleY: 1, area: turnedBounds(box, turn) } };
  };
  const gradient = (): PixelGradient => {
    const place = () => ({ x: between(-20, 120), y: between(-20, 120) });
    const stops = [0, 40, 40, 100].map((at, i) => ({
      color: i % 2 ? color : "#ffcc00",
      opacity: 1 - i / 5,
      place: at,
    }));
    const type = between(0, 1) ? "radial" : "linear";
    return {
      kind: "gradient",
      gradient: { type, from: place(), to: place(), stops },
      box: CANVAS,
      ...mix(),
      mask: mask(),
    };
  };
  const layers = [
    image(),
    gradient(),
    image({ changes: [film(), curves] }),
    image({ changes: [curves, film(), toned, grade, film()], mask: mask() }),
    image({ changes: [vignette], mask: mask(), effects: near() }),
    image({ changes: [film()], effects: far }),
    turned(),
    turnedLook(),
    group([adjustment(toned), gradient(), image()], { changes: [curves], mask: mask(), effects: near() }),
    group([group([adjustment(film()), image()], { isolated: false, opacity: 1, blend: undefined }), image()]),
    group([image({ effects: near() })], { changes: [film(), grade, vignette], effects: far }),
    group([adjustment(film()), image()], { isolated: false, opacity: 0.7, blend: undefined }),
    adjustment(curves, { mask: mask() }),
    adjustment(film(), { mask: mask() }),
    adjustment(grade, { mask: mask() }),
    adjustment(vignette),
  ];
  for (let i = layers.length - 1; i > 0; i--) {
    const j = between(0, i);
    [layers[i], layers[j]] = [layers[j], layers[i]];
  }
  return [...layers, image()];
}

beforeEach(() => {
  Object.assign(threads, { started: 0, running: new Set(), most: 0, stopNext: false });
  Object.assign(finished, { pictures: 0, inRange: true });
});

describe("a canvas drawn in bands", () => {
  it("grades local midtone detail across one-row bands on a layer, over it and in an isolated group", async () => {
    const data = Uint8Array.from([64, 64, 128, 64, 64].flatMap((v) => [v, v, v, 255]));
    const image = { pixels: { width: 1, height: 5, data }, x: 0, y: 0, opacity: 1 };
    const change = { grading: { ...DEFAULT_GRADING, detail: 100 } };
    const over: PixelAdjustment = { kind: "adjustment", change, opacity: 1 };
    const draw = (...layers: PixelNode[]) => composite(1, 5, layers, { threads: 0, rows: 1 });
    const own = await draw({ ...image, changes: [change] });
    // The center's neighbors bring its blurred luma to 88.
    expect([...own.subarray(8, 12)]).toEqual([153, 153, 153, 255]);
    expect(await draw(over, image)).toEqual(own);
    const group: PixelGroup = { kind: "group", opacity: 1, isolated: true, layers: [over, image] };
    expect(await draw(group)).toEqual(own);
    const twice = await draw({ ...group, changes: [change] });
    expect(twice).toEqual(await draw(over, over, image));
    expect(twice[8]).toBeGreaterThan(own[8]);
  });

  // What a model was paid to make is found by the bytes it was sent, so no
  // computer may draw a canvas another way.
  it.each([1, 2, 3])("has the same bytes in any bands and on any number of threads, stack %i", async (seed) => {
    const layers = stackOf(seed);
    const whole = await composite(WIDTH, HEIGHT, layers, { threads: 0, rows: HEIGHT });
    const alike = async (rows: number, count: number) =>
      same(await composite(WIDTH, HEIGHT, layers, { threads: count, rows }), whole);
    expect(threads.started).toBe(0);
    expect(finished).toEqual({ pictures: 1, inRange: true });
    // Each drawing starts its own workers. Overlapping comparisons can
    // starve tests in other files on a small runner.
    expect(await alike(37, 3)).toBe(true);
    expect(await alike(384, 4)).toBe(true);
    expect([threads.started, threads.most]).toEqual([7, 4]);
    expect(same(await composite(WIDTH, HEIGHT, stackOf(seed, true), { threads: 2 }), whole)).toBe(true);
  });

  it("keeps fractional channels across bands in deep exports, including in worker threads", async () => {
    const layers = stackOf(1, true);
    for (const format of [
      { type: "png", opaque: false },
      { type: "exr", depth: 32, opaque: false },
    ] as const) {
      const whole = await composite(WIDTH, HEIGHT, layers, { threads: 0, rows: HEIGHT }, format);
      const bands = await composite(WIDTH, HEIGHT, layers, { threads: 2, rows: 37 }, format);
      expect(bands).toBeInstanceOf(format.type === "png" ? Uint16Array : Float32Array);
      expect(bands.some((value) => (format.type === "png" ? value % 257 !== 0 : !Number.isInteger(value)))).toBe(true);
      expect(Buffer.compare(Buffer.from(bands.buffer), Buffer.from(whole.buffer))).toBe(0);
    }
  });

  // Each Film draws over the picture it reads. In a layer 16,384 pixels wide,
  // whose shown part this is, softness reads 47 rows past a pixel: past three
  // bands of 16.
  it.each([2, 5])("draws %i Films in a row the same in any bands and on any number of threads", async (count) => {
    const width = 40;
    const data = Uint8Array.from({ length: width * HEIGHT * 4 }, (_, i) => (i * 7919) >> 5);
    const film = (seed: number) => ({ film: { ...DEFAULT_FILM, seed, softness: 100 } });
    const films = Array.from({ length: count }, (_, i) => film(i));
    const frame = { left: 0, top: 0, right: 16384, bottom: HEIGHT };
    const image = { pixels: { width, height: HEIGHT, data }, x: 0, y: 0, opacity: 1, frame, changes: films };
    const over = films.map(
      (change): PixelAdjustment => ({ kind: "adjustment", change, opacity: 0.8, blend: "screen" }),
    );
    const drawn = (rows: number, threads: number) => composite(width, HEIGHT, [...over, image], { threads, rows });
    const whole = await drawn(HEIGHT, 0);
    for (const [rows, workers] of [
      [16, 4],
      [16, 0],
      [37, 3],
      [100, 1],
      [384, 2],
    ]) {
      expect(same(await drawn(rows, workers), whole), `${rows} rows, ${workers} workers`).toBe(true);
    }
    expect(threads.most).toBe(4);
  });

  const matrices = [filterMatrix("invert", 100)];
  const invert: PixelAdjustment = { kind: "adjustment", change: { matrices }, opacity: 1 };
  const blank = (width: number, height: number): PixelLayer => ({
    pixels: { width, height, data: new Uint8Array() },
    x: 0,
    y: 0,
    opacity: 1,
  });

  it("is worth a thread for every few steps over its pixels, none for one and four at most", () => {
    const film: PixelAdjustment = { kind: "adjustment", change: { film: DEFAULT_FILM }, opacity: 1 };
    const worth = (width: number, height: number, ...over: PixelNode[]) =>
      drawingCost(width, height, [...over, blank(width, height)]).threads;
    expect([worth(2000, 2000), worth(2500, 2500)]).toEqual([0, 2]);
    expect(worth(2000, 2000, invert)).toBe(2);
    expect(worth(8000, 6000)).toBe(4);
    // What the check of the npm package draws (scripts/smoke-npm.mjs). Drawn
    // without threads, it would no longer notice that their file is missing.
    expect(worth(1600, 1000, film)).toBe(2);
  });

  it("starts each picture and each Film's light clear, though their memory held another's", async () => {
    const film = { film: { ...DEFAULT_FILM, radius: 10, bloomRadius: 10, bloomThreshold: 20 } };
    // White beside black, which shows any light that reaches it.
    const data = Uint8Array.from({ length: 20 * 20 * 4 }, (_, i) => (i % 80 < 40 || i % 4 === 3 ? 255 : 0));
    const drawnWhole = (x: number, y: number): PixelGroup => {
      const image = { pixels: { width: 20, height: 20, data }, x, y, opacity: 1 };
      const layers: PixelNode[] = [{ kind: "adjustment", change: film, opacity: 1 }, image, { ...image, y: 400 - y }];
      return { kind: "group", isolated: true, opacity: 1, layers };
    };
    // Both take the same memory, and neither may show in the other.
    const [left, right] = [drawnWhole(100, 0), drawnWhole(350, 20)];
    const drawn = (layers: PixelNode[]) => composite(500, 420, layers, { threads: 0 });
    const [both, alone] = [await drawn([right, left]), await drawn([right])];
    const half = (picture: Uint8Array, row: number) => picture.subarray((row * 500 + 250) * 4, (row + 1) * 500 * 4);
    for (let row = 0; row < 420; row++) expect(same(half(both, row), half(alone, row))).toBe(true);
  });

  it("takes memory for every image, for what is drawn whole and for each thread", () => {
    const takes = (...layers: PixelNode[]) => {
      const { threads, bytes, threadBytes } = drawingCost(4000, 3000, layers);
      return bytes + threads * threadBytes;
    };
    const picture = 4000 * 3000 * 4;
    const image = blank(4000, 3000);
    const png = drawingCost(4000, 3000, [image], { type: "png", opaque: false });
    const exr = drawingCost(4000, 3000, [image], { type: "exr", depth: 32, opaque: false });
    expect(png.bytes).toBeGreaterThan(drawingCost(4000, 3000, [image]).bytes);
    expect(exr.bytes).toBeGreaterThan(png.bytes + 4 * picture);
    const film: PixelAdjustment = { kind: "adjustment", change: { film: DEFAULT_FILM }, opacity: 1 };
    const far = { ...image, effects: { shadow: { x: 0, y: 0, blur: 200, color: "#000000", opacity: 1 } } };
    // The finished picture, the image, and its copy for the threads.
    expect(takes(image)).toBeGreaterThan(3 * picture);
    expect(takes(image, image) - takes(image)).toBeGreaterThanOrEqual(picture);
    const deep = { ...image, pixels: { ...image.pixels, data: new Uint16Array() } };
    expect(takes(deep) - takes(image)).toBe(2 * picture);
    // A gradient has no pixels of its own, but its mask does.
    const box = { left: 0, top: 0, right: 4000, bottom: 3000 };
    const place = { x: 0, y: 0 };
    const gradient: LayerGradient = { type: "linear", from: place, to: { x: 100, y: 0 }, stops: [] };
    const fade: PixelGradient = { kind: "gradient", gradient, box, opacity: 1 };
    const mask = { picture: image.pixels, ...place, blur: 0, opacity: 1 };
    expect(takes(fade)).toBeLessThan(takes(image));
    expect(takes({ ...fade, mask }) - takes(fade)).toBeGreaterThan(picture);
    // Floats take four times as much as bytes.
    expect(takes(film, image) - takes(image)).toBeGreaterThan(4 * picture);
    expect(takes(far) - takes(image)).toBeGreaterThan(3 * 4 * picture);
    const small = drawingCost(100, 100, [blank(100, 100)]);
    expect(small).toMatchObject({ threads: 0, threadBytes: 0 });
    expect(small.bytes).toBeLessThan(300_000);
  });

  const white = new Uint8Array(WIDTH * HEIGHT * 4).fill(255);
  const inverted = [invert, { ...blank(WIDTH, HEIGHT), pixels: { width: WIDTH, height: HEIGHT, data: white } }];

  it("fails when a thread stops, stops the others, and draws the next canvas", async () => {
    threads.stopNext = true;
    await expect(composite(WIDTH, HEIGHT, inverted, { threads: 3 })).rejects.toThrow("The canvas thread stopped");
    expect([threads.started, threads.running.size]).toEqual([3, 0]);
    const next = await composite(WIDTH, HEIGHT, inverted, { threads: 3 });
    expect(
      same(
        next,
        white.map((value, i) => (i % 4 === 3 ? value : 0)),
      ),
    ).toBe(true);
  });

  it("fails with what went wrong in a thread", async () => {
    const broken = { ...blank(WIDTH, HEIGHT), mask: { picture: {} as Pixels, x: 0, y: 0, blur: 0, opacity: 1 } };
    await expect(composite(WIDTH, HEIGHT, [broken], { threads: 2 })).rejects.toThrow(TypeError);
    expect(threads.running.size).toBe(0);
  });

  // Enough steps for two threads.
  const asked = async (deep = false) => {
    const size = { width: 600, height: 600 };
    const bytes = Uint8Array.from({ length: 600 * 600 * 4 }, (_, i) => (i * 7919) >> 5);
    const image = sharp(deep ? Uint16Array.from(bytes, (value) => value * 257) : bytes, {
      raw: { ...size, channels: 4 },
    }).toColourspace(deep ? "rgb16" : "srgb");
    const picture = { mediaType: "image/png" as const, data: await image.png().toBuffer() };
    const change = { matrices };
    const over = Array.from({ length: 14 }, (): StackAdjustment => ({ kind: "adjustment", change, opacity: 0.9 }));
    const layers = [...over, { picture, x: 0, y: 0, opacity: 1 }];
    const { flatten } = createSharpImageProcessor();
    return async () => (await flatten({ ...size, layers })).data;
  };

  it("draws a file of 16 bits a channel on its threads as it does the same colors in bytes", async () => {
    const [bytes, deep] = [await (await asked())(), await (await asked(true))()];
    expect(threads.started).toBe(4);
    expect(same(deep, bytes)).toBe(true);
  });

  it("has the threads to itself however many are asked for at once, one on a computer with one", async () => {
    const drawn = await asked();
    vi.mocked(availableParallelism).mockReturnValueOnce(1);
    const alone = await drawn();
    expect(threads.started).toBe(1);
    for (const each of await Promise.all([drawn(), drawn(), drawn()])) expect(same(each, alone)).toBe(true);
    expect([threads.started, threads.most]).toEqual([7, 2]);
  });

  it("starts fewer threads where there is less memory, for the same bytes, and none where it is refused", async () => {
    const drawn = await asked();
    const all = await drawn();
    expect(threads.started).toBe(2);
    const memory = vi.spyOn(process, "constrainedMemory");
    onTestFinished(() => memory.mockRestore());
    // Canvases may use half of a computer this small.
    memory.mockReturnValue(200 * 1024 ** 2);
    expect(same(await drawn(), all)).toBe(true);
    expect(threads.started).toBe(3);
    memory.mockReturnValue(100 * 1024 ** 2);
    await expect(drawn()).rejects.toThrow("only 50 MB can be used");
    expect(threads.started).toBe(3);
  });

  it("keeps no picture once it is handed over", async () => {
    setFlagsFromString("--expose-gc");
    const collect: () => void = runInNewContext("gc");
    const drawn = new WeakRef(await composite(WIDTH, HEIGHT, inverted, { threads: 2 }));
    // Asked as a yes or no: a failed check would hold on to the picture.
    await vi.waitFor(() => {
      collect();
      expect(drawn.deref() === undefined).toBe(true);
    });
  });
});
