import type { ReplacementFit } from "./canvasFile.ts";

interface Point {
  x: number;
  y: number;
}

interface Box extends Point {
  width: number;
  height: number;
}

export interface ImageScaling {
  width: number;
  height: number;
  fit: ReplacementFit;
  anchor: readonly [number, number];
  scaleX?: number;
  scaleY?: number;
}

/** Scale against the canvas first. The two percentages adjust the
 * resulting image independently, before alignment and translation. */
export function scaledImage(native: Pick<Box, "width" | "height">, frame: ImageScaling): Box {
  const { width: w, height: h } = native;
  const { width: cw, height: ch, fit, anchor, scaleX = 100, scaleY = 100 } = frame;
  const factor = fit === "crop" ? 1 : (fit === "fill" ? Math.max : Math.min)(cw / w, ch / h);
  const width = Math.max(1, Math.round(((fit === "stretch" ? cw : w * factor) * scaleX) / 100));
  const height = Math.max(1, Math.round(((fit === "stretch" ? ch : h * factor) * scaleY) / 100));
  const x = Math.floor((cw - width) * anchor[0]);
  const y = Math.floor((ch - height) * anchor[1]);
  return { x, y, width, height };
}

export function normalizeRotation(angle: number): number {
  return ((Math.round((angle % 360) * 100) + 36000) % 36000) / 100;
}

// A trace of cosine at a right angle would add a whole pixel when
// rounding a canvas's edges outwards.
export function rotationAxes(rotation = 0): { cos: number; sin: number } {
  switch (rotation % 360) {
    case 0:
      return { cos: 1, sin: 0 };
    case 90:
    case -270:
      return { cos: 0, sin: 1 };
    case 180:
    case -180:
      return { cos: -1, sin: 0 };
    case 270:
    case -90:
      return { cos: 0, sin: -1 };
  }
  const radians = (rotation * Math.PI) / 180;
  return { cos: Math.cos(radians), sin: Math.sin(radians) };
}

export function rotatePoint(point: Point, center: Point, rotation = 0): Point {
  const { cos, sin } = rotationAxes(rotation);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return { x: center.x + cos * dx - sin * dy, y: center.y + sin * dx + cos * dy };
}

// A quarter turn of an odd × even image would land between pixels.
// Round the horizontal and vertical half-sizes in opposite directions
// so the same placement works for intrinsic sizes in CSS.
export function rotationOffset(width: number, height: number, rotation = 0): Point {
  const shift = Math.abs(rotation % 180) === 90 ? ((width % 2) - (height % 2)) / 2 : 0;
  return { x: shift, y: shift };
}

/** Whole pixels touched by the turned box. Text pivots about its exact
 * layout center, even when an image would snap to the pixel grid. */
export function rotatedBox(box: Box, rotation = 0, snap = true): Box {
  const { cos, sin } = rotationAxes(rotation);
  const offset = snap ? rotationOffset(box.width, box.height, rotation) : { x: 0, y: 0 };
  const cx = box.x + box.width / 2 + offset.x;
  const cy = box.y + box.height / 2 + offset.y;
  const halfWidth = (Math.abs(cos) * box.width + Math.abs(sin) * box.height) / 2;
  const halfHeight = (Math.abs(sin) * box.width + Math.abs(cos) * box.height) / 2;
  const x = Math.floor(cx - halfWidth);
  const y = Math.floor(cy - halfHeight);
  return { x, y, width: Math.ceil(cx + halfWidth) - x, height: Math.ceil(cy + halfHeight) - y };
}
