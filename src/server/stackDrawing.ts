// Draws a canvas's layers in bands of rows, which threads share out. A band
// takes what it needs of each layer and is finished by itself, so the bytes
// are the same however many threads there are.
//
// What a band can't draw by itself is drawn whole first: all that lies beneath
// a Film, whose light comes from everywhere in it, a turned layer's own look,
// and effects that read further past a band than it is high.
import { availableParallelism } from "node:os";
import type { LayerFilm } from "../protocol/canvasFilm.ts";
import {
  drawTile,
  FILM_TILE,
  type FilmPass,
  filmNoise,
  filmParameters,
  filmReach,
  gatherLight,
  joinLight,
  LIGHT_SPREADS,
  type LightGrid,
  spreadLight,
} from "../protocol/filmPixels.ts";
import type { ColorChange, Effects } from "../protocol/pictureStack.ts";
import type { Recoloring } from "../protocol/recolor.ts";
import {
  boundsOf,
  drawnLayer,
  effectNeeds,
  layOver,
  lookBox,
  maskReads,
  type PartNode,
  type PixelAdjustment,
  type PixelGroup,
  type PixelLayer,
  type PixelNode,
  paint,
  placedSurface,
  readByLayer,
  recolor,
} from "./compositing.ts";
import type { DrawingCost } from "./drawingTurns.ts";
import { clip, even, grow, handBack, type Pixels, type Placed, type Rect, rectOf, sizeOf, union } from "./pixels.ts";
import { type Crew, startCrew } from "./workerJob.ts";

// The rows in a band, as many as in a square of Film. Never set by the
// computer: what a model was paid to make is found by the bytes it was sent,
// so two computers have to draw a canvas the same.
const ROWS = FILM_TILE;

const MOST_THREADS = 4;
// The pixels worth a thread, counted once for each step they go through.
// Starting one takes longer than drawing a small canvas.
const WORTH = 5_000_000;

// Rows of a Film's light grid in one piece.
const GRID_ROWS = 64;

// Run from source, this module and the worker are .ts files side by side; in
// the npm bundle the worker is its own entry point, built beside this code as
// .mjs (scripts/pack-npm.mjs).
const WORKER_URL = new URL(import.meta.url.endsWith(".ts") ? "./stackWorker.ts" : "./stackWorker.mjs", import.meta.url);

type FilmChange = Exclude<ColorChange, Recoloring>;
const isFilm = (change: ColorChange): change is FilmChange => "film" in change;
const isRecoloring = (change: ColorChange): change is Recoloring => !isFilm(change);

// ---- The pieces threads take ----

/** Layers over what is already drawn, a piece for each band of `rows`. */
interface Bands {
  kind: "bands";
  rect: Rect;
  /** The whole box that anchors a vignette. */
  frame: Rect;
  rows: number;
  /** What is drawn so far, clear without it, with a Film over it. Where `over`
   * doesn't say how, the filmed picture takes its place. */
  beneath?: Uint8Array;
  film?: FilmPass;
  over?: Omit<PixelAdjustment, "kind" | "change">;
  changes?: readonly Recoloring[];
  layers: readonly PartNode[];
  out: Uint8Array;
}

/** A layer's look, drawn whole in `box` by one thread. */
interface WholeLook {
  kind: "look";
  layer: PixelLayer<Recoloring>;
  box: Rect;
  out: Uint8Array;
}

interface Scatter {
  radius: number;
  threshold: number;
  narrow: Float32Array;
  broad: Float32Array;
}

/** A Film's light: gathered from the picture, spread narrow and broad for each
 * scatter, and the two joined. */
type Light =
  | { kind: "gather"; pixels: Pixels; grid: LightGrid; light: Float32Array }
  | { kind: "spread"; grid: LightGrid; light: Float32Array; scatters: readonly Scatter[] }
  | { kind: "join"; light: Float32Array; scatters: readonly Scatter[] };

/** A job as the threads get it. `taken` counts the pieces they have begun. */
export interface Share {
  job: Bands | WholeLook | Light;
  pieces: number;
  taken: Int32Array;
}

