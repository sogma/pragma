import { FILM_SCALE, type LayerFilm } from "./canvasFilm.ts";

type Bytes = Uint8Array | Uint8ClampedArray;

/** The crop's origin in the unturned layer, its full dimensions, and
 * bitmap pixels per layer pixel. Texture follows the layer through a crop. */
export interface FilmFrame {
  x: number;
  y: number;
  width: number;
  height: number;
  scale?: number;
}

const MAX_SOFTNESS = 16;
const MAX_STEP = 8;
const TILE = 384;
const SLICE = 1 << 20;

export function drawsFilm(film: LayerFilm): boolean {
  return !!(
    (!film.grainOff && film.grain) ||
    (!film.softnessOff && film.softness) ||
    (!film.halationOff && film.halation) ||
    (!film.bloomOff && film.bloom)
  );
}

/** Light is blurred by three boxes on a coarser grid. Include both
 * interpolation neighbors, even when a crop splits a light sample. */
export function filmReach(film: LayerFilm): number {
  if (!drawsFilm(film)) return 0;
  const radius = Math.max(
    film.halationOff || !film.halation ? 0 : film.radius,
    film.bloomOff || !film.bloom ? 0 : film.bloomRadius,
  );
  return Math.max(
    film.softnessOff || !film.softness ? 0 : 3 * MAX_SOFTNESS,
    radius ? Math.ceil(3 * 1.58 * radius * FILM_SCALE[film.format]) + 2 * MAX_STEP : 0,
  );
}

function smooth(t: number): number {
  const n = Math.max(0, Math.min(1, t));
  return n * n * (3 - 2 * n);
}

// Each sweep transposes its output. Clamping the sample to its row
// keeps the light at a photo's edge from fading into black.
function* sweep(from: Float32Array, to: Float32Array, width: number, height: number, radius: number) {
  const norm = 1 / (radius * 2 + 1);
  for (let y = 0; y < height; ++y) {
    if (y && (y * width) % SLICE < width) yield;
    const start = y * width,
      end = start + width - 1;
    let sum = from[start] * (radius + 1);
    for (let x = 1; x <= radius; ++x) sum += from[Math.min(start + x, end)];
    for (let x = 0; x < width; ++x) {
      to[x * height + y] = sum * norm;
      sum += from[Math.min(start + x + radius + 1, end)] - from[Math.max(start + x - radius, start)];
    }
  }
}

export function filmBoxes(radius: number): number[] {
  const r = (Math.sqrt(1 + 4 * radius * radius) - 1) / 2;
  return [1 / 6, 1 / 2, 5 / 6].map((f) => Math.floor(r + f));
}

function* blur(plane: Float32Array, spare: Float32Array, width: number, height: number, passes: number[]) {
  for (const radius of passes) {
    if (!radius) continue;
    yield* sweep(plane, spare, width, height, radius);
    yield* sweep(spare, plane, height, width, radius);
  }
}

interface LightGrid {
  width: number;
  height: number;
  left: number;
  top: number;
  step: number;
}

interface Scatter {
  radius: number;
  threshold: number;
  map: Float32Array;
}

function* emit(data: Bytes, width: number, height: number, grid: LightGrid) {
  const { step, left, top } = grid;
  const light = new Float32Array(grid.width * grid.height);
  for (let y = 0, i = 0; y < height; y++) {
    if (y && (y * width) % SLICE < width) yield;
    const row = Math.floor((y + top) / step) * grid.width;
    for (let x = 0; x < width; x++, i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2];
      const luma = r * 0.24 + g * 0.66 + b * 0.1;
      light[row + Math.floor((x + left) / step)] +=
        ((luma * 0.6 + 0.4 * Math.max(r, g, b)) * data[i + 3]) / (255 * 255);
    }
  }
  // A partial sample along the edge still covers all of the pixels it reads.
  for (let y = 0, i = 0; y < grid.height; ++y) {
    const h = Math.min(height + top, (y + 1) * step) - Math.max(top, y * step);
    for (let x = 0; x < grid.width; ++x) {
      const w = Math.min(width + left, (x + 1) * step) - Math.max(left, x * step);
      light[i++] /= w * h;
    }
  }
  return light;
}

