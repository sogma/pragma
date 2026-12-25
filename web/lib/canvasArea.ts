// The area a canvas's selection tools take, in canvas pixels, for a tool to
// act inside: shared by Marquee, Lasso, Magic wand and Selection brush. Drawn over
// the stage at screen size, so its dashes stay one pixel at any zoom: each
// pan or zoom draws it again.
//
// The key held as a press lands says how it joins what is selected: Shift
// adds to it, Alt takes away. That key is spent until it is let go. Pressed
// after that, or with nothing selected, Shift keeps a Marquee square and Alt
// draws the Lasso's sides straight.
//
// A fixed canvas holds the area inside its edges; an infinite one doesn't.
import {
  type AreaBox,
  type AreaShape,
  areaBox,
  outlinesOf,
  type AreaPoint as Point,
} from "../../src/protocol/canvasArea.ts";
import { type AreaPart, joined, type LayerPress, movedSelection, onePart, type SelectedArea } from "./areaParts.ts";
import { brushArea } from "./brushArea.ts";
import { type AreaStroke, createBrushOverlay } from "./brushOverlay.ts";
import type { SelectionBrushSettings } from "./selectionBrushSettings.ts";

export type { Point };

export type AreaTool = "rectangle" | "ellipse" | "freehand" | "polygon" | "selectionBrush";
type AreaMode = "new" | "add" | "subtract";

export interface CanvasAreaDeps {
  // The pointer's place in canvas pixels, and a canvas point's on the stage.
  toCanvas(clientX: number, clientY: number): Point;
  toStage(point: Point): Point;
  zoom(): number;
  // The fixed canvas's size, or undefined for an infinite one.
  bounds(): { width: number; height: number } | undefined;
  // The selection tool picked, while the next press on the stage is its own.
  waiting(): AreaTool | "wand" | undefined;
  /** The brush stays picked while its Controls have focus. */
  brush(): SelectionBrushSettings | undefined;
  // The area, what is being drawn or what a press would do changed: at each
  // step of a Marquee's drag too.
  changed(): void;
  // The user selected another area in the place of `was`, or cleared it.
  kept(was: SelectedArea | undefined): void;
}

/** What the wand is taking, from its press to its answer. */
export interface AreaTaking {
  /** Taken away from what was selected, not added to it. */
  readonly takes: boolean;
  /** What it joins, nothing for a selection of its own. */
  readonly parts: readonly AreaPart[];
  /** It ended, or was dropped, or another tool took over. */
  readonly over: boolean;
  /** Nothing of it was kept. */
  readonly dropped: boolean;
  /** Draws what would be selected. */
  show(shape: AreaShape | undefined): void;
  end(area: SelectedArea | undefined): void;
  drop(): void;
}

export interface CanvasArea {
  readonly element: SVGSVGElement;
  /** What is selected, without what is being drawn. */
  current(): AreaShape | undefined;
  selected(): SelectedArea | undefined;
  /** Selects another area, or nothing, which is no step of the user's. */
  set(area: SelectedArea | AreaShape | undefined): void;
  /** Keeps the area over the same layers as they all move. */
  move(by: Point): void;
  /** `shape` as an SVG path in the stage's own pixels, where it lies now. */
  pathOf(shape: AreaShape): string;
  /** The width and height of what is drawn, in whole canvas pixels. */
  size(): { width: number; height: number } | undefined;
  /** A Lasso's or Polygon lasso's outline is under way, not yet closed. */
  drawing(): boolean;
  /** The area is still being drawn: a press held down, an outline under way,
   * or an answer the wand waits for. */
  busy(): boolean;
  /** The Lasso draws straight sides, or would from the next press. */
  straight(): boolean;
  /** The mode locked at press, or the one a new brush stroke would use. */
  brushMode(): SelectionBrushSettings["mode"];
  /** What the pointer does next, for the status bar; undefined where that is
   * the picked tool's plain use. `alt` is that key's name. */
  hint(alt: string): string | undefined;
  /** Starts the tool's gesture from a left press on the stage. */
  press(event: PointerEvent, tool: AreaTool): void;
  /** Starts the wand's, which joins the area as the press's keys say. */
  take(event: Pick<PointerEvent, "shiftKey" | "altKey">): AreaTaking;
  /** Takes the wand's last press anew; undefined when the wand didn't make
   * the last part. */
  retake(): { taking: AreaTaking; press: LayerPress } | undefined;
  /** Closes an outline under way, as a click on its first point does. */
  finish(): void;
  /** Ends what is under way as another tool is picked: what the wand shows
   * is kept, an outline or a drag dropped. */
  leave(): void;
  /** Drops what is under way, else the area; false when there was neither. */
  clear(): boolean;
  redraw(): void;
  dispose(): void;
}

