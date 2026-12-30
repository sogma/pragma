// The selected layer compared with the canvas without it: what the original
// side leaves out, and the line between the two.
import type { CanvasLayer } from "../../src/protocol/canvasFile.ts";
import { isFillLayer, type LayerPath, layerAtPath, removeAt, replaceAt } from "../core/canvasLayerTree.ts";
import { type EffectKey, effectKeys, effectOf } from "./canvasEffects.ts";
import { el } from "./dom.ts";

/** What is selected of a layer, when that isn't the layer itself. */
export type ComparedPart = { adjust: number } | { effect: EffectKey } | "mask";

/** The layers without what is selected of the one at `at`: the part, else all
 * of its adjustments and effects, else the layer. A hidden adjustment or
 * effect counts, or shutting the last one's eye would take the layer out. */
export function layersWithout(layers: readonly CanvasLayer[], at: LayerPath, part?: ComparedPart): CanvasLayer[] {
  const layer = layerAtPath(layers, at);
  if (!layer || layer.kind === "unsupported") return [...layers];
  const change = (without: object) => replaceAt(layers, at, { ...layer, ...without } as CanvasLayer);
  if (part === "mask") return change({ mask: undefined });
  if (layer.kind === "adjustment" || isFillLayer(layer)) return removeAt(layers, at);
  if (part && "effect" in part) return change({ [part.effect]: undefined });
  if (part) {
    const rest = layer.adjustments?.filter((_, index) => index !== part.adjust);
    return change({ adjustments: rest?.length ? rest : undefined });
  }
  const effects = effectKeys(layer).filter((key) => effectOf(layer, key) !== undefined);
  if (!layer.adjustments?.length && !effects.length) return removeAt(layers, at);
  return change({ adjustments: undefined, ...Object.fromEntries(effects.map((key) => [key, undefined])) });
}

