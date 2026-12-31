export type CurvePoint = readonly [input: number, output: number];
export const CURVE_CHANNELS = ["rgb", "r", "g", "b"] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];
export type Curves = Partial<Record<CurveChannel, readonly CurvePoint[]>>;
/** What each byte becomes, a table a channel. */
export type CurveTables = readonly [Uint8Array, Uint8Array, Uint8Array];
/** What each channel becomes at each whole input, unrounded. */
export type ChannelCurves = readonly [Float64Array, Float64Array, Float64Array];

export const MAX_CURVE_POINTS = 16;
export const IDENTITY_CURVE: readonly CurvePoint[] = [
  [0, 0],
  [255, 255],
];

export function isDefaultCurve(points: readonly CurvePoint[]): boolean {
  return points.length === 2 && points.every(([x, y], i) => x === i * 255 && x === y);
}

/** Settings a channel, as in `r(…) b(…)`: one or more, each of `names` at most
 * once. */
export function parseChannels<Channel extends string, T>(
  value: string,
  names: readonly Channel[],
  read: (settings: string) => T | undefined,
): Partial<Record<Channel, T>> | undefined {
  const channels: Partial<Record<Channel, T>> = {};
  let rest = value.trim();
  if (!rest) return undefined;
  while (rest) {
    const found = /^([a-z]+)\(([^)]*)\)(?:\s+|$)/.exec(rest);
    const channel = names.find((name) => name === found?.[1]);
    if (!found || channel === undefined || channels[channel] !== undefined) return undefined;
    const settings = read(found[2].trim());
    if (settings === undefined) return undefined;
    channels[channel] = settings;
    rest = rest.slice(found[0].length);
  }
  return channels;
}

export function parseCurves(value: string): Curves | undefined {
  return parseChannels(value, CURVE_CHANNELS, (settings) => {
    const pairs = settings.split(",", MAX_CURVE_POINTS + 1);
    if (pairs.length < 2 || pairs.length > MAX_CURVE_POINTS) return undefined;
    const points: CurvePoint[] = [];
    for (const pair of pairs) {
      const match = /^(\d+)\s+(\d+)$/.exec(pair.trim());
      if (!match) return undefined;
      const x = Number(match[1]);
      const y = Number(match[2]);
      if (x > 255 || y > 255 || x <= (points.at(-1)?.[0] ?? -1)) return undefined;
      points.push([x, y]);
    }
    return points;
  });
}

// A point on the diagonal still anchors its neighbors when they move.
// Only omit the untouched two-point line.
export function formatCurves(curves: Curves): string {
  const parts: string[] = [];
  for (const channel of CURVE_CHANNELS) {
    const points = curves[channel];
    if (!points || isDefaultCurve(points)) continue;
    parts.push(`${channel}(${points.map(([x, y]) => `${x} ${y}`).join(", ")})`);
  }
  return parts.join(" ") || "rgb(0 0, 255 255)";
}

// PCHIP uses a one-sided slope at either end. Limit it near a change
// of direction so a short segment can't push colors past its endpoints.
function endSlope(h: number, nextH: number, d: number, nextD: number): number {
  const slope = ((2 * h + nextH) * d - h * nextD) / (h + nextH);
  if (slope * d <= 0) return 0;
  return Math.abs(slope) > 3 * Math.abs(d) ? 3 * d : slope;
}

function tangents(points: readonly CurvePoint[]): number[] {
  const widths: number[] = [];
  const slopes: number[] = [];
  for (let i = 1; i < points.length; i++) {
    const h = points[i][0] - points[i - 1][0];
    widths.push(h);
    slopes.push((points[i][1] - points[i - 1][1]) / h);
  }
  if (points.length === 2) return [slopes[0], slopes[0]];
  const last = slopes.length - 1;
  const result = [endSlope(widths[0], widths[1], slopes[0], slopes[1])];
  for (let i = 1; i <= last; i++) {
    const before = slopes[i - 1];
    const after = slopes[i];
    const a = 2 * widths[i] + widths[i - 1];
    const b = widths[i] + 2 * widths[i - 1];
    result.push(before * after <= 0 ? 0 : (a + b) / (a / before + b / after));
  }
  result.push(endSlope(widths[last], widths[last - 1], slopes[last], slopes[last - 1]));
  return result;
}

/** The curve at each whole input, extended flat past either endpoint. */
export function curveSamples(points: readonly CurvePoint[]): Float64Array {
  const table = new Float64Array(256);
  const slopes = tangents(points);
  table.fill(points[0][1], 0, points[0][0]);
  for (let i = 1; i < points.length; i++) {
    const [left, low] = points[i - 1];
    const [right, high] = points[i];
    const width = right - left;
    const delta = high - low;
    const a = slopes[i - 1] * width;
    const b = slopes[i] * width;
    for (let x = left; x < right; x++) {
      const t = (x - left) / width;
      table[x] = low + t * (a + t * (3 * delta - 2 * a - b + t * (a + b - 2 * delta)));
    }
  }
  const [x, y] = points[points.length - 1];
  return table.fill(y, x);
}

/** The curve at `input`, which may lie between two whole ones: on the straight
 * line that joins them. */
export function curveAt(samples: Float64Array, input: number): number {
  const below = Math.floor(input);
  if (below >= 255) return samples[255];
  return samples[below] + (samples[below + 1] - samples[below]) * (input - below);
}

/** Samples as bytes, halves up. Working one out can put an exact half a few
 * ulps below the tie. */
export function roundSamples(samples: Float64Array): Uint8Array {
  return Uint8Array.from(samples, (value) => Math.round(value + 1e-12));
}

export function sampleCurve(points: readonly CurvePoint[]): Uint8Array {
  return roundSamples(curveSamples(points));
}

/** Each channel feeds the shared RGB mapping, with both steps in 8-bit sRGB. */
export function channelTables<T>(
  channels: Partial<Record<CurveChannel, T>>,
  identity: T,
  sample: (settings: T) => Uint8Array,
): CurveTables {
  const master = sample(channels.rgb ?? identity);
  const through = (settings?: T) => (settings === undefined ? master : sample(settings).map((value) => master[value]));
  return [through(channels.r), through(channels.g), through(channels.b)];
}

export function curveTables(curves: Curves): CurveTables {
  return channelTables(curves, IDENTITY_CURVE, sampleCurve);
}

/** What the channels go through in turn, unrounded: a curve of their own, then
 * the shared one. They can't be joined into one, which would run straight
 * where the second bends between two of the first's outputs. */
export function channelCurves<T>(
  { rgb, r, g, b }: Partial<Record<CurveChannel, T>>,
  identity: T,
  sample: (settings: T) => Float64Array,
): ChannelCurves[] {
  const turns: ChannelCurves[] = [];
  if (r || g || b) turns.push([sample(r ?? identity), sample(g ?? identity), sample(b ?? identity)]);
  if (rgb) {
    const shared = sample(rgb);
    turns.push([shared, shared, shared]);
  }
  return turns;
}

export function isIdentityTables(tables: CurveTables): boolean {
  return tables.every((table) => table.every((value, input) => value === input));
}
