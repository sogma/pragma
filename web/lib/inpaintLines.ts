import { HOLE, type InpaintLevel, KNOWN } from "./inpaintPyramid.ts";

interface Direction {
  vertical: boolean;
  slope: number;
  alongCenter: number;
  acrossCenter: number;
  offset: number;
}

interface Profile {
  limit: Int32Array;
  rgb: Float64Array;
  valid: Uint8Array;
}

interface Match {
  direction: Direction;
  left: number;
  right: number;
  score: number;
}

interface Edge {
  index: number;
  contrast: number;
  score: number;
  color: number[];
}

function profile(size: number): Profile {
  return { limit: new Int32Array(size), rgb: new Float64Array(size * 3), valid: new Uint8Array(size) };
}

// Compare the same cross section at both ends of the gap. A patch already
// covers the hole, so opacity alone cannot rule out synthesized pixels.
function sample(
  { width, height, rgba, weight }: InpaintLevel,
  { vertical, slope, alongCenter, acrossCenter, offset }: Direction,
  { limit, rgb, valid }: Profile,
  sign: number,
  measure: boolean,
) {
  const alongSize = vertical ? height : width;
  const acrossSize = vertical ? width : height;
  const alongStep = vertical ? width : 1;
  const acrossStep = vertical ? 1 : width;
  let variation = 0,
    samples = 0,
    change = 0,
    neighbors = 0;
  if (!measure) {
    rgb.fill(0);
    valid.fill(0);
  }
  for (let q = 0; q < limit.length; q++) {
    if (limit[q] < 0 || limit[q] >= alongSize || (measure && !valid[q])) continue;
    const base = 3 * q;
    if (measure && valid[q - 1]) {
      for (let c = 0; c < 3; c++) change += Math.abs(rgb[base + c] - rgb[base - 3 + c]);
      neighbors += 3;
    }
    let count = 0;
    for (let depth = 2; depth <= 14; depth++) {
      const along = limit[q] + sign * depth;
      const across = acrossCenter + q - offset + slope * (along - alongCenter);
      const column = Math.floor(across),
        fraction = across - column;
      if (along < 0 || along >= alongSize || column < 0 || column >= acrossSize - 1) continue;
      const i = along * alongStep + column * acrossStep;
      if (weight[i] !== KNOWN || weight[i + acrossStep] !== KNOWN) continue;
      for (let c = 0; c < 3; c++) {
        const value = rgba[4 * i + c] * (1 - fraction) + rgba[4 * (i + acrossStep) + c] * fraction;
        if (measure) variation += Math.abs(value - rgb[base + c]);
        else rgb[base + c] += value;
      }
      count++;
    }
    if (measure) samples += 3 * count;
    else if (count >= 8) {
      for (let c = 0; c < 3; c++) rgb[base + c] /= count;
      valid[q] = 1;
    }
  }
  return { variation, samples, change, neighbors };
}

// A stripe has two edges of opposite polarity. Each must have the same
// color transition on both sides of the gap.
function pair(start: Profile, end: Profile, direction: Direction, best: Match | undefined) {
  const peaks: Edge[] = [];
  let first = 0;
  for (let q = 2; q < start.limit.length - 1; q++) {
    if (end.limit[q] - start.limit[q] < 5) continue;
    const left = q - 2,
      right = q + 1;
    if (!start.valid[left] || !start.valid[right] || !end.valid[left] || !end.valid[right]) continue;
    let contrast = 0,
      error = 0;
    const color = [];
    for (let c = 0; c < 3; c++) {
      const a = left * 3 + c,
        b = right * 3 + c;
      const from = start.rgb[b] - start.rgb[a],
        to = end.rgb[b] - end.rgb[a];
      contrast += from * to;
      color.push((from + to) / 2);
      error += (start.rgb[b] - end.rgb[b]) ** 2 + (start.rgb[a] - end.rgb[a]) ** 2;
    }
    if (contrast < 3 * 34 ** 2) continue;
    const strength = Math.sqrt(contrast / 3) - 0.4 * Math.sqrt(error / 6);
    if (strength < 24) continue;
    while (first < peaks.length && q - peaks[first].index > 52) first++;
    for (let j = first; j < peaks.length; j++) {
      const other = peaks[j];
      if (q - other.index < 4) break;
      let dot = 0;
      for (let c = 0; c < 3; c++) dot += other.color[c] * color[c];
      if (dot > -0.45 * Math.sqrt(contrast * other.contrast)) continue;
      const score = 0.7 * Math.min(strength, other.score) + 0.3 * Math.max(strength, other.score);
      if (!best || score > best.score) best = { direction, left: other.index, right: q, score };
    }
    peaks.push({ index: q, contrast, score: strength, color });
  }
  return best;
}

