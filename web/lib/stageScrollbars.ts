// Scrollbars for a view drawn under one pan-and-zoom transform (panZoom.ts),
// where the browser has no scrolling box to put its own on. A bar shows on an
// axis where some content lies outside the view. Its range is the content and
// the view together, so a view panned past the content still shows where it
// is. stage-scrollbars.css draws them as the app's own scrollbars look.
import type { Viewport } from "@xyflow/system";
import { el } from "./dom.ts";

/** A box in the view's own units, before the zoom. */
export interface ContentBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** One axis of the range, in stage pixels, the view running from 0. */
export interface AxisRange {
  start: number;
  end: number;
}

export interface StageScrollbars {
  /** Both bars, for the host to lay over its stage. */
  readonly elements: readonly HTMLElement[];
  /** What the view scrolls over; none hides both bars. */
  setContent(content: ContentBox | undefined): void;
  /** Every step of a pan or zoom. */
  show(view: Viewport): void;
  dispose(): void;
}

export interface StageScrollbarsSetup {
  /** The element the view is drawn in; its size is the view's. */
  stage: HTMLElement;
  /** A box floating in the stage's bottom-right corner, which both bars end
   * short of. */
  corner?: HTMLElement;
  /** Pans the view, over `duration` milliseconds. The bars move only once
   * the host hands them the new view, as after any pan. */
  panTo(view: Viewport, duration?: number): void;
}

// The shortest a thumb gets, in pixels, so a long range keeps one to grab.
const MIN_THUMB = 20;
// A click on the track moves by this share of the view.
const PAGE = 0.875;
// Pixels between a bar's end and the corner box.
const CORNER_GAP = 4;

/** The thumb on a track `track` pixels long, or none while less than a
 * pixel of the range lies outside a view `view` pixels long. */
export function thumbOn(range: AxisRange, view: number, track: number): { start: number; length: number } | undefined {
  const span = range.end - range.start;
  const overflow = span - view;
  if (overflow < 1 || track <= 0) return undefined;
  const length = Math.min(track, Math.max(MIN_THUMB, (track * view) / span));
  const start = (-range.start / overflow) * (track - length);
  return { start: Math.min(track - length, Math.max(0, start)), length };
}

