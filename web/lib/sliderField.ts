// A number in a field, with a slider under its chevron: the canvas's Opacity,
// a pane's zoom, a text layer's size. A click on the number selects it to type
// over and opens the slider; the chevron opens and closes it. Every such field
// draws from here, so none drifts from the others in look or keys.
import { el, iconButton, scrollParent } from "./dom.ts";
import { createFieldMark, type FieldMarkShape } from "./fieldMark.ts";

const RESET_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 4v6h6" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>';

// A logarithmic slider's steps, end to end.
const LOG_STEPS = 1000;
// The room left under a slider scrolled into view.
const REVEAL_MARGIN = 8;

export interface SliderFieldOptions {
  /** What the field sets, as its name reads: "Opacity". */
  label: string;
  /** The ends, in the field's unit. A typed value past one is held at it. */
  min: number;
  max: number;
  /** Multiplies the value alike for equal travel, for a range spanning
   * tenfold and more, where a linear slider would crowd its low end. From a
   * minimum of 0 it counts from 1, since no ratio reaches 0. */
  logarithmic?: boolean;
  /** The value Reset returns to. */
  reset: number;
  /** Written after the number: "%" by default, " px". */
  unit?: string;
  /** The label drawn inside the box, which drags the number sideways. */
  mark?: FieldMarkShape;
  /** Boxed as a form field is, or flat as a floating toolbar's buttons. */
  look: "boxed" | "flat";
}

/** What the field does with a value, in its unit. */
export interface SliderFieldActions {
  /** The slider moves: draw it, keep nothing. */
  preview(value: number): void;
  /** A number is being typed: draw it, keep nothing. Without this, a typed
   * number draws once applied, as a zoom's must: typing 250 would otherwise
   * zoom far out on its first digit. */
  previewTyped?(value: number): void;
  /** A value is applied: typed and entered, stepped, the slider let go. */
  change(value: number): void;
  /** Reset was clicked. Without this, Reset changes to its value. */
  reset?(): void;
  /** A preview ended with nothing applied. */
  cancel?(): void;
}

export interface SliderField {
  element: HTMLDivElement;
  /** What the field does; until then it does nothing. */
  connect(actions: SliderFieldActions): void;
  /** Shows a value, or none. A number being typed stays until it is
   * applied or dropped; a value past the slider's ends pins its thumb. */
  show(value: number | undefined): void;
  setDisabled(disabled: boolean): void;
  isOpen(): boolean;
  /** Closes the slider. */
  close(): void;
  /** Closes the slider and hands focus back to the number. */
  dismiss(): void;
  dispose(): void;
}

