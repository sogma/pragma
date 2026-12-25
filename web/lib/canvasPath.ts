// A canvas path layer by its points in canvas pixels, which the Pen tools and
// its settings move. The file keeps the box around the line and the line in
// percent of that.
import type { AreaShape } from "../../src/protocol/canvasArea.ts";
import type { CanvasShapeLayer } from "../../src/protocol/canvasFile.ts";
import {
  movedLine,
  type PathLine,
  type PathPlace,
  parsePath,
  pathBounds,
  pathText,
  withHandles,
} from "../../src/protocol/canvasPath.ts";
import { isFilled, isOpen } from "../../src/protocol/canvasShape.ts";
import { rotatePoint, rotationOffset } from "../../src/protocol/canvasTransform.ts";
import { goesAround, nearestOn, pathCorners } from "./pathEdit.ts";

export type PathLayer = CanvasShapeLayer & { shape: "path"; path: string };
export const isPath = (layer: { kind?: string; shape?: string } | undefined): layer is PathLayer =>
  layer?.kind === "shape" && layer.shape === "path";

/** What a layer keeps of a path's line. */
export type PathBox = Pick<PathLayer, "x" | "y" | "width" | "height" | "path">;

type Turned = Pick<PathLayer, "x" | "y" | "width" | "height"> & { rotation?: number };

const ORIGIN = { x: 0, y: 0 };

function turnedLine(line: PathLine, center: PathPlace, rotation: number): PathLine {
  if (!rotation) return line;
  const handle = (at?: PathPlace) => at && rotatePoint(at, ORIGIN, rotation);
  return {
    ...line,
    points: line.points.map((point) =>
      withHandles(rotatePoint(point, center, rotation), { in: handle(point.in), out: handle(point.out) }),
    ),
  };
}

// Where the box's corner and its middle are drawn, a quarter turn's shift onto
// whole pixels included.
function drawnBox({ x, y, width, height, rotation }: Turned) {
  const offset = rotationOffset(width, height, rotation);
  const corner = { x: x + offset.x, y: y + offset.y };
  return { corner, center: { x: corner.x + width / 2, y: corner.y + height / 2 } };
}

// The file's four decimals of a percent put a point a hair beside the whole
// pixel it was placed on.
const HAIR = 0.02;
const settled = (n: number) => (Math.abs(n - Math.round(n)) < HAIR ? Math.round(n) : n);

/** The layer's line where the canvas draws it. */
export function lineOf(layer: PathLayer): PathLine | undefined {
  const line = parsePath(layer.path);
  if (!line) return undefined;
  const { corner, center } = drawnBox(layer);
  const flat = movedLine(line, { x: layer.width / 100, y: layer.height / 100 }, corner);
  const { points, closed } = turnedLine(flat, center, layer.rotation ?? 0);
  return { closed, points: points.map((point) => ({ ...point, x: settled(point.x), y: settled(point.y) })) };
}

/** The box and the text that put a layer turned by `rotation` along `line`. */
export function boxAround(line: PathLine, rotation = 0): PathBox {
  const { left, top, right, bottom } = pathBounds(turnedLine(line, ORIGIN, -rotation));
  // A turned box's middle moves with its size, so its corner is rounded and the
  // line keeps its place inside: a pixel of room on each side holds that.
  const room = rotation ? 1 : 0;
  const from = { x: Math.floor(left + HAIR) - room, y: Math.floor(top + HAIR) - room };
  const size = {
    width: Math.max(1, Math.ceil(right - HAIR) - from.x + room),
    height: Math.max(1, Math.ceil(bottom - HAIR) - from.y + room),
  };
  const box = { ...from, ...size };
  if (rotation) {
    const center = rotatePoint({ x: from.x + size.width / 2, y: from.y + size.height / 2 }, ORIGIN, rotation);
    const offset = rotationOffset(size.width, size.height, rotation);
    box.x = Math.round(center.x - size.width / 2 - offset.x);
    box.y = Math.round(center.y - size.height / 2 - offset.y);
  }
  const { corner, center } = drawnBox({ ...box, rotation });
  const flat = turnedLine(line, center, -rotation);
  const scale = { x: 100 / size.width, y: 100 / size.height };
  return { ...box, path: pathText(movedLine(flat, scale, { x: -corner.x * scale.x, y: -corner.y * scale.y })) };
}

/** Whether `point` is on the path's color or its stroke, or within `slack` of
 * its line. */
export function isOnPath(layer: PathLayer, point: PathPlace, slack: number): boolean {
  const line = lineOf(layer);
  if (!line) return false;
  if (isFilled(layer) && goesAround(line, point)) return true;
  const { stroke } = layer;
  const wide = !stroke || stroke.hidden ? 0 : stroke.width;
  const beside = isOpen(layer) || stroke?.position === "center" ? wide / 2 : wide;
  return (nearestOn(line, point)?.away ?? Number.POSITIVE_INFINITY) <= Math.max(slack, beside);
}

/** What the path goes around as an area to select, an open one closed, held
 * inside a canvas of `size`; undefined for one that goes around nothing there. */
export function areaIn(line: PathLine, size?: { width: number; height: number }): AreaShape | undefined {
  let points = pathCorners({ ...line, closed: true });
  // One edge at a time: what lies past it is cut off along it.
  const cut = (axis: "x" | "y", at: number, keeps: (n: number) => boolean) => {
    points = points.flatMap((point, i) => {
      const before = points.at(i - 1) as PathPlace;
      if (keeps(point[axis]) === keeps(before[axis])) return keeps(point[axis]) ? [point] : [];
      const share = (at - before[axis]) / (point[axis] - before[axis]);
      const edge = { x: before.x + (point.x - before.x) * share, y: before.y + (point.y - before.y) * share };
      return keeps(point[axis]) ? [edge, point] : [edge];
    });
  };
  if (size) {
    for (const [axis, most] of [
      ["x", size.width],
      ["y", size.height],
    ] as const) {
      cut(axis, 0, (n) => n >= 0);
      cut(axis, most, (n) => n <= most);
    }
  }
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const spans = (each: number[]) => Math.max(...each) - Math.min(...each) >= 1;
  return points.length > 2 && spans(xs) && spans(ys) ? { kind: "polygon", points } : undefined;
}
