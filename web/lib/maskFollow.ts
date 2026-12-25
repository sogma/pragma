// Where a mask linked to its layer goes as the layer is moved, scaled or
// turned: it keeps its place on the layer.
import type { LayerMask } from "../../src/protocol/canvasMask.ts";
import { normalizeRotation, rotatePoint } from "../../src/protocol/canvasTransform.ts";
import type { MarkBox } from "./canvasChangeMarks.ts";

const middle = ({ x, y, width, height }: Pick<LayerMask, "x" | "y" | "width" | "height">) => ({
  x: x + width / 2,
  y: y + height / 2,
});

/** The mask after its layer's drawn box went from `was` to `now`. A mask
 * turned apart from a layer that is stretched keeps its corners square, which
 * is as near as a box comes. */
export function followBox(mask: LayerMask, was: MarkBox, now: MarkBox): LayerMask {
  if (was.width === now.width && was.height === now.height && was.rotation === now.rotation) {
    return { ...mask, x: mask.x + Math.round(now.x - was.x), y: mask.y + Math.round(now.y - was.y) };
  }
  const across = was.width > 0 ? now.width / was.width : 1;
  const down = was.height > 0 ? now.height / was.height : 1;
  const apart = (((mask.rotation ?? 0) - was.rotation) * Math.PI) / 180;
  const [along, over] = [Math.cos(apart) ** 2, Math.sin(apart) ** 2];
  const width = Math.max(1, Math.round(mask.width * Math.sqrt(across ** 2 * along + down ** 2 * over)));
  const height = Math.max(1, Math.round(mask.height * Math.sqrt(across ** 2 * over + down ** 2 * along)));
  const [from, to, own] = [middle(was), middle(now), middle(mask)];
  const held = rotatePoint({ x: own.x - from.x, y: own.y - from.y }, { x: 0, y: 0 }, -was.rotation);
  const moved = rotatePoint({ x: held.x * across, y: held.y * down }, { x: 0, y: 0 }, now.rotation);
  return {
    ...mask,
    x: Math.round(to.x + moved.x - width / 2),
    y: Math.round(to.y + moved.y - height / 2),
    width,
    height,
    rotation: normalizeRotation((mask.rotation ?? 0) + now.rotation - was.rotation) || undefined,
  };
}
