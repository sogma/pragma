import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import type { Worker, WorkerOptions } from "node:worker_threads";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_FILM, type LayerFilm } from "../../src/protocol/canvasFilm.ts";
import { applyFilm, type FilmFrame } from "../../src/protocol/filmPixels.ts";
import { drawFilm, type FilmShare } from "../../src/server/filmThreads.ts";

// The threads started, those that haven't exited, and the most that had no
// answer yet at any one time. `losePiece` takes a piece that nobody finishes.
const threads = vi.hoisted(() => ({
  started: [] as Worker[],
  running: new Set<Worker>(),
  busy: 0,
  most: 0,
  losePiece: false,
}));
vi.mock("node:worker_threads", async (load) => {
  const real = await load<typeof import("node:worker_threads")>();
  class WatchedWorker extends real.Worker {
    constructor(url: URL, options: WorkerOptions) {
      super(url, options);
      if (threads.losePiece) Atomics.add((options.workerData as FilmShare).turns, 0, 1);
      threads.losePiece = false;
      threads.started.push(this);
      threads.running.add(this);
      threads.most = Math.max(threads.most, ++threads.busy);
      this.once("message", () => threads.busy--);
      this.once("exit", () => threads.running.delete(this));
    }
  }
  return { ...real, Worker: WatchedWorker };
});
vi.mock("node:os", async (load) => ({ ...(await load<typeof import("node:os")>()), availableParallelism: () => 16 }));

const off = { grainOff: true, softnessOff: true, halationOff: true, bloomOff: true };
const handBack = async () => {};

function picture(width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i++) pixels[i] = i % 4 === 3 && i % 28 !== 3 ? 255 : (i * 7919) >> 5;
  return pixels;
}

const alone = (film: LayerFilm, width: number, height: number, frame?: FilmFrame) => {
  const data = picture(width, height);
  applyFilm(data, width, height, film, frame);
  return data;
};
const together = (film: LayerFilm, width: number, height: number, count?: number, frame?: FilmFrame) =>
  drawFilm(picture(width, height), width, height, film, frame, handBack, count);
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0;

beforeEach(() => {
  Object.assign(threads, { started: [], busy: 0, most: 0 });
});

describe("Film drawn on threads", () => {
  it.each<[string, Partial<LayerFilm>, number, FilmFrame?]>([
    ["every part, on two", {}, 2],
    ["every part, on more threads than the light has pieces", {}, 6],
    ["halation alone", { ...off, halationOff: false }, 3],
    ["bloom alone", { ...off, bloomOff: false }, 3],
    ["grain alone", { ...off, grainOff: false }, 3],
    ["softness alone", { ...off, softnessOff: false }, 3],
    ["a crop of a large layer", { format: 8 }, 3, { x: 907, y: 611, width: 6000, height: 4000 }],
  ])("has the bytes one thread draws: %s", async (_, change, count, frame) => {
    const film = { ...DEFAULT_FILM, ...change };
    expect(same(await together(film, 500, 420, count, frame), alone(film, 500, 420, frame))).toBe(true);
    expect(threads.started).toHaveLength(count);
  });

  it("starts as many threads as the picture is worth, and none for a small one", async () => {
    await together(DEFAULT_FILM, 640, 480);
    expect(threads.started).toHaveLength(0);
    // 1.3 million pixels and four parts: a little over one thread's worth.
    await together(DEFAULT_FILM, 1300, 1000);
    expect(threads.started).toHaveLength(2);
    // The same picture with grain alone isn't.
    await together({ ...DEFAULT_FILM, ...off, grainOff: false }, 1300, 1000);
    expect(threads.started).toHaveLength(2);
  });

  it("fails when a thread dies on a piece, stops the ones waiting for it, and draws the next picture", async () => {
    threads.losePiece = true;
    const drawing = together(DEFAULT_FILM, 500, 420, 3);
    await vi.waitFor(() => expect(threads.started).toHaveLength(3));
    void threads.started[1].terminate();
    await expect(drawing).rejects.toThrow("The Film thread stopped");
    await vi.waitFor(() => expect(threads.running.size).toBe(0));
    expect(same(await together(DEFAULT_FILM, 500, 420, 3), alone(DEFAULT_FILM, 500, 420))).toBe(true);
  });

  it("draws one picture at a time however many are asked for at once", async () => {
    const films = [1, 2, 3].map((seed) => ({ ...DEFAULT_FILM, seed }));
    const drawn = await Promise.all(films.map((film) => together(film, 500, 420, 2)));
    expect(drawn.every((data, i) => same(data, alone(films[i], 500, 420)))).toBe(true);
    expect(threads.started).toHaveLength(6);
    expect(threads.most).toBe(2);
  });

  it("keeps no picture once it is handed over", async () => {
    setFlagsFromString("--expose-gc");
    const collect: () => void = runInNewContext("gc");
    const drawn = new WeakRef(await together(DEFAULT_FILM, 500, 420, 2));
    // Asked as a yes or no: a failed check would hold on to the picture.
    await vi.waitFor(() => {
      collect();
      expect(drawn.deref() === undefined).toBe(true);
    });
  });
});
