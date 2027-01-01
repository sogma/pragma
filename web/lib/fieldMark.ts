// A field's label drawn inside its box, a letter or a glyph whose name shows
// as its tooltip. Dragging it sideways changes the field's number, one step
// every two pixels and ten with Shift; a press that doesn't move is a click,
// and a double click puts back the field's default where it has one.
import { el } from "./dom.ts";

// Pixels of travel for one step, and the travel a press may wobble by and
// still count as a click.
const DRAG_STEP = 2;
const DRAG_SLOP = 3;

/** What a mark shows of its label: a letter, or a glyph token's var(). */
export type FieldMarkShape = { letter: string } | { glyph: string };

export interface FieldMarkDrag {
  /** A filled slider's value limits, which can extend past its visible track. */
  slider?: { min: number; max: number };
  /** The number a drag starts from; undefined refuses the drag. */
  start(): number | undefined;
  /** Preview the drag and return the value shown after applying its limits. */
  move(from: number, steps: number): number;
  /** The drag ended: kept on release, dropped when the pointer was lost. */
  end(kept: boolean): void;
  /** A press that didn't move. */
  click(): void;
  /** A double click: put back the field's default. */
  reset?(): void;
}

export function createFieldMark(label: string, shape: FieldMarkShape, drag: FieldMarkDrag): HTMLSpanElement {
  const mark = el("span", "field-mark");
  mark.setAttribute("aria-hidden", "true");
  mark.dataset.tooltip = label;
  if ("letter" in shape) mark.textContent = shape.letter;
  else {
    const glyph = el("span", "field-mark-glyph");
    glyph.style.setProperty("--glyph", shape.glyph);
    mark.append(glyph);
  }

  // Chrome can send a double click after two quick drags from the same spot.
  // Only reset a slider when neither press was a drag.
  let lastWasDrag = false;
  let allowReset = true;
  mark.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const start = drag.start();
    if (start === undefined) return;
    event.preventDefault();
    const { pointerId } = event;
    mark.setPointerCapture?.(pointerId);
    const events = new AbortController();
    const { signal } = events;
    // Hide through CSS only. Pointer lock can report the browser recentering
    // the mouse as a large drag near the edge of the screen.
    const { slider } = drag;
    const cursor = slider ? "dragging-slider-label" : "resizing-ew";
    const root = document.documentElement;
    let from = start;
    let originX = event.clientX;
    let moved = false;
    const finish = (keep: boolean) => {
      events.abort();
      if (mark.hasPointerCapture?.(pointerId)) mark.releasePointerCapture(pointerId);
      if (slider) {
        allowReset = !moved && !lastWasDrag;
        lastWasDrag = moved;
      }
      if (moved) {
        root.classList.remove(cursor);
        drag.end(keep);
      } else if (keep) drag.click();
    };
    const cancel = () => finish(false);
    const move = (at: PointerEvent) => {
      if (at.pointerId !== pointerId) return;
      const travel = at.clientX - originX;
      if (!moved) {
        if (Math.abs(travel) < DRAG_SLOP) return;
        moved = true;
        root.classList.add(cursor);
      }
      const value = drag.move(from, Math.round(travel / DRAG_STEP) * (at.shiftKey ? 10 : 1));
      // Discard travel past a limit so the first step back moves the slider.
      if (slider && ((travel < 0 && value <= slider.min) || (travel > 0 && value >= slider.max))) {
        from = value;
        originX = at.clientX;
      }
    };
    const end = (at: PointerEvent) => {
      if (at.pointerId !== pointerId) return;
      finish(at.type === "pointerup");
    };
    mark.addEventListener("pointermove", move, { signal });
    mark.addEventListener("pointerup", end, { signal });
    mark.addEventListener("pointercancel", end, { signal });
    document.addEventListener("lostpointercapture", end, { capture: true, signal });
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape" || !moved) return;
        key.preventDefault();
        key.stopPropagation();
        cancel();
      },
      { capture: true, signal },
    );
  });
  mark.addEventListener("dblclick", () => {
    if (allowReset) drag.reset?.();
  });

  return mark;
}
