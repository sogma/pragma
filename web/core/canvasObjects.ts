// What the layers of a canvas that are drawn in 3D share: how each stands and is
// lit, and what is wrong with its file or its picture, as its row, its settings
// and an export say it.
import { extrusionOf, type LayerExtrusion } from "../../src/protocol/canvasExtrusion.ts";
import type { CanvasLayer, CanvasObjectLayer } from "../../src/protocol/canvasFile.ts";

type HeldIn3D = Pick<CanvasObjectLayer, "view" | "light" | "unlit" | "shine" | "groundShadow">;

/** An object holds its view and lighting directly. A solid keeps both in its
 * extrusion, even when switched off. */
export const heldIn3D = (layer: CanvasLayer): HeldIn3D | undefined =>
  layer.kind === "object" ? layer : extrusionOf(layer);

/** The fields of a layer that give it another view, light or ground shadow. */
export function setIn3D(
  layer: CanvasLayer,
  change: Partial<HeldIn3D>,
): Partial<HeldIn3D> | { extrusion: LayerExtrusion } {
  const extrusion = extrusionOf(layer);
  return extrusion ? { extrusion: { ...extrusion, ...change } } : change;
}

export type ObjectTrouble = "missing" | "missing picture" | "out of date";

export const OBJECT_TROUBLES: Record<ObjectTrouble, string> = {
  missing: "Missing",
  "missing picture": "Missing picture",
  "out of date": "Out of date",
};

/** Whether a picture with this mark was drawn from anything else than one drawn
 * now, which gets the mark `now`. With no file to read there is none, and
 * nothing is out of date. */
export const isOutOfDate = (mark: string | undefined, now: string | undefined): boolean =>
  now !== undefined && mark !== now;

export function objectTrouble(
  { mark }: { mark?: string },
  now: { hasFile: boolean; hasPicture: boolean; mark: string | undefined },
): ObjectTrouble | undefined {
  if (!now.hasFile) return "missing";
  if (!now.hasPicture) return "missing picture";
  return isOutOfDate(mark, now.mark) ? "out of date" : undefined;
}
