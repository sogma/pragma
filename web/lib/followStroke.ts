// Follows a press that paints until it lets go: every place the pointer was,
// the ones between two frames included, drawn once a frame.
import type { BrushPoint, BrushStroke, PaintBox } from "./paint.ts";

export interface StrokeFollower {
  /** The stroke, or a promise of it while the image it paints on loads. */
  stroke: BrushStroke | Promise<BrushStroke | undefined>;
  /** Where the brush is on the canvas. */
  point(event: PointerEvent): BrushPoint;
  move(stroke: BrushStroke, point: BrushPoint): void;
  /** `live` has new pixels. */
  drawn(stroke: BrushStroke, changed: PaintBox): void;
  /** The press let go, or was dropped. No stroke when its image never loaded. */
  end(stroke: BrushStroke | undefined, keep: boolean): void;
}

/** Answers what drops the stroke. */
export function followStroke(event: PointerEvent, follower: StrokeFollower): () => void {
  let stroke: BrushStroke | undefined;
  let waiting: BrushPoint[] = [];
  let frame = 0;
  let done: "kept" | "dropped" | undefined;

  const draw = () => {
    frame = 0;
    const changed = stroke?.draw();
    if (stroke && changed) follower.drawn(stroke, changed);
  };
  const add = (each: PointerEvent) => {
    const point = follower.point(each);
    if (stroke) follower.move(stroke, point);
    else waiting.push(point);
  };
  const stop = () => {
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", drop);
    cancelAnimationFrame(frame);
  };
  const finish = () => {
    if (!done || !stroke) return;
    if (done === "kept") {
      stroke.lift();
      draw();
    }
    follower.end(stroke, done === "kept");
  };
  const move = (to: PointerEvent) => {
    if (to.pointerId !== event.pointerId) return;
    const between = to.getCoalescedEvents?.() ?? [];
    for (const each of between.length ? between : [to]) add(each);
    frame ||= requestAnimationFrame(draw);
  };
  const up = (last: PointerEvent) => {
    if (done || last.pointerId !== event.pointerId) return;
    done = "kept";
    stop();
    finish();
  };
  const drop = (last?: PointerEvent) => {
    if (done || (last && last.pointerId !== event.pointerId)) return;
    done = "dropped";
    stop();
    if (stroke) finish();
    else follower.end(undefined, false);
  };
  const begin = (ready: BrushStroke | undefined) => {
    if (done === "dropped") return;
    if (!ready) {
      done = "dropped";
      stop();
      follower.end(undefined, false);
      return;
    }
    stroke = ready;
    for (const point of waiting) follower.move(stroke, point);
    waiting = [];
    draw();
    finish();
  };

  window.addEventListener("pointermove", move);
  window.addEventListener("pointerup", up);
  window.addEventListener("pointercancel", drop);
  add(event);
  if (follower.stroke instanceof Promise) void follower.stroke.catch(() => undefined).then(begin);
  else begin(follower.stroke);
  return () => drop();
}