/** One thread's share of a job: it takes pieces until none is left. */
export async function drawShare({ job, pieces, taken }: Share): Promise<void> {
  for (let piece = Atomics.add(taken, 0, 1); piece < pieces; piece = Atomics.add(taken, 0, 1)) {
    if (job.kind === "bands") await drawBand(job, piece);
    else if (job.kind === "look") await drawLook(job);
    else await drawLight(job, piece);
    await handBack();
  }
}

async function drawBand(job: Bands, piece: number): Promise<void> {
  const { rect, frame, rows, beneath, film, over, changes, layers, out } = job;
  const { width, height } = sizeOf(rect);
  const first = piece * rows;
  const end = Math.min(height, first + rows);
  const [from, to] = [first * width * 4, end * width * 4];
  const band = { width, height: end - first, left: rect.left, top: rect.top + first, data: out.subarray(from, to) };
  // The memory can hold an earlier picture.
  if (beneath) band.data.set(beneath.subarray(from, to));
  else band.data.fill(0);
  if (film) {
    const filmed = over ? { ...band, data: new Uint8Array(band.data) } : band;
    const { buffer, byteOffset, length } = filmed.data;
    const target = new Uint8ClampedArray(buffer, byteOffset, length);
    // The squares keep their places on the picture, wherever a band begins.
    for (let square = first - (first % FILM_TILE); square < end; square += FILM_TILE) {
      const y = Math.max(first, square);
      for (let x = 0; x < width; x += FILM_TILE) {
        await handBack();
        drawTile(film, target, x, y, Math.min(FILM_TILE, width - x), Math.min(end, square + FILM_TILE) - y, first);
      }
    }
    if (over) await layOver(band, placedSurface(filmed), over);
  }
  if (changes) await recolor(placedSurface(band), changes, frame);
  await paint(band, layers, frame);
}

async function drawLook({ layer, box, out }: WholeLook): Promise<void> {
  const drawn = await drawnLayer(layer, box);
  if (drawn) out.set(drawn.pixels.data);
  else out.fill(0);
}

async function drawLight(job: Light, piece: number): Promise<void> {
  const { light } = job;
  if (job.kind === "gather") {
    const { pixels, grid } = job;
    const from = piece * GRID_ROWS;
    const to = Math.min(grid.height, from + GRID_ROWS);
    // The memory can hold an earlier Film's light, and this adds to it.
    light.fill(0, from * grid.width, to * grid.width);
    gatherLight(pixels.data, pixels.width, pixels.height, grid, light, from, to);
  } else if (job.kind === "spread") {
    const { radius, threshold, ...maps } = job.scatters[piece >> 1];
    const part = piece % 2 ? "narrow" : "broad";
    for (const _ of spreadLight(light, maps[part], job.grid, radius * LIGHT_SPREADS[part], threshold)) await handBack();
  } else {
    const { narrow, broad, threshold } = job.scatters[piece];
    joinLight(light, narrow, broad, threshold);
  }
}

// ---- What is drawn whole first ----

/** The layers, top first, drawn over transparency at `width` × `height`. With
 * threads, give it pixels in shared memory: any others are copied to each. */
export async function composite(
  width: number,
  height: number,
  layers: readonly PixelNode[],
  { threads = drawingCost(width, height, layers).threads, rows = ROWS }: { threads?: number; rows?: number } = {},
): Promise<Uint8Array> {
  const canvas = { left: 0, top: 0, right: width, bottom: height };
  const crew = threads > 1 ? startCrew(WORKER_URL, threads, "canvas thread") : undefined;
  try {
    return (await stackDrawing(crew, canvas, rows).picture(canvas, layers)).pixels.data;
  } finally {
    await crew?.stop();
  }
}

const passesThrough = (group: PixelGroup) => !group.isolated && !group.effects && !group.changes && !group.mask;

// The layers shown, a pass-through group's among the ones around it.
const shownLayers = (layers: readonly PixelNode[]): PixelNode[] =>
  layers.flatMap((node) => {
    if (node.opacity <= 0) return [];
    return node.kind === "group" && passesThrough(node) ? shownLayers(node.layers) : [node];
  });

