// Draws a canvas's layers in bands of rows, which threads share out. A band
// takes what it needs of each layer and is finished by itself, so the bytes
// are the same however many threads there are.
//
// A spatial adjustment needs pixels from other bands, so draw what lies
// beneath it first. A turned layer's own look and effects that read further
// past a band than it is high also need a whole picture. Keep it in floats
// and reuse its memory for the next pass.
import { availableParallelism } from "node:os";
import { mixesBlur } from "../protocol/canvasFile.ts";
import type { LayerFilm } from "../protocol/canvasFilm.ts";
import type { ColorGrading } from "../protocol/colorGrading.ts";
import {
  drawTile,
  FILM_TILE,
  type FilmPass,
  filmDiffusion,
  filmNoise,
  filmParameters,
  gatherLight,
  joinLight,
  LIGHT_SPREADS,
  type LightGrid,
  spreadLight,
} from "../protocol/filmPixels.ts";
import { GRADING_REACH, GRADING_ROW_FLOATS, gradingDetailRows } from "../protocol/gradingDetail.ts";
import { gradingRow } from "../protocol/gradingPixels.ts";
import type { ColorChange, Effects } from "../protocol/pictureStack.ts";
import type { Recoloring } from "../protocol/recolor.ts";
import {
  boundsOf,
  changeReach,
  drawnLayer,
  effectNeeds,
  effectReach,
  effectRoom,
  hide,
  lookBox,
  maskCoverage,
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
  rowLayer,
  type Surface,
} from "./compositing.ts";
import type { DrawingCost } from "./drawingTurns.ts";
import type { DeepExport } from "./imageProcessor.ts";
import { openExrBytes } from "./openExr.ts";
import {
  type Channels,
  clip,
  even,
  grow,
  handBack,
  type Pixels,
  type Placed,
  pixelsIn,
  type Rect,
  rectOf,
  roundPixels,
  SLICE,
  sizeOf,
  stepIn,
  toFloats,
  union,
} from "./pixels.ts";
import { type Crew, startCrew } from "./workerJob.ts";
import { borrowed, zeros } from "./workingArrays.ts";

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

type SpatialChange = Extract<ColorChange, { film: unknown } | { grading: unknown }>;
const isSpatial = (change: ColorChange): change is SpatialChange => "film" in change || changeReach(change) > 0;
const isRecoloring = (change: ColorChange): change is Recoloring => !isSpatial(change);

// ---- The pieces threads take ----

/** Layers over what is already drawn, a piece for each band of `rows`. */
interface Bands {
  kind: "bands";
  rect: Rect;
  /** The whole box that anchors a vignette. */
  frame: Rect;
  rows: number;
  /** What is drawn so far, clear without it. It is `out` itself where the new
   * picture takes its place. */
  beneath?: Channels;
  /** Without an adjustment layer's `over`, the changed pixels replace the source. */
  pass?: BandPass;
  over?: Omit<PixelAdjustment, "kind" | "change">;
  changes?: readonly Recoloring[];
  layers: readonly PartNode[];
  out: Channels;
  opaque?: boolean;
}

type BandFilm = Omit<FilmPass, "pixels" | "first">;
type BandPass = (BandFilm | { grading: ColorGrading; margin: number }) & {
  /** Where bands draw over what they read, save the original rows on both
   * sides of each boundary. */
  edges?: Float32Array;
};

/** A layer's look, drawn whole in `box` by one thread. */
interface WholeLook {
  kind: "look";
  layer: PixelLayer<Recoloring>;
  effects: Effects;
  box: Rect;
  out: Float32Array;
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
  | { kind: "gather"; pixels: Pixels<Channels>; grid: LightGrid; light: Float32Array }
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
    await borrowed(async () => {
      if (job.kind === "bands") await drawBand(job, piece);
      else if (job.kind === "look") await drawLook(job);
      else await drawLight(job, piece);
    });
    await handBack();
  }
}

