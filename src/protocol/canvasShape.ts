// A canvas shape layer's outline and the SVG that draws it: the same markup
// in the file, on the stage and in the server's picture, so a stroke lies
// alike in all three (docs/protocol.md's "Canvas layers").

export const SHAPES = ["rectangle", "ellipse", "triangle", "polygon", "star"] as const;
export type ShapeName = (typeof SHAPES)[number];

/** A rectangle's corner radii in pixels, clockwise from the top left. */
export type CornerRadii = readonly [number, number, number, number];

/** A shape filling a box. A setting at its default is absent. */
export interface CanvasShape {
  shape: ShapeName;
  width: number;
  height: number;
  /** `#rrggbb`, or `none` for a shape with no fill. */
  color: string;
  /** A rectangle's. */
  cornerRadii?: CornerRadii;
  /** A polygon's. */
  sides?: number;
  /** A star's. */
  points?: number;
  /** How far a star's inner corners lie from its middle, in percent of its
   * points' distance. */
  innerRadius?: number;
}

export type ShapeSetting = "cornerRadii" | "sides" | "points" | "innerRadius";

export const SHAPE_DEFAULTS = {
  color: "#000000",
  cornerRadii: [0, 0, 0, 0],
  sides: 6,
  points: 5,
  innerRadius: 38,
} as const;

/** The least and the most a setting takes, each corner's radius on its own. */
export const SHAPE_LIMITS = {
  cornerRadii: { min: 0, max: Number.MAX_SAFE_INTEGER },
  sides: { min: 3, max: 100 },
  points: { min: 3, max: 100 },
  innerRadius: { min: 1, max: 100 },
} as const;

/** What each shape sets besides its box and color. */
export const SHAPE_SETTINGS: Record<ShapeName, readonly ShapeSetting[]> = {
  rectangle: ["cornerRadii"],
  ellipse: [],
  triangle: [],
  polygon: ["sides"],
  star: ["points", "innerRadius"],
};

/** A stroke along a shape's outline. */
export interface ShapeStroke {
  width: number;
  color: string;
  position: "outside" | "center" | "inside";
}

