// What the Magic wand takes: from a press on a picture, the pixels around it
// of the same color, or with no edge between.
//
// One flood finds, for each pixel, the least tolerance at which it joins, so
// any other tolerance is one comparison a pixel. The flood stops a pixel or
// two short of an edge; what lies there gets a share by its color.
//
// A large picture is flooded in a smaller copy, and only the pixels along the
// edges it stops at are read at full size.

export interface Pixels {
  /** Red, green, blue and alpha in turn. */
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Lightness and two axes of color (OKLab), times the alpha, which stands
 * beside them where parts are clear. */
interface Planes {
  l: Float32Array;
  a: Float32Array;
  b: Float32Array;
  alpha?: Float32Array;
}

export interface WandPicture {
  raw: Planes;
  smooth: Planes;
  /** How far the color changes around each pixel. */
  edge: Float32Array;
  width: number;
  height: number;
}

export interface WandFlood {
  /** The least level at which each pixel joins the pressed one. */
  joins: Uint16Array;
  /** The least at which its color alone is close enough. */
  like: Uint16Array;
}

/** What a pixel along an edge is told apart by: the color of the area beside
 * it, the square of how far the farthest color around lies from that, and the
 * most the pixel can be covered. */
export interface WandEdge {
  cover: Uint8Array;
  /** Each edge pixel, and five numbers for it in turn: the area's color and
   * alpha, and that square. */
  pixels: Int32Array;
  colors: Float32Array;
  most: Uint8Array;
}

/** The flood's levels, the last one half the way from black to white. */
const LEVELS = 1024;
// How far past the flood an edge is looked for, in pixels.
const REACH = 4;
const UNREACHED = 65535;

/** The tolerance as shown, 0 to 100, in the flood's levels. Each step is 5.7%
 * more than the one before, so it feels alike at both ends. */
export const levelOf = (tolerance: number): number => Math.round(4 * 256 ** (tolerance / 100));

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => {
  const value = i / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
});
const CUBE = 65536;
const CUBE_ROOT = Float32Array.from({ length: CUBE + 1 }, (_, i) => Math.cbrt(i / CUBE));

// Writes one pixel's color and alpha at `at` of `into`.
function readColor(data: Uint8ClampedArray, pixel: number, into: Float32Array, at = 0): void {
  const p = pixel * 4;
  const red = LINEAR[data[p]];
  const green = LINEAR[data[p + 1]];
  const blue = LINEAR[data[p + 2]];
  const alpha = data[p + 3] / 255;
  const l = CUBE_ROOT[((0.4122214708 * red + 0.5363325363 * green + 0.0514459929 * blue) * CUBE) | 0];
  const m = CUBE_ROOT[((0.2119034982 * red + 0.6806995451 * green + 0.1073969566 * blue) * CUBE) | 0];
  const s = CUBE_ROOT[((0.0883024619 * red + 0.2817188376 * green + 0.6299787005 * blue) * CUBE) | 0];
  into[at] = (0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s) * alpha;
  into[at + 1] = (1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s) * alpha;
  into[at + 2] = (0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s) * alpha;
  into[at + 3] = alpha;
}

function planesOf({ data }: Pixels): Planes {
  const count = data.length / 4;
  const planes: Planes = { l: new Float32Array(count), a: new Float32Array(count), b: new Float32Array(count) };
  const alpha = new Float32Array(count);
  const color = new Float32Array(4);
  let clear = false;
  for (let i = 0; i < count; i++) {
    readColor(data, i, color);
    planes.l[i] = color[0];
    planes.a[i] = color[1];
    planes.b[i] = color[2];
    alpha[i] = color[3];
    clear ||= color[3] < 1;
  }
  return clear ? { ...planes, alpha } : planes;
}

// Each pixel as the mean of the nine around it.
function mean(from: Float32Array, width: number, height: number): Float32Array {
  const across = new Float32Array(from.length);
  const out = new Float32Array(from.length);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const end = row + width - 1;
    across[row] = (2 * from[row] + from[Math.min(end, row + 1)]) / 3;
    for (let i = row + 1; i < end; i++) across[i] = (from[i - 1] + from[i] + from[i + 1]) / 3;
    if (end > row) across[end] = (from[end - 1] + 2 * from[end]) / 3;
  }
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const above = Math.max(0, y - 1) * width;
    const below = Math.min(height - 1, y + 1) * width;
    for (let x = 0; x < width; x++) out[row + x] = (across[above + x] + across[row + x] + across[below + x]) / 3;
  }
  return out;
}