async function drawBand(job: Bands, piece: number): Promise<void> {
  const { rect, frame, rows, beneath, pass, changes, layers, out } = job;
  const { width, height } = sizeOf(rect);
  const first = piece * rows;
  const end = Math.min(height, first + rows);
  const [from, to] = [first * width * 4, end * width * 4];
  const finished = out instanceof Float32Array ? undefined : out.subarray(from, to);
  const data = out instanceof Float32Array ? out.subarray(from, to) : zeros(to - from);
  const band = { width, height: end - first, left: rect.left, top: rect.top + first, data };
  // Read before the band is drawn over it.
  const under = beneath && pass && bandSource(job, beneath, pass, piece);
  if (beneath !== out) {
    if (beneath) toFloats(beneath.subarray(from, to), data);
    // The memory can hold an earlier picture.
    else data.fill(0);
  }
  if (pass && under) await drawPass(band, pass, under, first, job.over);
  if (changes) await recolor(placedSurface(band), changes, frame);
  await paint(band, layers, frame);
  if (!finished) return;
  for (let at = 0; at < data.length; at += 4 * SLICE) {
    if (at > 0) await handBack();
    roundPixels(data.subarray(at, at + 4 * SLICE), finished.subarray(at, at + 4 * SLICE), job.opaque);
  }
}

// Neighboring bands may have drawn over their rows. Where they do, read
// those rows from the saved edges.
function bandSource({ rect, rows }: Bands, beneath: Channels, { edges, margin }: BandPass, piece: number) {
  const { width, height } = sizeOf(rect);
  const start = piece * rows;
  const end = Math.min(height, start + rows);
  const first = Math.max(0, start - margin);
  const last = Math.min(height, end + margin);
  const pixels = zeros((last - first) * width * 4);
  const copy = (from: Channels, top: number, bottom: number, to: number) =>
    toFloats(from.subarray(top * width * 4, bottom * width * 4), pixels, (to - first) * width * 4);
  if (edges) {
    const above = (2 * piece - 1) * margin;
    const below = (2 * piece + 1) * margin;
    copy(edges, above - (start - first), above, first);
    copy(beneath, start, end, start);
    copy(edges, below, below + (last - end), end);
  } else copy(beneath, first, last, first);
  return { pixels, first };
}

async function drawPass(
  band: Surface,
  pass: BandPass,
  source: ReturnType<typeof bandSource>,
  first: number,
  over: Bands["over"],
): Promise<void> {
  const { width, height, data } = band;
  const shown = over?.mask && (await maskCoverage(over.mask, rectOf(placedSurface(band))));
  const lay = over && rowLayer(over.opacity, over.blend);
  const apply = (pixels: Float32Array, from: number, pixel: number, across: number) => {
    if (shown) hide(pixels, from, shown, pixel, across);
    if (lay) lay(data, pixel * 4, pixels, from, across);
    else data.set(pixels.subarray(from, from + across * 4), pixel * 4);
  };
  if ("grading" in pass) {
    const blur = gradingDetailRows(source.pixels, width, zeros);
    const grade = gradingRow(pass.grading, width);
    for (let row = 0; row < height; row++) {
      if (row > 0 && (row * width) % SLICE < width) await handBack();
      const y = first + row - source.first;
      const from = y * width * 4;
      grade(source.pixels, from, blur(y));
      apply(source.pixels, from, row * width, width);
    }
    return;
  }
  // Film squares keep their places on the picture, wherever a band begins.
  const film = { ...pass, ...source };
  const tile = zeros(FILM_TILE * FILM_TILE * 4);
  for (let square = first - (first % FILM_TILE); square < first + height; square += FILM_TILE) {
    const top = Math.max(first, square);
    const bottom = Math.min(first + height, square + FILM_TILE);
    for (let x = 0; x < width; x += FILM_TILE) {
      await handBack();
      const across = Math.min(FILM_TILE, width - x);
      await borrowed(async () => {
        const blurred = film.softness ? filmDiffusion(film, x, top, across, bottom - top, zeros) : undefined;
        drawTile(film, tile, x, top, across, bottom - top, blurred);
      });
      for (let row = top; row < bottom; row++) {
        apply(tile, (row - top) * across * 4, (row - first) * width + x, across);
      }
    }
  }
}

