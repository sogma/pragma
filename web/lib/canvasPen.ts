// The Pen tools on a canvas: how presses and keys draw a path and move its
// points, and its line, points and handles drawn over the stage at screen
// size. The Pen places points, the Freeform pen follows a drag, and the
// Curvature pen bends the line through the points it places.
//
// A path is on the canvas from its second point on. Until then, and for the
// handles that bend no curve yet, only the pen knows them, so an Undo step
// carries what it knows beside the file's text.
import {
  movedLine,
  type PathLine,
  type PathPlace,
  type PathPoint,
  svgPath,
  withHandles,
} from "../../src/protocol/canvasPath.ts";
import { snapLine } from "./canvasGradientLine.ts";
import { endAt } from "./canvasLine.ts";
import {
  apart,
  asKind,
  curved,
  curvedPoints,
  type HandleSide,
  isEnd,
  kindOf,
  minus,
  nearestOn,
  openEnds,
  type PathSpot,
  type PointKind,
  plus,
  reversed,
  times,
  traced,
  withHandle,
  withoutPoint,
  withPoint,
  withPointOn,
} from "./pathEdit.ts";

export type PenTool = "pen" | "freeform" | "curvature";

/** What the pen knows that the file doesn't. */
export interface PenShown {
  /** The point picked. */
  point?: number;
  /** The path is still being drawn, from its last point on. */
  drawing?: boolean;
  /** Drawn from its first point on: its points count from the other end till
   * the next one is placed. */
  turned?: boolean;
  /** The first point of a path to come. */
  first?: PathPoint;
  /** The handles before its first point and after its last. */
  loose?: Pick<PathPoint, HandleSide>;
  /** The points the Curvature pen bends the line through. */
  auto?: readonly boolean[];
}

/** What the Controls tab changes of the path or its picked point. */
export type PathChange = Partial<PathPlace> & { kind?: PointKind; closed?: boolean };

export interface CanvasPenDeps {
  // The pointer's place in canvas pixels, and a canvas place's on the stage.
  toCanvas(clientX: number, clientY: number): PathPlace;
  toStage(place: PathPlace): PathPlace;
  zoom(): number;
  /** The Pen tool picked, while a press on the stage is its own. */
  tool(): PenTool | undefined;
  /** The selected layer's line in canvas pixels, where it is a path that shows
   * and can change; `drawn` as a preview draws it. */
  path(drawn?: boolean): PathLine | undefined;
  /** Whether that path draws a stroke of its own. */
  stroked(): boolean;
  /** Draws `line` on the selected layer, or on a new one, and keeps nothing. */
  preview(line: PathLine, fresh: boolean): void;
  /** Takes back what a preview drew. */
  cancel(): void;
  /** Keeps `line` on the selected layer or on a new one, or with none takes
   * the layer away. `then` runs once that can be done and before it is, so an
   * Undo step holds what the pen knew on each side of it. */
  keep(line: PathLine | undefined, fresh: boolean, then: () => void): void;
  /** How much a drag's line is evened out, from 0 to 100. */
  smoothing(): number;
  /** What a press would do, the point picked or what is drawn changed. */
  changed(): void;
}

export interface CanvasPen {
  readonly element: SVGSVGElement;
  /** Starts a gesture from a left press on the stage. */
  press(event: PointerEvent): void;
  /** What a press would do or is doing, for the pointer's mark. */
  mark(): PenMark | undefined;
  /** What the pointer does next, for the status bar. `alt` is that key's
   * name. */
  hint(alt: string): string | undefined;
  /** A press is held down. */
  busy(): boolean;
  /** A path is being drawn, one with a single point too. */
  drawing(): boolean;
  /** Ends the path being drawn as it is. */
  end(): void;
  /** Drops the press held down. */
  cancel(): void;
  /** Whether `takeBack` has a press or a first point to drop, which no Undo
   * step holds. */
  canTakeBack(): boolean;
  takeBack(): void;
  /** Deletes the last point of a path being drawn, else the picked one; false
   * with neither. */
  deletePoint(): boolean;
  canDeletePoint(): boolean;
  /** The picked point, its place and its kind. */
  picked(): (PathPlace & { kind: PointKind; isEnd: boolean }) | undefined;
  /** The path as `change` makes it, for a preview. */
  with(change: PathChange): PathLine | undefined;
  /** Keeps what `with` gives. */
  change(change: PathChange): void;
  /** Whether the selected path is the last one drawn freehand, as it was
   * drawn. */
  canRefit(): boolean;
  /** Follows that drag again, as closely as `smoothing` says now. */
  refit(keep: boolean): void;
  shown(): PenShown;
  /** Takes up what an Undo step holds. */
  restore(shown: PenShown): void;
  /** Another layer or another canvas is there: nothing it knew holds. */
  reset(): void;
  /** Keeps up with the layers as they all move. */
  move(by: PathPlace): void;
  redraw(): void;
  dispose(): void;
}

