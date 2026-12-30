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
  /** The number a drag starts from; undefined refuses the drag. */
  start(): number | undefined;
  /** The pointer has travelled this many steps from where it was pressed. */
  move(from: number, steps: number): void;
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

  mark.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    const from = drag.start();
    if (from === undefined) return;
    event.preventDefault();
    mark.setPointerCapture?.(event.pointerId);
    let moved = false;
    // The resize cursor's hold (panel-resize.css), so the cursor stays put
    // while the pointer runs past the label.
    const root = document.documentElement;
    const move = (at: PointerEvent) => {
      const travel = at.clientX - event.clientX;
      if (!moved && Math.abs(travel) < DRAG_SLOP) return;
      if (!moved) root.classList.add("resizing-ew");
      moved = true;
      drag.move(from, Math.round(travel / DRAG_STEP) * (at.shiftKey ? 10 : 1));
    };
    const end = (at: PointerEvent) => {
      if (at.pointerId !== event.pointerId) return;
      mark.removeEventListener("pointermove", move);
      mark.removeEventListener("pointerup", end);
      mark.removeEventListener("pointercancel", end);
      document.removeEventListener("lostpointercapture", end, true);
      root.classList.remove("resizing-ew");
      if (moved) drag.end(at.type === "pointerup");
      else if (at.type === "pointerup") drag.click();
    };
    mark.addEventListener("pointermove", move);
    mark.addEventListener("pointerup", end);
    mark.addEventListener("pointercancel", end);
    // If Escape removes a popover during a drag, the document receives
    // the lost capture and must release the resize cursor.
    document.addEventListener("lostpointercapture", end, true);
  });
  mark.addEventListener("dblclick", () => drag.reset?.());

  return mark;
}
