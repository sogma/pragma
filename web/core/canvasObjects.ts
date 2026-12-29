// What is wrong with a 3D object's files or its picture, as its row, its
// settings and an export say it.
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import type { CanvasObjectLayer } from "../../src/protocol/canvasFile.ts";
import { type ObjectLight, snapshotMark } from "../../src/protocol/canvasObject.ts";

export type ObjectTrouble = "missing" | "missing picture" | "out of date";

export const OBJECT_TROUBLES: Record<ObjectTrouble, string> = {
  missing: "Missing",
  "missing picture": "Missing picture",
  "out of date": "Out of date",
};

/** Whether the object's picture was drawn from what the canvas and its model
 * hold now. A model with no digest can't be drawn, so it puts nothing out of
 * date. */
export function isOutOfDate(
  layer: CanvasObjectLayer,
  light: ObjectLight | undefined,
  model: Pick<CanvasLayerModel, "digest"> | undefined,
): boolean {
  return model?.digest !== undefined && layer.mark !== snapshotMark(layer, light, model.digest);
}

export function objectTrouble(
  layer: CanvasObjectLayer,
  light: ObjectLight | undefined,
  files: { model: CanvasLayerModel | undefined; hasPicture: boolean },
): ObjectTrouble | undefined {
  if (!files.model) return "missing";
  if (!files.hasPicture) return "missing picture";
  return isOutOfDate(layer, light, files.model) ? "out of date" : undefined;
}
