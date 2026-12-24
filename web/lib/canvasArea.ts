// The area a canvas's Marquee or Lasso tool selects, in canvas pixels, for a
// tool to act inside. Drawn over the stage at screen size, so its dashes stay
// one pixel at any zoom: each pan or zoom draws it again.
//
// A fixed canvas holds the area inside its edges; an infinite one doesn't.
import type { AreaShape, AreaPoint as Point } from "../../src/protocol/canvasArea.ts";

export type { Point };

export type AreaTool = "rectangle" | "ellipse" | "freehand" | "polygon";

export interface CanvasAreaDeps {
  // The pointer's place in canvas pixels, and a canvas point's on the stage.
  toCanvas(clientX: number, clientY: number): Point;
  toStage(point: Point): Point;
  zoom(): number;
  // The fixed canvas's size, or undefined for an infinite one.
  bounds(): { width: number; height: number } | undefined;
  // The area, or an outline under way, changed: at each step of a Marquee's
  // drag too.
  changed(): void;
  // Whether the Lasso waits for a press, which Alt would start straight.
  hearsAlt(): boolean;
  // Alt went down for the Lasso, or was let go.
  altHeld(held: boolean): void;
}

export interface CanvasArea {
  readonly element: SVGSVGElement;
  current(): AreaShape | undefined;
  // Selects `shape`, or nothing, in place of the area.
  set(shape: AreaShape | undefined): void;
  // `shape` as an SVG path in the stage's own pixels, where it lies now.
  pathOf(shape: AreaShape): string;
  // The area's width and height, in whole canvas pixels.
  size(): { width: number; height: number } | undefined;
  // A Lasso's or Polygon lasso's outline is under way, not yet closed.
  drawing(): boolean;
  // What draws that outline: the pointer, freehand; a straight side, while Alt
  // is held with the button down; clicks, while Alt alone holds it open; or
  // the Polygon lasso's clicks.
  outline(): "freehand" | "straight" | "held" | "polygon" | undefined;
  // The area is still being drawn: a press held down, or an outline under way.
  busy(): boolean;
  // Starts the tool's gesture from a left press on the stage.
  press(event: PointerEvent, tool: AreaTool): void;
  // Closes an outline under way, as a click on its first point does.
  finish(): void;
  // Drops an outline under way, else the area; false when there was neither.
  clear(): boolean;
  redraw(): void;
  dispose(): void;
}

const SVG = "http://www.w3.org/2000/svg";
// Screen pixels a press moves before it counts as a drag, and the reach of an
// outline's first point.
const CLICK = 4;
const CLOSE = 8;
// A freehand point lands once the pointer moves this far, in screen pixels.
const STEP = 1.5;

