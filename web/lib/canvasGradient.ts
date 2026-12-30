// A layer's gradient in its settings: a bar of its stops, a handle for each
// that slides along it, and the color, opacity and position of the one
// selected, which the line on the canvas marks too. A press on the bar between
// handles adds a stop.
//
// Dragging, stepping and picking a color all draw as they go and keep nothing
// until they end, so each is one edit.
import {
  GRADIENT_STOPS,
  type GradientStop,
  type GradientType,
  type LayerGradient,
} from "../../src/protocol/canvasGradient.ts";
import { LINE_DEFAULTS, LINE_DIRECTIONS } from "../../src/protocol/canvasLine.ts";
import { type CanvasShape, SHAPE_DEFAULTS, shapeMarkup } from "../../src/protocol/canvasShape.ts";
import { createCanvasSwatch } from "./canvasSwatch.ts";
import { hexToRgb, rgbToHex } from "./color.ts";
import { el, iconButton } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";

export type Stops = readonly GradientStop[];

type Run = Pick<LayerGradient, "from" | "to">;
const FIRST_LINES: Record<GradientType, Run> = {
  linear: { from: { x: 50, y: 0 }, to: { x: 50, y: 100 } },
  radial: { from: { x: 50, y: 50 }, to: { x: 100, y: 50 } },
};

/** Where a gradient runs until a drag sets its line. On a line shape, from its
 * start or its middle to its end: its box can be a pixel tall. */
export function firstLine(type: GradientType, { shape, direction }: Pick<Holder, "shape" | "direction">): Run {
  if (shape !== "line") return FIRST_LINES[type];
  const { x, y } = LINE_DIRECTIONS[direction ?? LINE_DEFAULTS.direction];
  const middle = { x: 50, y: 50 };
  const from = type === "linear" ? { x: 50 - 50 * x, y: 50 - 50 * y } : middle;
  return { from, to: { x: 50 + 50 * x, y: 50 + 50 * y } };
}

/** Whether nobody drew the gradient's line since its first one. */
export function isFirstLine({ type, from, to }: LayerGradient, layer: Holder): boolean {
  const first = firstLine(type, layer);
  return from.x === first.from.x && from.y === first.from.y && to.x === first.to.x && to.y === first.to.y;
}

type Holder = Partial<Pick<CanvasShape, "color" | "gradient" | "shape" | "direction">>;

/** The layer's gradient as `type`, or a first one: a shape's own color, else
 * black, fading to clear. A line nobody drew moves to where the other type
 * starts. */
export function gradientAs(type: GradientType, layer: Holder = {}): LayerGradient {
  const { gradient } = layer;
  if (gradient) return { ...gradient, type, ...(isFirstLine(gradient, layer) ? firstLine(type, layer) : {}) };
  const color = layer.color && layer.color !== "none" ? layer.color : SHAPE_DEFAULTS.color;
  return {
    type,
    ...firstLine(type, layer),
    stops: [
      { color, opacity: 1, place: 0 },
      { color, opacity: 0, place: 100 },
    ],
  };
}

/** The stop that changes nothing at `place`: the color and opacity the
 * gradient already has there. */
export function stopAt(stops: Stops, place: number): GradientStop {
  const next = stops.findIndex((stop) => stop.place > place);
  const after = stops[next < 0 ? stops.length - 1 : next];
  const before = next === 0 ? after : stops[(next < 0 ? stops.length : next) - 1];
  const span = after.place - before.place;
  const share = span ? (place - before.place) / span : 0;
  const mix = (a: number, b: number) => a + (b - a) * share;
  const [from, to] = [hexToRgb(before.color), hexToRgb(after.color)];
  return {
    color: rgbToHex(from.map((channel, i) => Math.round(mix(channel, to[i])))),
    opacity: Math.round(mix(before.opacity, after.opacity) * 100) / 100,
    place,
  };
}

/** The stops with one more at `place`, the last of those there, and which it
 * is. */
export function addStop(stops: Stops, place: number): { stops: Stops; index: number } {
  const next = stops.findIndex((stop) => stop.place > place);
  const index = next < 0 ? stops.length : next;
  return { stops: stops.toSpliced(index, 0, stopAt(stops, place)), index };
}

/** The stops with one moved to `place`, held by those on either side, so they
 * stay in order. */
export function moveStop(stops: Stops, index: number, place: number): Stops {
  const least = stops[index - 1]?.place ?? 0;
  const most = stops[index + 1]?.place ?? 100;
  return stops.with(index, { ...stops[index], place: Math.min(most, Math.max(least, Math.round(place))) });
}

