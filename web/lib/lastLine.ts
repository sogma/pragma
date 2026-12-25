// What a new line on a canvas starts like: the last line drawn or restyled, on
// any canvas. It is kept as the text of a canvas that holds the line, so the
// format's own parser refuses what this version can't draw.
import type { CanvasLayer, CanvasShapeLayer } from "../../src/protocol/canvasFile.ts";
import { followed, isLine, type LineLayer, type LinePlace } from "./canvasLine.ts";

type Format = Pick<typeof import("../../src/protocol/canvasFile.ts"), "newCanvasHtml" | "parseCanvasFile">;

// Its opacity, blend mode, effects and adjustments belong to the one layer, as
// they do on any other shape.
const LOOK = ["color", "gradient", "stroke", "thickness", "lineStyle", "arrowheads"] as const;
type LineLook = Pick<CanvasShapeLayer, (typeof LOOK)[number]>;

const lookOf = (line: LineLayer) => Object.fromEntries(LOOK.map((key) => [key, line[key]])) as unknown as LineLook;

/** Whether the line looks another way than `was`, the layer in its place
 * before. Its gradient follows an end that moves, which is no new look. */
export function isRestyled(was: CanvasLayer | undefined, now: LineLayer): boolean {
  // An undone step can put another line there, and a file may hold no ids.
  if (!isLine(was) || was.id !== now.id || was.name !== now.name) return false;
  // Not its place: a change on an infinite canvas can shift every layer.
  if ((["width", "height", "direction"] as const).some((key) => was[key] !== now[key])) return false;
  return JSON.stringify(lookOf(was)) !== JSON.stringify(lookOf(now));
}

export function lastLineText(format: Format, line: LineLayer): string {
  const { x, y, width, height, direction } = line;
  const kept: LineLayer = {
    kind: "shape",
    name: "Line",
    shape: "line",
    opacity: 1,
    ...{ x, y, width, height, direction },
    ...lookOf(line),
  };
  return format.newCanvasHtml({ width, height, layers: [kept] }, "");
}

/** The line kept, or undefined for a plain one. */
export function readLastLine(format: Format, text: string): LineLayer | undefined {
  const read = text ? format.parseCanvasFile(text) : undefined;
  const line = read?.readOnly === undefined ? read?.layers[0] : undefined;
  return isLine(line) ? line : undefined;
}

/** What a new line at `place` takes from the last one, its gradient running
 * along it as it did there. */
export function lookAt(last: LineLayer, place: LinePlace): LineLook {
  return { ...lookOf(last), ...(last.gradient ? { gradient: followed(last, last.gradient, place) } : {}) };
}
