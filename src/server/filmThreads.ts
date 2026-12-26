// Film shared out over threads, which draw into the same memory. Each piece
// is protocol/filmPixels.ts's own work on one part of the picture, so the
// bytes are the same however many threads there are.
import { availableParallelism } from "node:os";
import type { LayerFilm } from "../protocol/canvasFilm.ts";
import {
  applyFilmTiles,
  complete,
  drawTile,
  FILM_TILE,
  type FilmFrame,
  filmNoise,
  filmParameters,
  gatherLight,
  joinLight,
  LIGHT_SPREADS,
  spreadLight,
} from "../protocol/filmPixels.ts";
import { runWorkerJob } from "./workerJob.ts";

const MOST_THREADS = 8;
// The pixels, counted once for each part of the look, that are worth a
// thread. Starting one takes longer than drawing a small picture.
const WORTH = 5_000_000;
// Rows of the light grid in one piece.
const BAND = 64;

// Run from source, this module and the worker are .ts files side by side; in
// the npm bundle the worker is its own entry point, built beside this code as
// .mjs (scripts/pack-npm.mjs).
const WORKER_URL = new URL(import.meta.url.endsWith(".ts") ? "./filmWorker.ts" : "./filmWorker.mjs", import.meta.url);

interface Spread {
  narrow: Float32Array;
  broad: Float32Array;
}

/** What the threads that draw one Film share. */
export interface FilmShare {
  data: Uint8Array;
  output: Uint8Array;
  width: number;
  height: number;
  film: LayerFilm;
  frame: FilmFrame | undefined;
  light: Float32Array;
  halo: Spread | undefined;
  glow: Spread | undefined;
  /** For each stage, the pieces taken and the pieces finished. */
  turns: Int32Array;
}

/** One thread's part: at each stage it takes pieces until none is left, then
 * waits for those the others took. */
export function drawShare({ data, output, width, height, film, frame, light, halo, glow, turns }: FilmShare): void {
  let next = 0;
  function stage(count: number, draw: (piece: number) => void): void {
    const taken = next++,
      finished = next++;
    for (let piece = Atomics.add(turns, taken, 1); piece < count; piece = Atomics.add(turns, taken, 1)) {
      draw(piece);
      if (Atomics.add(turns, finished, 1) === count - 1) Atomics.notify(turns, finished);
    }
    for (let done = Atomics.load(turns, finished); done < count; done = Atomics.load(turns, finished)) {
      Atomics.wait(turns, finished, done);
    }
  }

  const pass = filmParameters(film, width, height, frame);
  const { grid } = pass;
  const spreads = [
    { maps: halo, radius: pass.radius, threshold: film.threshold },
    { maps: glow, radius: pass.bloomRadius, threshold: film.bloomThreshold },
  ].flatMap(({ maps, radius, threshold }) => (maps ? [{ ...maps, radius, threshold }] : []));
  stage(spreads.length ? Math.ceil(grid.height / BAND) : 0, (piece) => {
    gatherLight(data, width, height, grid, light, piece * BAND, Math.min(grid.height, (piece + 1) * BAND));
  });
  stage(spreads.length * 2, (piece) => {
    const { radius, threshold, ...maps } = spreads[piece >> 1];
    const part = piece % 2 ? "narrow" : "broad";
    complete(spreadLight(light, maps[part], grid, radius * LIGHT_SPREADS[part], threshold));
  });
  stage(spreads.length, (piece) => {
    const { narrow, broad, threshold } = spreads[piece];
    joinLight(light, narrow, broad, threshold);
  });
  const work = {
    ...pass,
    pixels: data,
    noise: pass.amp ? filmNoise(film.seed) : undefined,
    halo: halo?.narrow,
    glow: glow?.narrow,
  };
  const target = new Uint8ClampedArray(output.buffer, output.byteOffset, output.length);
  const across = Math.ceil(width / FILM_TILE);
  stage(across * Math.ceil(height / FILM_TILE), (piece) => {
    const x = (piece % across) * FILM_TILE,
      y = Math.floor(piece / across) * FILM_TILE;
    drawTile(work, target, x, y, Math.min(FILM_TILE, width - x), Math.min(FILM_TILE, height - y));
  });
}

// One Film has the threads and the memory they share at a time, however many
// pictures are asked for at once.
let last: Promise<unknown> = Promise.resolve();
function inTurn<T>(job: () => Promise<T>): Promise<T> {
  const mine = last.then(job);
  // Without its result, or the last picture stays in memory until the next.
  last = mine.then(
    () => {},
    () => {},
  );
  return mine;
}

// A thread that fails never finishes its piece, and the others would wait for
// it for good: the first to end stops them all.
async function drawTogether(share: FilmShare, threads: number): Promise<void> {
  const stop = new AbortController();
  const thread = async () => runWorkerJob(WORKER_URL, share, { signal: stop.signal, name: "Film thread" });
  try {
    await Promise.all(Array.from({ length: threads }, thread));
  } finally {
    stop.abort();
  }
}

/** The picture with Film over it, as a new one. With fewer than two `threads`
 * it is drawn on this one, pausing at `handBack`. */
export async function drawFilm(
  data: Uint8Array,
  width: number,
  height: number,
  film: LayerFilm,
  frame: FilmFrame | undefined,
  handBack: () => Promise<void>,
  threads?: number,
): Promise<Uint8Array> {
  const { grid, softness, amp, red, strength } = filmParameters(film, width, height, frame);
  const parts = [softness, amp, red, strength].filter(Boolean).length;
  const count = threads ?? Math.min(MOST_THREADS, availableParallelism(), Math.ceil((width * height * parts) / WORTH));
  if (count < 2) {
    const output = new Uint8Array(data.length);
    await applyFilmTiles(data, width, height, film, frame, handBack, output);
    return output;
  }
  return inTurn(async () => {
    const picture = () => {
      const copy = new Uint8Array(new SharedArrayBuffer(data.length));
      copy.set(data);
      return copy;
    };
    const map = () => new Float32Array(new SharedArrayBuffer(grid.width * grid.height * 4));
    const spread = () => ({ narrow: map(), broad: map() });
    const share: FilmShare = {
      data: picture(),
      output: picture(),
      width,
      height,
      film,
      frame,
      light: red || strength ? map() : new Float32Array(),
      halo: red ? spread() : undefined,
      glow: strength ? spread() : undefined,
      turns: new Int32Array(new SharedArrayBuffer(8 * 4)),
    };
    await drawTogether(share, count);
    return share.output;
  });
}
