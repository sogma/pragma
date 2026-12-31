import { continueLines } from "./inpaintLines.ts";
import { HOLE, type InpaintLevel, KNOWN, level, pyramid, TEXTURE_RADIUS } from "./inpaintPyramid.ts";

// A patch can vote for every selected pixel it covers. Matching from the
// coarsest picture up gives the middle of a large gap some context too.

export type InpaintMethod = "full" | "texture" | "classic";

export interface InpaintInput {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  /** Any coverage excludes a pixel from the source, even along a soft edge. */
  mask: Uint8Array;
  method?: InpaintMethod;
  seed?: number;
}

const RADIUS = 3;
const NEED_SOURCE = "Leave more unselected, opaque pixels around the area to fill.";

// A smooth ramp can be missing every sample of an intermediate color. Fit
// a plane per channel to the rim, rejecting texture and extrapolation.
function ramp({ width, height, weight, rgba, holes }: InpaintLevel): boolean {
  const channels = Array.from({ length: 3 }, () => ({ v: 0, vx: 0, vy: 0, vv: 0, dx: 0, dy: 0, origin: 0 }));
  let n = 0,
    sx = 0,
    sy = 0,
    xx = 0,
    xy = 0,
    yy = 0;
  const offsets = [-width - 1, -width, -width + 1, -1, 1, width - 1, width, width + 1];
  for (const i of holes) {
    if (i < width || i >= width * (height - 1) || i % width === 0 || i % width === width - 1) return false;
    for (const offset of offsets) {
      const p = i + offset;
      if (!weight[p]) return false;
      if (weight[p] === HOLE) continue;
      const x = p % width,
        y = Math.floor(p / width);
      n++;
      sx += x;
      sy += y;
      xx += x * x;
      xy += x * y;
      yy += y * y;
      for (let c = 0; c < 3; c++) {
        const a = channels[c],
          v = rgba[4 * p + c];
        a.v += v;
        a.vx += x * v;
        a.vy += y * v;
        a.vv += v * v;
      }
    }
  }
  if (n < 8) return false;
  xx -= (sx * sx) / n;
  xy -= (sx * sy) / n;
  yy -= (sy * sy) / n;
  const det = xx * yy - xy * xy;
  if (det <= 0) return false;
  for (const a of channels) {
    const vx = a.vx - (a.v * sx) / n,
      vy = a.vy - (a.v * sy) / n;
    a.dx = (vx * yy - vy * xy) / det;
    a.dy = (vy * xx - vx * xy) / det;
    a.origin = (a.v - a.dx * sx - a.dy * sy) / n;
    const residual = a.vv - (a.v * a.v) / n - a.dx * vx - a.dy * vy;
    if (residual > n || Math.abs(a.dx) > 5 || Math.abs(a.dy) > 5) return false;
  }
  for (const i of holes) {
    const x = i % width,
      y = Math.floor(i / width);
    for (let c = 0; c < 3; c++) {
      const a = channels[c];
      rgba[4 * i + c] = a.origin + a.dx * x + a.dy * y;
    }
  }
  return true;
}

// Runs of tall enough columns identify every wholly known square in one sweep.
function sources({ width, height, weight, texture }: InpaintLevel, finest: boolean) {
  const smallest = finest ? 1 : RADIUS;
  const largest = finest && texture ? TEXTURE_RADIUS : RADIUS;
  const columns = new Int32Array(width);
  const valid = new Uint8Array(weight.length);
  const donors = new Int32Array(weight.length);
  for (let radius = largest; radius >= smallest; radius--) {
    const side = 2 * radius + 1;
    let count = 0;
    columns.fill(0);
    for (let y = 0, i = 0; y < height; y++) {
      let run = 0;
      for (let x = 0; x < width; x++, i++) {
        columns[x] = weight[i] === KNOWN ? columns[x] + 1 : 0;
        run = columns[x] >= side ? run + 1 : 0;
        if (run < side) continue;
        const center = i - radius * (width + 1);
        valid[center] = 1;
        donors[count++] = center;
      }
    }
    if (count) return { radius, valid, donors: donors.subarray(0, count) };
  }
}