/** What every press on a picture starts from. */
export function readPixels(pixels: Pixels): WandPicture {
  const { width, height } = pixels;
  const raw = planesOf(pixels);
  const l = mean(raw.l, width, height);
  const a = mean(raw.a, width, height);
  const b = mean(raw.b, width, height);
  const alpha = raw.alpha && mean(raw.alpha, width, height);
  const edge = new Float32Array(width * height);
  const gap = (i: number, j: number) => {
    const dl = l[i] - l[j];
    const da = a[i] - a[j];
    const db = b[i] - b[j];
    return dl * dl + da * da + db * db + (alpha ? (alpha[i] - alpha[j]) ** 2 : 0);
  };
  // How far the color changes across two pixels each way: from side to side,
  // and from the middle to each side, or the middle of a thin line reads calm.
  for (let y = 0, i = 0; y < height; y++) {
    const up = Math.min(y, 2) * width;
    const down = Math.min(height - 1 - y, 2) * width;
    for (let x = 0; x < width; x++, i++) {
      const before = i - Math.min(x, 2);
      const after = i + Math.min(width - 1 - x, 2);
      const above = i - up;
      const below = i + down;
      const across = Math.max(gap(before, after), gap(i, before), gap(i, after));
      edge[i] = Math.sqrt(across + Math.max(gap(above, below), gap(i, above), gap(i, below)));
    }
  }
  return { raw, smooth: { l, a, b, alpha }, edge, width, height };
}

// The pressed color: the mean of what lies around the press and is like it,
// found again from each mean, so a grain of noise under the press or the
// ground beside a thin stroke doesn't pull it off.
function pressedColor({ raw, width, height }: WandPicture, seed: number): [number, number, number, number] {
  const middle = { x: seed % width, y: Math.floor(seed / width) };
  let [l, a, b, alpha] = [raw.l[seed], raw.a[seed], raw.b[seed], raw.alpha?.[seed] ?? 0];
  for (let round = 0; round < 4; round++) {
    const sum = [0, 0, 0, 0];
    let count = 0;
    for (let y = Math.max(0, middle.y - 2); y <= Math.min(height - 1, middle.y + 2); y++) {
      for (let x = Math.max(0, middle.x - 2); x <= Math.min(width - 1, middle.x + 2); x++) {
        const i = y * width + x;
        const own = raw.alpha?.[i] ?? 0;
        if (Math.hypot(raw.l[i] - l, raw.a[i] - a, raw.b[i] - b, own - alpha) > 0.06) continue;
        sum[0] += raw.l[i];
        sum[1] += raw.a[i];
        sum[2] += raw.b[i];
        sum[3] += own;
        count++;
      }
    }
    if (!count) break;
    [l, a, b, alpha] = sum.map((each) => each / count);
  }
  return [l, a, b, alpha];
}

/** Floods the picture from the pixel pressed. */
export function flood(picture: WandPicture, seed: number): WandFlood {
  const { raw, smooth, edge, width, height } = picture;
  const count = width * height;
  const [l, a, b, alpha] = pressedColor(picture, seed);
  const cost = new Uint16Array(count);
  const like = new Uint16Array(count);
  const apart = (planes: Planes, i: number) => {
    const dl = planes.l[i] - l;
    const da = planes.a[i] - a;
    const db = planes.b[i] - b;
    return dl * dl + da * da + db * db + (planes.alpha ? (planes.alpha[i] - alpha) ** 2 : 0);
  };
  for (let i = 0; i < count; i++) {
    // Smoothed, so grain counts for little; and as it is, so a stroke too thin
    // to survive the smoothing still counts as its own color.
    const far = Math.sqrt(Math.min(apart(smooth, i), apart(raw, i))) * 2 * LEVELS;
    const step = edge[i] * 2 * LEVELS;
    like[i] = Math.min(LEVELS, far);
    cost[i] = Math.min(LEVELS, far, step);
  }

  // A list of pixels to go on from for each level, linked through `next`.
  const joins = new Uint16Array(count).fill(UNREACHED);
  const next = new Int32Array(count);
  const heads = new Int32Array(LEVELS + 1).fill(-1);
  const last = count - width;
  let level = 0;
  const reach = (i: number) => {
    if (joins[i] !== UNREACHED) return;
    const at = Math.max(cost[i], level);
    joins[i] = at;
    next[i] = heads[at];
    heads[at] = i;
  };
  joins[seed] = 0;
  next[seed] = -1;
  heads[0] = seed;
  for (; level <= LEVELS; level++) {
    while (heads[level] >= 0) {
      const from = heads[level];
      const x = from % width;
      heads[level] = next[from];
      if (x > 0) reach(from - 1);
      if (x < width - 1) reach(from + 1);
      if (from >= width) reach(from - width);
      if (from < last) reach(from + width);
    }
  }
  return { joins, like };
}