function* scatter(light: Float32Array, grid: LightGrid, radius: number, threshold: number): Generator<void, Scatter> {
  const { width, height, step } = grid;
  const emission = new Float32Array(light.length);
  const cut = threshold * 0.0092;
  for (let i = 0; i < light.length; i++) {
    const v = light[i];
    emission[i] = smooth((v - cut) / Math.max(0.1, 1 - cut)) * v * v;
  }
  const broad = emission.slice(),
    narrow = emission.slice(),
    spare = new Float32Array(light.length);
  yield* blur(broad, spare, width, height, filmBoxes((radius * 1.58) / step));
  if (light.length >= SLICE) yield;
  yield* blur(narrow, spare, width, height, filmBoxes((radius * 0.44) / step));
  for (let i = 0; i < light.length; i++) {
    narrow[i] = Math.max(0, 0.65 * narrow[i] + 0.35 * broad[i] - emission[i]);
  }
  return { radius, threshold, map: narrow };
}

export function filmNoise(seed: number) {
  let state = seed;
  const random = () => {
    state = (Math.imul(1664525, state) + 1013904223) | 0;
    return state / 2147483648;
  };
  const map = new Float32Array(512 * 512);
  for (let i = 0; i < map.length; i++) map[i] = random() + random() + random();
  return { seed, map };
}

export function filmParameters(
  film: LayerFilm,
  width: number,
  height: number,
  frame: FilmFrame = { x: 0, y: 0, width, height },
) {
  const { scale = 1 } = frame;
  const edge = Math.max(frame.width, frame.height);
  const x = Math.round(frame.x * scale),
    y = Math.round(frame.y * scale);
  const step = Math.min(MAX_STEP, Math.max(2, Math.ceil((edge * scale) / 2048)));
  const left = ((x % step) + step) % step,
    top = ((y % step) + step) % step;
  const grid = { step, left, top, width: Math.ceil((left + width) / step), height: Math.ceil((top + height) / step) };
  const soft = filmBoxes(Math.min(MAX_SOFTNESS, Math.max(1, edge / 1024)) * scale);
  const pitch = FILM_SCALE[film.format];
  const amp = film.grainOff ? 0 : film.grain * 0.17 * pitch ** 0.28;
  const red = film.halationOff ? 0 : film.halation / 100;
  const strength = film.bloomOff ? 0 : film.bloom * 2.2;
  const softness = film.softnessOff ? 0 : film.softness / 100;
  const tint = Number.parseInt(film.tint.slice(1), 16);
  const radius = film.radius * pitch * scale,
    bloomRadius = film.bloomRadius * pitch * scale;
  return {
    width,
    height,
    x,
    y,
    grid,
    soft,
    amp,
    softness,
    strength,
    red,
    radius,
    bloomRadius,
    size: pitch * Math.max(0.5, edge / 1536) * 1.32 * film.size * scale,
    roughness: film.roughness * 0.0075,
    chroma: film.chroma * 0.009,
    tint: [red * (tint >> 16) * 2.52, red * ((tint >> 8) & 255) * 2.52, red * (tint & 255) * 2.52],
  };
}

