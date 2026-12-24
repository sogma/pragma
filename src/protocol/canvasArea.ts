// An area selected on a canvas, in its pixels: what the Marquee and Lasso
// tools draw and a fill is asked for.

export interface AreaPoint {
  x: number;
  y: number;
}

export interface AreaBox extends AreaPoint {
  width: number;
  height: number;
}

export type AreaShape = ({ kind: "rectangle" | "ellipse" } & AreaBox) | { kind: "polygon"; points: AreaPoint[] };

/** The smallest box the area fits in. */
export function areaBox(shape: AreaShape): AreaBox {
  if (shape.kind !== "polygon") return { x: shape.x, y: shape.y, width: shape.width, height: shape.height };
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { x, y } of shape.points) {
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}