// Seed from the closest known colors. Only holes enter the queue, so a
// transparent gap cannot carry arbitrary RGB into the repair.
function seedFromRim({ width, rgba, weight, holes, texture }: InpaintLevel) {
  const queue = new Int32Array(holes.length);
  const filled = new Uint8Array(weight.length);
  for (let i = 0; i < weight.length; i++) if (weight[i] === KNOWN) filled[i] = 1;
  const offsets = [1, -1, width, -width];
  let tail = 0;
  function copy(i: number, from: number) {
    filled[i] = 1;
    queue[tail++] = i;
    if (texture) {
      texture[2 * i] = texture[2 * from];
      texture[2 * i + 1] = texture[2 * from + 1];
    }
    for (let c = 0; c < 3; c++) rgba[4 * i + c] = rgba[4 * from + c];
  }
  for (const i of holes) {
    for (const d of offsets) {
      const p = i + d;
      if (weight[p] !== KNOWN || Math.abs((p % width) - (i % width)) > 1) continue;
      copy(i, p);
      break;
    }
  }
  for (let head = 0; head < tail; head++) {
    const i = queue[head];
    for (const d of offsets) {
      const p = i + d;
      if (weight[p] !== HOLE || filled[p] || Math.abs((p % width) - (i % width)) > 1) continue;
      copy(p, i);
    }
  }
  for (let pass = 0; pass < 12; pass++) {
    for (let k = 0; k < tail; k++) {
      const i = queue[pass % 2 ? k : tail - k - 1];
      if (i < width || i >= weight.length - width || i % width === 0 || i % width === width - 1) continue;
      const l = filled[i - 1],
        r = filled[i + 1],
        u = filled[i - width],
        d = filled[i + width];
      const count = l + r + u + d;
      if (!count) continue;
      for (let j = 4 * i; j < 4 * i + 3; j++)
        rgba[j] = (l * rgba[j - 4] + r * rgba[j + 4] + u * rgba[j - 4 * width] + d * rgba[j + 4 * width]) / count;
    }
  }
}

interface Field {
  level: InpaintLevel;
  step: number;
  radius: number;
  cols: number;
  rows: number;
  centers: Int32Array;
  picks: Int32Array;
}

// Lift the coarser patch's displacement, preserving the fine pixel's position
// within its parent. A match can run out of the picture at an odd edge.
function lifted(from: Field, x: number, y: number, width: number, height: number): number {
  const { level, step, radius, cols, rows, picks, centers } = from;
  const column = Math.min(cols - 1, Math.max(0, Math.round(((x >> 1) - radius) / step)));
  const row = Math.min(rows - 1, Math.max(0, Math.round(((y >> 1) - radius) / step)));
  const index = row * cols + column;
  const source = picks[index],
    target = centers[index];
  if (!source) return 0;
  const left = x + 2 * ((source % level.width) - (target % level.width));
  const top = y + 2 * (Math.floor(source / level.width) - Math.floor(target / level.width));
  return left >= 0 && top >= 0 && left < width && top < height ? top * width + left : 0;
}