// The Films that read what a group draws, its own and the ones among its layers.
const filmsOver = ({ changes = [], layers }: PixelGroup): FilmChange[] => [
  ...changes.filter(isFilm),
  ...shownLayers(layers).flatMap((node) => (node.kind === "adjustment" && isFilm(node.change) ? [node.change] : [])),
];

const readsFar = (effects: Effects | undefined) =>
  effects !== undefined && Math.max(...Object.values(effectNeeds(effects))) > ROWS;

interface BandSetting extends Pick<Bands, "over" | "changes" | "layers"> {
  film?: LayerFilm;
  /** Absent, the canvas. */
  frame?: Rect;
}

function stackDrawing(crew: Crew | undefined, canvas: Rect, rows: number) {
  // The collector doesn't count memory that threads share, so what a drawing is
  // done with is kept here for its next picture or map.
  const lent = new Set<ArrayBufferLike>();
  const spare: ArrayBufferLike[] = [];
  function take(bytes: number): ArrayBufferLike {
    spare.sort((a, b) => a.byteLength - b.byteLength);
    const at = spare.findIndex(({ byteLength }) => byteLength >= bytes);
    const [memory = crew ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes)] = at < 0 ? [] : spare.splice(at, 1);
    lent.add(memory);
    return memory;
  }
  // Leaves alone what wasn't taken here, such as a layer's own pixels.
  function giveBack(...done: (ArrayBufferView | undefined)[]): void {
    for (const each of done) if (each && lent.delete(each.buffer)) spare.push(each.buffer);
  }
  const giveBackLayers = (layers: readonly PartNode[]): void => {
    for (const node of layers) {
      if (node.kind === "group") giveBackLayers(node.layers);
      else if (node.kind !== "adjustment") giveBack(node.pixels.data);
    }
  };

  const run = (job: Share["job"], pieces: number): Promise<void> => {
    const share: Share = { job, pieces, taken: new Int32Array(new SharedArrayBuffer(4)) };
    return crew ? crew.run(share, pieces) : drawShare(share);
  };

  // A Film over a picture, its light worked out from all of it.
  async function filmOver({ pixels, x, y }: Placed, film: LayerFilm, frame: Rect): Promise<FilmPass> {
    const at = { x: x - frame.left, y: y - frame.top, ...sizeOf(frame) };
    const pass = filmParameters(film, pixels.width, pixels.height, at);
    const { grid } = pass;
    const samples = grid.width * grid.height;
    const map = () => new Float32Array(take(samples * 4), 0, samples);
    const scatter = (radius: number, threshold: number) => ({ radius, threshold, narrow: map(), broad: map() });
    const halo = pass.red ? scatter(pass.radius, film.threshold) : undefined;
    const glow = pass.strength ? scatter(pass.bloomRadius, film.bloomThreshold) : undefined;
    const scatters = [halo, glow].filter((each) => each !== undefined);
    if (scatters.length) {
      const light = map();
      await run({ kind: "gather", pixels, grid, light }, Math.ceil(grid.height / GRID_ROWS));
      await run({ kind: "spread", grid, light, scatters }, scatters.length * 2);
      await run({ kind: "join", light, scatters }, scatters.length);
      giveBack(light, halo?.broad, glow?.broad);
    }
    const noise = pass.amp ? filmNoise(film.seed) : undefined;
    return { ...pass, pixels: pixels.data, noise, halo: halo?.narrow, glow: glow?.narrow };
  }

  const pictureIn = (rect: Rect): Placed => {
    const { width, height } = sizeOf(rect);
    const bytes = width * height * 4;
    return { pixels: { width, height, data: new Uint8Array(take(bytes), 0, bytes) }, x: rect.left, y: rect.top };
  };

  // Layers over what is drawn so far in `rect`, with a Film over that first.
  // The memory of both is free again afterwards.
  async function drawBands(
    rect: Rect,
    beneath: Placed | undefined,
    { film, frame = canvas, layers, ...rest }: BandSetting,
  ): Promise<Placed> {
    const pass = beneath && film ? await filmOver(beneath, film, frame) : undefined;
    const drawn = pictureIn(rect);
    const pictures = { beneath: beneath?.pixels.data, out: drawn.pixels.data };
    const job: Bands = { kind: "bands", rect, frame, rows, ...pictures, film: pass, layers, ...rest };
    await run(job, Math.ceil(drawn.pixels.height / rows));
    giveBack(pictures.beneath, pass?.halo, pass?.glow);
    giveBackLayers(layers);
    return drawn;
  }

  // Layers drawn over transparency in `rect`. A Film stops the bands until all
  // that lies beneath it is drawn.
  async function picture(rect: Rect, nodes: readonly PixelNode[]): Promise<Placed> {
    let beneath: Placed | undefined;
    let film: { film?: LayerFilm; over?: Bands["over"] } = {};
    let layers: PartNode[] = [];
    for (const node of shownLayers(nodes).toReversed()) {
      if (node.kind === "adjustment" && isFilm(node.change)) {
        if (!beneath && !layers.length) continue;
        beneath = await drawBands(rect, beneath, { ...film, layers });
        const { opacity, blend, mask } = node;
        film = { film: node.change.film, over: { opacity, blend, mask } };
        layers = [];
      } else {
        const part = await ready(node, rect);
        if (part) layers = [part, ...layers];
      }
    }
    return drawBands(rect, beneath, { ...film, layers });
  }

  // A node as a band can draw it, where `within` shows it.
  async function ready(node: PixelNode, within: Rect): Promise<PartNode | undefined> {
    if (node.kind === "adjustment") return isRecoloring(node.change) ? { ...node, change: node.change } : undefined;
    const { opacity, blend } = node;
    if (node.kind === "turned") return { ...(await looked(node.layer, node.box)), turned: node.turned, opacity, blend };
    if (node.kind !== "group") return readyLayer(node, within);
    const { layers, changes, mask, effects } = node;
    const films = filmsOver(node);
    const bounds = clip(boundsOf(layers), readByLayer(within, effects, changes));
    if (!bounds) return undefined;
    if (films.length || readsFar(effects)) {
      // Film clamps light at a picture's edge, so the clear around a cropped
      // group stays, or a white edge inside the canvas would act as a full
      // strip of light.
      const margin = Math.max(0, ...films.map(({ film }) => filmReach(film)));
      const box = margin ? union(clip(grow(bounds, even(margin)), canvas), bounds) : bounds;
      return readyLayer(
        { ...(await picture(box, layers)), opacity, blend, changes, mask, effects, frame: canvas },
        within,
      );
    }
    const inner: PartNode[] = [];
    for (const each of shownLayers(layers)) {
      const part = await ready(each, bounds);
      if (part) inner.push(part);
    }
    return { kind: "group", layers: inner, opacity, blend, changes: changes?.filter(isRecoloring), mask, effects };
  }

  async function readyLayer(layer: PixelLayer, within: Rect): Promise<PartNode | undefined> {
    if (!readsFar(layer.effects)) return filmed(layer);
    const { opacity, blend } = layer;
    const box = lookBox(layer, within);
    return box && { ...(await looked(layer, box)), opacity, blend };
  }

  // A layer with its look, in the part of it that `box` holds.
  async function looked(layer: PixelLayer, box: Rect): Promise<Placed> {
    const own = await filmed(layer);
    if (!readsFar(own.effects)) {
      return drawBands(box, undefined, { layers: [{ ...own, opacity: 1, blend: undefined }] });
    }
    const drawn = pictureIn(box);
    await run({ kind: "look", layer: own, box, out: drawn.pixels.data }, 1);
    giveBack(own.pixels.data);
    return drawn;
  }

  // A layer with the Films among its own changes drawn, and the changes before
  // and after them.
  async function filmed({ changes = [], ...layer }: PixelLayer): Promise<PixelLayer<Recoloring>> {
    const frame = layer.frame ?? rectOf(layer);
    let beneath: Placed = layer;
    let film: LayerFilm | undefined;
    let colors: Recoloring[] = [];
    const draw = async () => {
      if (!film && !colors.length) return;
      beneath = await drawBands(rectOf(layer), beneath, { frame, film, changes: colors, layers: [] });
      colors = [];
    };
    for (const change of changes) {
      if (isFilm(change)) {
        await draw();
        film = change.film;
      } else colors.push(change);
    }
    if (film) await draw();
    return { ...layer, ...beneath, changes: colors.length ? colors : undefined };
  }

  return { picture };
}

