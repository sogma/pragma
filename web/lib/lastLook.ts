// What a new line or path on a canvas starts like: the last one restyled, on
// any canvas. Each is kept as the text of a canvas that holds it, so the
// format's own parser refuses what this version can't draw.
import type { CanvasLayer } from "../../src/protocol/canvasFile.ts";
import { isFilled } from "../../src/protocol/canvasShape.ts";
import { followed, isLine, type LineLayer, type LinePlace } from "./canvasLine.ts";
import { isPath, type PathLayer } from "./canvasPath.ts";

type Format = Pick<typeof import("../../src/protocol/canvasFile.ts"), "newCanvasHtml" | "parseCanvasFile">;

// Its opacity, blend mode, effects and adjustments belong to the one layer, as
// they do on any other shape.
const LOOK = {
  line: ["color", "gradient", "stroke", "thickness", "lineStyle", "arrowheads"],
  path: ["color", "gradient", "stroke"],
} as const;
export type LookLayer = LineLayer | PathLayer;
type Look<T extends LookLayer> = Pick<T, (typeof LOOK)[T["shape"]][number]>;

export const keepsLook = (layer: CanvasLayer | undefined): layer is LookLayer => isLine(layer) || isPath(layer);

/** What a new path takes from the last one. */
export const lookFrom = <T extends LookLayer>(layer: T) =>
  Object.fromEntries(LOOK[layer.shape].map((key) => [key, layer[key as keyof T]])) as unknown as Look<T>;

/** Whether the next one starts like `now`: it looks another way than `was`,
 * the layer in its place before. A line's gradient follows an end that moves,
 * which is no new look. */
export function isRestyled(was: CanvasLayer | undefined, now: LookLayer): boolean {
  // An undone step can put another layer there, and a file may hold no ids.
  if (!keepsLook(was) || was.shape !== now.shape || was.id !== now.id || was.name !== now.name) return false;
  // Not its place: a change on an infinite canvas can shift every layer.
  if ((["width", "height", "direction"] as const).some((key) => was[key] !== now[key])) return false;
  // One that draws nothing would start the next one unseen.
  if (!isFilled(now) && (!now.stroke || now.stroke.hidden)) return false;
  return JSON.stringify(lookFrom(was)) !== JSON.stringify(lookFrom(now));
}

export function lastText(format: Format, layer: LookLayer): string {
  const { x, y, width, height } = layer;
  const own = isLine(layer) ? { name: "Line", direction: layer.direction } : { name: "Path", path: layer.path };
  const kept = {
    kind: "shape",
    shape: layer.shape,
    opacity: 1,
    x,
    y,
    width,
    height,
    ...own,
    ...lookFrom(layer),
  } as const;
  return format.newCanvasHtml({ width, height, layers: [kept] }, "");
}

/** The one kept, or undefined for a plain one. */
export function readLast<T extends LookLayer>(
  format: Format,
  text: string,
  is: (layer: CanvasLayer | undefined) => layer is T,
): T | undefined {
  const read = text ? format.parseCanvasFile(text) : undefined;
  const layer = read?.readOnly === undefined ? read?.layers[0] : undefined;
  return is(layer) ? layer : undefined;
}

/** What a new line at `place` takes from the last one, its gradient running
 * along it as it did there. */
export function lookAt(last: LineLayer, place: LinePlace): Look<LineLayer> {
  return { ...lookFrom(last), ...(last.gradient ? { gradient: followed(last, last.gradient, place) } : {}) };
}