type Drawing =
  | ({ tool: "selectionBrush"; pointerId: number } & AreaStroke)
  | { tool: "rectangle" | "ellipse"; mode: AreaMode; anchor: Point; shape?: AreaShape }
  // The outline's points so far, and where the straight side that follows the
  // pointer ends. A Lasso's has that side only while Alt draws it.
  | { tool: "freehand" | "polygon"; mode: AreaMode; points: Point[]; side?: Point }
  | { tool: "wand"; mode: AreaMode; shown?: { shape?: AreaShape }; ended(next: SelectedArea | undefined): void };

const SVG = "http://www.w3.org/2000/svg";
// Screen pixels a press moves before it counts as a drag, and the reach of an
// outline's first point.
const CLICK = 4;
const CLOSE = 8;
// A freehand point lands once the pointer moves this far, in screen pixels.
const STEP = 1.5;
// A line whose path takes more characters than this moves in steps.
const LONG_LINE = 100_000;
// The sign sits inside a large brush ring, otherwise clear of the pointer's cross.
const SIGN = { add: "M6 2v8M2 6h8", subtract: "M2 6h8", x: 9, y: 8 };
const IN_RING = { x: -6, y: -6 };

export function createCanvasArea(deps: CanvasAreaDeps): CanvasArea {
  const element = document.createElementNS(SVG, "svg");
  element.classList.add("canvas-area");
  element.setAttribute("aria-hidden", "true");
  const drawnAs = (name: string, kind = "path") => {
    const part = document.createElementNS(SVG, kind);
    part.classList.add(name);
    element.append(part);
    return part;
  };
  const overlay = createBrushOverlay(deps);
  element.append(overlay.element);
  const ground = drawnAs("canvas-area-ground");
  const ants = drawnAs("canvas-area-ants");
  const start = drawnAs("canvas-area-start", "circle");
  start.setAttribute("r", "4.5");
  const signs = [drawnAs("canvas-area-sign-shade"), drawnAs("canvas-area-sign")];

  let area: SelectedArea | undefined;
  let drawing: Drawing | undefined;
  // The press held down, where it began.
  let pressed: { x: number; y: number; dragged: boolean } | undefined;
  let pointer = { x: 0, y: 0 };
  // The keys as last heard, and the ones whose press said how to join.
  const keys = { shift: false, alt: false };
  const spent = { shift: false, alt: false };

  function clamp(point: Point): Point {
    const bounds = deps.bounds();
    if (!bounds) return point;
    return {
      x: Math.max(0, Math.min(bounds.width, point.x)),
      y: Math.max(0, Math.min(bounds.height, point.y)),
    };
  }

  const here = () => clamp(deps.toCanvas(pointer.x, pointer.y));
  const square = () => keys.shift && !spent.shift;
  const bends = () => keys.alt && !spent.alt;

  // With nothing selected, a press with Shift or Alt is a plain press.
  function modeOf({ shift, alt }: typeof keys): AreaMode {
    if (!area || shift === alt) return area && shift ? "add" : "new";
    return shift ? "add" : "subtract";
  }

  /** How the area under way joins, or how one pressed now would. */
  function joins(): AreaMode {
    if (drawing) return drawing.mode;
    const tool = deps.waiting();
    if (tool === "selectionBrush") return brushMode();
    return tool ? modeOf(keys) : "new";
  }

  function brushMode(): AreaStroke["mode"] {
    if (drawing?.tool === "selectionBrush") return drawing.mode;
    if (keys.alt) return "subtract";
    if (keys.shift) return "add";
    return deps.brush()?.mode ?? "add";
  }

  // ---- Drawing it ----

  // Half a pixel off, so a one-pixel line falls on one row of the screen.
  const onRow = (at: number) => Math.round(at) + 0.5;

  function screen(point: Point): string {
    const { x, y } = deps.toStage(point);
    return `${onRow(x)} ${onRow(y)}`;
  }

  // Points that fall on one screen pixel are one, and an outline past the
  // stage's edges is left out: the wand's can have very many.
  function outlinesPath(outlines: readonly number[][], align = onRow): string {
    const zoom = deps.zoom();
    const from = deps.toStage({ x: 0, y: 0 });
    const { clientWidth: right, clientHeight: bottom } = element;
    let path = "";
    for (const outline of outlines) {
      let [lastX, lastY] = [Number.NaN, Number.NaN];
      let [above, below, before, after] = [true, true, true, true];
      let d = "";
      for (let i = 0; i < outline.length; i += 2) {
        const x = align(outline[i] * zoom + from.x);
        const y = align(outline[i + 1] * zoom + from.y);
        if (x === lastX && y === lastY) continue;
        [lastX, lastY] = [x, y];
        before &&= x < 0;
        after &&= x > right;
        above &&= y < 0;
        below &&= y > bottom;
        d += `${d ? " L" : "M"}${x} ${y}`;
      }
      if (!right || !(before || after || above || below)) path += `${path ? " " : ""}${d} Z`;
    }
    return path;
  }

  function pathOf(shape: AreaShape): string {
    if (shape.kind === "outlines") return outlinesPath(shape.outlines);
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

  // What is selected stays in view while another part is drawn, and gives way
  // to a selection of its own, or to what the wand would make of it.
  function shownArea(): AreaShape | undefined {
    if (drawing?.tool === "wand" && drawing.shown) return drawing.shown.shape;
    return drawing && drawing.tool !== "wand" && drawing.mode === "new" ? undefined : area?.shape;
  }

  function drawnPath(): string {
    if (!drawing || drawing.tool === "wand" || drawing.tool === "selectionBrush") return "";
    if (!("points" in drawing)) return drawing.shape ? pathOf(drawing.shape) : "";
    const { points, side } = drawing;
    return `M${(side ? [...points, side] : points).map(screen).join(" L")}`;
  }

  function redraw(): void {
    const shown = shownArea();
    const brush = deps.brush();
    const coverage = shown?.kind === "outlines" ? shown.coverage : undefined;
    const tint = brush && coverage ? coverage : brush && shown ? outlinesPath(outlinesOf(shown), (at) => at) : "";
    overlay.show(tint, brush?.opacity, drawing?.tool === "selectionBrush" ? drawing : undefined);
    const d = brush ? "" : [shown && pathOf(shown), drawnPath()].filter(Boolean).join(" ");
    for (const line of [ground, ants]) {
      line.setAttribute("d", d);
      (line as SVGElement).style.display = d ? "" : "none";
    }
    ants.classList.toggle("is-long", d.length > LONG_LINE);
    const side = drawing && "points" in drawing && drawing.side;
    start.style.display = side ? "" : "none";
    if (drawing && "points" in drawing && side) {
      const first = deps.toStage(drawing.points[0]);
      start.setAttribute("cx", String(first.x));
      start.setAttribute("cy", String(first.y));
    }
    placeSign();
  }

  // Beside the pointer, while what is pressed would join or take away. The
  // wand's own line says it once it is pressed.
  function placeSign(): void {
    const mode = drawing?.tool === "wand" ? "new" : joins();
    for (const sign of signs) sign.style.display = mode === "new" ? "none" : "";
    if (mode === "new") return;
    const { x, y } = deps.toStage(deps.toCanvas(pointer.x, pointer.y));
    const brush = deps.brush();
    const offset = brush && brush.size * deps.zoom() >= 20 ? IN_RING : SIGN;
    for (const sign of signs) {
      sign.setAttribute("d", SIGN[mode]);
      sign.setAttribute("transform", `translate(${x + offset.x} ${y + offset.y})`);
    }
  }

  function drawn(): void {
    redraw();
    deps.changed();
  }

  // ---- What is selected ----

  function keep(next: SelectedArea | undefined): void {
    const was = area;
    area = next;
    drawn();
    if (next !== was) deps.kept(was);
  }

  function drop(): void {
    drawing = undefined;
    pressed = undefined;
    drawn();
  }

  function finish(): void {
    if (!drawing || drawing.tool === "wand") return;
    const done = drawing;
    drawing = undefined;
    pressed = undefined;
    const shape =
      done.tool === "selectionBrush"
        ? brushArea(done.trail, done.size, deps.bounds(), done.hardness)
        : drawnShape(done);
    // A click that draws nothing deselects, unless it was to add or take away.
    if (done.mode === "new") keep(shape && onePart(shape));
    else if (!shape) keep(area);
    else {
      const part: AreaPart = { shape };
      if (done.tool === "selectionBrush") part.brushSize = done.size;
      if (done.mode === "subtract") part.takes = true;
      keep(joined(area, part));
    }
  }

  function drawnShape(from: Exclude<Drawing, { tool: "wand" | "selectionBrush" }>): AreaShape | undefined {
    if ("points" in from) return from.points.length >= 3 ? { kind: "polygon", points: from.points } : undefined;
    const { width = 0, height = 0 } = from.shape ? areaBox(from.shape) : {};
    return width >= 1 && height >= 1 ? from.shape : undefined;
  }

  // ---- The Marquee ----

  // Whole pixels for a rectangle, whose edges would be half covered otherwise.
  function boxTo(anchor: Point, tool: "rectangle" | "ellipse"): AreaBox {
    const whole = tool === "rectangle" ? Math.round : (at: number) => at;
    const from = { x: whole(anchor.x), y: whole(anchor.y) };
    const to = deps.toCanvas(pointer.x, pointer.y);
    let width = whole(to.x) - from.x;
    let height = whole(to.y) - from.y;
    if (square()) {
      const side = Math.max(Math.abs(width), Math.abs(height));
      width = Math.sign(width || 1) * side;
      height = Math.sign(height || 1) * side;
    }
    const end = clamp({ x: from.x + width, y: from.y + height });
    return {
      x: Math.min(from.x, end.x),
      y: Math.min(from.y, end.y),
      width: Math.abs(end.x - from.x),
      height: Math.abs(end.y - from.y),
    };
  }

  // ---- The Lasso ----

  // How far apart two points lie, in screen pixels.
  function apart(one: Point, other: Point): number {
    const a = deps.toStage(one);
    const b = deps.toStage(other);
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  // While Alt bends it the Lasso draws as the Polygon lasso does: a straight
  // side follows the pointer, button down or not, and a click adds a corner.
  // Alt let go with the button down goes on freehand from that side's end;
  // with it up, the outline closes.
  function bend(): void {
    if (drawing?.tool !== "freehand" || bends() === (drawing.side !== undefined)) return;
    const { points, side } = drawing;
    if (side && !pressed) {
      finish();
      return;
    }
    const last = points[points.length - 1];
    if (side && side !== last) points.push(side);
    drawing.side = side ? undefined : last;
    redraw();
  }

  // Each click adds a corner; a click on the first one closes it.
  function corner(point: Point): void {
    if (!drawing || !("points" in drawing)) return;
    const { points } = drawing;
    if (points.length >= 3 && apart(point, points[0]) <= CLOSE) {
      finish();
      return;
    }
    // A double click's second press, which closes it, adds no corner.
    if (apart(point, points[points.length - 1]) < CLICK) return;
    points.push(point);
    drawing.side = point;
  }

  // ---- The pointer and the keys ----

  // What is being drawn, as the pointer and the keys are now.
  function follow(): void {
    if (!drawing || drawing.tool === "wand") return;
    if (drawing.tool === "selectionBrush") {
      const point = deps.toCanvas(pointer.x, pointer.y);
      const last = drawing.trail[drawing.trail.length - 1];
      if (Math.hypot(last.x - point.x, last.y - point.y) * deps.zoom() >= STEP) {
        drawing.trail.push(point);
        overlay.extend(point);
      }
      return;
    }
    if (!("points" in drawing)) {
      if (!pressed?.dragged) return;
      drawing.shape = { kind: drawing.tool, ...boxTo(drawing.anchor, drawing.tool) };
      drawn();
      return;
    }
    const point = here();
    const { points } = drawing;
    if (drawing.side) drawing.side = point;
    else if (pressed?.dragged && apart(point, points[points.length - 1]) >= STEP) points.push(point);
    else return;
    redraw();
  }

  // On Windows, Alt pressed and let go moves focus to the browser's menu, so
  // both of its events are held back until the key is up, even once a click on
  // the first point has closed the outline.
  let altTaken = false;

  function hear(shift: boolean, alt: boolean): void {
    if (keys.shift === shift && keys.alt === alt) return;
    Object.assign(keys, { shift, alt });
    spent.shift &&= shift;
    spent.alt &&= alt;
    bend();
    if (drawing?.tool === "rectangle" || drawing?.tool === "ellipse") follow();
    if (!drawing && !deps.waiting() && !deps.brush()) return;
    placeSign();
    deps.changed();
  }

  function press(event: PointerEvent, tool: AreaTool): void {
    if (drawing?.tool === "selectionBrush") return;
    pointer = { x: event.clientX, y: event.clientY };
    altTaken ||= event.altKey;
    // An outline under way goes on only with the tool that draws it.
    if (drawing?.tool !== tool) leave();
    hear(event.shiftKey, event.altKey);
    const point = tool === "selectionBrush" ? deps.toCanvas(pointer.x, pointer.y) : here();
    if (tool === "selectionBrush") {
      const brush = deps.brush();
      if (!brush) return;
      drawing = {
        tool,
        pointerId: event.pointerId,
        mode: brushMode(),
        size: brush.size,
        hardness: brush.hardness,
        trail: [point],
      };
    } else if (drawing) corner(point);
    else {
      const mode = modeOf(keys);
      Object.assign(spent, { shift: mode !== "new" && keys.shift, alt: mode !== "new" && keys.alt });
      if (tool === "rectangle" || tool === "ellipse") drawing = { tool, mode, anchor: point };
      else {
        const straight = tool === "polygon" || bends();
        drawing = { tool, mode, points: [point], side: straight ? point : undefined };
      }
    }
    if (tool !== "polygon") pressed = { ...pointer, dragged: false };
    if (drawing) drawn();
    else pressed = undefined;
  }

  const moved = (event: PointerEvent) => {
    if (drawing?.tool === "selectionBrush" && drawing.pointerId !== event.pointerId) return;
    if (!drawing && !deps.waiting()) return;
    pointer = { x: event.clientX, y: event.clientY };
    hear(event.shiftKey, event.altKey);
    if (pressed && !pressed.dragged) {
      pressed.dragged = Math.hypot(pointer.x - pressed.x, pointer.y - pressed.y) >= CLICK;
    }
    follow();
    placeSign();
  };

  const lifted = (event: PointerEvent) => {
    if (!pressed || !drawing) return;
    if (drawing.tool === "selectionBrush") {
      if (drawing.pointerId !== event.pointerId) return;
      const to = deps.toCanvas(event.clientX, event.clientY);
      const last = drawing.trail[drawing.trail.length - 1];
      if (last.x !== to.x || last.y !== to.y) drawing.trail.push(to);
    }
    // Heard while it still counts as pressed: Alt let go with the button
    // keeps the side it drew.
    hear(event.shiftKey, event.altKey);
    const { dragged } = pressed;
    pressed = undefined;
    if (!("points" in drawing) || !drawing.side) {
      finish();
      return;
    }
    // A side drawn with the button down ends where it lifts.
    if (dragged) corner(drawing.side);
    if (drawing) drawn();
  };

  const cancelled = (event: PointerEvent) => {
    if (drawing?.tool === "selectionBrush" && drawing.pointerId !== event.pointerId) return;
    if (pressed) drop();
  };

  const takesAlt = () => {
    const tool = drawing ? drawing.tool : deps.waiting();
    return (
      tool === "freehand" ||
      tool === "selectionBrush" ||
      (tool !== undefined && (drawing !== undefined || area !== undefined))
    );
  };
  const keyed = (event: KeyboardEvent) => {
    const down = event.type === "keydown";
    if (event.key === "Alt" && (altTaken || (down && takesAlt()))) {
      event.preventDefault();
      altTaken = down;
    }
    hear(event.key === "Shift" ? down : event.shiftKey, event.key === "Alt" ? down : event.altKey);
    // The pane's own Escape takes no modifier.
    if (!down || event.key !== "Escape" || !(event.altKey || event.shiftKey) || !drawing) return;
    event.preventDefault();
    drop();
  };
  // Another window taking the keyboard counts as letting go, since the keys'
  // own events go there.
  const blurred = () => {
    if (drawing?.tool === "selectionBrush") drop();
    altTaken = false;
    hear(false, false);
  };
  const listeners = [
    ["pointermove", moved],
    ["pointerup", lifted],
    ["pointercancel", cancelled],
    ["keydown", keyed],
    ["keyup", keyed],
    ["blur", blurred],
  ] as [string, EventListener][];
  for (const [type, listener] of listeners) window.addEventListener(type, listener);

  // ---- The wand ----

  function taking(mode: AreaMode, parts: readonly AreaPart[], ended: (next: SelectedArea | undefined) => void) {
    leave();
    let kept = false;
    const own: Drawing = {
      tool: "wand",
      mode,
      ended(next) {
        kept = true;
        ended(next);
      },
    };
    drawing = own;
    drawn();
    const over = () => drawing !== own;
    return {
      takes: mode === "subtract",
      parts,
      get over() {
        return over();
      },
      get dropped() {
        return over() && !kept;
      },
      show(shape: AreaShape | undefined) {
        if (over()) return;
        own.shown = { shape };
        drawn();
      },
      end(next: SelectedArea | undefined) {
        if (over()) return;
        drawing = undefined;
        own.ended(next);
      },
      drop() {
        if (!over()) drop();
      },
    };
  }

  function take(event: Pick<PointerEvent, "shiftKey" | "altKey">): AreaTaking {
    leave();
    const mode = modeOf({ shift: event.shiftKey, alt: event.altKey });
    return taking(mode, mode === "new" || !area ? [] : area.parts, keep);
  }

  function retake(): { taking: AreaTaking; press: LayerPress } | undefined {
    leave();
    const last = area?.parts.at(-1);
    if (!area || !last?.press) return undefined;
    const mode = last.takes ? "subtract" : area.parts.length > 1 ? "add" : "new";
    return { taking: taking(mode, area.parts.slice(0, -1), set), press: last.press };
  }

  function leave(): void {
    if (!drawing) return;
    const left = drawing;
    drop();
    if (left.tool === "wand" && left.shown) left.ended(left.shown.shape && onePart(left.shown.shape));
  }

  function set(next: SelectedArea | AreaShape | undefined): void {
    drawing = undefined;
    pressed = undefined;
    area = next && "kind" in next ? onePart(next) : next;
    drawn();
  }

  function hint(alt: string): string | undefined {
    const mode = joins();
    const adds = mode === "add";
    if (drawing?.tool === "selectionBrush" || deps.waiting() === "selectionBrush") {
      if (!drawing && !keys.alt && !keys.shift) return undefined;
      return adds ? "Adding to the selection" : "Subtracting from the selection";
    }
    if (drawing && "points" in drawing) {
      if (drawing.tool === "polygon") return "Click to add a point · click the first point or double-click to close";
      if (drawing.side) {
        return pressed ? `Let go of ${alt} to go on freehand` : `Click to add a point · let go of ${alt} to close`;
      }
      return spent.alt ? "Drag around what to take away" : `Hold ${alt} for straight sides`;
    }
    if (mode === "new" || drawing?.tool === "wand") return undefined;
    if (drawing?.shape) {
      const { width, height } = areaBox(drawing.shape);
      return `${adds ? "Adding" : "Taking away"} ${Math.round(width)} × ${Math.round(height)}`;
    }
    const tool = drawing?.tool ?? deps.waiting();
    if (tool === "polygon") return `Click around an area to ${adds ? "add it" : "take it away"}`;
    return `${tool === "wand" ? "Click" : "Drag"} to ${adds ? "add to" : "take away from"} the selection`;
  }

  redraw();
  return {
    element,
    brushMode,
    current: () => area?.shape,
    selected: () => area,
    set,
    move(by) {
      if (!area || (by.x === 0 && by.y === 0)) return;
      area = movedSelection(area, by);
      redraw();
    },
    pathOf,
    size() {
      const shape =
        (drawing && drawing.tool !== "wand" && drawing.tool !== "selectionBrush" && drawnShape(drawing)) || shownArea();
      if (!shape) return undefined;
      const { width, height } = areaBox(shape);
      return { width: Math.round(width), height: Math.round(height) };
    },
    drawing: () => drawing !== undefined && "points" in drawing,
    busy: () => drawing !== undefined,
    straight() {
      if (drawing) return drawing.tool === "freehand" && drawing.side !== undefined;
      return deps.waiting() === "freehand" && bends() && modeOf(keys) === "new";
    },
    hint,
    press,
    take,
    retake,
    finish,
    leave,
    clear() {
      if (drawing) drop();
      else if (area) keep(undefined);
      else return false;
      return true;
    },
    redraw,
    dispose() {
      drawing = undefined;
      for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    },
  };
}