/** The region at a level, 255 in and 0 out; and unless `connected`, what is
 * like the pressed color, or holds the region's colors, anywhere else. */
export function regionAt(picture: WandPicture, found: WandFlood, level: number, connected: boolean): Uint8Array {
  const { smooth, edge } = picture;
  const { joins, like } = found;
  const cover = new Uint8Array(joins.length);
  for (let i = 0; i < cover.length; i++) cover[i] = joins[i] <= level ? 255 : 0;
  if (connected) return cover;

  const clear = 64 ** 3 - 1;
  const shade = (value: number) => Math.min(63, Math.max(0, Math.floor(value)));
  const colorOf = (i: number) => {
    if (smooth.alpha && smooth.alpha[i] < 0.5) return clear;
    return (shade(smooth.l[i] * 64) << 12) | (shade((smooth.a[i] + 0.4) * 80) << 6) | shade((smooth.b[i] + 0.4) * 80);
  };
  const held = new Uint32Array(clear + 1);
  let count = 0;
  for (let i = 0; i < cover.length; i++) {
    if (!cover[i]) continue;
    held[colorOf(i)]++;
    count++;
  }
  const least = count * 2e-5;
  const calm = level / LEVELS;
  for (let i = 0; i < cover.length; i++) {
    if (!cover[i] && (like[i] <= level || (edge[i] <= calm && held[colorOf(i)] > least))) cover[i] = 255;
  }
  return cover;
}

/** How many pixels lie within the pressed area itself. */
export function pressedPixels({ joins }: WandFlood, level: number): number {
  let count = 0;
  for (const each of joins) if (each <= level) count++;
  return count;
}

const shareOf = (apart: number, far: number) => Math.round(255 * Math.max(0, 1 - Math.sqrt(apart / far)));

/** Covers the pixels past the region by how far their color lies from the
 * region's own there toward the farthest color around, and never more than
 * the pixel each is reached through, so a line one pixel wide still holds.
 * Undefined once the edge is longer than `budget` pixels. */
