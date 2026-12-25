import { type AreaPoint, type AreaShape, outlinesOf } from "../../src/protocol/canvasArea.ts";
import { SOFT_SIDE, softArea, traceCover } from "./areaOutline.ts";

// A long, thin gesture can exceed the side limit without reaching the cell limit.
const MOST_CELLS = 12_000_000;
const LONGEST_SIDE = 32_768;

/** The area swept by a round brush of diameter `size`, in canvas pixels. */
export function brushArea(
  points: readonly AreaPoint[],
  size: number,
  bounds?: { width: number; height: number },
  hardness = 100,
): AreaShape | undefined {
  if (!points.length || size <= 0 || !Number.isFinite(size)) return undefined;
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of points) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return undefined;
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  const half = size / 2;
  const fits =
    !bounds || (left >= half && top >= half && right + half <= bounds.width && bottom + half <= bounds.height);
  if (hardness === 100 && fits && left === right && top === bottom) {
    return { kind: "ellipse", x: left - half, y: top - half, width: size, height: size };
  }
  left = Math.max(bounds ? 0 : -Infinity, Math.floor(left - half));
  top = Math.max(bounds ? 0 : -Infinity, Math.floor(top - half));
  right = Math.min(bounds?.width ?? Infinity, Math.ceil(right + half));
  bottom = Math.min(bounds?.height ?? Infinity, Math.ceil(bottom + half));
  const [across, down] = [right - left, bottom - top];
  if (across <= 0 || down <= 0) return undefined;

  // A one-pixel stroke can fall between pixel centers. Sample small brushes
  // more closely, and keep even a coarsened diagonal connected.
  const cell = Math.max(
    1 / Math.ceil(8 / size),
    Math.sqrt((across * down) / MOST_CELLS),
    Math.max(across, down) / (hardness < 100 ? SOFT_SIDE : LONGEST_SIDE),
  );
  // A straight stroke narrower than two cells would widen at this scale.
  // Move each half of the circle to the end it faces to keep its true width.
  if (hardness === 100 && fits && points.length === 2 && cell > half) {
    const [a, b] = points;
    const [outline] = outlinesOf({ kind: "ellipse", x: -half, y: -half, width: size, height: size });
    for (let i = 0; i < outline.length; i += 2) {
      const end = outline[i] * (b.x - a.x) + outline[i + 1] * (b.y - a.y) < 0 ? a : b;
      outline[i] += end.x;
      outline[i + 1] += end.y;
    }
    return { kind: "outlines", outlines: [outline] };
  }
  const width = Math.ceil(across / cell);
  const height = Math.ceil(down / cell);
  const radius = Math.max(1, half / cell);
  const cover = new Uint8Array(width * height);
  const local = ({ x, y }: AreaPoint) => ({ x: ((x - left) * width) / across, y: ((y - top) * height) / down });
  let a = local(points[0]);
  if (points.length === 1) capsule(cover, width, height, radius, hardness, a, a);
  for (let i = 1; i < points.length; i++) {
    const b = local(points[i]);
    capsule(cover, width, height, radius, hardness, a, b);
    a = b;
  }
  if (hardness < 100) {
    return softArea({ box: { x: left, y: top, width: across, height: down }, width, height, alpha: cover });
  }
  // A sliver at a clipped corner can lose every vertex when simplified.
  const outlines = traceCover(cover, width, height).filter((outline) => outline.length >= 6);
  if (!outlines.length) return undefined;
  // Simplifying an outline can tilt a clipped edge slightly into the
  // canvas. Keep the outer row of a hard stroke fully covered.
  const place = (at: number, cells: number, start: number, end: number, limit: number | undefined) => {
    if (!fits && start === 0 && at <= 0.5) return 0;
    if (!fits && end === limit && cells - at <= 0.5) return end;
    return Math.round((start + (at * (end - start)) / cells) * 100) / 100;
  };
  for (const outline of outlines) {
    for (let i = 0; i < outline.length; i += 2) {
      outline[i] = place(outline[i], width, left, right, bounds?.width);
      outline[i + 1] = place(outline[i + 1], height, top, bottom, bounds?.height);
    }
  }
  return { kind: "outlines", outlines };
}

function capsule(
  cover: Uint8Array,
  width: number,
  height: number,
  radius: number,
  hardness: number,
  from: AreaPoint,
  to: AreaPoint,
) {
  const [a, b] = from.y < to.y ? [from, to] : [to, from];
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = Math.hypot(dx, dy);
  const inverse = length ? 1 / (length * length) : 0;
  const fade = radius * (1 - hardness / 100);
  const outer = fade < 1 ? radius + 0.5 : radius;
  const inner = fade < 1 ? radius - 0.5 : radius - fade;

  // A horizontal cut meets either the straight side or a round cap.
  // The sign of the radius picks the right or left intersection.
  const side = (y: number, r: number) => {
    const offset = length ? (r * dx) / length : 0;
    if (y > a.y - offset && y < b.y - offset) return a.x + ((y - a.y) * dx + r * length) / dy;
    const end = y <= a.y - offset ? a : b;
    return end.x + Math.sign(r) * Math.sqrt(Math.max(0, r * r - (y - end.y) ** 2));
  };

  const last = Math.min(height, Math.ceil(b.y + outer));
  for (let row = Math.max(0, Math.floor(a.y - outer)); row < last; row++) {
    const y = row + 0.5;
    const start = row * width;
    const left = Math.max(0, Math.floor(side(y, -outer)));
    const right = Math.min(width, Math.ceil(side(y, outer)));
    if (left >= right) continue;
    let solid = right;
    let end = right;
    if (y >= a.y - inner && y <= b.y + inner) {
      solid = Math.max(left, Math.ceil(side(y, -inner)));
      end = Math.min(right, Math.floor(side(y, inner)));
    }
    // Only a pixel outside the solid core needs its distance. Crossing a stroke
    // again must leave the same edge, so keep the greater coverage.
    for (let x = left; x < right; x++) {
      if (x === solid && solid < end) {
        cover.fill(255, start + solid, start + end);
        x = end - 1;
        continue;
      }
      if (cover[start + x] === 255) continue;
      const px = x + 0.5 - a.x;
      const py = y - a.y;
      const t = Math.min(1, Math.max(0, (px * dx + py * dy) * inverse));
      const distance = Math.sqrt((px - t * dx) ** 2 + (py - t * dy) ** 2);
      if (distance >= outer) continue;
      const u = Math.min(1, (outer - distance) / (outer - inner));
      const strength = fade < 1 ? u : u * u * (3 - 2 * u);
      cover[start + x] = Math.max(cover[start + x], Math.round(strength * 255));
    }
  }
}
