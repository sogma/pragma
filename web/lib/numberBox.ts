// A number in a box that carries its own label, a letter or a glyph whose
// name shows as its tooltip: a canvas text layer's Size, X and Box width.
// Dragging the label sideways changes the number, one step every two pixels
// and ten with Shift; a press that doesn't move puts the caret in the number.
//
// Typing, the arrow keys and a drag all draw as they go and keep nothing until
// the number is applied, so each is one edit.
import { el } from "./dom.ts";

// Pixels of travel for one step, and the travel a press may wobble by and
// still count as a click.
const DRAG_STEP = 2;
const DRAG_SLOP = 3;

export interface NumberBoxOptions {
  /** What the number sets, as its name reads: "Line height". Its tooltip,
   * and the field's accessible name. */
  label: string;
  /** What the box shows of its label: a letter, or a glyph token's var(). */
  mark: { letter: string } | { glyph: string };
  value: number | undefined;
  min: number;
  max: number;
  /** One arrow press or drag step: 1 for whole pixels, 0.05 for a line
   * height. A typed number keeps as many decimals as the step has. */
  step: number;
  /** Shown while the field is empty. With it, an empty field applies as
   * undefined; without it, an empty field puts the number back. */
  empty?: string;
  disabled: boolean;
  /** The number a drag or an arrow starts from while the field is empty. */
  emptyStart?(): number | undefined;
  /** Draw this number, keep nothing. */
  preview(value: number): void;
  /** Keep this number. */
  change(value: number | undefined): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export function createNumberBox(options: NumberBoxOptions): HTMLDivElement {
  const { label, min, max, step, empty } = options;
  const decimals = (String(step).split(".")[1] ?? "").length;
  const round = (n: number) => Number(Math.min(max, Math.max(min, n)).toFixed(decimals));
  const text = (n: number | undefined) => (n === undefined ? "" : String(n));

  const element = el("div", "number-box form-input");
  const mark = el("span", "number-box-mark");
  mark.setAttribute("aria-hidden", "true");
  mark.dataset.tooltip = label;
  if ("letter" in options.mark) mark.textContent = options.mark.letter;
  else {
    const glyph = el("span", "number-box-glyph");
    glyph.style.setProperty("--glyph", options.mark.glyph);
    mark.append(glyph);
  }
  const input = el("input", "number-box-input");
  input.type = "text";
  input.inputMode = "decimal";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.value = text(options.value);
  input.placeholder = empty ?? "";
  input.disabled = options.disabled;
  input.setAttribute("aria-label", label);
  element.append(mark, input);

  // Set while the field shows a number other than the value: typed, stepped
  // or dragged to, and not yet applied.
  let pending = false;

  // The number the field reads, held to the ends; null while empty and an
  // empty field is allowed; undefined while it isn't a number.
  function read(): number | null | undefined {
    const typed = input.value.trim();
    if (typed === "") return empty === undefined ? undefined : null;
    const n = Number(typed);
    return Number.isFinite(n) ? round(n) : undefined;
  }

  function startValue(): number | undefined {
    const shown = pending ? read() : undefined;
    return typeof shown === "number" ? shown : (options.value ?? options.emptyStart?.());
  }

  function show(n: number): void {
    pending = true;
    input.value = text(n);
    options.preview(n);
  }

  function drop(): void {
    if (!pending) return;
    pending = false;
    input.value = text(options.value);
    options.cancel();
  }

  function apply(): void {
    if (!pending) return;
    pending = false;
    const n = read();
    const next = n === null ? undefined : n;
    if (n === undefined || next === options.value) {
      input.value = text(options.value);
      options.cancel();
    } else options.change(next);
  }

  input.addEventListener("input", () => {
    pending = true;
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      apply();
    } else if (event.key === "Escape" && pending) {
      event.stopPropagation();
      drop();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const from = startValue();
      if (from === undefined) return;
      show(round(from + (event.key === "ArrowUp" ? 1 : -1) * step * (event.shiftKey ? 10 : 1)));
    }
  });
  input.addEventListener("blur", apply);

  mark.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || input.disabled) return;
    const from = startValue();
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
      const next = round(from + Math.round(travel / DRAG_STEP) * step * (at.shiftKey ? 10 : 1));
      if (next !== read() || !pending) show(next);
    };
    const end = (at: PointerEvent) => {
      mark.removeEventListener("pointermove", move);
      mark.removeEventListener("pointerup", end);
      mark.removeEventListener("pointercancel", end);
      root.classList.remove("resizing-ew");
      if (!moved) {
        if (at.type === "pointerup") {
          input.focus();
          input.select();
        }
      } else if (at.type === "pointerup") apply();
      else drop();
    };
    mark.addEventListener("pointermove", move);
    mark.addEventListener("pointerup", end);
    mark.addEventListener("pointercancel", end);
  });

  return element;
}
