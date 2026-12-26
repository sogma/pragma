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
/** A picture is drawn in squares this many pixels wide. */
export const FILM_TILE = 384;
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

// The blurs sum in this order, and so does everything below: exports have to
// keep their bytes, and a sum taken another way rounds the odd pixel over.

// Clamping the sample to its row keeps the light at a photo's edge from
// fading into black. A pixel's `n` planes lie side by side.
function* sweepRows(from: Float32Array, to: Float32Array, width: number, height: number, radius: number, n: number) {
  const norm = 1 / (radius * 2 + 1);
  const stride = width * n,
    lead = (radius + 1) * n,
    trail = radius * n;
  for (let y = 0; y < height; ++y) {
    if (y && (y * stride) % SLICE < stride) yield;
    for (let start = y * stride, last = start + n; start < last; ++start) {
      const end = start + stride - n;
      let sum = from[start] * (radius + 1);
      for (let x = 1; x <= radius; ++x) sum += from[Math.min(start + x * n, end)];
      for (let i = start; i <= end; i += n) {
        to[i] = sum * norm;
        sum += from[Math.min(i + lead, end)] - from[Math.max(i - trail, start)];
      }
    }
  }
}

// One running sum per column, so memory is read a row at a time.
function* sweepColumns(from: Float32Array, to: Float32Array, stride: number, height: number, radius: number) {
  const norm = 1 / (radius * 2 + 1);
  const sums = new Float64Array(stride);
  const row = (y: number) => Math.max(0, Math.min(height - 1, y)) * stride;
  for (let x = 0; x < stride; ++x) sums[x] = from[x] * (radius + 1);
  for (let y = 1; y <= radius; ++y) {
    for (let x = 0, at = row(y); x < stride; ++x) sums[x] += from[at + x];
  }
  for (let y = 0; y < height; ++y) {
    if (y && (y * stride) % SLICE < stride) yield;
    const at = row(y),
      lead = row(y + radius + 1),
      trail = row(y - radius);
    for (let x = 0; x < stride; ++x) {
      const sum = sums[x];
      to[at + x] = sum * norm;
      sums[x] = sum + (from[lead + x] - from[trail + x]);
    }
  }
}

export function filmBoxes(radius: number): number[] {
  const r = (Math.sqrt(1 + 4 * radius * radius) - 1) / 2;
  return [1 / 6, 1 / 2, 5 / 6].map((f) => Math.floor(r + f));
}

function* blur(
  planes: Float32Array,
  spare: Float32Array,
  width: number,
  height: number,
  passes: readonly number[],
  n = 1,
) {
  for (const radius of passes) {
    if (!radius) continue;
    yield* sweepRows(planes, spare, width, height, radius, n);
    yield* sweepColumns(spare, planes, width * n, height, radius);
  }
}