// ---- What a drawing takes ----

// Bytes measured at the most a drawing took: a thread before it has any work,
// and what the arrays of a step come to for each pixel it reads.
const THREAD_BYTES = 55 * 1024 ** 2;
const LOOK_BYTES = 28;
const MASK_BYTES = 10;
// The light, a halo and a bloom spread narrow and broad, and an array to blur
// each of those four in.
const LIGHT_BYTES = 9 * 4;

const pixelsIn = (rect: Rect | undefined) => (rect ? sizeOf(rect).width * sizeOf(rect).height : 0);

/** The threads a drawing is worth, and about how much memory it takes. The
 * layers' pixels needn't be loaded. */
export function drawingCost(width: number, height: number, layers: readonly PixelNode[]): DrawingCost {
  const whole = width * height;
  const band = { left: 0, top: 0, right: width, bottom: Math.min(height, ROWS) };
  // In pixels: those each step goes over, those kept to the end, the largest
  // picture loaded and the largest beneath a Film.
  let steps = 0;
  let kept = whole;
  let loaded = 0;
  let beneath = 0;
  // In bytes: what each thread works in, a Film's light and a far effect.
  let worked = 0;
  let light = 0;
  let far = 0;

  const load = (pixels: Pixels | undefined) => {
    const size = pixels ? pixels.width * pixels.height : 0;
    kept += size;
    loaded = Math.max(loaded, size);
    return size;
  };
  const film = ({ film }: FilmChange, area: number) => {
    const { grid, softness, amp, red, strength } = filmParameters(film, width, height);
    steps += area * [softness, amp, red, strength].filter(Boolean).length;
    if (red || strength) light = grid.width * grid.height * LIGHT_BYTES;
    worked = Math.max(worked, pixelsIn(band) * LOOK_BYTES);
  };
  const look = ({ changes = [], mask, effects }: Pick<PixelLayer, "changes" | "mask" | "effects">, area: number) => {
    steps += area;
    for (const change of changes) {
      if (!isFilm(change)) steps += area;
      else {
        film(change, area);
        kept += area;
      }
    }
    if (mask) {
      steps += area;
      load(mask.picture);
      worked = Math.max(worked, pixelsIn(maskReads({ blur: mask.blur }, band)) * MASK_BYTES);
    }
    if (!effects) return;
    steps += 4 * area;
    if (readsFar(effects)) {
      kept += area;
      far = Math.max(far, area * LOOK_BYTES);
    } else worked = Math.max(worked, pixelsIn(readByLayer(band, effects)) * LOOK_BYTES);
  };
  const add = (nodes: readonly PixelNode[], area: number): void => {
    for (const node of shownLayers(nodes)) {
      if (node.kind === "adjustment") {
        if (isFilm(node.change)) {
          beneath = Math.max(beneath, area);
          film(node.change, area);
        }
        look({ mask: node.mask }, area);
      } else if (node.kind === "turned") {
        add([node.layer], area);
        steps += 4 * pixelsIn(node.turned.area);
        kept += pixelsIn(node.box);
      } else if (node.kind === "group") {
        const own = Math.min(area, pixelsIn(boundsOf(node.layers)));
        add(node.layers, own);
        look(node, own);
        kept += own;
      } else {
        const own = load(node.pixels);
        look(node, own);
        if (node.turned) steps += 4 * own;
      }
    }
  };
  add(layers, whole);

  const threads = Math.min(MOST_THREADS, availableParallelism(), Math.ceil(steps / WORTH));
  const pictures = 4 * (kept + beneath);
  if (threads < 2) return { threads, bytes: pictures + light + far + worked };
  // Each image is copied for the threads, so one is there twice as it loads.
  return { threads, bytes: pictures + 4 * loaded + light + far + threads * (worked + THREAD_BYTES) };
}
