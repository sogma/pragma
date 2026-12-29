// A canvas shape layer's outline and the SVG that draws it: the same markup
// in the file, on the stage and in the server's picture, so a stroke lies
// alike in all three (docs/protocol.md's "Canvas layers").

import { shortDigest } from "./canonical.ts";
import { gradientId, gradientMarkup, type LayerGradient } from "./canvasGradient.ts";
import {
  type Arc,
  type Arrowheads,
  LINE_DEFAULTS,
  LINE_LIMITS,
  type LineSettings,
  lineOutline,
  outlineFrame,
  type Point,
} from "./canvasLine.ts";
import { parsePath, pathBounds, pathIn } from "./canvasPath.ts";

export const SHAPES = ["rectangle", "ellipse", "triangle", "polygon", "star", "line", "path"] as const;
export type ShapeName = (typeof SHAPES)[number];

/** A rectangle's corner radii in pixels, clockwise from the top left. */
export type CornerRadii = readonly [number, number, number, number];

/** A shape filling a box, or a line through one. A setting at its default is
 * absent. */
export interface CanvasShape extends LineSettings {
  shape: ShapeName;
  width: number;
  height: number;
  /** `#rrggbb`, or `none` for a shape with no fill. */
  color: string;
  /** Fills it in place of `color`, which stays for when it is taken off. */
  gradient?: LayerGradient;
  /** A rectangle's. */
  cornerRadii?: CornerRadii;
  /** Every corner's on a triangle, a polygon or a star, whose inner corners
   * count too, in pixels. */
  cornerRadius?: number;
  /** A polygon's. */
  sides?: number;
  /** A star's. */
  points?: number;
  /** How far a star's inner corners lie from its middle, in percent of its
   * points' distance. */
  innerRadius?: number;
  /** A path's line, as its attribute holds it: in percent of the box, so it
   * stretches with it. */
  path?: string;
}

export type ShapeSetting =
  "cornerRadii" | "cornerRadius" | "sides" | "points" | "innerRadius" | keyof LineSettings | "path";

export const SHAPE_DEFAULTS = {
  color: "#000000",
  cornerRadii: [0, 0, 0, 0],
  cornerRadius: 0,
  sides: 6,
  points: 5,
  innerRadius: 38,
  ...LINE_DEFAULTS,
  // A path always says its own.
  path: undefined,
} as const;

/** The least and the most a setting takes, each corner's radius on its own. */
export const SHAPE_LIMITS = {
  cornerRadii: { min: 0, max: Number.MAX_SAFE_INTEGER },
  cornerRadius: { min: 0, max: Number.MAX_SAFE_INTEGER },
  sides: { min: 3, max: 100 },
  points: { min: 3, max: 100 },
  innerRadius: { min: 1, max: 100 },
  thickness: LINE_LIMITS.thickness,
} as const;

/** What each shape sets besides its box and color. */
export const SHAPE_SETTINGS: Record<ShapeName, readonly ShapeSetting[]> = {
  rectangle: ["cornerRadii"],
  ellipse: [],
  triangle: ["cornerRadius"],
  polygon: ["sides", "cornerRadius"],
  star: ["points", "innerRadius", "cornerRadius"],
  line: ["direction", "thickness", "lineStyle", "arrowheads"],
  path: ["path"],
};

/** A stroke along a shape's outline. */
export interface ShapeStroke {
  width: number;
  color: string;
  position: "outside" | "center" | "inside";
}

const rounded = (n: number) => String(Math.round(n * 1000) / 1000);

// The corners of a triangle, polygon or star on a circle around 0, 0: a side
// flat at the foot, or a star's point at the top.
function corners({ shape, sides, points, innerRadius }: Omit<CanvasShape, "width" | "height" | "color">): Point[] {
  const star = shape === "star";
  const outer = star ? (points ?? SHAPE_DEFAULTS.points) : shape === "polygon" ? (sides ?? SHAPE_DEFAULTS.sides) : 3;
  const count = star ? outer * 2 : outer;
  const start = star ? -Math.PI / 2 : Math.PI / 2 + Math.PI / outer;
  const inner = (innerRadius ?? SHAPE_DEFAULTS.innerRadius) / 100;
  return Array.from({ length: count }, (_, i) => {
    const angle = start + (i * 2 * Math.PI) / count;
    const radius = star && i % 2 ? inner : 1;
    return { x: radius * Math.cos(angle), y: radius * Math.sin(angle) };
  });
}