export function createCanvasArea(deps: CanvasAreaDeps): CanvasArea {
  const element = document.createElementNS(SVG, "svg");
  element.classList.add("canvas-area");
  element.setAttribute("aria-hidden", "true");
  const ground = document.createElementNS(SVG, "path");
  ground.classList.add("canvas-area-ground");
  const ants = document.createElementNS(SVG, "path");
  ants.classList.add("canvas-area-ants");
  const start = document.createElementNS(SVG, "circle");
  start.classList.add("canvas-area-start");
  start.setAttribute("r", "4.5");
  element.append(ground, ants, start);

  let area: AreaShape | undefined;
  // The outline under way: its points so far, and where the straight side that
  // follows the pointer ends. A Lasso's has that side only while Alt is held.
  let outline: { points: Point[]; side?: Point; tool: "freehand" | "polygon" } | undefined;
  let stopDrag: (() => void) | undefined;

  function clamp(point: Point): Point {
    const bounds = deps.bounds();
    if (!bounds) return point;
    return {
      x: Math.max(0, Math.min(bounds.width, point.x)),
      y: Math.max(0, Math.min(bounds.height, point.y)),
    };
  }

  const pointOf = (event: MouseEvent) => clamp(deps.toCanvas(event.clientX, event.clientY));

  // Half a pixel off, so a one-pixel line falls on one row of the screen.
  function screen(point: Point): string {
    const { x, y } = deps.toStage(point);
    return `${Math.round(x) + 0.5} ${Math.round(y) + 0.5}`;
  }

  function pathOf(shape: AreaShape): string {
    if (shape.kind === "polygon") return `M${shape.points.map(screen).join(" L")} Z`;
    const { x, y, width, height } = shape;
    if (shape.kind === "rectangle") {
      return `M${screen({ x, y })} L${screen({ x: x + width, y })} L${screen({ x: x + width, y: y + height })} L${screen({ x, y: y + height })} Z`;
    }
    const zoom = deps.zoom();
    const rx = (width / 2) * zoom;
    const ry = (height / 2) * zoom;
    const center = deps.toStage({ x: x + width / 2, y: y + height / 2 });
    const left = `${center.x - rx} ${center.y}`;
    const right = `${center.x + rx} ${center.y}`;
    return `M${left} A${rx} ${ry} 0 1 0 ${right} A${rx} ${ry} 0 1 0 ${left} Z`;
  }

  function redraw(): void {
    let d = "";
    if (outline) {
      const { points, side } = outline;
      d = `M${(side ? [...points, side] : points).map(screen).join(" L")}`;
    } else if (area) d = pathOf(area);
    element.style.display = d === "" ? "none" : "";
    ground.setAttribute("d", d);
    ants.setAttribute("d", d);
    start.style.display = outline?.side ? "" : "none";
    if (outline?.side) {
      const first = deps.toStage(outline.points[0]);
      start.setAttribute("cx", String(first.x));
      start.setAttribute("cy", String(first.y));
    }
  }

  function set(next: AreaShape | undefined): void {
    area = next;
    redraw();
    deps.changed();
  }

  function drag(
    event: PointerEvent,
    moved: (moveEvent: PointerEvent) => void,
    ended: (dragged: boolean, alt: boolean) => void,
  ): void {
    stopDrag?.();
    const from = { x: event.clientX, y: event.clientY };
    let dragged = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragged && Math.hypot(moveEvent.clientX - from.x, moveEvent.clientY - from.y) < CLICK) return;
      dragged = true;
      moved(moveEvent);
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      stopDrag = undefined;
    };
    const up = (upEvent: PointerEvent) => {
      stop();
      ended(dragged, upEvent.altKey);
    };
    const cancel = () => {
      stop();
      endOutline();
      set(undefined);
    };
    stopDrag = stop;
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  // Shift keeps it square, or round.
  function marquee(event: PointerEvent, kind: "rectangle" | "ellipse"): void {
    const anchor = pointOf(event);
    let shape: Extract<AreaShape, { kind: "rectangle" | "ellipse" }> | undefined;
    drag(
      event,
      (moveEvent) => {
        const to = deps.toCanvas(moveEvent.clientX, moveEvent.clientY);
        let width = to.x - anchor.x;
        let height = to.y - anchor.y;
        if (moveEvent.shiftKey) {
          const side = Math.max(Math.abs(width), Math.abs(height));
          width = Math.sign(width || 1) * side;
          height = Math.sign(height || 1) * side;
        }
        const a = clamp(anchor);
        const b = clamp({ x: anchor.x + width, y: anchor.y + height });
        shape = {
          kind,
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          width: Math.abs(b.x - a.x),
          height: Math.abs(b.y - a.y),
        };
        set(shape);
      },
      (dragged) => set(dragged && shape && shape.width >= 1 && shape.height >= 1 ? shape : undefined),
    );
  }

  // While Alt is held the Lasso draws as the Polygon lasso does: a straight
  // side follows the pointer, button down or not, and a click adds a corner.
  // Alt let go with the button down goes on freehand from that side's end;
  // with it up, the outline closes.
  function freehand(event: PointerEvent): void {
    let last = { x: event.clientX, y: event.clientY };
    drag(
      event,
      (moveEvent) => {
        holdAlt(moveEvent.altKey);
        if (!outline || outline.side) return;
        if (Math.hypot(moveEvent.clientX - last.x, moveEvent.clientY - last.y) < STEP) return;
        last = { x: moveEvent.clientX, y: moveEvent.clientY };
        outline.points.push(pointOf(moveEvent));
        redraw();
      },
      (dragged, held) => {
        straighten(held);
        holdAlt(held);
        if (!held) {
          finish();
          return;
        }
        // A side drawn with the button down ends where it lifts.
        const side = outline?.side;
        if (dragged && side && !onLast(side)) corner(side);
        deps.changed();
      },
    );
  }

  // Starts the Lasso's straight side at its last point, or keeps it as drawn
  // and goes on without one.
  function straighten(on: boolean): void {
    if (outline?.tool !== "freehand" || on === (outline.side !== undefined)) return;
    const { points, side } = outline;
    const last = points[points.length - 1];
    if (side && side !== last) points.push(side);
    outline.side = on ? last : undefined;
    redraw();
    deps.changed();
  }

  // Alt down, from a press on the canvas or while the Lasso waits for one.
  let alt = false;
  function holdAlt(on: boolean): void {
    if (alt === on) return;
    alt = on;
    if (on || stopDrag) straighten(on);
    else if (outline?.tool === "freehand") finish();
    deps.altHeld(on);
  }

  // Another window taking the keyboard counts as letting go of Alt, since the
  // key's own event goes there.
  //
  // On Windows, Alt pressed and let go moves focus to the browser's menu, so
  // both events are held back until the key is up, even once a click on the
  // first point has closed the outline.
  const keyDown = (event: KeyboardEvent) => {
    const drawing = outline?.tool === "freehand";
    if (event.key === "Alt" && (alt || drawing || deps.hearsAlt())) {
      event.preventDefault();
      holdAlt(true);
    }
    // The pane's own Escape takes no modifier.
    if (event.key !== "Escape" || !event.altKey || !drawing) return;
    event.preventDefault();
    clear();
  };
  const keyUp = (event: KeyboardEvent) => {
    if (!alt || (event.altKey && event.key !== "Alt")) return;
    event.preventDefault();
    holdAlt(false);
  };
  const blurred = () => holdAlt(false);
  window.addEventListener("keydown", keyDown);
  window.addEventListener("keyup", keyUp);
  window.addEventListener("blur", blurred);

  // How far apart two points lie, in screen pixels.
  function apart(one: Point, other: Point): number {
    const a = deps.toStage(one);
    const b = deps.toStage(other);
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function onLast(point: Point): boolean {
    return outline !== undefined && apart(point, outline.points[outline.points.length - 1]) < CLICK;
  }

  // Each click adds a corner; a click on the first one closes it.
  function corner(point: Point): void {
    if (!outline) return;
    if (outline.points.length >= 3 && apart(point, outline.points[0]) <= CLOSE) {
      finish();
      return;
    }
    // A double click's second press, which closes it, adds no corner.
    if (onLast(point)) return;
    outline.points.push(point);
    outline.side = point;
    redraw();
  }

  // Its straight side follows the pointer, pressed or not.
  let unfollow: (() => void) | undefined;
  function startOutline(tool: "freehand" | "polygon", point: Point, straight: boolean): void {
    area = undefined;
    outline = { points: [point], side: straight ? point : undefined, tool };
    const move = (event: PointerEvent) => {
      // Without Alt a Lasso's side has ended, where the last move left it.
      if (!outline?.side || (outline.tool === "freehand" && !event.altKey)) return;
      outline.side = pointOf(event);
      redraw();
    };
    window.addEventListener("pointermove", move);
    unfollow = () => window.removeEventListener("pointermove", move);
  }

  function endOutline(): Point[] {
    const points = outline?.points ?? [];
    outline = undefined;
    unfollow?.();
    unfollow = undefined;
    return points;
  }

  function finish(): void {
    if (!outline) return;
    const points = endOutline();
    set(points.length >= 3 ? { kind: "polygon", points } : undefined);
  }

  function press(event: PointerEvent, tool: AreaTool): void {
    // An outline under way goes on only with the tool that draws it.
    if (outline?.tool !== tool) endOutline();
    if (tool === "rectangle" || tool === "ellipse") {
      marquee(event, tool);
      return;
    }
    if (outline) corner(pointOf(event));
    else startOutline(tool, pointOf(event), tool === "polygon" || event.altKey);
    if (!outline) return;
    if (tool === "freehand") {
      if (event.altKey) holdAlt(true);
      freehand(event);
    }
    redraw();
    deps.changed();
  }

  function size(): { width: number; height: number } | undefined {
    const shape = outline ? { kind: "polygon" as const, points: outline.points } : area;
    if (!shape) return undefined;
    if (shape.kind !== "polygon") return { width: Math.round(shape.width), height: Math.round(shape.height) };
    const xs = shape.points.map((point) => point.x);
    const ys = shape.points.map((point) => point.y);
    return {
      width: Math.round(Math.max(...xs) - Math.min(...xs)),
      height: Math.round(Math.max(...ys) - Math.min(...ys)),
    };
  }

  function clear(): boolean {
    if (!outline && !area) return false;
    stopDrag?.();
    endOutline();
    set(undefined);
    return true;
  }

  redraw();
  return {
    element,
    current: () => area,
    set,
    pathOf,
    size,
    drawing: () => outline !== undefined,
    busy: () => stopDrag !== undefined || outline !== undefined,
    outline() {
      if (outline?.tool !== "freehand") return outline?.tool;
      if (!outline.side) return "freehand";
      return stopDrag ? "straight" : "held";
    },
    press,
    finish,
    clear,
    redraw,
    dispose() {
      stopDrag?.();
      endOutline();
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", blurred);
    },
  };
}