/** Which of the handles in one place is on top: the last, and at the end the
 * first, the one that can still move away. */
export function stopLayer(stops: Stops, index: number): number {
  return stops[index].place === 100 ? stops.length - index : index;
}

export type GradientEditor = ReturnType<typeof createGradientEditor>;

// How near a handle's middle a press on the bar takes that handle, in pixels.
const REACH = 6;

export function createGradientEditor(options: {
  preview(stops: Stops): void;
  change(stops: Stops): void;
  cancel(): void;
  /** Another stop is the one selected. */
  selected(): void;
}) {
  let editable = false;
  let saved: Stops = [];
  // The stops as drawn while an edit is under way.
  let draft: Stops | undefined;
  let current = 0;
  let drag: { id: number; offset: number; from: Stops; was: number } | undefined;

  const element = el("div", "canvas-gradient");
  const track = el("div", "canvas-gradient-track");
  const bar = el("div", "canvas-gradient-bar");
  track.append(bar);
  const handles: HTMLButtonElement[] = [];
  const fields = el("div", "canvas-gradient-fields");
  element.append(track, fields);

  const swatch = createCanvasSwatch({
    label: "Stop color",
    preview: (color) => preview(changed({ color })),
    change: (color) => commit(changed({ color })),
    cancel,
  });
  const percent = { min: 0, max: 100, step: 1, unit: "%", filled: true };
  const opacity = createNumberBox({
    label: "Stop opacity",
    mark: { glyph: "var(--icon-opacity)" },
    ...percent,
    reset: 100,
    preview: (n) => preview(changed({ opacity: n / 100 })),
    change: (n = 100) => commit(changed({ opacity: n / 100 })),
    cancel,
  });
  const place = createNumberBox({
    label: "Stop position",
    mark: { glyph: "var(--icon-distance)" },
    ...percent,
    preview: (n) => preview(moveStop(saved, current, n)),
    change: (n = 0) => commit(moveStop(saved, current, n)),
    cancel,
  });
  const remove = iconButton("canvas-gradient-remove", "Remove the stop");
  remove.append(el("span", "canvas-gradient-remove-glyph"));
  remove.addEventListener("click", () => removeStop());
  fields.append(swatch.element, opacity.element, place.element, remove);

  const changed = (change: Partial<GradientStop>): Stops =>
    saved.map((stop, i) => (i === current ? { ...stop, ...change } : stop));

  function draw(): void {
    const stops = draft ?? saved;
    current = Math.min(current, stops.length - 1);
    while (handles.length < stops.length) handles.push(addHandle(handles.length));
    for (const extra of handles.splice(stops.length)) extra.remove();
    // The canvas's own drawing of the stops: CSS mixes a clear color otherwise.
    const line = { type: "linear", from: { x: 0, y: 0 }, to: { x: 100, y: 0 } } as const;
    const box = { shape: "rectangle", width: 100, height: 1, color: "none" } as const;
    bar.innerHTML = `<svg viewBox="0 0 100 1" preserveAspectRatio="none" aria-hidden="true">${shapeMarkup({ ...box, gradient: { ...line, stops } })}</svg>`;
    for (const [i, handle] of handles.entries()) {
      const stop = stops[i];
      handle.disabled = !editable;
      handle.style.left = `${stop.place}%`;
      handle.style.zIndex = String(stopLayer(stops, i));
      handle.style.setProperty("--tone", stop.color);
      handle.setAttribute("aria-label", `Stop ${i + 1}`);
      handle.setAttribute("aria-valuemin", String(stops[i - 1]?.place ?? 0));
      handle.setAttribute("aria-valuemax", String(stops[i + 1]?.place ?? 100));
      handle.setAttribute("aria-valuenow", String(stop.place));
      handle.setAttribute("aria-valuetext", `${stop.place}%, ${stop.color}, ${Math.round(stop.opacity * 100)}% opaque`);
      handle.setAttribute("aria-current", String(i === current));
    }
    remove.disabled = !editable || stops.length <= GRADIENT_STOPS.min;
    if (editable && stops.length < GRADIENT_STOPS.max) bar.dataset.tooltip = "Click to add a stop";
    else delete bar.dataset.tooltip;
    // A field that previews would take the number it draws as the one it
    // holds, and keep nothing.
    if (draft && !drag) return;
    const stop = stops[current];
    swatch.show(stop.color, editable);
    opacity.show(Math.round(stop.opacity * 100));
    place.show(stop.place);
    opacity.setDisabled(!editable);
    place.setDisabled(!editable);
  }

  function preview(stops: Stops): void {
    if (!editable) return;
    draft = stops;
    draw();
    options.preview(stops);
  }

  function commit(stops: Stops): void {
    if (!editable) return;
    drag = draft = undefined;
    saved = stops;
    draw();
    options.change(stops);
  }

  function cancel(): void {
    const pending = draft;
    const was = current;
    if (drag) current = drag.was;
    drag = draft = undefined;
    draw();
    if (pending) options.cancel();
    else if (current !== was) options.selected();
  }

  function select(index: number): void {
    current = index;
    draw();
  }

  function removeStop(): void {
    if (!editable || drag || saved.length <= GRADIENT_STOPS.min) return;
    const focused = element.contains(document.activeElement);
    const left = saved.filter((_, i) => i !== current);
    current = Math.min(current, left.length - 1);
    commit(left);
    if (focused) handles[current].focus({ preventScroll: true });
  }

  function addHandle(index: number): HTMLButtonElement {
    const handle = el("button", "canvas-levels-handle");
    handle.type = "button";
    handle.setAttribute("role", "slider");
    handle.addEventListener("focus", () => {
      if (drag || current === index) return;
      select(index);
      options.selected();
    });
    handle.addEventListener("keydown", (event) => {
      if (!editable || drag || event.ctrlKey || event.metaKey || event.altKey) return;
      const step = event.shiftKey ? 10 : 1;
      const from = saved[current].place;
      if (event.key === "Delete" || event.key === "Backspace") removeStop();
      else if (event.key === "Home") commit(moveStop(saved, current, 0));
      else if (event.key === "End") commit(moveStop(saved, current, 100));
      else if (event.key === "ArrowUp" || event.key === "ArrowRight") commit(moveStop(saved, current, from + step));
      else if (event.key === "ArrowDown" || event.key === "ArrowLeft") commit(moveStop(saved, current, from - step));
      else return;
      event.preventDefault();
      event.stopPropagation();
    });
    track.append(handle);
    return handle;
  }

  const placeAt = (event: PointerEvent) => {
    const { left, width } = track.getBoundingClientRect();
    return ((event.clientX - left) / width) * 100;
  };

  track.addEventListener("pointerdown", (event) => {
    if (!editable || drag || event.button !== 0) return;
    event.preventDefault();
    // A number still being typed is this stop's, not the next one's.
    if (document.activeElement instanceof HTMLInputElement && element.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    const { width } = track.getBoundingClientRect();
    const at = placeAt(event);
    const near = (i: number) => (Math.abs(saved[i].place - at) / 100) * width;
    const nearest = saved.reduce((best, _, i) => (near(i) < near(best) ? i : best), 0);
    const pressed = handles.indexOf(event.target as HTMLButtonElement);
    const was = current;
    let from = saved;
    if (pressed >= 0) current = pressed;
    else if (near(nearest) <= REACH || saved.length >= GRADIENT_STOPS.max) current = nearest;
    else ({ stops: from, index: current } = addStop(saved, Math.min(100, Math.max(0, Math.round(at)))));
    drag = { id: event.pointerId, offset: from[current].place - at, from, was };
    track.setPointerCapture?.(event.pointerId);
    if (from !== saved) preview(from);
    else {
      draw();
      if (current !== was) options.selected();
    }
    handles[current].focus({ preventScroll: true });
  });
  track.addEventListener("pointermove", (event) => {
    if (drag?.id !== event.pointerId) return;
    const next = moveStop(drag.from, current, placeAt(event) + drag.offset);
    if (next[current].place !== (draft ?? saved)[current].place) preview(next);
  });
  track.addEventListener("pointerup", (event) => {
    if (drag?.id !== event.pointerId) return;
    const next = moveStop(drag.from, current, placeAt(event) + drag.offset);
    if (drag.from !== saved || next[current].place !== saved[current].place) commit(next);
    else {
      // A press alone selects.
      drag.was = current;
      cancel();
    }
  });
  const lost = (event: PointerEvent) => {
    if (drag?.id === event.pointerId) cancel();
  };
  track.addEventListener("pointercancel", lost);
  track.addEventListener("lostpointercapture", lost);
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !drag) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  });

  return {
    element,
    select,
    /** Which stop is selected. */
    current: () => current,
    /** The stops the layer holds. An edit under way outlasts a redraw that
     * changes none of them. */
    show(stops: Stops, canEdit: boolean): void {
      if (JSON.stringify(stops) !== JSON.stringify(saved) || !canEdit) drag = draft = undefined;
      saved = stops;
      editable = canEdit;
      draw();
    },
  };
}
