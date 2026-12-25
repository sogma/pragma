// A canvas line by its two ends, which the pointer and its settings move. The
// file keeps the box they span and which way the line runs through it.
import type { CanvasShapeLayer } from "../../src/protocol/canvasFile.ts";
import type { LayerGradient } from "../../src/protocol/canvasGradient.ts";
import {
  type Arrowheads,
  LINE_DEFAULTS,
  type LineEnds,
  lineBetween,
  lineEnds,
  type Point,
} from "../../src/protocol/canvasLine.ts";
import { normalizeRotation } from "../../src/protocol/canvasTransform.ts";
import { firstLine, isFirstLine } from "./canvasGradient.ts";
import { boxToCanvas, canvasToBox, type LineEnd, snapLine, type TurnedBox } from "./canvasGradientLine.ts";

export type LineLayer = CanvasShapeLayer & { shape: "line" };
export const isLine = (layer: { kind?: string; shape?: string } | undefined): layer is LineLayer =>
  layer?.kind === "shape" && layer.shape === "line";

/** What moving an end sets. */
export type LineMove = LinePlace & Pick<CanvasShapeLayer, "gradient">;

/** What a layer keeps of a line's two ends. */
export type LinePlace = Pick<CanvasShapeLayer, "x" | "y" | "width" | "height" | "direction">;
export const isSamePlace = (one: LinePlace, other: LinePlace): boolean =>
  (["x", "y", "width", "height", "direction"] as const).every((key) => one[key] === other[key]);

/** Where the line starts and ends on the canvas, in whole pixels. */
export function endsOf(layer: LinePlace): LineEnds {
  const { from, to } = lineEnds(layer);
  return { from: { x: layer.x + from.x, y: layer.y + from.y }, to: { x: layer.x + to.x, y: layer.y + to.y } };
}

const turnOf = ({ from, to }: LineEnds) =>
  normalizeRotation((Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI);
const lengthOf = ({ from, to }: LineEnds) => Math.hypot(to.x - from.x, to.y - from.y);

/** The line as a level box turned to lie along it, `across` from edge to edge. */
export function lineBox(ends: LineEnds, across = 1): Required<TurnedBox> {
  const width = lengthOf(ends);
  const [x, y] = [(ends.from.x + ends.to.x) / 2, (ends.from.y + ends.to.y) / 2];
  return { x: x - width / 2, y: y - across / 2, width, height: across, rotation: turnOf(ends) };
}

/** Where an end lands as the pointer pulls it to `point`: on a whole pixel, on
 * the nearest eighth of a turn around `fixed` with `snap`, and no farther from
 * it than `most` either way. */
export function endAt(fixed: Point, point: Point, snap: boolean, most: number): Point {
  const to = snap ? snapLine(fixed, point) : point;
  // Rounded alike above and below 0, so a line at 45° stays at 45°.
  const whole = (by: number) => Math.sign(by) * Math.min(most, Math.round(Math.abs(by)));
  return { x: fixed.x + whole(to.x - fixed.x), y: fixed.y + whole(to.y - fixed.y) };
}

/** The box and direction between two ends, as a layer keeps them. The end is a
 * pixel to the right of a start in the same place. */
export function placeBetween({ from, to }: LineEnds): LinePlace {
  const box = lineBetween({ from, to }) ?? { ...from, width: 1, height: 1 };
  const direction = "direction" in box && box.direction !== LINE_DEFAULTS.direction ? box.direction : undefined;
  return { ...box, direction };
}

/** The line with one end put at `point`, its gradient still running along it as
 * it did. An end put on the other stops a pixel short of it. */
export function movedEnd(layer: LineLayer, end: LineEnd, point: Point): LineMove {
  const was = endsOf(layer);
  const other = was[end === "from" ? "to" : "from"];
  const short = { x: other.x + Math.sign(was[end].x - other.x), y: other.y + Math.sign(was[end].y - other.y) };
  const together = point.x === other.x && point.y === other.y;
  const box = placeBetween({ ...was, [end]: together ? short : point });
  return { ...box, ...(layer.gradient ? { gradient: followed(layer, layer.gradient, box) } : {}) };
}

/** A line's gradient, running along it at `box` as it did where it lies. */
export function followed(layer: LineLayer, gradient: LayerGradient, box: LinePlace): LayerGradient {
  const now = { ...layer, ...box };
  if (isFirstLine(gradient, layer)) return { ...gradient, ...firstLine(gradient.type, now) };
  const [along, onto] = [lineBox(endsOf(layer)), lineBox(endsOf(now))];
  const follow = (point: Point) => canvasToBox(now, boxToCanvas(onto, canvasToBox(along, boxToCanvas(layer, point))));
  const [from, to] = [follow(gradient.from), follow(gradient.to)];
  return from.x === to.x && from.y === to.y ? gradient : { ...gradient, from, to };
}

export const arrowheadsOf = ({ arrowheads }: Pick<CanvasShapeLayer, "arrowheads">): Arrowheads =>
  arrowheads ?? LINE_DEFAULTS.arrowheads;

/** How wide the line draws at its widest, heads included, and how long each
 * head is. An open one is half as wide again as the others. */
export function lineAcross(layer: LineLayer): { across: number; head: number } {
  const thickness = layer.thickness ?? LINE_DEFAULTS.thickness;
  const { start, end, size } = arrowheadsOf(layer);
  const head = (4 * thickness * size) / 100;
  const widths = [start, end].map((name) => (name === "none" ? 0 : name === "open" ? 1.5 * head : head));
  return { across: Math.max(thickness, ...widths), head };
}

/** Whether `point` is on the line, a head or their stroke, or within `slack`
 * of the line. A press between two dashes is on it too. */
export function isOnLine(layer: LineLayer, point: Point, slack: number): boolean {
  const ends = endsOf(layer);
  const length = lengthOf(ends);
  const [dx, dy] = [(ends.to.x - ends.from.x) / length, (ends.to.y - ends.from.y) / length];
  const [x, y] = [point.x - ends.from.x, point.y - ends.from.y];
  const [along, out] = [x * dx + y * dy, Math.abs(y * dx - x * dy)];
  const { stroke } = layer;
  const drawn = !stroke || stroke.hidden || stroke.position === "inside" ? 0 : stroke.width;
  const beside = stroke?.position === "center" ? drawn / 2 : drawn;
  const past = Math.max(slack, beside);
  if (along < -past || along > length + past) return false;
  if (out <= Math.max(slack, (layer.thickness ?? LINE_DEFAULTS.thickness) / 2 + beside)) return true;
  const { start, end } = arrowheadsOf(layer);
  const { across, head } = lineAcross(layer);
  const atHead = (start !== "none" && along <= head) || (end !== "none" && along >= length - head);
  return atHead && out <= across / 2 + beside;
}

/** The line's length and the way it runs, clockwise from the right. */
export const sayLine = (ends: LineEnds): string =>
  `${Math.round(lengthOf(ends))} px · ${Math.round(turnOf(ends)) % 360}°`;