async function drawLook({ layer, effects, box, out }: WholeLook): Promise<void> {
  const drawn = await drawnLayer(layer, effects, box);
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
    gatherLight(pixels.data, pixels.width, pixels.height, grid, light, from, to, 255 * stepIn(pixels.data));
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

interface DrawingOptions {
  threads?: number;
  rows?: number;
  scale?: number;
}

/** The layers, top first, drawn over transparency at `width` × `height` by
 * `threads` threads, or by this one without any. With threads, give it pixels
 * in shared memory: any others are copied to each. */
export function composite(
  width: number,
  height: number,
  layers: readonly PixelNode[],
  options?: DrawingOptions,
): Promise<Uint8Array>;
export function composite(
  width: number,
  height: number,
  layers: readonly PixelNode[],
  options: DrawingOptions,
  format: DeepExport | undefined,
): Promise<Channels>;
export async function composite(
  width: number,
  height: number,
  layers: readonly PixelNode[],
  { threads = drawingCost(width, height, layers).threads, rows = ROWS, scale = 1 }: DrawingOptions = {},
  format?: DeepExport,
): Promise<Channels> {
  const canvas = { left: 0, top: 0, right: width, bottom: height };
  const crew = threads ? startCrew(WORKER_URL, threads, "canvas thread") : undefined;
  try {
    const count = width * height * 4;
    const out =
      format?.type === "exr"
        ? new Float32Array(memory(crew, count * 4))
        : format
          ? new Uint16Array(memory(crew, count * 2))
          : new Uint8Array(memory(crew, count));
    await stackDrawing(crew, canvas, rows, scale).picture(canvas, layers, out, format?.opaque);
    return out;
  } finally {
    await crew?.stop();
  }
}

const memory = (crew: Crew | undefined, bytes: number): ArrayBufferLike =>
  crew ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);

const passesThrough = (group: PixelGroup) => !group.isolated && !group.effects && !group.changes && !group.mask;

// The layers shown, a pass-through group's among the ones around it.
const shownLayers = (layers: readonly PixelNode[]): PixelNode[] =>
  layers.flatMap((node) => {
    if (node.opacity <= 0) return [];
    return node.kind === "group" && passesThrough(node) ? shownLayers(node.layers) : [node];
  });

// The passes that read what a group draws, its own and the ones among its layers.
const passesOver = ({ changes = [], layers }: PixelGroup): SpatialChange[] => [
  ...changes.filter(isSpatial),
  ...shownLayers(layers).flatMap((node) => (node.kind === "adjustment" && isSpatial(node.change) ? [node.change] : [])),
];

const readsFar = (effects: Effects | undefined) =>
  effects !== undefined && Math.max(...Object.values(effectNeeds(effects))) > ROWS;

interface BandSetting extends Pick<Bands, "over" | "changes" | "layers" | "opaque"> {
  change?: SpatialChange;
  /** Absent, the canvas. */
  frame?: Rect;
  /** Intermediate pictures always use floats, regardless of the final depth. */
  out?: Channels;
}