/** The content's extent on one axis, in stage pixels, widened to the view. */
export function rangeOn(start: number, end: number, view: number): AxisRange {
  return { start: Math.min(start, 0), end: Math.max(end, view) };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function createStageScrollbars(setup: StageScrollbarsSetup): StageScrollbars {
  let content: ContentBox | undefined;
  let view: Viewport | undefined;
  const sizes = new Map<Element, { width: number; height: number }>();
  const sizeOf = (target: Element) => sizes.get(target) ?? { width: 0, height: 0 };

  const bars = (["x", "y"] as const).map((axis) => {
    const horizontal = axis === "x";
    const element = el("div", `stage-scrollbar stage-scrollbar-${axis} fades-when-away`);
    const thumb = el("div", "stage-scrollbar-thumb");
    element.append(thumb);
    // The range a thumb drag started on, in the view's own units: measured
    // afresh, it would shrink as the view leaves empty space, and the thumb
    // would slide out from under the pointer.
    let held: AxisRange | undefined;
    let stopDrag: (() => void) | undefined;

    const length = () => (horizontal ? sizeOf(setup.stage).width : sizeOf(setup.stage).height);
    const track = () => (horizontal ? sizeOf(element).width : sizeOf(element).height);
    const offset = (at: Viewport) => (horizontal ? at.x : at.y);
    const moved = (at: Viewport, to: number): Viewport => (horizontal ? { ...at, x: to } : { ...at, y: to });

    function range(at: Viewport): AxisRange | undefined {
      if (held) return { start: offset(at) + held.start * at.zoom, end: offset(at) + held.end * at.zoom };
      if (!content) return undefined;
      const from = horizontal ? content.left : content.top;
      const to = horizontal ? content.right : content.bottom;
      return rangeOn(offset(at) + from * at.zoom, offset(at) + to * at.zoom, length());
    }

    function draw(): void {
      const shown = view && range(view);
      const at = shown && thumbOn(shown, length(), track());
      element.classList.toggle("is-overflowing", at !== undefined);
      if (!at) return;
      thumb.style[horizontal ? "width" : "height"] = `${at.length}px`;
      thumb.style.transform = horizontal ? `translateX(${at.start}px)` : `translateY(${at.start}px)`;
    }

    // Pans by `by` stage pixels, kept inside the range.
    function scrollBy(by: number, duration?: number): void {
      const shown = view && range(view);
      if (!view || !shown) return;
      const kept = clamp(by, shown.start, shown.end - length());
      if (kept) setup.panTo(moved(view, offset(view) - kept), duration);
    }

    thumb.addEventListener("pointerdown", (event) => {
      const shown = view && range(view);
      const at = shown && thumbOn(shown, length(), track());
      if (event.button !== 0 || !view || !shown || !at) return;
      event.preventDefault();
      event.stopPropagation();
      const from = view;
      const pressed = horizontal ? event.clientX : event.clientY;
      const perPixel = (shown.end - shown.start - length()) / Math.max(1, track() - at.length);
      held = { start: (shown.start - offset(from)) / from.zoom, end: (shown.end - offset(from)) / from.zoom };
      thumb.classList.add("is-dragging");
      const move = (moveEvent: PointerEvent) => {
        const by = ((horizontal ? moveEvent.clientX : moveEvent.clientY) - pressed) * perPixel;
        setup.panTo(moved(from, offset(from) - clamp(by, shown.start, shown.end - length())));
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", stop);
        window.removeEventListener("pointercancel", stop);
        thumb.classList.remove("is-dragging");
        held = undefined;
        stopDrag = undefined;
        draw();
      };
      stopDrag = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", stop);
      window.addEventListener("pointercancel", stop);
    });

    // A press on the track pages toward it.
    element.addEventListener("pointerdown", (event) => {
      if (event.target !== element || event.button !== 0 || !view) return;
      event.preventDefault();
      const rect = thumb.getBoundingClientRect();
      const before = horizontal ? event.clientX < rect.left : event.clientY < rect.top;
      scrollBy((before ? -1 : 1) * length() * PAGE, 150);
    });

    // The wheel pans along a bar; over the stage it keeps zooming.
    element.addEventListener(
      "wheel",
      (event) => {
        event.preventDefault();
        const along = horizontal ? event.deltaX || event.deltaY : event.deltaY || event.deltaX;
        const unit =
          event.deltaMode === WheelEvent.DOM_DELTA_LINE
            ? 16
            : event.deltaMode === WheelEvent.DOM_DELTA_PAGE
              ? length()
              : 1;
        scrollBy(along * unit);
      },
      { passive: false },
    );

    return { element, draw, stop: () => stopDrag?.() };
  });

  function drawAll(): void {
    for (const bar of bars) bar.draw();
  }

  function clearCorner(): void {
    const corner = setup.corner;
    if (!corner) return;
    const stage = setup.stage.getBoundingClientRect();
    const box = corner.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const [x, y] = bars;
    x.element.style.right = `${Math.max(0, stage.right - box.left + CORNER_GAP)}px`;
    y.element.style.bottom = `${Math.max(0, stage.bottom - box.top + CORNER_GAP)}px`;
  }

  // Sizes come from the observer, not read at each pan step, which would lay
  // the page out again at every frame of a gesture.
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      sizes.set(entry.target, { width: entry.contentRect.width, height: entry.contentRect.height });
    }
    clearCorner();
    drawAll();
  });
  observer.observe(setup.stage);
  for (const bar of bars) observer.observe(bar.element);
  if (setup.corner) observer.observe(setup.corner);

  return {
    elements: bars.map((bar) => bar.element),
    setContent(next) {
      content = next;
      drawAll();
    },
    show(next) {
      view = next;
      drawAll();
    },
    dispose() {
      observer.disconnect();
      for (const bar of bars) bar.stop();
    },
  };
}