export function edgeOf(
  picture: WandPicture,
  region: Uint8Array,
  level: number,
  budget = Infinity,
): WandEdge | undefined {
  const { raw, width, height } = picture;
  const { l, a, b, alpha } = raw;
  const cover = region.slice();
  // How many steps past the region each edge pixel lies.
  const steps = new Uint8Array(region.length);
  const least = (level / LEVELS) ** 2;
  const pixels: number[] = [];
  const colors: number[] = [];
  const most: number[] = [];
  let front: number[] = [];

  function around(i: number, visit: (near: number) => void): void {
    const x = i % width;
    const y = Math.floor(i / width);
    for (let v = Math.max(0, y - 1); v <= Math.min(height - 1, y + 1); v++) {
      for (let u = Math.max(0, x - 1); u <= Math.min(width - 1, x + 1); u++) visit(v * width + u);
    }
  }
  const join = (i: number, step: number) =>
    around(i, (near) => {
      if (region[near] || steps[near]) return;
      steps[near] = step;
      front.push(near);
    });

  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i++) {
      if (!region[i]) continue;
      const inner =
        (x === 0 || region[i - 1]) &&
        (x === width - 1 || region[i + 1]) &&
        (y === 0 || region[i - width]) &&
        (y === height - 1 || region[i + width]);
      if (!inner) join(i, 1);
      if (front.length > budget) return undefined;
    }
  }

  for (let step = 1; step <= REACH && front.length; step++) {
    const beyond: number[] = [];
    for (const i of front) {
      const x = i % width;
      const y = Math.floor(i / width);
      const [left, right] = [Math.max(0, x - REACH), Math.min(width - 1, x + REACH)];
      const [top, bottom] = [Math.max(0, y - REACH), Math.min(height - 1, y + REACH)];
      let [ml, ma, mb, malpha, count] = [0, 0, 0, 0, 0];
      for (let v = top; v <= bottom; v++) {
        for (let j = v * width + left; j <= v * width + right; j++) {
          if (!region[j]) continue;
          ml += l[j];
          ma += a[j];
          mb += b[j];
          malpha += alpha ? alpha[j] : 1;
          count++;
        }
      }
      if (!count) continue;
      ml /= count;
      ma /= count;
      mb /= count;
      malpha /= count;
      let far = least;
      let own = 0;
      for (let v = top; v <= bottom; v++) {
        for (let j = v * width + left; j <= v * width + right; j++) {
          const dl = l[j] - ml;
          const da = a[j] - ma;
          const db = b[j] - mb;
          const dalpha = alpha ? alpha[j] - malpha : 0;
          const apart = dl * dl + da * da + db * db + dalpha * dalpha;
          if (apart > far) far = apart;
          if (j === i) own = apart;
        }
      }
      let bound = 0;
      around(i, (near) => {
        if (steps[near] === step - 1 && (step > 1 || region[near]) && cover[near] > bound) bound = cover[near];
      });
      const share = Math.min(bound, shareOf(own, far));
      cover[i] = share;
      pixels.push(i);
      colors.push(ml, ma, mb, malpha, far);
      most.push(bound);
      if (share > 7) beyond.push(i);
    }
    front = [];
    for (const i of beyond) join(i, step + 1);
  }
  return {
    cover,
    pixels: Int32Array.from(pixels),
    colors: Float32Array.from(colors),
    most: Uint8Array.from(most),
  };
}

/** The same cover at the full size of the picture `edge` was found in a copy
 * of, each edge pixel's part of it told apart anew. */
export function fullCover(full: Pixels, copy: { width: number; height: number }, edge: WandEdge): Uint8Array {
  const { width, height, data } = full;
  const cover = new Uint8Array(width * height);
  const across = width / copy.width;
  const down = height / copy.height;
  // The full pixels whose middles lie in each of the copy's.
  const bounds = (count: number, scale: number, most: number) =>
    Int32Array.from({ length: count + 1 }, (_, i) => Math.min(most, Math.max(0, Math.round(i * scale))));
  const columns = bounds(copy.width, across, width);
  const rows = bounds(copy.height, down, height);
  const partly = new Uint8Array(copy.width * copy.height);
  for (const i of edge.pixels) partly[i] = 1;
  for (let y = 0, i = 0; y < copy.height; y++) {
    const first = rows[y] * width;
    for (let x = 0; x < copy.width; x++, i++) {
      if (edge.cover[i] && !partly[i]) cover.fill(255, first + columns[x], first + columns[x + 1]);
    }
    for (let row = rows[y] + 1; row < rows[y + 1]; row++) cover.copyWithin(row * width, first, first + width);
  }
  const color = new Float32Array(4);
  edge.pixels.forEach((pixel, at) => {
    const x = pixel % copy.width;
    const y = Math.floor(pixel / copy.width);
    const k = at * 5;
    for (let row = rows[y]; row < rows[y + 1]; row++) {
      for (let i = row * width + columns[x]; i < row * width + columns[x + 1]; i++) {
        readColor(data, i, color);
        const dl = color[0] - edge.colors[k];
        const da = color[1] - edge.colors[k + 1];
        const db = color[2] - edge.colors[k + 2];
        const dalpha = color[3] - edge.colors[k + 3];
        const share = shareOf(dl * dl + da * da + db * db + dalpha * dalpha, edge.colors[k + 4]);
        cover[i] = Math.min(edge.most[at], share);
      }
    }
  });
  return cover;
}