export function createSliderField(options: SliderFieldOptions): SliderField {
  const { label, min, max, reset: resetValue, unit = "%" } = options;
  const name = label.toLowerCase();
  const valueText = (value: number) => `${Math.round(value)}${unit}`;
  let actions: SliderFieldActions | undefined;
  let value: number | undefined;
  // The text typed since the number was last shown, until it is applied.
  let typed = false;

  const element = el(
    "div",
    options.look === "boxed" ? "slider-field slider-field-boxed form-input" : "slider-field slider-field-flat",
  );
  // The number is as wide as its widest value, so it never scrolls and the
  // field never jumps in width as the value changes.
  element.style.setProperty("--slider-field-digits", String(String(Math.round(max)).length));
  element.style.setProperty("--slider-field-unit", String(unit.length));
  const input = el("input", "slider-field-input");
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  const chevron = el("button", "slider-field-chevron");
  chevron.type = "button";
  chevron.setAttribute("aria-label", `Show the ${name} slider`);
  chevron.setAttribute("aria-haspopup", "true");
  chevron.setAttribute("aria-expanded", "false");
  chevron.append(el("span", "picker-chevron"));

  const popover = el("div", "floating-toolbar slider-field-popover");
  popover.hidden = true;
  const slider = el("input", "settings-slider slider-field-slider");
  slider.type = "range";
  slider.step = "1";
  slider.setAttribute("aria-label", label);
  const reset = iconButton("slider-field-reset", `Reset ${name} to ${valueText(resetValue)}`);
  reset.innerHTML = RESET_ICON;
  popover.append(slider, reset);
  if (options.mark)
    element.append(createFieldMark(label, options.mark, { start, move, end, click: () => input.focus() }));
  element.append(input, chevron, popover);

  const shift = min > 0 ? 0 : 1 - min;
  const ratio = Math.log((max + shift) / (min + shift));
  const toSlider = (percent: number) =>
    options.logarithmic
      ? Math.round((LOG_STEPS * Math.log((percent + shift) / (min + shift))) / ratio)
      : Math.round(percent);
  const fromSlider = (position: number) =>
    options.logarithmic ? (min + shift) * Math.exp((position / LOG_STEPS) * ratio) - shift : position;
  slider.min = String(toSlider(min));
  slider.max = String(toSlider(max));

  const clamp = (percent: number) => Math.min(max, Math.max(min, percent));
  // The number written, held to the ends, or undefined while it isn't one.
  function typedValueOf(written: string): number | undefined {
    const text = written.replaceAll(unit.trim(), "").replace(/\s/g, "");
    const number = Number(text);
    return text === "" || !Number.isFinite(number) ? undefined : clamp(Math.round(number));
  }
  const typedValue = () => typedValueOf(input.value);

  function place(percent: number | undefined): void {
    slider.value = percent === undefined ? slider.min : String(toSlider(percent));
    slider.setAttribute("aria-valuetext", percent === undefined ? "" : valueText(percent));
    reset.disabled = input.disabled || percent === undefined || Math.round(percent) === resetValue;
  }

  function show(next: number | undefined): void {
    value = next;
    if (!typed) input.value = next === undefined ? "" : valueText(next);
    place(typed ? (typedValue() ?? next) : next);
  }

  function setOpen(open: boolean): void {
    if (open) document.addEventListener("click", onOutside);
    else document.removeEventListener("click", onOutside);
    popover.hidden = !open;
    element.classList.toggle("open", open);
    chevron.setAttribute("aria-expanded", String(open));
    if (open) reveal();
  }

  // A slider opening past the end of the panel it scrolls in scrolls that
  // panel, never a clipping ancestor: one with overflow hidden scrolls too,
  // and nothing would scroll it back.
  function reveal(): void {
    const scroller = scrollParent(element);
    if (!scroller) return;
    const past = popover.getBoundingClientRect().bottom - scroller.getBoundingClientRect().bottom;
    if (past > 0) scroller.scrollTop += past + REVEAL_MARGIN;
  }
  const isOpen = () => popover.hidden === false;
  const close = () => setOpen(false);

  // Applies what was typed, or puts the shown value back when it isn't a
  // number or changes nothing.
  function apply(): void {
    if (!typed) return;
    typed = false;
    const next = typedValue();
    if (next === undefined || next === value) {
      show(value);
      actions?.cancel?.();
      return;
    }
    show(next);
    actions?.change(next);
  }

  function drop(): void {
    if (!typed) return;
    typed = false;
    show(value);
    actions?.cancel?.();
  }

  function step(by: number): void {
    const from = (typed ? typedValue() : undefined) ?? value;
    if (from === undefined) return;
    const previewed = typed;
    typed = false;
    const next = clamp(Math.round(from) + by);
    const changed = next !== value;
    show(next);
    input.select();
    if (changed) actions?.change(next);
    else if (previewed) actions?.cancel?.();
  }

  // A drag of the mark draws as it goes and keeps the number where it stops.
  function start(): number | undefined {
    if (input.disabled) return undefined;
    return (typed ? typedValue() : undefined) ?? value;
  }
  function move(from: number, steps: number): void {
    typed = false;
    const next = clamp(Math.round(from) + steps);
    input.value = valueText(next);
    place(next);
    actions?.preview(next);
  }
  function end(kept: boolean): void {
    const next = typedValueOf(input.value);
    if (kept && next !== undefined && next !== value) {
      show(next);
      actions?.change(next);
    } else {
      show(value);
      actions?.cancel?.();
    }
  }

  // A press on the number opens the slider; the press's own mouseup would
  // drop the selection focus makes, so the text is selected after it.
  let selectOnUp = false;
  input.addEventListener("pointerdown", () => {
    if (input.disabled) return;
    selectOnUp = document.activeElement !== input;
    setOpen(true);
  });
  input.addEventListener("mouseup", (event) => {
    if (!selectOnUp) return;
    selectOnUp = false;
    event.preventDefault();
    input.select();
  });
  input.addEventListener("focus", () => input.select());
  input.addEventListener("input", () => {
    typed = true;
    const next = typedValue();
    place(next ?? value);
    if (next !== undefined) actions?.previewTyped?.(next);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      apply();
      input.select();
      close();
    } else if (event.key === "ArrowDown" && event.altKey) {
      event.preventDefault();
      setOpen(true);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      step((event.shiftKey ? 10 : 1) * (event.key === "ArrowUp" ? 1 : -1));
    }
  });
  // Escape drops what was typed and closes the slider, and only then goes
  // on to the pane, which closes what else is open.
  element.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (!typed && !isOpen()) return;
    event.stopPropagation();
    drop();
    close();
    input.focus();
  });
  input.addEventListener("blur", apply);
  element.addEventListener("focusout", (event) => {
    if (!element.contains(event.relatedTarget as Node | null)) close();
  });

  chevron.addEventListener("click", () => setOpen(!isOpen()));
  slider.addEventListener("input", () => {
    typed = false;
    const next = fromSlider(Number(slider.value));
    input.value = valueText(next);
    slider.setAttribute("aria-valuetext", valueText(next));
    actions?.preview(next);
  });
  slider.addEventListener("change", () => {
    const next = fromSlider(Number(slider.value));
    show(next);
    actions?.change(next);
  });
  reset.addEventListener("click", () => {
    typed = false;
    if (actions?.reset) actions.reset();
    else {
      show(resetValue);
      actions?.change(resetValue);
    }
  });

  // An outside click closes it, never a blur: the slider keeps focus while
  // it is dragged. Listened for only while open, so a field dropped with its
  // surface leaves nothing behind.
  function onOutside(event: MouseEvent): void {
    if (!element.contains(event.target as Node)) close();
  }

  return {
    element,
    connect(next) {
      actions = next;
    },
    show,
    setDisabled(disabled) {
      input.disabled = disabled;
      chevron.disabled = disabled;
      slider.disabled = disabled;
      if (disabled) close();
      place(value);
    },
    isOpen,
    close,
    dismiss() {
      close();
      input.focus();
    },
    dispose: close,
  };
}
