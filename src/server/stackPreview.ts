import type { Effects, PictureStack, StackMask } from "../protocol/pictureStack.ts";
import { type Rect, sizeOf } from "./pixels.ts";
import type { Turn } from "./rotateLayer.ts";

export const CANVAS_PREVIEW_EDGE = 480;

export interface LayerLayout {
  box: Rect;
  /** The uncropped box that anchors Film and the vignette. */
  frame: Rect;
  turn?: Turn;
  native?: { width: number; height: number };
}

// Resolve text wrapping, vector strokes and image fit in canvas pixels.
// Shrink the resulting boxes before rasterization so the compositor and
// encoder only handle the pixels the card needs.
export function stackPreview({ width, height }: PictureStack, preview: boolean) {
  const scale = preview ? Math.min(1, CANVAS_PREVIEW_EDGE / Math.max(width, height)) : 1;
  const pixel = (v: number) => Math.round(v * scale);
  const side = (v: number) => (scale === 1 ? v : Math.max(1, pixel(v)));
  const point = ({ x, y }: { x: number; y: number }) => ({ x: x * scale, y: y * scale });

  // Round shared edges together so adjoining layers leave no seam.
  function box(rect: Rect): Rect {
    const left = pixel(rect.left);
    const top = pixel(rect.top);
    return { left, top, right: Math.max(left + 1, pixel(rect.right)), bottom: Math.max(top + 1, pixel(rect.bottom)) };
  }

  function source<T extends LayerLayout>(value: T) {
    if (scale === 1) return value;
    const { turn } = value;
    return {
      ...value,
      box: box(value.box),
      frame: box(value.frame),
      native: value.native ?? sizeOf(value.box),
      turn: turn && { ...turn, center: point(turn.center), offset: point(turn.offset) },
    };
  }

  function mask(value: StackMask): StackMask {
    if (scale === 1) return value;
    const { x, y, width, height } = value;
    const rect = box({ left: x, top: y, right: x + width, bottom: y + height });
    return { ...value, x: rect.left, y: rect.top, ...sizeOf(rect), blur: pixel(value.blur) };
  }

  function effects(value?: Effects): Effects | undefined {
    if (!value || scale === 1) return value;
    const { blur, innerGlow, stroke, outerGlow, shadow } = value;
    const scaled: Effects = {};
    if (blur) scaled.blur = { ...blur, radius: pixel(blur.radius) };
    if (innerGlow) scaled.innerGlow = { ...innerGlow, size: side(innerGlow.size) };
    if (stroke) scaled.stroke = { ...stroke, width: side(stroke.width) };
    if (outerGlow) scaled.outerGlow = { ...outerGlow, size: side(outerGlow.size) };
    if (shadow) scaled.shadow = { ...shadow, x: pixel(shadow.x), y: pixel(shadow.y), blur: pixel(shadow.blur) };
    return scaled;
  }

  return { width: side(width), height: side(height), scale, source, mask, effects };
}