function refine(
  level: InpaintLevel,
  previous: Field | undefined,
  finest: boolean,
  random: () => number,
  progress: (fraction: number) => void,
  shifts?: Int32Array,
): Field | undefined {
  const { width, height, holes, weight, rgba, texture } = level;
  const source = sources(level, finest);
  if (!source) return undefined;
  const { radius, valid, donors } = source;
  const anyDonor = () => donors[Math.floor(random() * donors.length)];
  if (previous) {
    const coarse = previous.level;
    for (const i of holes) {
      const p = ((i % width) >> 1) + (Math.floor(i / width) >> 1) * coarse.width;
      if (texture && coarse.texture) {
        texture[2 * i] = coarse.texture[2 * p];
        texture[2 * i + 1] = coarse.texture[2 * p + 1];
        // Enlarged coarse colors favor smooth patches even where the donor
        // had fine grain. Recover its actual pixels when the offset is valid.
        const donor = lifted(previous, i % width, Math.floor(i / width), width, height);
        if (donor && weight[donor] === KNOWN) {
          for (let c = 0; c < 3; c++) rgba[4 * i + c] = rgba[4 * donor + c];
          continue;
        }
      }
      for (let c = 0; c < 3; c++) rgba[4 * i + c] = coarse.rgba[4 * p + c];
    }
  } else seedFromRim(level);

  const side = 2 * radius + 1;
  const stride = holes.length > 150000 ? 3 : holes.length > 8000 ? 2 : 1;
  const step = texture ? Math.min(radius, radius === TEXTURE_RADIUS ? stride + 1 : stride) : stride;
  const cols = Math.ceil((width - side) / step) + 1,
    rows = Math.ceil((height - side) / step) + 1;
  const picks = new Int32Array(cols * rows);
  const centers = new Int32Array(cols * rows);
  const list = new Int32Array(cols * rows);
  const offsets = new Int32Array(side * side);
  const taps = new Float32Array(side * side);
  for (let y = -radius, k = 0; y <= radius; y++) {
    for (let x = -radius; x <= radius; x++, k++) {
      offsets[k] = x + width * y;
      taps[k] = 0.5 + 1 / (1 + 0.75 * (x * x + y * y));
    }
  }

  let count = 0;
  for (let row = 0; row < rows; row++) {
    const y = Math.min(height - 1 - radius, radius + row * step);
    for (let col = 0; col < cols; col++) {
      const x = Math.min(width - 1 - radius, radius + col * step);
      const i = y * width + x;
      let k = 0;
      while (k < offsets.length && weight[i + offsets[k]] !== HOLE) k++;
      if (k === offsets.length) continue;
      const id = row * cols + col;
      centers[id] = i;
      list[count++] = id;
      const pick = previous ? lifted(previous, x, y, width, height) : 0;
      picks[id] = valid[pick] ? pick : anyDonor();
    }
  }
  function distance(target: number, candidate: number, cutoff: number) {
    let error = 0;
    for (let k = 0; k < offsets.length; k++) {
      const i = target + offsets[k],
        p = 4 * i,
        q = 4 * (candidate + offsets[k]);
      const r = rgba[p] - rgba[q],
        g = rgba[p + 1] - rgba[q + 1],
        b = rgba[p + 2] - rgba[q + 2];
      let cost = r * r + g * g + b * b;
      if (texture) {
        const j = candidate + offsets[k];
        const dx = texture[2 * i] - texture[2 * j];
        const dy = texture[2 * i + 1] - texture[2 * j + 1];
        cost += 24 * (dx * dx + dy * dy);
      }
      error += cost * weight[i];
      if (error >= cutoff) break;
    }
    return error;
  }

  const votes = new Float32Array(rgba.length);
  const strengths = texture && new Float32Array(texture.length);
  const passes = !previous ? 10 : !finest ? 5 : holes.length > 150000 ? 3 : 4;
  for (let pass = 0; pass < passes; pass++) {
    const dir = pass % 2 ? -1 : 1;
    const final = finest && pass === passes - 1;
    for (let z = 0; z < count; z++) {
      const id = list[dir === 1 ? z : count - z - 1];
      const i = centers[id];
      let pick = picks[id],
        cost = distance(i, pick, Infinity);
      // Propagate a good match across a texture before searching randomly.
      for (let near = 0; near < 2 && cost > 0; near++) {
        const j = id - dir * (near ? cols : 1);
        const s = picks[j];
        if (!s || (!near && Math.floor(j / cols) !== Math.floor(id / cols))) continue;
        const candidate = s + i - centers[j];
        if (candidate === pick || !valid[candidate] || Math.abs((candidate % width) - (s % width)) > step) continue;
        const value = distance(i, candidate, cost);
        if (value < cost) {
          pick = candidate;
          cost = value;
        }
      }
      if (cost > 0) {
        const global = anyDonor();
        const value = distance(i, global, cost);
        if (value < cost) {
          pick = global;
          cost = value;
        }
        const span = Math.max(width, height);
        for (let m = previous && pass > 0 ? Math.min(32, span) : span >> 1; m >= 1; m >>= 1) {
          const x = (pick % width) + Math.floor(random() * (2 * m + 1)) - m;
          const y = Math.floor(pick / width) + Math.floor(random() * (2 * m + 1)) - m;
          const candidate = y * width + x;
          if (x < radius || x >= width - radius || !valid[candidate] || candidate === pick) continue;
          const score = distance(i, candidate, cost);
          if (score < cost) {
            pick = candidate;
            cost = score;
          }
        }
      }
      picks[id] = pick;
      // Average overlapping votes while searching. For the last pass take
      // one real source pixel so averaging doesn't wash out fine grain.
      const value = (weight[i] === HOLE ? 1 : 3) / (100 + cost / offsets.length);
      for (let k = 0; k < offsets.length; k++) {
        const t = i + offsets[k];
        if (weight[t] !== HOLE) continue;
        const p = 4 * t,
          s = 4 * (pick + offsets[k]),
          vote = value * taps[k];
        if (final) {
          if (vote <= votes[p + 3]) continue;
          if (shifts) shifts[t] = pick - i;
          votes[p] = rgba[s];
          votes[p + 1] = rgba[s + 1];
          votes[p + 2] = rgba[s + 2];
          votes[p + 3] = vote;
        } else {
          votes[p] += vote * rgba[s];
          votes[p + 1] += vote * rgba[s + 1];
          votes[p + 2] += vote * rgba[s + 2];
          if (texture && strengths) {
            const donor = pick + offsets[k];
            strengths[2 * t] += vote * texture[2 * donor];
            strengths[2 * t + 1] += vote * texture[2 * donor + 1];
          }
          votes[p + 3] += vote;
        }
      }
    }
    for (const i of holes) {
      const p = i * 4;
      const scale = final ? 1 : votes[p + 3];
      for (let c = 0; c < 3; c++) rgba[p + c] = votes[p + c] / scale;
      if (texture && strengths && !final) {
        for (let j = 2 * i; j <= 2 * i + 1; j++) {
          texture[j] = 0.75 * texture[j] + (0.25 * strengths[j]) / scale;
          strengths[j] = 0;
        }
      }
      votes[p] = votes[p + 1] = votes[p + 2] = votes[p + 3] = 0;
    }
    progress((pass + 1) / passes);
  }
  return { level, step, radius, cols, rows, centers, picks };
}