// Only the seed changes the texture. Keep this cache on the picture being
// edited so a drag changes uniforms without rebuilding or uploading maps.
export function createFilmSource(
  pixels: Bytes,
  width: number,
  height: number,
  frame: FilmFrame = { x: 0, y: 0, width, height },
) {
  let noise: ReturnType<typeof filmNoise> | undefined;
  let light: Float32Array | undefined;
  let halo: Scatter | undefined;
  let glow: Scatter | undefined;
  return function* prepare(film: LayerFilm) {
    const params = filmParameters(film, width, height, frame);
    const { amp, grid, red, strength, radius, bloomRadius } = params;
    if (amp && noise?.seed !== film.seed) noise = filmNoise(film.seed);
    if ((red || strength) && !light) light = yield* emit(pixels, width, height, grid);
    if (light && red && (halo?.radius !== radius || halo.threshold !== film.threshold)) {
      halo = yield* scatter(light, grid, radius, film.threshold);
    }
    if (light && strength && (glow?.radius !== bloomRadius || glow.threshold !== film.bloomThreshold)) {
      glow = yield* scatter(light, grid, bloomRadius, film.bloomThreshold);
    }
    return {
      ...params,
      pixels,
      noise: amp ? noise : undefined,
      halo: red ? halo?.map : undefined,
      glow: strength ? glow?.map : undefined,
    };
  };
}

function complete<T>(work: Generator<void, T>): T {
  for (;;) {
    const next = work.next();
    if (next.done) return next.value;
  }
}

/** On the stage, the source is already limited to the preview size. */
export function prepareFilm(source: ReturnType<typeof createFilmSource>, film: LayerFilm) {
  return complete(source(film));
}

export type FilmPass = ReturnType<typeof prepareFilm>;

// Allow all three passes to read into the next tile before trimming it.
// Blur straight RGB weighted by coverage so clear pixels cannot stain edges.
export function filmDiffusion(pass: FilmPass, x = 0, y = 0, w = pass.width, h = pass.height): Uint8ClampedArray {
  const { pixels, width, height, soft } = pass;
  const margin = soft[0] + soft[1] + soft[2];
  const left = Math.max(0, x - margin),
    top = Math.max(0, y - margin);
  const across = Math.min(width, x + w + margin) - left,
    down = Math.min(height, y + h + margin) - top;
  const weights = new Float32Array(across * down);
  const one = new Float32Array(weights.length),
    spare = new Float32Array(weights.length);
  const blurred = new Uint8ClampedArray(w * h * 4);
  for (let c = 3; c >= 0; --c) {
    const plane = c === 3 ? weights : one;
    for (let row = 0, p = 0; row < down; row++) {
      for (let column = 0, i = ((top + row) * width + left) * 4; column < across; column++, i += 4) {
        plane[p++] = c === 3 ? pixels[i + 3] : pixels[i + c] * pixels[i + 3];
      }
    }
    complete(blur(plane, spare, across, down, soft));
    if (c === 3) continue;
    for (let row = 0, i = c; row < h; row++) {
      for (let column = 0, j = (row + y - top) * across + x - left; column < w; column++, j++, i += 4) {
        blurred[i] = weights[j] > 0 ? one[j] / weights[j] : 0;
      }
    }
  }
  return blurred;
}

function sample(map: Float32Array, x: number, y: number, grid?: LightGrid): number {
  const ix = Math.floor(x),
    iy = Math.floor(y),
    dx = x - ix,
    dy = y - iy;
  const stride = grid?.width ?? 512;
  const a = grid ? Math.max(0, ix) : ix & 511;
  const b = grid ? Math.min(stride - 1, ix + 1) : (ix + 1) & 511;
  const u = grid ? Math.max(0, iy) * stride : (iy & 511) * stride;
  const v = grid ? Math.min(grid.height - 1, iy + 1) * stride : ((iy + 1) & 511) * stride;
  return ((1 - dx) * map[u + a] + dx * map[u + b]) * (1 - dy) + ((1 - dx) * map[v + a] + dx * map[v + b]) * dy;
}

// Fine grain stays fixed to individual pixels. Addressing it by position
// keeps a cropped or tiled picture from restarting its random sequence.
function fine(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801) ^ Math.imul(seed, 2798796415);
  n = Math.imul(n ^ (n >>> 16), 2246822519);
  return ((n ^ (n >>> 13)) & 0x7fffff) / 4194304 - 1;
}

