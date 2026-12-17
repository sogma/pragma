export type CurvePoint = readonly [input: number, output: number];
export const CURVE_CHANNELS = ["rgb", "r", "g", "b"] as const;
export type CurveChannel = (typeof CURVE_CHANNELS)[number];
export type Curves = Partial<Record<CurveChannel, readonly CurvePoint[]>>;
export type CurveTables = readonly [Uint8Array, Uint8Array, Uint8Array];

export const MAX_CURVE_POINTS = 16;
export const IDENTITY_CURVE: readonly CurvePoint[] = [
  [0, 0],
  [255, 255],
];

export function isDefaultCurve(points: readonly CurvePoint[]): boolean {
  return points.length === 2 && points.every(([x, y], i) => x === i * 255 && x === y);
}

export function parseChannels<T>(
  value: string,
  read: (settings: string) => T | undefined,
): Partial<Record<CurveChannel, T>> | undefined {
  const channels: Partial<Record<CurveChannel, T>> = {};
  let rest = value.trim();
  if (!rest) return undefined;
  while (rest) {
    const found = /^(rgb|r|g|b)\(([^)]*)\)(?:\s+|$)/.exec(rest);
    if (!found) return undefined;
    const channel = found[1] as CurveChannel;
    if (channels[channel] !== undefined) return undefined;
    const settings = read(found[2].trim());
    if (settings === undefined) return undefined;
    channels[channel] = settings;
    rest = rest.slice(found[0].length);
  }
  return channels;
}

export function parseCurves(value: string): Curves | undefined {
  return parseChannels(value, (settings) => {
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

/** The curve at each 8-bit input, extended flat past either endpoint. */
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

export function sampleCurve(points: readonly CurvePoint[]): Uint8Array {
  // Cubic evaluation can put an exact half a few ulps below the tie.
  return Uint8Array.from(curveSamples(points), (value) => Math.round(value + 1e-12));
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

export function isIdentityTables(tables: CurveTables): boolean {
  return tables.every((table) => table.every((value, input) => value === input));
}