export type PenMark = "place" | "free" | "add" | "delete" | "close" | "convert" | "continue" | "none";
type Act = Exclude<PenMark, "none"> | "last" | "drag" | "handle";

type Intent = { act: Act; index: number; side?: HandleSide; spot?: PathSpot };

interface Press extends Intent {
  tool: PenTool;
  from: PathPlace;
  client: PathPlace;
  /** The line as the press left it, what a drag then starts from. */
  line: PathLine;
  auto?: boolean[];
  /** The line as it is drawn now. */
  now: PathLine;
  /** Goes on a layer of its own. */
  fresh: boolean;
  /** It goes on from the path's first point, so `line` runs the other way. */
  turned: boolean;
  /** The press alone changed the line. */
  changes: boolean;
  moved: boolean;
  time: number;
}

interface Trace {
  drawn: PathPlace[];
  closed: boolean;
  /** The path it became. */
  made: PathLine;
}

const SVG = "http://www.w3.org/2000/svg";
// Screen pixels: how far a press moves before it is a drag, how near a handle,
// a point and the line are in reach, and how near its start a drag closes.
const DRAG = 3;
const REACH = { handle: 7, point: 8, line: 6, close: 12 };
// A freehand place lands once the pointer moves this far, in screen pixels,
// and a drag of fewer than these many has gone nowhere, or not around.
const STEP = 2;
const FEWEST = { line: 4, loop: 12 };
const DOUBLE_CLICK_MS = 450;

const whole = ({ x, y }: PathPlace): PathPlace => ({ x: Math.round(x), y: Math.round(y) });
const lastOf = (line: PathLine) => line.points.length - 1;

// With its ends' own handles, which bend no curve while it is open.
function withLoose(line: PathLine, loose: PenShown["loose"]): PathLine {
  if (!loose || line.closed) return line;
  const points = [...line.points];
  const last = points.length - 1;
  points[0] = withHandles(points[0], { in: loose.in, out: points[0].out });
  points[last] = withHandles(points[last], { in: points[last].in, out: loose.out });
  return { ...line, points };
}

const looseOf = ({ points, closed }: PathLine): PenShown["loose"] =>
  closed ? undefined : { in: points[0].in, out: points[points.length - 1].out };

