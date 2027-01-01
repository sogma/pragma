import { type ColorGrading, GRADING_RANGES, type GradingWheel } from "./colorGrading.ts";

const RED = 0.2126;
const GREEN = 0.7152;
const BLUE = 0.0722;
export const LUMA = [RED, GREEN, BLUE];
const unit = (x: number) => Math.min(1, Math.max(0, x));
function smooth(t: number): number {
  const x = unit(t);
  return x * x * (3 - 2 * x);
}

// A hue is a direction in the plane of constant luma. The wheel adds
// color even to a source whose saturation has been taken down to zero.
function ink({ hue, strength, luminance }: GradingWheel): number[] {
  const rgb = [0, 8, 4].map((i) => unit((Math.abs(((hue / 30 + i) % 12) - 6) - 2) / 2));
  const y = rgb[0] * RED + rgb[1] * GREEN + rgb[2] * BLUE;
  return [...rgb.map((v) => ((v - y) * strength) / 100), luminance / 100];
}

/** Rotation of the two chroma components about the original luma. */
export function gradingMatrix({ rotation }: ColorGrading): number[][] {
  const angle = (rotation * Math.PI) / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const rows: number[][] = [[], [], []];
  for (const [i, y] of LUMA.entries()) {
    const cr = ((i === 0 ? 1 : 0) - y) / (1 - RED);
    const cb = ((i === 2 ? 1 : 0) - y) / (1 - BLUE);
    const r = (1 - RED) * (cr * c + cb * s);
    const b = (1 - BLUE) * (cb * c - cr * s);
    rows[0].push(y + r);
    rows[1].push(y - (RED * r + BLUE * b) / GREEN);
    rows[2].push(y + b);
  }
  return rows;
}

/** For each whole input luma, three signed additions in unit RGB and the
 * factor on source chroma. The same weights give a range preview its gray. */
export function gradingTable(g: ColorGrading): Float32Array {
  const table = new Float32Array(256 * 4);
  const colors = GRADING_RANGES.map((key) => ink(g[key]));
  const warmth = g.temperature / 100;
  const tint = g.tint / 100;
  const cast = [0.18 * warmth + 0.14 * tint, -0.03 * warmth - 0.055 * tint, -0.23 * warmth + 0.13 * tint];
  const center = 0.5 - g.balance * 0.0026;
  const falloff = 0.06 + 0.003 * g.blending;
  const anchor = 0.5 + 0.4 * g.pivot;
  const preview = g.preview && GRADING_RANGES.indexOf(g.preview);
  for (let i = 0; i < 256; i++) {
    const y = i / 255;
    const x = y < center ? (y * 0.5) / center : 0.5 + (0.5 * (y - center)) / (1 - center);
    const shadow = 1 - smooth(0.5 + (x - 0.32) / (2 * falloff));
    const light = smooth(0.5 + (x - 0.68) / (2 * falloff));
    const weights = [shadow, 1 - shadow - light, light, 1];
    const at = i * 4;
    if (preview !== undefined) {
      table.fill(weights[preview], at, at + 3);
      continue;
    }
    const mix = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      for (let ch = 0; ch < 4; ch++) mix[ch] += weights[k] * colors[k][ch];
    }
    const room = Math.sqrt(4 * y * (1 - y));
    const lift = mix[3] * 0.47 * room * (mix[3] >= 0 ? 1 - y : y);
    const d = y - anchor;
    const edge = d < 0 ? anchor : 1 - anchor;
    const level = y + (g.contrast - 1) * d * (g.contrast > 1 ? 1 - Math.abs(d) / edge : 1);
    const offset = lift + (level - y) + g.black * (1 - level) ** 3;
    for (let ch = 0; ch < 3; ch++) table[at + ch] = offset + mix[ch] * 0.38 * room + cast[ch] * room * room;
    const saturation =
      shadow * g.shadows.saturation + weights[1] * g.midtones.saturation + light * g.highlights.saturation;
    table[at + 3] = (g.global.saturation * saturation) / 10000;
  }
  return table;
}

export function gradingRow(grade: ColorGrading, width: number) {
  const table = gradingTable(grade);
  const matrix = gradingMatrix(grade);
  const detail = grade.detail / 100;
  return (data: Float32Array | Uint8ClampedArray, at: number, blurredLuma?: Float32Array) => {
    for (let x = 0; x < width; x++, at += 4) {
      if (data[at + 3] === 0) continue;
      const r = data[at];
      const g = data[at + 1];
      const b = data[at + 2];
      const value = r * RED + g * GREEN + b * BLUE;
      const lo = Math.min(254, Math.floor(value));
      const j = 4 * lo;
      const t = value - lo;
      if (grade.preview) {
        const mask = table[j] + (table[j + 4] - table[j]) * t;
        data[at] = data[at + 1] = data[at + 2] = mask * 255;
        continue;
      }
      const saturation = table[j + 3] + (table[j + 7] - table[j + 3]) * t;
      const y = value / 255;
      const diff = blurredLuma ? (value - blurredLuma[x]) / 255 : 0;
      const local = (detail * 4 * y * (1 - y) * diff) / (1 + 25 * diff * diff);
      for (let ch = 0; ch < 3; ch++) {
        const row = matrix[ch];
        const rotated = r * row[0] + g * row[1] + b * row[2];
        const shift = table[j + ch] + (table[j + ch + 4] - table[j + ch]) * t;
        data[at + ch] = 255 * unit(y + saturation * ((rotated - value) / 255) + shift + local);
      }
    }
  };
}
