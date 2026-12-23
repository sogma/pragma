// The line a gradient runs along, drawn over the canvas while the Gradient tool
// is picked, with a handle at each end and one for each color stop beside it.
// The math is between a layer's box, where the file keeps the line, and the
// canvas, where a pointer draws it.
import { GRADIENT_STOPS, type GradientPoint, type GradientType } from "../../src/protocol/canvasGradient.ts";
import { rotatePoint } from "../../src/protocol/canvasTransform.ts";
import { type Stops, stopLayer } from "./canvasGradient.ts";
import { el } from "./dom.ts";

export type LineEnd = "from" | "to";

/** Both ends, in canvas pixels. */
export type GradientLine = Record<LineEnd, GradientPoint>;

/** What a press on the line takes: an end, a stop, or the line between them. */
export type LineGrip = { end: LineEnd } | { stop: number } | "line";

/** A layer's box as it is drawn, turned about its middle. */
export interface TurnedBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
}

const middle = ({ x, y, width, height }: TurnedBox) => ({ x: x + width / 2, y: y + height / 2 });

/** A place in percent of the box, in canvas pixels. */
export function boxToCanvas(box: TurnedBox, { x, y }: GradientPoint): GradientPoint {
  const flat = { x: box.x + (x * box.width) / 100, y: box.y + (y * box.height) / 100 };
  return rotatePoint(flat, middle(box), box.rotation);
}

/** A place on the canvas in percent of the box, to the two decimals the file
 * keeps. */
export function canvasToBox(box: TurnedBox, point: GradientPoint): GradientPoint {
  const flat = rotatePoint(point, middle(box), -(box.rotation ?? 0));
  const share = (distance: number, side: number) => Math.round((distance / side) * 10_000) / 100;
  return { x: share(flat.x - box.x, box.width), y: share(flat.y - box.y, box.height) };
}

/** Where the line from `fixed` to `point` ends once it lies on the nearest
 * eighth of a turn, level with the pointer along it. */
export function snapLine(fixed: GradientPoint, point: GradientPoint): GradientPoint {
  const [dx, dy] = [point.x - fixed.x, point.y - fixed.y];
  const eighth = Math.round(Math.atan2(dy, dx) / (Math.PI / 4));
  // Whole numbers, so a level line is exactly level.
  const x = [1, 1, 0, -1, -1, -1, 0, 1][(eighth + 8) % 8];
  const y = [0, 1, 1, 1, 0, -1, -1, -1][(eighth + 8) % 8];
  const along = (dx * x + dy * y) / (x * x + y * y);
  return { x: fixed.x + along * x, y: fixed.y + along * y };
}

/** Where `point` falls on the line, in percent of the way along it, and how far
 * beside it, in canvas pixels. */
export function alongLine({ from, to }: GradientLine, point: GradientPoint): { place: number; beside: number } {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const [px, py] = [point.x - from.x, point.y - from.y];
  const length = Math.hypot(dx, dy) || 1;
  return { place: ((px * dx + py * dy) / length ** 2) * 100, beside: Math.abs(px * dy - py * dx) / length };
}

const END_NAMES: Record<GradientType, Record<LineEnd, string>> = {
  linear: { from: "Start", to: "End" },
  radial: { from: "Center", to: "Edge" },
};

const NO_STOPS = { type: "linear", stops: [] } as const;

const SVG = "http://www.w3.org/2000/svg";

export function createGradientLine() {
  // Positioned in canvas pixels inside the zoomed viewport, as the selection's
  // outline is; canvas-gradient.css cancels the zoom for the line's width and
  // the handles.
  const element = el("div", "canvas-gradient-line");
  element.hidden = true;
  // An SVG, not a turned box: a browser rounds a box to whole canvas pixels,
  // which zoomed in lands the line beside its handles.
  const run = document.createElementNS(SVG, "svg");
  run.classList.add("canvas-gradient-run");
  run.setAttribute("aria-hidden", "true");
  // The light edge, the line over it, and the wider one a press lands on.
  const strokes = Array.from({ length: 3 }, () => document.createElementNS(SVG, "line"));
  const press = strokes[2];
  press.classList.add("canvas-gradient-press", "nopan");
  run.append(...strokes);
  const stopHandles: HTMLElement[] = [];
  const handles = { from: el("div", "canvas-handle nopan"), to: el("div", "canvas-handle nopan") };
  handles.from.dataset.end = "from";
  handles.to.dataset.end = "to";
  element.append(run, handles.from, handles.to);

  return {
    element,
    /** Draws `type`'s line with its stops, `current` the one selected, or hides
     * it. */
    show(line?: GradientLine, { type, stops }: { type: GradientType; stops: Stops } = NO_STOPS, current = 0): void {
      element.hidden = !line;
      if (!line) return;
      for (const end of ["from", "to"] as const) {
        const { x, y } = line[end];
        Object.assign(handles[end].style, { left: `${x}px`, top: `${y}px` });
        handles[end].dataset.tooltip = `${END_NAMES[type][end]} · Hold Shift for 45° steps`;
      }
      const ends = { x1: line.from.x, y1: line.from.y, x2: line.to.x, y2: line.to.y };
      for (const stroke of strokes) {
        for (const [name, value] of Object.entries(ends)) stroke.setAttribute(name, String(value));
      }
      press.classList.toggle("full", stops.length >= GRADIENT_STOPS.max);
      while (stopHandles.length < stops.length) {
        const handle = el("div", "canvas-gradient-stop nopan");
        stopHandles.push(handle);
        element.append(handle);
      }
      for (const extra of stopHandles.splice(stops.length)) extra.remove();
      const [dx, dy] = [line.to.x - line.from.x, line.to.y - line.from.y];
      element.style.setProperty("--canvas-gradient-turn", `${Math.atan2(dy, dx)}rad`);
      for (const [i, handle] of stopHandles.entries()) {
        const { color, place } = stops[i];
        handle.style.left = `${line.from.x + (dx * place) / 100}px`;
        handle.style.top = `${line.from.y + (dy * place) / 100}px`;
        handle.style.zIndex = String(stopLayer(stops, i));
        handle.style.setProperty("--tone", color);
        handle.classList.toggle("current", i === current);
        const remove = stops.length > GRADIENT_STOPS.min ? " · Pull it off the line to remove it" : "";
        handle.dataset.tooltip = `Stop ${i + 1}${remove}`;
      }
    },
    /** What a press on `target` takes. */
    gripAt(target: EventTarget | null): LineGrip | undefined {
      const end = (["from", "to"] as const).find((each) => handles[each] === target);
      if (end) return { end };
      const stop = stopHandles.indexOf(target as HTMLElement);
      if (stop >= 0) return { stop };
      return target === press && !press.classList.contains("full") ? "line" : undefined;
    },
  };
}
