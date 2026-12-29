// The ball under a selected 3D object that turns it: a globe whose lines stand
// as the object does, dragged as if the object's own surface were under the
// pointer, or turned with the arrow keys.
import type { ObjectView } from "../../src/protocol/canvasObject.ts";
import { VIEW_LIMITS, viewValue } from "../../src/protocol/canvasObject.ts";
import { svgShape } from "./canvasMaskDrawing.ts";
import { el } from "./dom.ts";

// Degrees for each pixel the pointer moves, for each press of an arrow key,
// and between the steps Shift keeps to.
const PER_PIXEL = 0.5;
const PER_KEY = 5;
const SNAP = 15;
const RADIUS = 14;

const DEGREES = Math.PI / 180;
const { min: LOWEST, max: HIGHEST } = VIEW_LIMITS.tilt;

/** The same turn, from -180 up to but not including 180. */
export const wrappedTurn = (turn: number): number => ((((Math.round(turn) + 180) % 360) + 360) % 360) - 180;

const degreesText = (value: number): string => `${value < 0 ? `\u2212${-value}` : value}°`;

/** `view` after its surface moves `right` and `down` by so many degrees. */
export function turnedView(view: ObjectView, right: number, down: number, snap: boolean): ObjectView {
  const step = (value: number) => (snap ? Math.round(value / SNAP) * SNAP : Math.round(value));
  return {
    ...view,
    turn: wrappedTurn(step(view.turn + right)),
    tilt: Math.min(HIGHEST, Math.max(LOWEST, step(view.tilt + down))),
  };
}

/** `view` after the pointer moves by `by` screen pixels from where it pressed,
 * on a layer that stands `rotation` degrees clockwise. */
export function draggedView(
  view: ObjectView,
  by: { x: number; y: number },
  rotation: number,
  snap: boolean,
): ObjectView {
  const [cos, sin] = [Math.cos(rotation * DEGREES), Math.sin(rotation * DEGREES)];
  const right = by.x * cos + by.y * sin;
  const down = by.y * cos - by.x * sin;
  return turnedView(view, right * PER_PIXEL, down * PER_PIXEL, snap);
}

const ARROWS: Record<string, readonly [number, number] | undefined> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** The arrow keys on `element`. `step` hears each press, as degrees right and
 * down, and `end` whether to keep what they drew: once the key is let go or
 * the focus leaves, so a key held down is one change. */
export function followArrows(
  element: HTMLElement,
  step: (right: number, down: number, snap: boolean) => void,
  end: (keep: boolean) => void,
): void {
  let stepping = false;
  const stop = (keep: boolean) => {
    if (!stepping) return;
    stepping = false;
    end(keep);
  };
  element.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && stepping) {
      event.preventDefault();
      event.stopPropagation();
      stop(false);
      return;
    }
    const by = ARROWS[event.key];
    if (!by || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    stepping = true;
    const size = event.shiftKey ? SNAP : PER_KEY;
    step(by[0] * size, by[1] * size, event.shiftKey);
  });
  element.addEventListener("keyup", (event) => {
    if (ARROWS[event.key]) stop(true);
  });
  element.addEventListener("blur", () => stop(true));
}

type Point3 = readonly [number, number, number];

// The part of a circle around the object that faces the viewer.
function arc(circle: (angle: number) => Point3, { turn, tilt, roll = 0 }: ObjectView): string {
  const [a, b, c] = [turn * DEGREES, tilt * DEGREES, roll * DEGREES];
  let path = "";
  let drawing = false;
  for (let i = 0; i <= 96; i++) {
    const [ox, oy, pz] = circle((i / 48) * Math.PI);
    const px = ox * Math.cos(c) + oy * Math.sin(c);
    const py = oy * Math.cos(c) - ox * Math.sin(c);
    const x = px * Math.cos(a) + pz * Math.sin(a);
    const depth = pz * Math.cos(a) - px * Math.sin(a);
    const y = py * Math.cos(b) - depth * Math.sin(b);
    const z = py * Math.sin(b) + depth * Math.cos(b);
    if (z < -0.001) {
      drawing = false;
      continue;
    }
    path += `${drawing ? "L" : "M"}${(x * RADIUS).toFixed(2)} ${(-y * RADIUS).toFixed(2)}`;
    drawing = true;
  }
  return path;
}

const CIRCLES: ((angle: number) => Point3)[] = [
  (t) => [Math.cos(t), 0, Math.sin(t)],
  (t) => [0, Math.cos(t), Math.sin(t)],
  (t) => [Math.cos(t), Math.sin(t), 0],
];

export interface ObjectBallOptions {
  /** A press, for the stage to follow. */
  press(event: PointerEvent): void;
  /** The arrow keys turned it to `view`: draw it, keep nothing. */
  preview(view: ObjectView): void;
  /** They stopped, at `view`. */
  end(view: ObjectView, keep: boolean): void;
}

export interface ObjectBall {
  /** The ball, then the label that says how the object stands. */
  elements: [HTMLElement, HTMLElement];
  /** Shows a view, or nothing where the object can't be turned. */
  show(view: ObjectView | undefined): void;
  /** Whether the label shows. */
  say(on: boolean): void;
}

export function createObjectBall({ press, preview, end }: ObjectBallOptions): ObjectBall {
  const ball = el("div", "canvas-object-ball nopan");
  ball.tabIndex = 0;
  ball.setAttribute("role", "slider");
  ball.setAttribute("aria-label", "Turn the object");
  ball.setAttribute("aria-valuemin", String(VIEW_LIMITS.turn.min));
  ball.setAttribute("aria-valuemax", String(VIEW_LIMITS.turn.max));
  ball.dataset.tooltip = "Turn · Hold Shift for 15° steps";
  ball.hidden = true;
  const globe = svgShape("svg", { viewBox: "-16 -16 32 32", "aria-hidden": "true" });
  const lines = CIRCLES.map(() => svgShape("path", {}));
  globe.append(svgShape("circle", { r: String(RADIUS) }), ...lines);
  ball.append(globe);
  // The ball says the same to a screen reader.
  const label = el("div", "overlay-label canvas-object-said");
  label.setAttribute("aria-hidden", "true");
  label.hidden = true;
  const text = el("span");
  label.append(text);

  let shown: ObjectView | undefined;
  const say = (on: boolean) => {
    label.hidden = !on;
  };
  ball.addEventListener("pointerdown", press);
  followArrows(
    ball,
    (right, down, snap) => {
      if (!shown) return;
      say(true);
      preview(turnedView(shown, right, down, snap));
    },
    (keep) => {
      say(false);
      if (shown) end(shown, keep);
    },
  );
  return {
    elements: [ball, label],
    show(view) {
      ball.hidden = !view;
      if (!view) say(false);
      if (!view || (shown && viewValue(shown) === viewValue(view))) {
        shown = view;
        return;
      }
      shown = view;
      for (const [index, line] of lines.entries()) line.setAttribute("d", arc(CIRCLES[index], view));
      const [turn, tilt] = [degreesText(view.turn), degreesText(view.tilt)];
      text.textContent = `Turn ${turn} · Tilt ${tilt}`;
      ball.setAttribute("aria-valuenow", String(view.turn));
      ball.setAttribute("aria-valuetext", `Turn ${turn}, tilt ${tilt}`);
    },
    say,
  };
}