function drawTile(
  pass: FilmPass,
  target: Uint8ClampedArray,
  x: number,
  y: number,
  w: number,
  h: number,
  blurred = pass.softness ? filmDiffusion(pass, x, y, w, h) : undefined,
) {
  const { pixels, width, grid, amp, noise, halo, glow, softness, roughness, chroma, size, strength, tint } = pass;
  for (let row = y, j = 0; row < y + h; row++) {
    const v = (row + pass.y + 0.7) / size;
    const sy = (row + grid.top + 0.5) / grid.step - 0.5;
    for (let col = x, i = (row * width + x) * 4; col < x + w; col++, i += 4, j += 4) {
      if (!pixels[i + 3]) continue;
      const luma = Math.floor((24 * pixels[i] + 66 * pixels[i + 1] + 10 * pixels[i + 2]) / 100) / 255;
      const highlight = 1 - smooth((luma - 0.68) * 3.125);
      const sx = (col + grid.left + 0.5) / grid.step - 0.5;
      const red = halo ? highlight * sample(halo, sx, sy, grid) : 0;
      const bloom = glow ? highlight * strength * sample(glow, sx, sy, grid) : 0;
      const u = (col + pass.x + 0.3) / size;
      let mono = 0,
        grain = 0;
      if (noise) {
        const { map, seed } = noise;
        const coarse = sample(map, u * 0.439 + 225, v * 0.439 + 319);
        mono =
          (sample(map, u, v) + roughness * coarse + fine(col + pass.x, row + pass.y, seed) * 0.58) *
          (1 - chroma * 0.34);
        grain = amp * (0.08 + 0.92 * Math.sqrt(4 * luma * (1 - luma)));
      }
      for (let c = 0; c < 3; c++) {
        const r = pixels[i + c];
        const diff = blurred ? (blurred[j + c] - r) * softness : 0;
        const color = chroma && noise ? chroma * sample(noise.map, u + CHROMA_X[c], v + CHROMA_Y[c]) : 0;
        target[i + c] = r + diff + grain * (mono + color) + (red * tint[c] + bloom) * (1 - r / 255);
      }
    }
  }
}

export const CHROMA_X = [107, 205, 306];
export const CHROMA_Y = [102, 24, 187];

export function drawFilmPixels(pass: FilmPass, target: Uint8ClampedArray, blurred?: Uint8ClampedArray): void {
  target.set(pass.pixels);
  drawTile(pass, target, 0, 0, pass.width, pass.height, blurred);
}

/** Straight RGBA at full strength. The layer's compositor mixes the result
 * with the input at its own opacity and mode. */
export function applyFilm(data: Bytes, width: number, height: number, film: LayerFilm, frame?: FilmFrame): void {
  if (!drawsFilm(film)) return;
  const target = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
  const pass = prepareFilm(createFilmSource(data, width, height, frame), film);
  drawFilmPixels(pass, target);
}

/** A separate destination keeps every tile's original neighbors available
 * until the last one has drawn. */
export async function applyFilmTiles(
  data: Bytes,
  width: number,
  height: number,
  film: LayerFilm,
  frame: FilmFrame | undefined,
  handBack: () => Promise<void>,
  output: Bytes,
): Promise<void> {
  output.set(data);
  if (!drawsFilm(film)) return;
  const target = new Uint8ClampedArray(output.buffer, output.byteOffset, output.length);
  const work = createFilmSource(data, width, height, frame)(film);
  let next = work.next();
  while (!next.done) {
    await handBack();
    next = work.next();
  }
  for (let y = 0; y < height; y += TILE) {
    for (let x = 0; x < width; x += TILE) {
      if (x || y) await handBack();
      drawTile(next.value, target, x, y, Math.min(TILE, width - x), Math.min(TILE, height - y));
    }
  }
}
