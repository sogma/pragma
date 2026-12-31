// A labeled number. A drag of the label or the track previews many
// values but commits only once, so Undo takes back the whole gesture.
import type { MenuItem } from "../services/menus.ts";
import { el, selectOnFocus } from "./dom.ts";
import { createFieldMark, type FieldMarkShape } from "./fieldMark.ts";
import { type PickerMenus, togglePickerMenu } from "./picker.ts";

/** Numbers listed under a chevron at the box's end, a pick kept at once. */
interface NumberPresets {
  values: readonly number[];
  menus: PickerMenus;
  /** The edge of the box the list lines up with. The chevron is at its end. */
  align?: "start" | "end";
  /** No wider than its numbers, for a box much wider than they are. */
  hugsRows?: boolean;
  /** The family a number is in; a line parts one family from the next. */
  group?(value: number): string;
}

export interface NumberBoxOptions {
  /** What the number sets, as its name reads: "Line height". Its tooltip,
   * and the field's accessible name. */
  label: string;
  mark: FieldMarkShape;
  /** A full-width track behind the label and value. The label keeps its
   * relative drag even when the pointer crosses the track. */
  filled?: boolean;
  /** A shorter scale for a size, or a turn whose value wraps past either end. */
  range?: { min: number; max: number; normalize?(value: number): number };
  /** Distinguishes the track from another slider for the same number. */
  rangeLabel?: string;
  /** The label at the box's end, after the number. */
  markAtEnd?: boolean;
  min: number;
  max: number;
  /** One arrow press or drag step, e.g. 1 for whole pixels. */
  step: number;
  /** A non-linear drag from the starting value. Arrow keys still use step. */
  drag?(from: number, steps: number): number;
  /** Select the whole value for replacement on the first click or Tab. Defaults to filled. */
  selectOnFocus?: boolean;
  /** A typed angle may be finer than its step. Defaults to the step's precision. */
  decimals?: number;
  /** Shown while the field is empty. With it, an empty field applies as
   * undefined; without it, an empty field puts the number back. */
  empty?: string;
  /** The number a drag or an arrow starts from while the field is empty. */
  emptyStart?(): number | undefined;
  /** Shown after the number, as " px"; a number typed without it is read alike. */
  unit?: string;
  /** For a box too narrow for its whole text: the unit shows in the label,
   * and a fraction to one decimal until the field has focus. */
  compact?: boolean;
  /** The number a double click on the label or track puts back. */
  reset?: number;
  presets?: NumberPresets;
  /** Draw this number, keep nothing. */
  preview(value: number): void;
  /** Also preview valid numbers as they are typed, leaving the text and caret alone. */
  previewOnInput?: boolean;
  /** Keep this number. */
  change(value: number | undefined): void;
  /** A preview ended with nothing kept. */
  cancel(): void;
}

export interface NumberBox {
  element: HTMLDivElement;
  /** Keep a pending edit unless another control has taken over the same value. */
  show(value: number | undefined, replacePending?: boolean): void;
  setDisabled(disabled: boolean): void;
}

/** Use the native track's position so the marker also follows a nonlinear scale. */
export function showFieldFill(element: HTMLElement, range: HTMLInputElement, neutral = 0): void {
  const min = Number(range.min);
  const max = Number(range.max);
  const amount = max === min ? 0 : (range.valueAsNumber - min) / (max - min);
  element.classList.toggle("centered", min < max && (min + max) / 2 === neutral);
  element.style.setProperty("--amount", String(amount));
}