// Diffuse only the low-frequency seam across the repair. A large mismatch
// is likely a real edge, which would leave a streak if carried inward.
function blend({ width, rgba, weight, holes }: InpaintLevel) {
  const delta = new Float32Array(weight.length * 3);
  const interior = new Int32Array(holes.length);
  const offsets = [1, -1, width, -width];
  let count = 0;
  for (const i of holes) {
    let n = 0;
    const d = 4 * i;
    for (const offset of offsets) {
      const j = i + offset;
      if (weight[j] !== KNOWN || Math.abs((j % width) - (i % width)) > 1) continue;
      const p = 4 * j;
      if (
        Math.max(
          Math.abs(rgba[p] - rgba[d]),
          Math.abs(rgba[p + 1] - rgba[d + 1]),
          Math.abs(rgba[p + 2] - rgba[d + 2]),
        ) > 55
      )
        continue;
      for (let c = 0; c < 3; c++) delta[3 * i + c] += rgba[p + c] - rgba[d + c];
      n++;
    }
    if (n) {
      for (let c = 0; c < 3; c++) delta[3 * i + c] /= n;
    } else if (i >= width && i < weight.length - width && i % width !== 0 && i % width !== width - 1) {
      interior[count++] = i;
    }
  }
  const rounds = Math.max(10, Math.min(50, Math.round(1.5e7 / holes.length)));
  for (let q = 0; q < rounds; q++) {
    for (let a = 0; a < count; a++) {
      const i = 3 * interior[q % 2 ? a : count - a - 1];
      for (let j = i; j < i + 3; j++) {
        delta[j] +=
          1.67 * ((delta[j - 3] + delta[j + 3] + delta[j - 3 * width] + delta[j + 3 * width]) * 0.25 - delta[j]);
      }
    }
  }
  for (const i of holes) for (let c = 0; c < 3; c++) rgba[4 * i + c] += 0.7 * delta[3 * i + c];
}

