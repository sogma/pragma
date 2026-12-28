// A gradient layer's gradient, or a shape's: its words in `data-gradient`, and
// the SVG element that draws it, the same in the file, on the stage and in the
// server's picture (docs/protocol.md's "Canvas layers"). A layer's has pixels
// of its own in that picture, since the SVG's come out rounded.

export const GRADIENT_TYPES = ["linear", "radial"] as const;
export type GradientType = (typeof GRADIENT_TYPES)[number];

/** A place in percent of the canvas, or of a shape's box, which may lie
 * outside it. */
export interface GradientPoint {
  x: number;
  y: number;
}

export interface GradientStop {
  /** `#rrggbb`. */
  color: string;
  /** 0 to 1. */
  opacity: number;
  /** Whole percent of the way from start to end. */
  place: number;
}

/** A linear one runs from `from` to `to`, never the same point; a radial one
 * is a circle around `from` that reaches `to`. */
export interface LayerGradient {
  type: GradientType;
  from: GradientPoint;
  to: GradientPoint;
  /** In rising order. Two at one place meet in a hard edge. */
  stops: readonly GradientStop[];
}

export const GRADIENT_STOPS = { min: 2, max: 16 } as const;

const NUMBER = String.raw`(-?(?:\d+(?:\.\d*)?|\.\d+))`;
const LINE = new RegExp(`^(${GRADIENT_TYPES.join("|")})${`\\s+${NUMBER}`.repeat(4)}$`);
const STOP = /^(#[0-9a-f]{6})\s+(\d+(?:\.\d*)?|\.\d+)\s+(\d+)$/i;

/** The gradient an attribute's text says, or undefined for one this host
 * can't draw. */
export function parseGradient(text: string): LayerGradient | undefined {
  const [line, ...rest] = text.split(",").map((part) => part.trim());
  const [, type, ...words] = LINE.exec(line) ?? [];
  if (!type || rest.length < GRADIENT_STOPS.min || rest.length > GRADIENT_STOPS.max) return undefined;
  const [fromX, fromY, toX, toY] = words.map(Number);
  if (![fromX, fromY, toX, toY].every((n) => Math.abs(n) <= Number.MAX_SAFE_INTEGER)) return undefined;
  if (fromX === toX && fromY === toY) return undefined;
  const stops: GradientStop[] = [];
  for (const part of rest) {
    const [, color, opacity, place] = STOP.exec(part) ?? [];
    if (!color || Number(opacity) > 1 || Number(place) > 100) return undefined;
    if (Number(place) < (stops.at(-1)?.place ?? 0)) return undefined;
    stops.push({ color: color.toLowerCase(), opacity: Number(opacity), place: Number(place) });
  }
  return { type: type as GradientType, from: { x: fromX, y: fromY }, to: { x: toX, y: toY }, stops };
}

/** A gradient as its attribute holds it. */
export function gradientText({ type, from, to, stops }: LayerGradient): string {
  const line = [from.x, from.y, to.x, to.y].map((n) => String(Number(n.toFixed(2))));
  return [[type, ...line].join(" "), ...stops.map(({ color, opacity, place }) => `${color} ${opacity} ${place}`)].join(
    ", ",
  );
}

/** The id its element takes in a box of this size. It holds every value that
 * changes the drawing, as a clip's does: shapes alike on one page may share
 * the first one's. */
export function gradientId(gradient: LayerGradient, { width, height }: { width: number; height: number }): string {
  // A point and a space apart, or 0.5 1 and 0 5.1 would share one.
  const words = `${gradientText(gradient)} ${width} ${height}`;
  return `gradient-${words.replaceAll(".", "_").replace(/[#,]/g, "").replaceAll(" ", "-")}`;
}

// Its line in the box's own pixels: in shares of the box, a circle would
// stretch to an oval and a line's bands lean.
function lineIn({ from, to }: LayerGradient, { width, height }: { width: number; height: number }) {
  const [x1, x2] = [from.x, to.x].map((x) => (x * width) / 100);
  const [y1, y2] = [from.y, to.y].map((y) => (y * height) / 100);
  return { x1, y1, x2, y2 };
}

/** The element a fill names. */
export function gradientMarkup(gradient: LayerGradient, size: { width: number; height: number }): string {
  const { type } = gradient;
  const { x1, y1, x2, y2 } = lineIn(gradient, size);
  const stops = gradient.stops
    .map(({ color, opacity, place }) => {
      const clear = opacity === 1 ? "" : ` stop-opacity="${opacity}"`;
      return `<stop offset="${place / 100}" stop-color="${color}"${clear}/>`;
    })
    .join("");
  const start = `id="${gradientId(gradient, size)}" gradientUnits="userSpaceOnUse"`;
  if (type === "radial") {
    return `<radialGradient ${start} cx="${x1}" cy="${y1}" r="${Math.hypot(x2 - x1, y2 - y1)}">${stops}</radialGradient>`;
  }
  return `<linearGradient ${start} x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}">${stops}</linearGradient>`;
}

/** What fills a line with the gradient's pixels in a box of this size, from
 * the column `left` of a row: RGBA from 0 to 255, not premultiplied and not
 * rounded, each worked out at its middle. */
export function gradientRows(
  gradient: LayerGradient,
  size: { width: number; height: number },
): (line: Float32Array, left: number, row: number) => void {
  const { type, stops } = gradient;
  const { x1, y1, x2, y2 } = lineIn(gradient, size);
  const [dx, dy] = [x2 - x1, y2 - y1];
  const squared = dx * dx + dy * dy;
  const places = stops.map(({ place }) => place / 100);
  const colors = stops.map(({ color, opacity }) => [
    ...[1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16)),
    opacity * 255,
  ]);
  return (line, left, row) => {
    const y = row + 0.5 - y1;
    // The stops at the pixel's place or before it. Of several at one place the
    // last counts.
    let passed = 0;
    for (let at = 0, x = left + 0.5 - x1; at < line.length; at += 4, x++) {
      const place = type === "radial" ? Math.sqrt((x * x + y * y) / squared) : (x * dx + y * dy) / squared;
      while (passed < places.length && places[passed] <= place) passed++;
      while (passed > 0 && places[passed - 1] > place) passed--;
      const before = colors[Math.max(0, passed - 1)];
      const after = colors[Math.min(colors.length - 1, passed)];
      const share = before === after ? 0 : (place - places[passed - 1]) / (places[passed] - places[passed - 1]);
      for (let c = 0; c < 4; c++) line[at + c] = before[c] + (after[c] - before[c]) * share;
    }
  };
}