interface Edges {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CompareView {
  /** The canvas's size. */
  size(): { width: number; height: number };
  /** The stage's edges, in canvas pixels. */
  edges(): Edges;
  /** How far up and to the right a label may lie in the stage, clear of the
   * controls floating there, in canvas pixels. */
  clear(): Pick<Edges, "top" | "right">;
  /** How far the canvas's layers have moved since it opened. */
  shift(): number;
  zoom(): number;
  /** A place in the window, in canvas pixels across. */
  toCanvas(clientX: number): number;
}

// How near the stage's edge, in screen pixels, the line counts as lost.
const LOST_PX = 8;
// How far a side's label sits in from the corner, its height, and the least
// width that leaves room for a few of its letters, in screen pixels too.
const LABEL_INSET = 12;
const LABEL_HEIGHT = 24;
const LABEL_ROOM = 40;
// How much of the canvas's width in view a drag crosses before the line fades:
// less is placing it, more is comparing.
const FADE_SHARE = 0.03;

/** The line lies in `viewport`, which holds its place as `--canvas-compare`
 * for the two drawings to end at (web/styles/canvas-compare.css). */
export function createCompareLine(viewport: HTMLElement, view: CompareView) {
  const element = el("div", "canvas-compare-line nopan");
  element.hidden = true;
  element.tabIndex = 0;
  element.setAttribute("role", "slider");
  element.setAttribute("aria-label", "Compare line");
  element.setAttribute("aria-valuemin", "0");
  element.setAttribute("aria-valuemax", "100");
  const grip = el("span", "canvas-compare-grip");
  const before = el("div", "overlay-label canvas-compare-label");
  before.append(el("span", undefined, "Original"));
  const after = el("div", "overlay-label canvas-compare-label is-after");
  const afterName = el("span");
  after.append(afterName);
  element.append(grip, before, after);
  // Less the layers' shift, so the line stays on the picture as an infinite
  // canvas grows to the left. Undefined till the line first shows.
  let held: number | undefined;

  const clamp = (value: number, from: number, to: number) => Math.min(Math.max(value, from), Math.max(from, to));

  function inView(): Edges {
    const { width, height } = view.size();
    const { left, top, right, bottom } = view.edges();
    return {
      left: clamp(left, 0, width),
      top: clamp(top, 0, height),
      right: clamp(right, 0, width),
      bottom: clamp(bottom, 0, height),
    };
  }

  function across(): number {
    const { width } = view.size();
    // Kept from here on: a middle worked out anew would slide along the
    // picture as the canvas grows.
    held ??= width / 2 - view.shift();
    return clamp(held + view.shift(), 0, width);
  }

  function place(): void {
    if (element.hidden) return;
    const { width, height } = view.size();
    const { top, bottom } = inView();
    const x = across();
    viewport.style.setProperty("--canvas-compare", `${x}px`);
    element.style.height = `${height}px`;
    grip.style.top = `${(top + bottom) / 2}px`;
    element.setAttribute("aria-valuenow", String(width ? Math.round((x / width) * 100) : 0));
    placeLabels(x);
  }

  function placeLabels(x: number): void {
    const zoom = view.zoom();
    const inset = LABEL_INSET / zoom;
    const { left, top, right, bottom } = inView();
    const clear = view.clear();
    const from = left + inset;
    const to = Math.min(right - inset, clear.right);
    const y = Math.max(top + inset, clear.top);
    before.style.left = `${from - x}px`;
    after.style.right = `${x - to}px`;
    for (const [label, across] of [
      [before, Math.min(x, right) - inset - from],
      [after, to - Math.max(x, left) - inset],
    ] as const) {
      const room = across * zoom;
      label.style.top = `${y}px`;
      label.style.maxWidth = `${room}px`;
      label.hidden = room < LABEL_ROOM || (bottom - y) * zoom < LABEL_HEIGHT;
    }
  }

  function moveTo(x: number): void {
    const { left, right } = inView();
    held = clamp(x, left, right) - view.shift();
    place();
  }

  // Back to the middle of what shows, once a pan or a zoom has taken it out
  // of sight.
  function settle(): void {
    if (element.hidden) return;
    const { left, right } = view.edges();
    const margin = LOST_PX / view.zoom();
    const x = across();
    if (x >= left + margin && x <= right - margin) return;
    const shown = inView();
    if (shown.right > shown.left) moveTo((shown.left + shown.right) / 2);
  }

  element.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    const from = across();
    const grabbed = view.toCanvas(event.clientX) - from;
    element.setPointerCapture?.(event.pointerId);
    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId !== event.pointerId) return;
      moveTo(view.toCanvas(moveEvent.clientX) - grabbed);
      const { left, right } = inView();
      // Faded till the drag ends, so going back over the start keeps it away.
      if (Math.abs(across() - from) > (right - left) * FADE_SHARE) element.classList.add("is-comparing");
    };
    const stop = (stopEvent: PointerEvent) => {
      if (stopEvent.pointerId !== event.pointerId) return;
      element.removeEventListener("pointermove", move);
      element.removeEventListener("pointerup", stop);
      element.removeEventListener("pointercancel", stop);
      element.classList.remove("is-comparing");
    };
    element.addEventListener("pointermove", move);
    element.addEventListener("pointerup", stop);
    element.addEventListener("pointercancel", stop);
  });
  // A press is the line's alone: it pans nothing, selects no layer, fits no
  // canvas and leaves the keyboard with the stage.
  element.addEventListener("mousedown", (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
  });
  for (const type of ["click", "dblclick"]) element.addEventListener(type, (event) => event.stopPropagation());
  element.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { left, right } = inView();
    const step = ((right - left) / 100) * (event.shiftKey ? 10 : 1);
    const to = {
      ArrowLeft: across() - step,
      ArrowDown: across() - step,
      ArrowRight: across() + step,
      ArrowUp: across() + step,
      Home: left,
      End: right,
    }[event.key];
    if (to === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    moveTo(to);
  });

  return {
    element,
    /** With what the right side has and the original goes without, by name;
     * no line without one. */
    show(name: string | undefined): void {
      const shows = name !== undefined && element.hidden;
      element.hidden = name === undefined;
      afterName.textContent = name ?? "";
      place();
      if (shows) settle();
    },
    place,
    settle,
    /** Another canvas opened: the line starts in its middle. */
    reset(): void {
      held = undefined;
    },
  };
}