// Fit the gradients on both sides of a patch seam. The screened Poisson
// solve works on corrections so equal offsets need no forcing term and
// unselected pixels stay fixed even at a transparent edge.
function blendGradients({ width, weight, holes, rgba }: InpaintLevel, shifts: Int32Array) {
  const residual = new Float32Array(3 * holes.length);
  const neighbors = new Uint8Array(holes.length);
  const delta = new Float32Array(3 * weight.length);
  const steps = [1, -1, width, -width];
  const known = (i: number, j: number) => weight[j] === KNOWN && Math.abs((i % width) - (j % width)) <= 1;
  for (let k = 0; k < holes.length; k++) {
    const i = holes[k];
    const a = i + shifts[i];
    for (const step of steps) {
      const j = i + step;
      if (!weight[j] || Math.abs((j % width) - (i % width)) > 1) continue;
      neighbors[k]++;
      if (weight[j] === HOLE && shifts[i] === shifts[j]) continue;
      const b = j + shifts[j];
      const fromA = known(a, a + step);
      const fromB = weight[j] === HOLE && known(b, b - step);
      if (!fromA && !fromB) continue;
      for (let c = 0; c < 3; c++) {
        let error = 0;
        if (fromA) error += rgba[4 * j + c] - rgba[4 * (a + step) + c];
        if (fromB) error += rgba[4 * (b - step) + c] - rgba[4 * i + c];
        residual[3 * k + c] += fromA && fromB ? error / 2 : error;
      }
    }
  }
  for (let pass = 0; pass < 20; pass++) {
    for (let v = 0; v < holes.length; v++) {
      const k = pass % 2 ? holes.length - 1 - v : v;
      const i = holes[k];
      const interior = i >= width && i < weight.length - width && i % width !== 0 && i % width !== width - 1;
      for (let c = 0; c < 3; c++) {
        const j = 3 * i + c;
        let sum = residual[3 * k + c];
        if (interior) {
          sum += delta[j - 3] + delta[j + 3] + delta[j + 3 * width] + delta[j - 3 * width];
        } else {
          for (const step of steps) {
            if (weight[i + step] === HOLE && Math.abs(((i + step) % width) - (i % width)) <= 1) {
              sum += delta[j + 3 * step];
            }
          }
        }
        delta[j] += 1.48 * (sum / (neighbors[k] + 0.08) - delta[j]);
      }
    }
  }
  for (const i of holes) for (let c = 0; c < 3; c++) rgba[4 * i + c] += delta[3 * i + c];
}

export function inpaint(
  { width, height, rgba, mask, seed = 123, method = "full" }: InpaintInput,
  progress: (fraction: number) => void = () => {},
): Uint8ClampedArray<ArrayBuffer> {
  let state = seed | 0 || 713;
  function random() {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 4294967296;
  }
  const output = new Uint8ClampedArray(rgba);
  const weight = new Uint8Array(width * height);
  for (let i = 0; i < weight.length; i++) {
    if (mask[i]) {
      weight[i] = HOLE;
      output[4 * i] = output[4 * i + 1] = output[4 * i + 2] = 0;
      output[4 * i + 3] = 255;
    } else if (rgba[4 * i + 3] === 255) weight[i] = KNOWN;
  }
  const base = level(width, height, output, weight);
  if (!base.holes.length || ramp(base)) {
    progress(1);
    return output;
  }
  const levels = pyramid(base, method !== "classic");
  progress(0.035);
  const total = levels.reduce((sum, _, k) => sum + 0.58 ** k, 0);
  let previous: Field | undefined;
  const shifts = method === "full" ? new Int32Array(weight.length) : undefined;
  let done = 0;
  for (let k = levels.length - 1; k >= 0; k--) {
    const share = 0.58 ** k / total;
    previous = refine(
      levels[k],
      previous,
      k === 0,
      random,
      (fraction) => progress(0.035 + 0.91 * (done + share * fraction)),
      k === 0 ? shifts : undefined,
    );
    done += share;
  }
  if (!previous) throw new Error(NEED_SOURCE);
  if (shifts) {
    blendGradients(base, shifts);
    continueLines(base);
  } else blend(base);
  progress(1);
  return output;
}