interface Point {
  x: number;
  y: number;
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

const hasCorners = (shape: ShapeName) => shape !== "rectangle" && shape !== "ellipse";

/** The width over the height at which the shape is regular: a square, a
 * circle, or a polygon or star with equal sides. */
export function shapeProportion(shape: Omit<CanvasShape, "width" | "height" | "color">): number {
  if (!hasCorners(shape.shape)) return 1;
  const { width, height } = boundsOf(corners(shape));
  return width / height;
}

// A rectangle's outline. Radii that don't fit along a side all shrink by the
// same share. A square corner draws no arc and a side with no length no line,
// or the stroke's join there is a renderer's guess.
function rectanglePath({ width, height, cornerRadii }: Omit<CanvasShape, "color">): string {
  const set = cornerRadii ?? SHAPE_DEFAULTS.cornerRadii;
  const share = Math.min(
    1,
    width / (set[0] + set[1]),
    width / (set[3] + set[2]),
    height / (set[0] + set[3]),
    height / (set[1] + set[2]),
  );
  const [topLeft, topRight, bottomRight, bottomLeft] = set.map((radius) => radius * share);
  const [right, foot] = [width - bottomRight, height - bottomLeft];
  const line = (axis: "H" | "V", from: number, to: number) =>
    rounded(from) === rounded(to) ? "" : `${axis}${rounded(to)}`;
  const arc = (radius: number, x: number, y: number) =>
    radius ? `A${rounded(radius)} ${rounded(radius)} 0 0 1 ${rounded(x)} ${rounded(y)}` : "";
  return [
    `M${rounded(topLeft)} 0`,
    line("H", topLeft, width - topRight),
    arc(topRight, width, topRight),
    line("V", topRight, height - bottomRight),
    arc(bottomRight, right, height),
    line("H", right, bottomLeft),
    arc(bottomLeft, 0, foot),
    // Up to a square corner the closing line draws the side.
    topLeft ? line("V", foot, topLeft) : "",
    arc(topLeft, topLeft, 0),
    "Z",
  ].join("");
}

/** The outline as an SVG path, touching all four sides of its box. */
export function shapePath(shape: Omit<CanvasShape, "color">): string {
  const { width, height } = shape;
  if (shape.shape === "ellipse") {
    const arc = `A${rounded(width / 2)} ${rounded(height / 2)} 0 1 1`;
    const middle = rounded(height / 2);
    return `M0 ${middle}${arc} ${rounded(width)} ${middle}${arc} 0 ${middle}Z`;
  }
  if (shape.shape === "rectangle") return rectanglePath(shape);
  const points = corners(shape);
  const bounds = boundsOf(points);
  const placed = points.map(({ x, y }) => {
    const across = ((x - bounds.left) / bounds.width) * width;
    const down = ((y - bounds.top) / bounds.height) * height;
    return `${rounded(across)} ${rounded(down)}`;
  });
  return `M${placed.join("L")}Z`;
}

/** The farthest a stroke draws past the shape's box, in whole pixels. An SVG
 * miter ends at 4 times half the width of the line it joins. */
export function shapeReach(shape: Pick<CanvasShape, "shape">, stroke?: ShapeStroke): number {
  if (!stroke || stroke.position === "inside") return 0;
  const half = stroke.position === "outside" ? stroke.width : stroke.width / 2;
  return Math.ceil(half * (hasCorners(shape.shape) ? 4 : 1));
}

// A clip's id holds every value that changes it, as a filter's does: shapes
// alike on one page may share the first one's.
function clipId(shape: CanvasShape, { position, width }: ShapeStroke): string {
  const settings = SHAPE_SETTINGS[shape.shape].flatMap((setting) => shape[setting] ?? SHAPE_DEFAULTS[setting]);
  return ["shape", position, width, shape.shape, ...settings, shape.width, shape.height].join("-");
}

/** The SVG elements that draw the shape and a stroke along its outline, from
 * the box's top left corner. A line is centered on its path, so one outside
 * or inside is drawn twice as wide with the other half covered or cut off. */
export function shapeMarkup(shape: CanvasShape, stroke?: ShapeStroke): string {
  const path = shapePath(shape);
  const filled = shape.color !== "none";
  const fill = filled ? `<path d="${path}" fill="${shape.color}"/>` : "";
  if (!stroke) return fill;
  const { width, color, position } = stroke;
  const line = (wide: number, clip = "") =>
    `<path d="${path}" fill="none" stroke="${color}" stroke-width="${wide}"${clip}/>`;
  if (position === "center") return fill + line(width);
  if (position === "outside" && filled) return line(2 * width) + fill;
  const id = clipId(shape, stroke);
  const by = shapeReach(shape, stroke);
  const around = `M${-by} ${-by}H${shape.width + by}V${shape.height + by}H${-by}Z`;
  const kept = position === "inside" ? `<path d="${path}"/>` : `<path clip-rule="evenodd" d="${around}${path}"/>`;
  return `<clipPath id="${id}">${kept}</clipPath>${fill}${line(2 * width, ` clip-path="url(#${id})"`)}`;
}

/** The shape as a layer's element holds it. Its style is its own: the
 * stylesheet every canvas carries would change with a rule for it, and so
 * would every canvas at its next save. */
export function shapeElement(shape: CanvasShape, stroke?: ShapeStroke): string {
  const { width, height } = shape;
  return `<svg width="${width}" height="${height}" aria-hidden="true" style="display: block; overflow: visible">${shapeMarkup(shape, stroke)}</svg>`;
}

/** The shape as an SVG of its own, `shapeReach` larger than its box on each
 * side. */
export function shapeSvg(shape: CanvasShape, stroke?: ShapeStroke): string {
  const by = shapeReach(shape, stroke);
  const width = shape.width + 2 * by;
  const height = shape.height + 2 * by;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${-by} ${-by} ${width} ${height}">${shapeMarkup(shape, stroke)}</svg>`;
}