function project(
  { width, height, holes }: InpaintLevel,
  { vertical, slope, alongCenter, acrossCenter, offset }: Direction,
  start: Profile,
  end: Profile,
) {
  start.limit.fill(vertical ? height : width);
  end.limit.fill(-1);
  for (const i of holes) {
    const x = i % width,
      y = Math.floor(i / width);
    const along = vertical ? y : x,
      across = vertical ? x : y;
    const q = Math.round(across - acrossCenter - slope * (along - alongCenter)) + offset;
    start.limit[q] = Math.min(start.limit[q], along);
    end.limit[q] = Math.max(end.limit[q], along);
  }
}

function draw(
  { width, rgba, holes }: InpaintLevel,
  start: Profile,
  end: Profile,
  { direction, left, right }: Match,
  smooth: boolean,
) {
  const { vertical, slope, alongCenter, acrossCenter, offset } = direction;
  for (const i of holes) {
    const x = i % width,
      y = Math.floor(i / width);
    const along = vertical ? y : x,
      across = vertical ? x : y;
    const position = across - acrossCenter - slope * (along - alongCenter) + offset;
    const q = Math.floor(position),
      fraction = position - q;
    if (!start.valid[q] || !start.valid[q + 1] || !end.valid[q] || !end.valid[q + 1]) continue;
    // Only interpolate the whole gap on smooth ground. On texture, fade
    // back into the patch just outside the structure.
    const distance = Math.max(left - position, position - right);
    const amount = smooth ? 1 : Math.min(1, (8 - distance) / 4);
    if (amount <= 0) continue;
    const from = start.limit[q] * (1 - fraction) + start.limit[q + 1] * fraction - 8;
    const to = end.limit[q] * (1 - fraction) + end.limit[q + 1] * fraction + 8;
    const t = Math.min(1, Math.max(0, (along - from) / (to - from)));
    for (let c = 0; c < 3; c++) {
      const p = 3 * q + c;
      const a = start.rgb[p] * (1 - fraction) + start.rgb[p + 3] * fraction;
      const b = end.rgb[p] * (1 - fraction) + end.rgb[p + 3] * fraction;
      rgba[4 * i + c] = rgba[4 * i + c] * (1 - amount) + amount * (a * (1 - t) + b * t);
    }
  }
}

export function continueLines(level: InpaintLevel): void {
  const { width, height, holes, weight } = level;
  // Bound both the projection cost and the profile length. Even two tiny
  // disconnected marks can span the whole picture.
  if (holes.length < 36 || holes.length > 100_000) return;
  let left = width,
    right = 0,
    top = height,
    bottom = 0,
    rim = 0;
  for (const i of holes) {
    const x = i % width,
      y = Math.floor(i / width);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
    if (
      x === 0 ||
      x === width - 1 ||
      weight[i - 1] !== HOLE ||
      weight[i + 1] !== HOLE ||
      weight[i - width] !== HOLE ||
      weight[i + width] !== HOLE
    )
      rim++;
  }
  const span = Math.max(right - left, bottom - top);
  if (rim > 6000 || span > 768) return;
  const start = profile(2 * span + 12),
    end = profile(2 * span + 12);
  const x = (left + right) / 2,
    y = (top + bottom) / 2;
  let best: Match | undefined;
  function probe(vertical: boolean, slope: number) {
    // Transposing covers the steep directions. Refining past a diagonal
    // would exceed the bounds of the projected profile on a long gap.
    if (Math.abs(slope) > 1) return;
    const direction = {
      vertical,
      slope,
      alongCenter: vertical ? y : x,
      acrossCenter: vertical ? x : y,
      offset: span + 5,
    };
    project(level, direction, start, end);
    sample(level, direction, start, -1, false);
    sample(level, direction, end, 1, false);
    best = pair(start, end, direction, best);
  }
  for (const vertical of [true, false]) for (let i = -50; i <= 50; i++) probe(vertical, i / 50);
  if (!best) return;
  const coarse = best.direction;
  for (let i = -9; i <= 9; i++) probe(coarse.vertical, coarse.slope + i / 500);
  if (best.score < 55) return;
  const { direction } = best;
  probe(direction.vertical, direction.slope);
  const a = sample(level, direction, start, -1, true);
  const b = sample(level, direction, end, 1, true);
  if (!a.neighbors && !b.neighbors) return;
  const along = (a.variation + b.variation) / (a.samples + b.samples);
  const across = (a.change + b.change) / (a.neighbors + b.neighbors);
  // Reject chance matches in busy texture, even a strong pair that lies
  // among many similar stripes.
  if (best.score <= Math.max(8 * along, 5 * across) || across > 14) return;
  draw(level, start, end, best, along < 2 && across < 4);
}