export interface LightGrid {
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

/** Fills rows `from` to `to` of the light grid with the average light of the
 * pixels under each sample. */
export function gatherLight(
  data: Bytes,
  width: number,
  height: number,
  grid: LightGrid,
  light: Float32Array,
  from: number,
  to: number,
) {
  const { step, left, top } = grid;
  const end = Math.min(height, to * step - top);
  for (let y = Math.max(0, from * step - top), i = y * width * 4; y < end; y++) {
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
  for (let y = from, i = from * grid.width; y < to; ++y) {
    const h = Math.min(height + top, (y + 1) * step) - Math.max(top, y * step);
    for (let x = 0; x < grid.width; ++x) {
      const w = Math.min(width + left, (x + 1) * step) - Math.max(left, x * step);
      light[i++] /= w * h;
    }
  }
}

// How much of a sample's light spreads. Rounded as a map stores it, so that
// working it out again gives the same value.
function emission(light: number, threshold: number): number {
  const cut = threshold * 0.0092;
  return Math.fround(smooth((light - cut) / Math.max(0.1, 1 - cut)) * light * light);
}

/** Fills `map` with the light that spreads, blurred over `radius`. */
export function* spreadLight(
  light: Float32Array,
  map: Float32Array,
  grid: LightGrid,
  radius: number,
  threshold: number,
) {
  for (let i = 0; i < light.length; i++) map[i] = emission(light[i], threshold);
  yield* blur(map, new Float32Array(map.length), grid.width, grid.height, filmBoxes(radius / grid.step));
}

/** The two blurs that make up a halo or a bloom, as parts of its radius. */
export const LIGHT_SPREADS = { narrow: 0.44, broad: 1.58 };

/** Joins the two blurs into `narrow`, leaving out the light that stays put. */
export function joinLight(light: Float32Array, narrow: Float32Array, broad: Float32Array, threshold: number) {
  for (let i = 0; i < light.length; i++) {
    narrow[i] = Math.max(0, 0.65 * narrow[i] + 0.35 * broad[i] - emission(light[i], threshold));
  }
}

function* scatter(light: Float32Array, grid: LightGrid, radius: number, threshold: number): Generator<void, Scatter> {
  const narrow = new Float32Array(light.length),
    broad = new Float32Array(light.length);
  yield* spreadLight(light, broad, grid, radius * LIGHT_SPREADS.broad, threshold);
  if (light.length >= SLICE) yield;
  yield* spreadLight(light, narrow, grid, radius * LIGHT_SPREADS.narrow, threshold);
  joinLight(light, narrow, broad, threshold);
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
    if ((red || strength) && !light) {
      const gathered = new Float32Array(grid.width * grid.height);
      const rows = Math.ceil(SLICE / (width * grid.step));
      for (let from = 0; from < grid.height; from += rows) {
        if (from) yield;
        gatherLight(pixels, width, height, grid, gathered, from, Math.min(grid.height, from + rows));
      }
      light = gathered;
    }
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

/** Runs work that can pause to its end. */
export function complete<T>(work: Generator<void, T>): T {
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
  // A tile with no clear pixel needs no plane for its coverage.
  let n = 3;
  for (let row = 0; row < down && n === 3; row++) {
    for (let i = ((top + row) * width + left) * 4 + 3, end = i + across * 4; i < end && n === 3; i += 4) {
      if (pixels[i] !== 255) n = 4;
    }
  }
  const planes = new Float32Array(across * down * n),
    spare = new Float32Array(planes.length);
  for (let row = 0, p = 0; row < down; row++) {
    for (let i = ((top + row) * width + left) * 4, end = i + across * 4; i < end; i += 4, p += n) {
      const cover = pixels[i + 3];
      planes[p] = pixels[i] * cover;
      planes[p + 1] = pixels[i + 1] * cover;
      planes[p + 2] = pixels[i + 2] * cover;
      if (n === 4) planes[p + 3] = cover;
    }
  }
  complete(blur(planes, spare, across, down, soft, n));
  const blurred = new Uint8ClampedArray(w * h * 4);
  for (let row = 0, i = 0; row < h; row++) {
    for (let column = 0, j = ((row + y - top) * across + x - left) * n; column < w; column++, j += n, i += 4) {
      const cover = n === 4 ? planes[j + 3] : 255;
      if (!(cover > 0)) continue;
      blurred[i] = planes[j] / cover;
      blurred[i + 1] = planes[j + 1] / cover;
      blurred[i + 2] = planes[j + 2] / cover;
    }
  }
  return blurred;
}

// Reads a map along the rows of a tile, whose columns lie at `place` in it.
// Rows between the same two lines of the map share the blend across, so it
// is kept. Across first, then down.
function mapReader(map: Float32Array, count: number, place: (column: number) => number, grid?: LightGrid) {
  const stride = grid?.width ?? 512;
  const left = new Int32Array(count),
    right = new Int32Array(count),
    part = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const x = place(i),
      ix = Math.floor(x);
    left[i] = grid ? Math.max(0, ix) : ix & 511;
    right[i] = grid ? Math.min(stride - 1, ix + 1) : (ix + 1) & 511;
    part[i] = x - ix;
  }
  function across(line: number, blend: Float64Array) {
    const start = (grid ? Math.max(0, Math.min(grid.height - 1, line)) : line & 511) * stride;
    for (let i = 0; i < count; i++) {
      blend[i] = (1 - part[i]) * map[start + left[i]] + part[i] * map[start + right[i]];
    }
  }
  const row = new Float64Array(count);
  let upper = new Float64Array(count),
    lower = new Float64Array(count),
    at = Number.NaN;
  return (y: number) => {
    const line = Math.floor(y),
      dy = y - line;
    if (line !== at) {
      if (line === at + 1) [upper, lower] = [lower, upper];
      else across(line, upper);
      across(line + 1, lower);
      at = line;
    }
    for (let i = 0; i < count; i++) row[i] = upper[i] * (1 - dy) + lower[i] * dy;
    return row;
  };
}

// A pixel's brightness and channels are whole numbers out of 255, so what
// depends on one of them alone is worked out once for each.
function toneCurves(amp: number, strength: number) {
  const highlight = new Float64Array(256),
    bloom = new Float64Array(256),
    response = new Float64Array(256),
    room = new Float64Array(256);
  for (let i = 0; i < 256; i++) {
    const luma = i / 255;
    highlight[i] = 1 - smooth((luma - 0.68) * 3.125);
    bloom[i] = highlight[i] * strength;
    response[i] = amp * (0.08 + 0.92 * Math.sqrt(4 * luma * (1 - luma)));
    room[i] = 1 - luma;
  }
  return { highlight, bloom, response, room };
}

// Fine grain stays fixed to individual pixels. Addressing it by position
// keeps a cropped or tiled picture from restarting its random sequence.
function fine(x: number, y: number, seed: number): number {
  let n = Math.imul(x, 1597334677) ^ Math.imul(y, 3812015801) ^ Math.imul(seed, 2798796415);
  n = Math.imul(n ^ (n >>> 16), 2246822519);
  return ((n ^ (n >>> 13)) & 0x7fffff) / 4194304 - 1;
}

/** Draws the tile at `x`, `y` of the picture into the same place of `target`. */
export function drawTile(
  pass: FilmPass,
  target: Uint8ClampedArray,
  x: number,
  y: number,
  w: number,
  h: number,
  blurred = pass.softness ? filmDiffusion(pass, x, y, w, h) : undefined,
) {
  const { pixels, width, grid, amp, noise, halo, glow, softness, roughness, chroma, size, strength, tint } = pass;
  const curves = toneCurves(amp, strength);
  const none = new Float64Array(w);
  const reader = (map: Float32Array | undefined, place: (column: number) => number, on?: LightGrid) =>
    map ? mapReader(map, w, place, on) : () => none;
  const lightAt = (column: number) => (x + column + grid.left + 0.5) / grid.step - 0.5;
  const grainAt = (column: number) => (x + column + pass.x + 0.3) / size;
  const halos = reader(halo, lightAt, grid),
    glows = reader(glow, lightAt, grid),
    grains = reader(noise?.map, grainAt),
    lumps = reader(noise?.map, (column) => grainAt(column) * 0.439 + 225),
    tints = CHROMA_X.map((shift) => reader(chroma ? noise?.map : undefined, (column) => grainAt(column) + shift));
  for (let row = y, j = 0; row < y + h; row++) {
    const v = (row + pass.y + 0.7) / size;
    const sy = (row + grid.top + 0.5) / grid.step - 0.5;
    const halation = halos(sy),
      haze = glows(sy),
      grain = grains(v),
      lump = lumps(v * 0.439 + 319),
      [reds, greens, blues] = tints.map((read, c) => read(v + CHROMA_Y[c]));
    for (let col = 0, i = (row * width + x) * 4; col < w; col++, i += 4, j += 4) {
      if (!pixels[i + 3]) continue;
      const r = pixels[i],
        g = pixels[i + 1],
        b = pixels[i + 2];
      const luma = Math.floor((24 * r + 66 * g + 10 * b) / 100);
      let red = r,
        green = g,
        blue = b;
      if (blurred) {
        red += (blurred[j] - r) * softness;
        green += (blurred[j + 1] - g) * softness;
        blue += (blurred[j + 2] - b) * softness;
      }
      if (noise) {
        const pixel = fine(x + col + pass.x, row + pass.y, noise.seed);
        const mono = (grain[col] + roughness * lump[col] + pixel * 0.58) * (1 - chroma * 0.34);
        const response = curves.response[luma];
        red += response * (mono + chroma * reds[col]);
        green += response * (mono + chroma * greens[col]);
        blue += response * (mono + chroma * blues[col]);
      }
      if (halo || glow) {
        const spread = curves.highlight[luma] * halation[col],
          bloom = curves.bloom[luma] * haze[col];
        red += (spread * tint[0] + bloom) * curves.room[r];
        green += (spread * tint[1] + bloom) * curves.room[g];
        blue += (spread * tint[2] + bloom) * curves.room[b];
      }
      target[i] = red;
      target[i + 1] = green;
      target[i + 2] = blue;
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
  for (let y = 0; y < height; y += FILM_TILE) {
    for (let x = 0; x < width; x += FILM_TILE) {
      if (x || y) await handBack();
      drawTile(next.value, target, x, y, Math.min(FILM_TILE, width - x), Math.min(FILM_TILE, height - y));
    }
  }
}