export function createNumberBox(options: NumberBoxOptions): NumberBox {
  const { min, max, step, empty, unit = "", compact = false } = options;
  const selectValue = options.selectOnFocus ?? options.filled;
  const decimals = options.decimals ?? (String(step).split(".")[1] ?? "").length;
  const normalize = (n: number) => {
    const scale = options.range;
    return scale?.normalize && (n < scale.min || n > scale.max) ? scale.normalize(n) : n;
  };
  const round = (n: number) => normalize(Number(Math.min(max, Math.max(min, n)).toFixed(decimals)));
  const text = (n: number | undefined) => (n === undefined ? "" : `${n}${unit}`);
  const suffix = unit.trim();
  const label = compact && suffix ? `${options.label} (${suffix})` : options.label;
  let value: number | undefined;
  // Set while the field shows a number other than the value: typed, stepped
  // or dragged to, and not yet applied.
  let pending = false;
  // The number a step or a drag drew, kept beside the field, which may show
  // it shortened.
  let drawn: number | undefined;
  let focused = false;
  const shown = (n: number | undefined) => {
    if (!compact || n === undefined) return text(n);
    return String(focused ? n : Number(n.toFixed(1)));
  };

  const element = el("div", "number-box form-input");
  const input = el("input", "number-box-input");
  input.type = "text";
  input.inputMode = "decimal";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.placeholder = empty ?? "";
  input.setAttribute("aria-label", label);
  const range = options.filled ? el("input", "number-box-range") : undefined;
  const bounds = options.range ?? options;

  function display(n: number | undefined): void {
    input.value = shown(n);
    displayRange(n);
  }

  function displayRange(n: number | undefined): void {
    if (!range) return;
    const { min, max } = bounds;
    if (range.min !== String(min)) range.min = String(min);
    if (range.max !== String(max)) range.max = String(max);
    range.value = String(n ?? min);
    range.setAttribute("aria-valuetext", text(n));
    showFieldFill(element, range);
  }

  // The whole number taking the short one's place drops the selection Tab
  // made just before, so it is made again. A click made none, and places the
  // caret.
  input.addEventListener("focus", () => {
    focused = true;
    if (pending || input.value === shown(value)) return;
    const all = input.selectionStart === 0 && input.selectionEnd === input.value.length;
    input.value = shown(value);
    if (all) input.select();
  });
  if (selectValue) selectOnFocus(input);

  // The number the field reads, held to the ends; null while empty and an
  // empty field is allowed; undefined while it isn't a number.
  function read(): number | null | undefined {
    if (drawn !== undefined) return drawn;
    const written = input.value.trim();
    const typed = suffix && written.endsWith(suffix) ? written.slice(0, -suffix.length).trim() : written;
    if (typed === "") return empty === undefined ? undefined : null;
    const n = Number(typed);
    return Number.isFinite(n) ? round(n) : undefined;
  }

  function startValue(): number | undefined {
    const shown = pending ? read() : undefined;
    return typeof shown === "number" ? shown : (value ?? options.emptyStart?.());
  }

  function preview(n: number): void {
    pending = true;
    drawn = n;
    display(n);
    options.preview(n);
  }

  function drop(): void {
    if (!pending) return;
    pending = false;
    drawn = undefined;
    display(value);
    options.cancel();
  }

  // A number picked whole, a preset or the default, is kept at once over
  // whatever was typed or stepped to.
  function pick(n: number): void {
    const was = pending;
    pending = false;
    drawn = undefined;
    display(n);
    if (n !== value) options.change(n);
    else if (was) options.cancel();
  }

  function apply(): void {
    if (!pending) return;
    pending = false;
    const n = read();
    drawn = undefined;
    const next = n === null ? undefined : n;
    if (n === undefined || next === value) {
      display(value);
      options.cancel();
    } else {
      if (range) display(next);
      options.change(next);
    }
  }

  function reset(): void {
    if (options.reset !== undefined && !input.disabled) pick(options.reset);
  }

  const mark = createFieldMark(label, options.mark, {
    start() {
      if (input.disabled) return;
      // Finish any typed edit before the drag previews. Focus stays in the
      // pane on a control that leaves Undo to the pane.
      range?.focus({ preventScroll: true });
      return startValue();
    },
    move(from, steps) {
      const next = round(options.drag?.(from, steps) ?? from + steps * step);
      if (next !== read() || !pending) preview(next);
    },
    end: (kept) => (kept ? apply() : drop()),
    click() {
      input.focus();
      input.select();
    },
    reset,
  });
  element.classList.toggle("mark-at-end", !!options.markAtEnd);
  element.append(mark, input);
  if (range) {
    element.classList.add("filled");
    range.type = "range";
    range.step = String(step);
    range.setAttribute("aria-label", options.rangeLabel ?? label);
    range.addEventListener("input", () => preview(range.valueAsNumber));
    range.addEventListener("change", apply);
    range.addEventListener("pointercancel", drop);
    range.addEventListener("dblclick", reset);
    element.append(range);
  }
  const chevron = options.presets && presetChevron(options.presets);
  if (chevron) element.append(chevron);

  // The list hangs from the whole box, as a select's does, so the box takes
  // the focus the menu hands back as it closes and gives it to the number.
  //
  // A pick moves it on to the track, since the number keeps Undo for what is
  // typed in it. It moves before the pick is kept: a panel that builds its
  // fields again then gives the focus back to the same part of the new one.
  function presetChevron({ values, menus, group, ...list }: NumberPresets): HTMLButtonElement {
    const button = el("button", "number-box-chevron");
    button.type = "button";
    button.setAttribute("aria-label", `Show ${label.toLowerCase()} presets`);
    button.setAttribute("aria-haspopup", "true");
    button.append(el("span", "picker-chevron"));
    element.tabIndex = -1;
    element.addEventListener("focus", () => input.focus());
    const items = () =>
      values.map(
        (n): MenuItem => ({
          label: text(n),
          group: group?.(n),
          checked: () => n === value,
          run() {
            range?.focus({ preventScroll: true });
            pick(n);
          },
        }),
      );
    button.addEventListener("click", () => togglePickerMenu(menus, element, { items, ariaLabel: label, ...list }));
    return button;
  }

  input.addEventListener("input", () => {
    pending = true;
    drawn = undefined;
    if (!options.previewOnInput) return;
    const n = read();
    if (typeof n !== "number") return;
    displayRange(n);
    options.preview(n);
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      apply();
      if (selectValue) input.select();
    } else if (event.key === "Escape" && pending) {
      event.stopPropagation();
      drop();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const from = startValue();
      if (from === undefined) return;
      preview(round(from + (event.key === "ArrowUp" ? 1 : -1) * step * (event.shiftKey ? 10 : 1)));
      if (selectValue) input.select();
    }
  });
  input.addEventListener("blur", () => {
    focused = false;
    if (pending) apply();
    else input.value = shown(value);
  });

  return {
    element,
    show(next, replacePending) {
      if (replacePending) {
        pending = false;
        drawn = undefined;
      }
      value = next === undefined ? undefined : normalize(next);
      if (!pending) display(value);
    },
    setDisabled(disabled) {
      input.disabled = disabled;
      if (range) range.disabled = disabled;
      if (chevron) chevron.disabled = disabled;
    },
  };
}