function boundsOf(points: readonly Point[]) {
  const xs = points.map((point) => point.x);
  const ys = points.map((point) => point.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

/** Whether anything but a stroke is drawn. */
export const isFilled = ({ color, gradient }: Pick<CanvasShape, "color" | "gradient">) =>
  gradient !== undefined || color !== "none";

const hasSides = (shape: ShapeName) => shape === "triangle" || shape === "polygon" || shape === "star";

/** Whether the shape is a path with two ends, whose stroke has no outside or
 * inside to lie on. */
export const isOpen = ({ path }: Pick<CanvasShape, "path">) => path !== undefined && !path.endsWith("Z");

/** The width over the height at which the shape is regular: a square, a
 * circle, or a polygon or star with equal sides. */
export function shapeProportion(shape: Omit<CanvasShape, "width" | "height" | "color">): number {
  if (!hasSides(shape.shape)) return 1;
  const { width, height } = boundsOf(corners(shape));
  return width / height;
}

// The arcs that round each of `points` by its radius, each meeting both its
// edges. Corners that don't fit along an edge all shrink by the same share.
function roundedCorners(points: readonly Point[], radii: readonly number[]): Arc[] {
  const after = (i: number) => (i + 1) % points.length;
  const edges = points.map((point, i) => {
    const to = points[after(i)];
    const length = Math.hypot(to.x - point.x, to.y - point.y);
    return { length, x: (to.x - point.x) / length, y: (to.y - point.y) / length };
  });
  const turns = points.map((_, i) => {
    const [into, out] = [edges[(i + points.length - 1) % points.length], edges[i]];
    const turn = Math.atan2(into.x * out.y - into.y * out.x, into.x * out.x + into.y * out.y);
    // How far from the corner along each edge its arc starts.
    return { into, out, turn, cut: radii[i] * Math.tan(Math.abs(turn) / 2) };
  });
  const share = Math.min(1, ...edges.map(({ length }, i) => length / (turns[i].cut + turns[after(i)].cut)));
  return points.map(({ x, y }, i) => {
    const { into, out, turn } = turns[i];
    const cut = turns[i].cut * share;
    const radius = radii[i] * share;
    const start = { x: x - into.x * cut, y: y - into.y * cut };
    const side = Math.sign(turn) * radius;
    return {
      start,
      end: { x: x + out.x * cut, y: y + out.y * cut },
      middle: { x: start.x - into.y * side, y: start.y + into.x * side },
      radius,
      turn,
    };
  });
}

const placeOf = ({ x, y }: Point) => `${rounded(x)} ${rounded(y)}`;

// An arc or an edge with no length is left out, or the stroke's join there is
// a renderer's guess.
function arcsPath(arcs: readonly Arc[]): string {
  let path = "";
  let last = "";
  for (const arc of arcs) {
    const start = placeOf(arc.start);
    const end = placeOf(arc.end);
    const radius = rounded(arc.radius);
    if (start !== last) path += `${path ? "L" : "M"}${start}`;
    if (end !== start) path += `A${radius} ${radius} 0 0 ${arc.turn > 0 ? 1 : 0} ${end}`;
    last = end;
  }
  return `${path}Z`;
}

function cornerArcs(shape: Omit<CanvasShape, "color">): Arc[] {
  const { width, height } = shape;
  if (shape.shape === "rectangle") {
    const box = [
      { x: 0, y: 0 },
      { x: width, y: 0 },
      { x: width, y: height },
      { x: 0, y: height },
    ];
    return roundedCorners(box, shape.cornerRadii ?? SHAPE_DEFAULTS.cornerRadii);
  }
  const points = corners(shape);
  const bounds = boundsOf(points);
  const placed = points.map(({ x, y }) => ({
    x: ((x - bounds.left) / bounds.width) * width,
    y: ((y - bounds.top) / bounds.height) * height,
  }));
  return roundedCorners(
    placed,
    placed.map(() => shape.cornerRadius ?? SHAPE_DEFAULTS.cornerRadius),
  );
}

/** The outline as an SVG path, touching all four sides of its box but where a
 * rounded point ends short of one. A line's runs past the box by half its
 * thickness and by its heads, and a path's own line may. */
export function shapePath(shape: Omit<CanvasShape, "color">): string {
  const { width, height } = shape;
  if (shape.shape === "line") return lineOutline(shape).map(arcsPath).join("");
  if (shape.shape === "path") {
    const line = parsePath(shape.path ?? "");
    return line ? pathIn(line, shape) : "";
  }
  if (shape.shape !== "ellipse") return arcsPath(cornerArcs(shape));
  const arc = `A${rounded(width / 2)} ${rounded(height / 2)} 0 1 1`;
  const middle = rounded(height / 2);
  return `M0 ${middle}${arc} ${rounded(width)} ${middle}${arc} 0 ${middle}Z`;
}

// How far an outline turns from one straight step to the next. The widest
// stroke's far edge then strays from a true arc by a fraction of a pixel.
const STEP = Math.PI / 60;

function arcSteps({ start, middle, turn }: Arc, step = STEP): Point[] {
  const count = Math.ceil(Math.abs(turn) / step) || 1;
  const from = { x: start.x - middle.x, y: start.y - middle.y };
  return Array.from({ length: count + 1 }, (_, i) => {
    const cos = Math.cos((turn * i) / count);
    const sin = Math.sin((turn * i) / count);
    return { x: middle.x + from.x * cos - from.y * sin, y: middle.y + from.x * sin + from.y * cos };
  });
}

// Each step's point is where the edge faces its angle, so a flat ellipse has
// as many of them around its two tight ends as it needs there.
function ellipseSteps(width: number, height: number): Point[] {
  const [a, b] = [width / 2, height / 2];
  return Array.from({ length: Math.round((2 * Math.PI) / STEP) }, (_, i) => {
    const [cos, sin] = [Math.cos(i * STEP), Math.sin(i * STEP)];
    const reach = Math.hypot(a * cos, b * sin);
    return { x: a - (a * a * cos) / reach, y: b - (b * b * sin) / reach };
  });
}

// The outline as a line reaching `half` to each side follows it. Once that is
// over half the outline's own size, some browsers and the server turn the
// inner edge of an arc's line inside out and leave a hole. Short straight
// steps have joins that fill it. A narrower line keeps the arcs, which take
// far less of the file.
function strokePath(shape: CanvasShape, half: number): string {
  if (shape.shape === "line")
    return lineOutline(shape)
      .map((ring) => lineStrokePath(ring, half))
      .join("");
  const path = shapePath(shape);
  if (shape.shape === "path" || !path.includes("A")) return path;
  const steps =
    shape.shape === "ellipse"
      ? ellipseSteps(shape.width, shape.height)
      : cornerArcs(shape).flatMap((arc) => arcSteps(arc));
  const { width, height } = boundsOf(steps);
  return 2 * half <= Math.max(width, height) ? path : stepsPath(steps);
}

// Steps can be a hundredth of a pixel long, whose direction needs more decimals
// than a place does.
function stepsPath(steps: readonly Point[]): string {
  const places = steps.map(({ x, y }) => `${Number(x.toFixed(5))} ${Number(y.toFixed(5))}`);
  return `M${places.filter((place, i) => place !== places.at(i - 1)).join("L")}Z`;
}

// A head's or a dot's circle has the hole however long the line is. A dotted
// line has hundreds, so each takes no more steps than keep the stroke's far
// edge within a twentieth of a pixel of round.
function lineStrokePath(ring: readonly Arc[], half: number): string {
  if (!ring.some(({ radius }) => radius > 0 && radius < half)) return arcsPath(ring);
  return stepsPath(
    ring.flatMap((arc) => arcSteps(arc, Math.max(STEP, 2 * Math.acos(1 - 0.05 / Math.max(1, arc.radius + half))))),
  );
}

/** What the shape's fill lies in, in whole pixels from its box's corner: the
 * box, or a line's outline. */
export function shapeFrame(shape: Omit<CanvasShape, "color">): { x: number; y: number; width: number; height: number } {
  if (shape.shape === "line") return outlineFrame(lineOutline(shape));
  return { x: 0, y: 0, width: shape.width, height: shape.height };
}

// Those whose stroke is never a miter past half its width.
const ROUND = new Set<ShapeName>(["rectangle", "ellipse", "path"]);

/** The farthest the shape draws past its frame, in whole pixels: its stroke,
 * or a path's line that leaves its box. An SVG miter ends at 4 times half the
 * width of the line it joins. */
export function shapeReach(
  shape: Pick<CanvasShape, "shape" | "path" | "width" | "height">,
  stroke?: ShapeStroke,
): number {
  const past = pathPast(shape);
  if (!stroke || (stroke.position === "inside" && !isOpen(shape))) return Math.ceil(past);
  const half = stroke.position === "outside" && !isOpen(shape) ? stroke.width : stroke.width / 2;
  return Math.ceil(past + half * (ROUND.has(shape.shape) ? 1 : 4));
}

function pathPast({ path, width, height }: Pick<CanvasShape, "path" | "width" | "height">): number {
  const line = path === undefined ? undefined : parsePath(path);
  if (!line) return 0;
  const { left, top, right, bottom } = pathBounds(line);
  return Math.max(0, (Math.max(-left, right - 100) * width) / 100, (Math.max(-top, bottom - 100) * height) / 100);
}

/** A line's arrowheads in the order its attribute says them. */
export const arrowheadWords = ({ start, end, size }: Arrowheads) => [start, end, size] as const;

// A clip's id holds every value that changes it, as a filter's does: shapes
// alike on one page may share the first one's.
function clipId(shape: CanvasShape, { position, width }: ShapeStroke): string {
  const settings = SHAPE_SETTINGS[shape.shape].map((setting) => {
    const set = shape[setting] ?? SHAPE_DEFAULTS[setting];
    if (setting === "path") return shortDigest(shape.path ?? "");
    return typeof set === "object" ? ("start" in set ? arrowheadWords(set) : set).join("-") : set;
  });
  return ["shape", position, width, shape.shape, ...settings, shape.width, shape.height].join("-");
}

/** The SVG elements that draw the shape and a stroke along its outline, from
 * the box's top left corner. A line is centered on its path, so one outside
 * or inside is drawn twice as wide with the other half covered or cut off.
 *
 * The cut leaves a hairline of what lies beneath along the fill's edge, so an
 * outside line is cut only where the fill wouldn't hide it: none, or a
 * gradient with a clear stop.
 *
 * A path that crosses itself is filled wherever it goes around, which only a
 * mask can cut away: a clip would leave the parts it goes around twice. */
export function shapeMarkup(shape: CanvasShape, stroke?: ShapeStroke): string {
  const { gradient } = shape;
  const path = shapePath(shape);
  const paint = gradient ? `url(#${gradientId(gradient, shape)})` : shape.color;
  const filled = isFilled(shape) ? `<path d="${path}" fill="${paint}"/>` : "";
  const fill = gradient ? gradientMarkup(gradient, shape) + filled : filled;
  if (!stroke) return fill;
  const { width, color } = stroke;
  const position = isOpen(shape) ? "center" : stroke.position;
  const isPath = shape.shape === "path";
  const ends = isPath ? ' stroke-linecap="round" stroke-linejoin="round"' : "";
  const along = (wide: number, cut = "") =>
    `<path d="${strokePath(shape, wide / 2)}" fill="none" stroke="${color}" stroke-width="${wide}"${ends}${cut}/>`;
  if (position === "center") return fill + along(width);
  const opaque = gradient ? gradient.stops.every(({ opacity }) => opacity === 1) : filled;
  if (position === "outside" && opaque) return along(2 * width) + fill;
  const id = clipId(shape, stroke);
  const by = shapeReach(shape, stroke);
  const { x, y, width: wide, height: high } = shapeFrame(shape);
  const around = `M${x - by} ${y - by}H${x + wide + by}V${y + high + by}H${x - by}Z`;
  if (isPath && position === "outside") {
    const box = `maskUnits="userSpaceOnUse" x="${x - by}" y="${y - by}" width="${wide + 2 * by}" height="${high + 2 * by}"`;
    const mask = `<mask id="${id}" ${box}><path fill="#ffffff" d="${around}"/><path d="${path}"/></mask>`;
    return `${mask}${fill}${along(2 * width, ` mask="url(#${id})"`)}`;
  }
  const kept = position === "inside" ? `<path d="${path}"/>` : `<path clip-rule="evenodd" d="${around}${path}"/>`;
  return `<clipPath id="${id}">${kept}</clipPath>${fill}${along(2 * width, ` clip-path="url(#${id})"`)}`;
}

/** The shape as a layer's element holds it. Its style is its own: the
 * stylesheet every canvas carries would change with a rule for it, and so
 * would every canvas at its next save. */
export function shapeElement(shape: CanvasShape, stroke?: ShapeStroke): string {
  const { width, height } = shape;
  return `<svg width="${width}" height="${height}" aria-hidden="true" style="display: block; overflow: visible">${shapeMarkup(shape, stroke)}</svg>`;
}

/** The whole drawing, including strokes and arrowheads outside the box.
 * Its center can differ from the layer's pivot. */
export function shapeViewport(shape: CanvasShape, stroke?: ShapeStroke) {
  const by = shapeReach(shape, stroke);
  const { x, y, width, height } = shapeFrame(shape);
  return { x: x - by, y: y - by, width: width + 2 * by, height: height + 2 * by };
}

/** The shape as an SVG of its own. */
export function shapeSvg(shape: CanvasShape, stroke?: ShapeStroke): string {
  const { x, y, width, height } = shapeViewport(shape, stroke);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}">${shapeMarkup(shape, stroke)}</svg>`;
}