function stackDrawing(crew: Crew | undefined, canvas: Rect, rows: number, scale: number) {
  // The collector doesn't count memory that threads share, so what a drawing is
  // done with is kept here for its next picture or map.
  const lent = new Set<ArrayBufferLike>();
  const spare: ArrayBufferLike[] = [];
  function take(bytes: number): ArrayBufferLike {
    spare.sort((a, b) => a.byteLength - b.byteLength);
    const at = spare.findIndex(({ byteLength }) => byteLength >= bytes);
    const [taken = memory(crew, bytes)] = at < 0 ? [] : spare.splice(at, 1);
    lent.add(taken);
    return taken;
  }
  const floats = (count: number) => new Float32Array(take(count * 4), 0, count);
  // A picture drawn here, which is always in floats.
  const drawnHere = (picture: Placed | undefined): picture is Placed<Float32Array> =>
    picture !== undefined && lent.has(picture.pixels.data.buffer);
  // Leaves alone what wasn't taken here, such as a layer's own pixels.
  function giveBack(...done: (ArrayBufferView | undefined)[]): void {
    for (const each of done) if (each && lent.delete(each.buffer)) spare.push(each.buffer);
  }
  const giveBackLayers = (layers: readonly PartNode[]): void => {
    for (const node of layers) {
      if (node.kind === "group") giveBackLayers(node.layers);
      else if ("pixels" in node) giveBack(node.pixels.data);
    }
  };

  const run = (job: Share["job"], pieces: number): Promise<void> => {
    const share: Share = { job, pieces, taken: new Int32Array(new SharedArrayBuffer(4)) };
    return crew ? crew.run(share, pieces) : drawShare(share);
  };

  // A Film over a picture, its light worked out from all of it.
  async function filmOver({ pixels, x, y }: Placed, film: LayerFilm, frame: Rect): Promise<BandFilm> {
    const at = {
      x: (x - frame.left) / scale,
      y: (y - frame.top) / scale,
      width: (frame.right - frame.left) / scale,
      height: (frame.bottom - frame.top) / scale,
      scale,
    };
    const pass = filmParameters(film, pixels.width, pixels.height, at);
    const { grid } = pass;
    const map = () => floats(grid.width * grid.height);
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
    return { ...pass, noise, halo: halo?.narrow, glow: glow?.narrow };
  }

  // A picture's rows within `margin` of each line between two bands.
  async function edgesOf({ width, height, data }: Pixels<Float32Array>, margin: number) {
    const lines = Math.ceil(height / rows) - 1;
    if (!margin || !lines) return undefined;
    const edges = floats(lines * 2 * margin * width * 4);
    for (let line = 0; line < lines; line++) {
      const top = (line + 1) * rows - margin;
      const first = Math.max(0, top);
      const read = data.subarray(first * width * 4, (top + 2 * margin) * width * 4);
      edges.set(read, (line * 2 * margin + first - top) * width * 4);
      await handBack();
    }
    return edges;
  }

  const pictureIn = (rect: Rect): Placed<Float32Array> => {
    const { width, height } = sizeOf(rect);
    return { pixels: { width, height, data: floats(width * height * 4) }, x: rect.left, y: rect.top };
  };

  // Draw over an intermediate picture in place. Only the rows crossing
  // band boundaries must survive until all the threads are done.
  async function drawBands(
    rect: Rect,
    beneath: Placed | undefined,
    { change, frame = canvas, out, layers, ...rest }: BandSetting,
  ): Promise<Placed> {
    const { width, height } = sizeOf(rect);
    let pass: BandPass | undefined;
    if (beneath && change) {
      pass = "film" in change ? await filmOver(beneath, change.film, frame) : { ...change, margin: GRADING_REACH };
    }
    const replaces = !out && drawnHere(beneath);
    if (replaces && pass) pass.edges = await edgesOf(beneath.pixels, pass.margin);
    const finished = out && { pixels: { width, height, data: out }, x: rect.left, y: rect.top };
    const drawn = finished ?? (replaces ? beneath : pictureIn(rect));
    const pictures = { beneath: beneath?.pixels.data, out: drawn.pixels.data };
    const job: Bands = { kind: "bands", rect, frame, rows, ...pictures, pass, layers, ...rest };
    await run(job, Math.ceil(height / rows));
    if (!replaces) giveBack(pictures.beneath);
    giveBack(pass?.edges);
    if (pass && "halo" in pass) giveBack(pass.halo, pass.glow);
    giveBackLayers(layers);
    return drawn;
  }

  // A spatial adjustment stops the bands until everything beneath it is drawn.
  async function picture(rect: Rect, nodes: readonly PixelNode[], out?: Channels, opaque?: boolean): Promise<Placed> {
    let beneath: Placed | undefined;
    let pending: Pick<BandSetting, "change" | "over"> = {};
    let layers: PartNode[] = [];
    for (const node of shownLayers(nodes).toReversed()) {
      if (node.kind === "adjustment" && isSpatial(node.change)) {
        if (!beneath && !layers.length) continue;
        beneath = await drawBands(rect, beneath, { ...pending, layers });
        const { opacity, blend, mask } = node;
        pending = { change: node.change, over: { opacity, blend, mask } };
        layers = [];
      } else {
        const part = await ready(node, rect);
        if (part) layers = [part, ...layers];
      }
    }
    return drawBands(rect, beneath, { ...pending, layers, out, opaque });
  }

  // A node as a band can draw it, where `within` shows it.
  async function ready(node: PixelNode, within: Rect): Promise<PartNode | undefined> {
    if (node.kind === "adjustment") return isRecoloring(node.change) ? { ...node, change: node.change } : undefined;
    if (node.kind === "gradient") return node;
    const { opacity, blend } = node;
    if (node.kind === "turned") return { ...(await looked(node.layer, node.box)), turned: node.turned, opacity, blend };
    if (node.kind !== "group") return readyLayer(node, within);
    const { layers, changes, mask, effects } = node;
    const passes = passesOver(node);
    const bounds = clip(boundsOf(layers), readByLayer(within, effects, changes));
    if (!bounds) return undefined;
    if (passes.length || readsFar(effects)) {
      // Film clamps light at a picture's edge, so the clear around a cropped
      // group stays, or a white edge inside the canvas would act as a full
      // strip of light.
      const margin = Math.max(0, ...passes.map((change) => ("film" in change ? changeReach(change) : 0)));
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
    if (!readsFar(layer.effects)) return prepared(layer);
    const { opacity, blend } = layer;
    const box = lookBox(layer, within);
    return box && { ...(await looked(layer, box)), opacity, blend };
  }

  // A layer with its look, in the part of it that `box` holds.
  async function looked(layer: PixelLayer, box: Rect): Promise<Placed> {
    const own = await prepared(layer);
    const { effects } = own;
    if (!effects || !readsFar(effects)) {
      return drawBands(box, undefined, { layers: [{ ...own, opacity: 1, blend: undefined }] });
    }
    const drawn = pictureIn(box);
    await run({ kind: "look", layer: own, effects, box, out: drawn.pixels.data }, 1);
    giveBack(own.pixels.data);
    return drawn;
  }

  // Finish earlier changes before a spatial pass reads its neighbors.
  async function prepared({ changes = [], ...layer }: PixelLayer): Promise<PixelLayer<Recoloring>> {
    const frame = layer.frame ?? rectOf(layer);
    let beneath: Placed = layer;
    let pending: SpatialChange | undefined;
    let colors: Recoloring[] = [];
    const draw = async () => {
      if (!pending && !colors.length) return;
      beneath = await drawBands(rectOf(layer), beneath, { frame, change: pending, changes: colors, layers: [] });
      colors = [];
    };
    for (const change of changes) {
      if (isSpatial(change)) {
        await draw();
        pending = change;
      } else colors.push(change);
    }
    if (pending) await draw();
    return { ...layer, ...beneath, changes: colors.length ? colors : undefined };
  }

  return { picture };
}

// ---- What a drawing takes ----

// A pixel in floats.
const PIXEL = 16;
// The most planes of single values that an effect works in.
const PLANES = 4 * 4;
// A Film's light, a halo and a bloom spread narrow and broad, and an array to
// blur each of those four in.
const LIGHT = 9 * 4;
// Measured: a thread before it has any work, and a square of Film with what its
// softness works in.
const THREAD_BYTES = 55 * 1024 ** 2;
const SQUARE_BYTES = 13 * 1024 ** 2;

/** The most threads a drawing is worth, and about how much memory it takes. The
 * layers' pixels needn't be loaded. */
export function drawingCost(
  width: number,
  height: number,
  layers: readonly PixelNode[],
  format?: DeepExport,
): DrawingCost {
  const canvas = { left: 0, top: 0, right: width, bottom: height };
  // The pixels each step goes over.
  let steps = 0;
  // In bytes: what is kept to the end, the largest image, which is there twice
  // while it is copied for the threads, and the most that a Film's light, the
  // rows it keeps and a far effect take.
  // A deep export holds the final channels while it encodes the file.
  let kept = pixelsIn(canvas) * (format ? PIXEL : 4);
  if (format?.type === "exr") kept += openExrBytes(width, height, format.depth, format.opaque);
  let loaded = 0;
  let light = 0;
  let edges = 0;
  let far = 0;
  // The band through the middle of a box, which shows the most of it.
  const bandOf = (box: Rect): Rect => {
    const { height: down } = sizeOf(box);
    const top = box.top + Math.max(0, Math.floor((down - ROWS) / 2));
    return { ...box, top, bottom: Math.min(box.bottom, top + ROWS) };
  };

  const load = (pixels: Pixels<Channels> | undefined) => {
    if (!pixels) return;
    const size = pixels.width * pixels.height * 4 * pixels.data.BYTES_PER_ELEMENT;
    kept += size;
    loaded = Math.max(loaded, size);
  };
  // Each of these returns what a thread works in, in bytes.
  const spatial = (change: SpatialChange, box: Rect): number => {
    const area = pixelsIn(box);
    let margin: number;
    let scratch: number;
    if ("grading" in change) {
      steps += 2 * area;
      margin = GRADING_REACH;
      scratch = sizeOf(box).width * GRADING_ROW_FLOATS * 4;
    } else {
      const film = filmParameters(change.film, width, height);
      const { grid, softness, amp, red, strength } = film;
      steps += area * [softness, amp, red, strength].filter(Boolean).length;
      if (red || strength) light = Math.max(light, grid.width * grid.height * LIGHT);
      margin = film.margin;
      scratch = SQUARE_BYTES;
    }
    edges = Math.max(edges, ((area * 2 * margin) / ROWS) * PIXEL);
    return pixelsIn(grow(bandOf(box), even(margin))) * PIXEL + scratch;
  };
  const look = (
    { changes = [], mask, effects }: Pick<PixelLayer, "changes" | "mask" | "effects">,
    box: Rect,
    within: Rect,
  ): number => {
    const area = pixelsIn(box);
    const shown = clip(effects ? grow(box, effectReach(effects)) : box, within);
    if (!shown) return 0;
    let worked = 0;
    steps += area * (1 + changes.length + (mask ? 1 : 0) + (effects ? 4 : 0));
    const passes = changes.filter(isSpatial);
    for (const each of passes) worked = Math.max(worked, spatial(each, box));
    if (passes.length) kept += area * PIXEL;
    if (mask) {
      load(mask.picture);
      worked += pixelsIn(maskReads({ blur: mask.blur }, bandOf(shown))) * 4;
    }
    if (!effects) return worked;
    const arrays = (part: Rect) => {
      const reads = readByLayer(part, effects);
      const own = pixelsIn(clip(box, reads));
      const room = effectRoom(box, effects, part);
      const turns = own < room && Object.keys(effects).length > 1 ? 2 : 1;
      const mixes = effects.blur && mixesBlur(effects.blur) ? 1 : 0;
      return (own + room * (turns + mixes)) * PIXEL + pixelsIn(reads) * PLANES;
    };
    if (!readsFar(effects)) return worked + arrays(bandOf(shown));
    kept += pixelsIn(shown) * PIXEL;
    far = Math.max(far, arrays(shown));
    return worked;
  };
  const add = (nodes: readonly PixelNode[], within: Rect): number => {
    let worked = 0;
    let holdsPicture = false;
    for (const node of shownLayers(nodes)) {
      let own = 0;
      if (node.kind === "gradient") own = look({ mask: node.mask }, within, within);
      else if (node.kind === "adjustment") {
        own = look({ mask: node.mask }, within, within);
        if (isSpatial(node.change)) {
          own = Math.max(own, spatial(node.change, within));
          holdsPicture = true;
        }
      } else if (node.kind === "turned") {
        own = add([node.layer], node.box);
        steps += 4 * pixelsIn(node.turned.area);
        kept += pixelsIn(node.box) * PIXEL;
      } else if (node.kind === "group") {
        const bounds = clip(boundsOf(node.layers), readByLayer(within, node.effects, node.changes));
        if (!bounds) continue;
        if (passesOver(node).length || readsFar(node.effects)) kept += pixelsIn(bounds) * PIXEL;
        own = pixelsIn(bandOf(bounds)) * PIXEL + add(node.layers, bounds) + look(node, bounds, within);
      } else {
        load(node.pixels);
        const area = rectOf(node);
        if (node.turned) steps += 4 * pixelsIn(area);
        own = look(node, area, within) + (node.turned ? pixelsIn(bandOf(node.turned.area)) * PIXEL : 0);
      }
      worked = Math.max(worked, own);
    }
    if (holdsPicture && within === canvas) kept += pixelsIn(canvas) * PIXEL;
    return worked;
  };
  const worked = add(layers, canvas) + pixelsIn(bandOf(canvas)) * PIXEL;

  const worth = Math.ceil(steps / WORTH);
  const bytes = kept + light + edges + far;
  if (worth < 2) return { threads: 0, bytes: bytes + worked, threadBytes: 0 };
  const threads = Math.max(1, Math.min(MOST_THREADS, availableParallelism(), worth));
  return { threads, bytes: bytes + loaded, threadBytes: worked + THREAD_BYTES };
}