export function createCanvasPen(deps: CanvasPenDeps): CanvasPen {
  const element = document.createElementNS(SVG, "svg");
  element.classList.add("canvas-pen");
  element.setAttribute("aria-hidden", "true");
  const drawnAs = (name: string) => {
    const part = document.createElementNS(SVG, "path");
    part.classList.add(`canvas-pen-${name}`);
    element.append(part);
    return part;
  };
  const parts = {
    shade: drawnAs("shade"),
    line: drawnAs("line"),
    arms: drawnAs("arms"),
    handles: drawnAs("handles"),
    points: drawnAs("points"),
    picked: drawnAs("picked"),
    startShade: drawnAs("start-shade"),
    start: drawnAs("start"),
  };

  let shown: PenShown = {};
  let press: Press | undefined;
  // The drag the Freeform pen is following, and the last one it followed.
  let following: PathPlace[] | undefined;
  let trace: Trace | undefined;
  // The pointer over the stage, and what a press there would do.
  let pointer: PathPlace | undefined;
  let next: Intent | undefined;
  const keys = { shift: false, alt: false, move: false };
  // The last click of the Curvature pen, whose second in one place is a double
  // click.
  let tap: (PathPlace & { time: number }) | undefined;

  // ---- What it holds ----

  function held(drawn = false): PathLine | undefined {
    if (shown.first) return { points: [shown.first], closed: false };
    const path = deps.path(drawn);
    if (!path || path.closed || !shown.drawing) return path;
    return withLoose(shown.turned ? reversed(path) : path, shown.loose);
  }

  const isDrawing = () => shown.first !== undefined || (shown.drawing === true && deps.path()?.closed === false);
  const autoOf = (line: PathLine) => curvedPoints(line, shown.auto);

  function set(to: PenShown): void {
    shown = to;
    next = pointer && intent(here());
    redraw();
    deps.changed();
  }

  function keep(line: PathLine | undefined, fresh: boolean, to: PenShown): void {
    // One point is a path to come, and no layer yet.
    if (line?.points.length === 1) {
      deps.cancel();
      set({ ...to, first: line.points[0], drawing: undefined });
      return;
    }
    const loose = line && to.drawing ? looseOf(line) : undefined;
    deps.keep(line && openEnds(line), fresh, () => {
      shown = { ...to, loose };
    });
    set(shown);
  }

  // ---- What a press does ----

  const here = () => (pointer ? deps.toCanvas(pointer.x, pointer.y) : { x: 0, y: 0 });

  interface Handle extends PathPlace {
    index: number;
    side: HandleSide;
    point: PathPoint;
  }

  // The picked point's handles, and those that bend the curves beside it.
  function handlesOf(line: PathLine, index: number | undefined, tool: PenTool): Handle[] {
    if (index === undefined || !line.points[index] || tool === "freeform") return [];
    const count = line.points.length;
    const near: [number, HandleSide][] = [
      [index, "in"],
      [index, "out"],
    ];
    if (!isDrawing() && count > 1) {
      if (index > 0 || line.closed) near.push([(index + count - 1) % count, "out"]);
      if (index < count - 1 || line.closed) near.push([(index + 1) % count, "in"]);
    }
    // The Curvature pen bends these by the points alone.
    const auto = tool === "curvature" ? autoOf(line) : [];
    return near.flatMap(([i, side]) => {
      const point = line.points[i];
      const pull = point[side];
      return pull && !auto[i] ? [{ index: i, side, point, ...plus(point, pull) }] : [];
    });
  }

  const pickedIn = (line: PathLine) => (isDrawing() ? lastOf(line) : shown.point);

  function intent(at: PathPlace): Intent {
    const tool = deps.tool();
    if (tool === "freeform") return { act: "free", index: 0 };
    const line = held();
    if (!line || !tool) return { act: "place", index: 0 };
    const near = (reach: number) => reach / deps.zoom();
    const handle = handlesOf(line, pickedIn(line), tool).find((each) => apart(each, at) < near(REACH.handle));
    if (handle) return { act: "handle", index: handle.index, side: handle.side };
    const drawing = isDrawing();
    const last = lastOf(line);
    let index = -1;
    let away = near(REACH.point);
    for (const [i, point] of line.points.entries()) {
      const far = apart(point, at);
      if (far < away) [index, away] = [i, far];
    }
    if (index >= 0) {
      const act = (): Act => {
        if (keys.move) return "drag";
        if (drawing && index === 0 && last > 0) return "close";
        if (keys.alt) return "convert";
        if (drawing && index === last) return "last";
        if (!drawing && isEnd(line, index)) return "continue";
        return tool === "curvature" ? "drag" : "delete";
      };
      return { act: act(), index };
    }
    const spot = nearestOn(line, at);
    if (spot && spot.away < near(REACH.line)) return { act: "add", index: spot.curve + 1, spot };
    return { act: "place", index: drawing ? last + 1 : 0 };
  }

  // Where a point placed at the pointer lies: on a whole pixel, and with Shift
  // on an eighth of a turn from the point before it.
  function placeAfter(line: PathLine | undefined, at: PathPlace): PathPlace {
    const before = line?.points[lastOf(line)];
    return before && keys.shift ? endAt(before, at, true, Number.POSITIVE_INFINITY) : whole(at);
  }

  // Bends the points the Curvature pen placed as the line through them does.
  const shaped = ({ tool, auto }: Pick<Press, "tool" | "auto">, line: PathLine) =>
    tool === "curvature" && auto ? curved(line, auto) : line;

  function pressed(event: PointerEvent, tool: PenTool): Press {
    const at = here();
    const does = intent(at);
    const { act } = does;
    const drawing = isDrawing();
    const was = act === "place" && !drawing ? undefined : held();
    let line: PathLine = was ?? { points: [], closed: false };
    let { index } = does;
    const turned = act === "continue" && index === 0;
    const auto = tool === "curvature" ? (was ? autoOf(was) : []) : undefined;
    if (act === "place") {
      line = { points: [...line.points, placeAfter(was, at)], closed: false };
      auto?.push(!keys.alt);
    } else if (act === "close") line = { ...line, closed: true };
    else if (act === "add" && does.spot) {
      line = withPointOn(line, does.spot);
      auto?.splice(index, 0, true);
    } else if (turned) {
      line = reversed(line);
      auto?.reverse();
      index = lastOf(line);
    }
    const made = shaped({ tool, auto }, line);
    return {
      ...does,
      index,
      tool,
      from: at,
      client: { x: event.clientX, y: event.clientY },
      line: made,
      auto,
      now: made,
      fresh: act === "place" ? !drawing || shown.first !== undefined : shown.first !== undefined,
      turned,
      changes: act === "place" || act === "close" || act === "add",
      moved: false,
      time: event.timeStamp,
    };
  }

  // The line as a drag to the pointer changes it.
  function dragged(from: Press): PathLine {
    const { act, index, side, line, auto, tool } = from;
    const at = here();
    const start = line.points[index];
    if (act === "handle" && side) {
      if (auto) auto[index] = false;
      return shaped(from, withHandle(line, index, side, keys.shift ? snapLine(start, at) : at, keys.alt));
    }
    const pulls = act === "convert" || (tool === "pen" && ["place", "close", "last", "continue"].includes(act));
    if (!pulls) {
      const to = keys.shift
        ? endAt(start, plus(start, minus(at, from.from)), true, Number.POSITIVE_INFINITY)
        : whole(plus(start, minus(at, from.from)));
      return shaped(from, withPoint(line, index, withHandles(to, start)));
    }
    if (auto) auto[index] = false;
    const out = minus(keys.shift ? snapLine(start, at) : at, start);
    // Its other handle as the drag so far left it, where Alt holds that still.
    const now = from.now.points[index];
    const handles = () => {
      if (act === "last" || act === "continue") return { in: start.in, out };
      if (keys.alt && act === "place") return { in: now.in, out };
      if (keys.alt && act === "close") return { in: times(out, -1), out: now.out };
      return { in: times(out, -1), out };
    };
    return shaped(from, withPoint(line, index, withHandles(start, handles())));
  }

  function step(): void {
    if (following) {
      const at = here();
      if (apart(at, following[following.length - 1]) * deps.zoom() < STEP) return;
      following.push(at);
      redraw();
      return;
    }
    if (!press || !pointer) return;
    if (!press.moved && apart(pointer, press.client) < DRAG) return;
    press.moved = true;
    press.now = dragged(press);
    draw(press);
  }

  function draw({ now, fresh }: Press): void {
    if (now.points.length > 1) deps.preview(openEnds(now), fresh);
    redraw();
    deps.changed();
  }

  function start(event: PointerEvent): void {
    const tool = deps.tool();
    if (!tool || press || following) return;
    pointer = { x: event.clientX, y: event.clientY };
    hearKeys(event);
    if (tool === "freeform") {
      following = [here()];
      redraw();
      deps.changed();
      return;
    }
    press = pressed(event, tool);
    if (press.changes) draw(press);
    else redraw();
  }

  function lifted(event: PointerEvent): void {
    if (event.button !== 0) return;
    pointer = { x: event.clientX, y: event.clientY };
    hearKeys(event);
    if (following) {
      step();
      follow(following);
      return;
    }
    if (!press) return;
    step();
    const done = press;
    press = undefined;
    finish(done);
  }

  function finish(done: Press): void {
    const { act, index, tool, auto, fresh, moved } = done;
    let line = done.now;
    let changes = done.changes || moved;
    const curves = tool === "curvature";
    // The Curvature pen moves the end it could go on from.
    const goesOn = act === "continue" && !(curves && moved);
    const drawing = act === "place" || goesOn || (act !== "close" && isDrawing());
    const to: PenShown = { point: index, ...(drawing && { drawing }), ...(auto && { auto }) };
    if (!curves && (act === "last" || act === "continue")) {
      // The handle past an end bends no curve yet; a click takes it off, so the
      // next one leaves straight.
      const point = line.points[index];
      if (!moved) line = withPoint(line, index, withHandles(point, { in: point.in }));
      const from = { turned: shown.turned || done.turned, loose: looseOf(line) };
      set(shown.first ? { ...to, first: line.points[0] } : { ...to, ...from });
      return;
    }
    if (!moved && act === "delete") {
      takeAway(index);
      return;
    }
    if (!moved && act === "convert") {
      if (auto) auto[index] = false;
      line = shaped(done, asKind(line, index, "corner"));
      changes = true;
    } else if (!moved && curves && act !== "close" && act !== "handle") {
      const point = line.points[index];
      const again = tap && apart(tap, point) < 1 && done.time - tap.time < DOUBLE_CLICK_MS;
      tap = again ? undefined : { x: point.x, y: point.y, time: done.time };
      if (again && auto) {
        auto[index] = !auto[index];
        line = shaped(done, auto[index] ? line : withPoint(line, index, withHandles(point, {})));
        changes = true;
      }
    }
    if (changes) keep(line, fresh, to);
    else if (goesOn) set({ ...to, turned: done.turned });
    else set({ ...shown, point: index });
  }

  // Deletes a point, and the path with the last two. The first of two being
  // drawn waits again for a second.
  function takeAway(index: number): void {
    const line = held();
    if (!line) return;
    if (shown.first) {
      set({});
      return;
    }
    const drawing = isDrawing();
    const auto = shown.auto && autoOf(line).filter((_, i) => i !== index);
    if (line.points.length <= 2) {
      const first = drawing ? withHandles(line.points[index ? 0 : 1], line.points[index ? 0 : 1]) : undefined;
      keep(undefined, false, first ? { first, auto } : {});
      return;
    }
    // The last point of a path being drawn leaves the one before it as it was.
    const last = drawing && index === lastOf(line);
    const left = last ? { ...line, points: line.points.slice(0, -1) } : withoutPoint(line, index);
    const made = auto && deps.tool() === "curvature" ? curved(left, auto) : left;
    keep(made, false, { ...(drawing && { drawing, point: lastOf(made) }), auto });
  }

  // ---- Freehand ----

  const slack = () => (0.6 + (deps.smoothing() / 100) ** 2 * 24) / deps.zoom();
  const closes = (drawn: readonly PathPlace[]) =>
    drawn.length > FEWEST.loop && apart(drawn[0], drawn[drawn.length - 1]) * deps.zoom() < REACH.close;

  function follow(drawn: PathPlace[]): void {
    following = undefined;
    const closed = closes(drawn);
    const made = drawn.length < FEWEST.line ? undefined : traced(drawn, slack(), closed);
    if (!made) {
      set({});
      return;
    }
    // Before it is kept: an infinite canvas that grows to it moves the drag too.
    trace = { drawn, closed, made };
    keep(made, true, {});
  }

  function canRefit(): boolean {
    const line = trace && deps.path();
    if (!trace || !line || line.points.length !== trace.made.points.length) return false;
    const { points } = trace.made;
    return line.closed === trace.made.closed && line.points.every((point, i) => apart(point, points[i]) < 0.1);
  }

  function refit(kept: boolean): void {
    if (!trace || !canRefit()) return;
    const made = traced(trace.drawn, slack(), trace.closed);
    if (!made) return;
    if (!kept) {
      deps.preview(made, false);
      redraw();
      return;
    }
    trace.made = made;
    keep(made, false, {});
  }

  // ---- The pointer and the keys ----

  function hearKeys(event: Pick<PointerEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">): void {
    Object.assign(keys, { shift: event.shiftKey, alt: event.altKey, move: event.ctrlKey || event.metaKey });
  }

  const same = (one?: Intent, other?: Intent) =>
    one?.act === other?.act && one?.index === other?.index && one?.side === other?.side;

  // What a press would do now. The line on to the pointer is drawn again at
  // every step, the rest only as that changes.
  function look(): void {
    const was = next;
    next = pointer && deps.tool() ? intent(here()) : undefined;
    if (isDrawing() || !same(was, next)) redraw();
    if (!same(was, next)) deps.changed();
  }

  const moved = (event: PointerEvent) => {
    if (press || following) {
      pointer = { x: event.clientX, y: event.clientY };
      hearKeys(event);
      step();
      return;
    }
    if (!deps.tool()) return;
    const over = event.target instanceof Node && element.parentElement?.contains(event.target) === true;
    if (!over && !pointer) return;
    pointer = over ? { x: event.clientX, y: event.clientY } : undefined;
    hearKeys(event);
    look();
  };

  function cancel(): void {
    if (!press && !following) return;
    press = undefined;
    following = undefined;
    deps.cancel();
    set(shown);
  }

  // On Windows, Alt pressed and let go moves focus to the browser's menu.
  const keyed = (event: KeyboardEvent) => {
    if (!["Alt", "Shift", "Control", "Meta"].includes(event.key) || !deps.tool() || !pointer) return;
    if (event.key === "Alt") event.preventDefault();
    const down = event.type === "keydown";
    if (event.key === "Alt") keys.alt = down;
    else if (event.key === "Shift") keys.shift = down;
    else keys.move = down;
    if (press?.moved) step();
    else if (!press && !following) look();
  };
  const listeners = [
    ["pointermove", moved],
    ["pointerup", lifted],
    ["pointercancel", cancel],
    ["keydown", keyed],
    ["keyup", keyed],
  ] as [string, EventListener][];
  for (const [type, listener] of listeners) window.addEventListener(type, listener);

  // ---- Drawing it ----

  const place = ({ x, y }: PathPlace) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  const square = ({ x, y }: PathPlace) => `M${place({ x: x - 3.5, y: y - 3.5 })}h7v7h-7z`;
  const ring = ({ x, y }: PathPlace, r: number) =>
    `M${place({ x: x - r, y })}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`;

  // The curve a press at the pointer would draw.
  function ahead(line: PathLine, tool: PenTool): string {
    if (press || !pointer || !isDrawing() || !next) return "";
    if (next.act !== "place" && next.act !== "close") return "";
    const closing = next.act === "close";
    const to: PathPoint = closing ? line.points[0] : placeAfter(line, here());
    if (tool === "curvature") {
      const points = closing ? line.points : [...line.points, to];
      const auto = autoOf(line);
      if (!closing) auto.push(!keys.alt);
      return svgPath(onStage(curved({ points, closed: closing }, auto)));
    }
    const last = line.points[lastOf(line)];
    return svgPath(onStage(openEnds({ points: [last, to], closed: false })));
  }

  function onStage(line: PathLine): PathLine {
    const zoom = deps.zoom();
    return movedLine(line, { x: zoom, y: zoom }, deps.toStage({ x: 0, y: 0 }));
  }

  function redraw(): void {
    const tool = deps.tool();
    const line = tool && !following ? (press?.now ?? held(true)) : undefined;
    element.style.display = tool ? "" : "none";
    const put = (part: keyof typeof parts, d: string) => parts[part].setAttribute("d", d);
    if (!tool || !line) {
      for (const part of Object.values(parts)) part.setAttribute("d", "");
      if (!following) return;
      const d = `M${following.map((each) => place(deps.toStage(each))).join("L")}`;
      put("shade", d);
      put("line", d);
      showStart(closes(following) ? following[0] : undefined);
      return;
    }
    const d = svgPath(onStage(openEnds(line)));
    const onward = ahead(line, tool);
    // The light edge would hide a thin stroke's color.
    put("shade", deps.stroked() ? onward : d + onward);
    put("line", d + onward);
    const picked = press ? press.index : pickedIn(line);
    const points = onStage(line).points;
    put("points", points.map((point, i) => (i === picked ? "" : square(point))).join(""));
    put("picked", picked !== undefined && points[picked] ? square(points[picked]) : "");
    const handles = handlesOf(line, picked, tool);
    put(
      "arms",
      handles.map(({ point, ...to }) => `M${place(deps.toStage(point))}L${place(deps.toStage(to))}`).join(""),
    );
    put("handles", handles.map((to) => ring(deps.toStage(to), 3)).join(""));
    showStart(!press && next?.act === "close" ? line.points[0] : undefined);
  }

  // The point a path closes at, while letting go or a click would close it.
  function showStart(at: PathPlace | undefined): void {
    const d = at ? ring(deps.toStage(at), 7) : "";
    parts.startShade.setAttribute("d", d);
    parts.start.setAttribute("d", d);
  }

  function mark(): PenMark | undefined {
    if (!deps.tool()) return undefined;
    if (following) return closes(following) ? "close" : "free";
    const act = press?.act ?? next?.act;
    if (!act || act === "last") return "place";
    if (act === "handle" || act === "drag") return "none";
    if (press?.moved && act !== "place" && act !== "close") return "none";
    return act;
  }

  function hint(alt: string): string | undefined {
    const tool = deps.tool();
    if (!tool) return undefined;
    if (tool === "freeform") return "Drag to draw a path · end where it began to close it";
    const curves = tool === "curvature";
    const drawing = isDrawing() || press?.act === "place";
    const says: Record<Act, string> = {
      place: `${curves ? "Click to place points the curve runs through" : "Click for a corner, drag for a curve"}${drawing ? " · Enter ends the path" : ""}`,
      close: "Click to close the path",
      last: curves
        ? "Double-click for a corner"
        : shown.loose?.out
          ? "Click to end its curve here, or drag a new one"
          : "Drag for a curve from this point",
      continue: curves ? "Click to go on from this end, or drag to move it" : "Click or drag to go on from this end",
      add: "Click to add a point here",
      delete: "Click to delete the point, or drag to move it",
      drag: curves ? "Drag to move the point, or double-click for a corner" : "Drag to move the point",
      convert: "Click for a corner, drag for a curve",
      handle: `Drag to bend the curve · hold ${alt} for one side alone`,
      free: "",
    };
    return says[press?.act ?? next?.act ?? "place"];
  }

  // ---- The Controls tab ----

  function changedLine(change: PathChange): PathLine | undefined {
    const line = held();
    if (!line) return undefined;
    if (change.closed !== undefined) return openEnds({ ...line, closed: change.closed });
    const index = pickedIn(line);
    const point = index === undefined ? undefined : line.points[index];
    if (index === undefined || !point) return undefined;
    if (change.kind) return asKind(line, index, change.kind);
    const { x = point.x, y = point.y } = change;
    const put = withPoint(line, index, withHandles({ x, y }, point));
    return deps.tool() === "curvature" ? curved(put, autoOf(line)) : put;
  }

  function change(change: PathChange): void {
    const line = changedLine(change);
    if (!line) return;
    const { auto, ...rest } = shown;
    const drawing = isDrawing() && change.closed === undefined;
    const to = { ...rest, first: undefined, turned: undefined, drawing: drawing || undefined };
    keep(line, shown.first !== undefined, change.kind ? to : { ...to, auto });
  }

  function end(): void {
    if (!isDrawing()) return;
    const line = held();
    const at = shown.point;
    const point = shown.turned && line && at !== undefined ? lastOf(line) - at : at;
    set(shown.first ? {} : { point, auto: shown.turned ? undefined : shown.auto });
  }

  redraw();
  return {
    element,
    press: start,
    mark,
    hint,
    busy: () => press !== undefined || following !== undefined,
    drawing: isDrawing,
    end,
    cancel,
    canTakeBack: () => press !== undefined || following !== undefined || shown.first !== undefined,
    takeBack() {
      if (press || following) cancel();
      else if (shown.first) set({});
    },
    canDeletePoint() {
      const line = deps.tool() ? held() : undefined;
      const index = line && pickedIn(line);
      return index !== undefined && line?.points[index] !== undefined;
    },
    deletePoint() {
      const line = deps.tool() ? held() : undefined;
      const index = line && pickedIn(line);
      if (index === undefined || !line?.points[index]) return false;
      takeAway(index);
      return true;
    },
    picked() {
      const line = deps.tool() ? held() : undefined;
      const index = line && pickedIn(line);
      const point = index === undefined ? undefined : line?.points[index];
      if (index === undefined || !line || !point) return undefined;
      return { x: point.x, y: point.y, kind: kindOf(line, index), isEnd: isEnd(line, index) };
    },
    with: changedLine,
    change,
    canRefit,
    refit,
    shown: () => shown,
    restore(to) {
      press = undefined;
      following = undefined;
      const tool = deps.tool();
      const { first: _, drawing: __, turned: ___, loose: ____, ...rest } = to;
      set(!tool ? {} : tool === "freeform" ? rest : to);
    },
    reset() {
      press = undefined;
      following = undefined;
      set({});
    },
    move(by) {
      const shift = (at: PathPlace) => plus(at, by);
      if (shown.first) shown = { ...shown, first: { ...shown.first, ...shift(shown.first) } };
      if (tap) tap = { ...tap, ...shift(tap) };
      if (trace) {
        trace.drawn = trace.drawn.map(shift);
        trace.made = movedLine(trace.made, { x: 1, y: 1 }, by);
      }
      redraw();
    },
    redraw,
    dispose() {
      for (const [type, listener] of listeners) window.removeEventListener(type, listener);
    },
  };
}
