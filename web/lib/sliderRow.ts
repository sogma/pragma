// The track may use a logarithmic scale. Typing, arrow keys and dragging
// the label always work in the displayed unit.
import { el, selectOnFocus } from "./dom.ts";
import { createFieldMark } from "./fieldMark.ts";
import { showFieldFill } from "./numberBox.ts";

/** The colors a slider's track can run through. slider-row.css draws each by
 * name and says which color it stands for. */
export type SliderTrack =
  | "hue"
  | "gray-color"
  | "black-white"
  | "black-red-white"
  | "black-green-white"
  | "black-blue-white"
  | "temperature"
  | "tint"
  | "hue-rotation"
  | "black-gray";

export interface SliderRowOptions {
  /** What the slider sets, as its name reads: "Brightness". */
  label: string;
  /** The ends, in the row's unit. A typed value past one is held at it. */
  min: number;
  max: number;
  /** The value a double click on the slider returns to, asked for at the
   * click where it depends on what is shown. */
  reset: number | (() => number);
  /** What a value moves by, 1 by default: 0.1 keeps one decimal. */
  step?: number;
  /** Written after the number: "%" by default, "°", or "" for none. */
  unit?: string;
  /** The same distance along the track multiplies the value by the same
   * amount, for ends far apart, both above zero. */
  logarithmic?: boolean;
  /** Put the track behind the label and value in a single field. */
  filled?: boolean;
  /** Fill outward if this value sits at the middle of the track. Defaults to zero. */
  neutral?: number;
  /** Use a glyph for a filled field's drag handle, keeping the label as its tooltip. */
  glyph?: string;
  /** Colors along the track. A filled field's marker and fill take the color
   * the track stands for; without a track they take the accent. */
  track?: SliderTrack;
  /** The slider moves: draw it, keep nothing. */
  preview(value: number): void;
  /** A value is applied: the slider let go, a number entered or stepped, a
   * double click. */
  change(value: number): void;
  /** A preview or a typed number ended with nothing applied. */
  cancel(): void;
}

export interface SliderRow {
  element: HTMLDivElement;
  /** Shows a value. A number being typed stays until it is applied or
   * dropped. */
  show(value: number): void;
  setDisabled(disabled: boolean): void;
}

// How finely a logarithmic track is divided.
const LOG_STEPS = 1000;

export function createSliderRow(options: SliderRowOptions): SliderRow {
  const { label, min, max, step = 1, unit = "%", logarithmic = false, track } = options;
  const reset = () => (typeof options.reset === "number" ? options.reset : options.reset());
  const decimals = String(step).split(".")[1]?.length ?? 0;
  const round = (value: number) => Number((Math.round(value / step) * step).toFixed(decimals));
  // Below zero with a minus sign, which typing takes as a hyphen does.
  const valueText = (value: number) => {
    const shown = round(value);
    return `${shown < 0 ? `\u2212${-shown}` : shown}${unit}`;
  };
  const clamp = (value: number) => Math.min(max, Math.max(min, round(value)));
  const growth = Math.log(max / min);
  const placeOf = (value: number) => (logarithmic ? (LOG_STEPS * Math.log(value / min)) / growth : value);
  const neutral = options.neutral === undefined ? undefined : placeOf(options.neutral);
  const valueAt = (place: number) => (logarithmic ? clamp(min * Math.exp((growth * place) / LOG_STEPS)) : place);
  let value = typeof options.reset === "number" ? options.reset : min;
  // Text typed since the value was last shown, until it is applied.
  let typed = false;

  const { filled, glyph } = options;
  const element = el("div", filled ? "slider-row number-box form-input filled" : "slider-row");
  const widest = Math.max(...[min, max].map((end) => valueText(end).length)) + (decimals && decimals + 1);
  element.style.setProperty("--slider-row-chars", String(widest));
  const input = el("input", filled ? "number-box-input slider-row-value" : "form-input quiet slider-row-value");
  input.type = "text";
  input.inputMode = decimals ? "decimal" : "numeric";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  const slider = el("input", filled ? "number-box-range slider-row-slider" : "settings-slider slider-row-slider");
  slider.type = "range";
  slider.min = String(logarithmic ? 0 : min);
  slider.max = String(logarithmic ? LOG_STEPS : max);
  slider.step = String(logarithmic ? 1 : step);
  slider.setAttribute("aria-label", label);
  if (track) {
    slider.dataset.track = track;
    if (filled) element.dataset.track = track;
  }
  const name = filled ? draggableLabel() : el("span", "", label);
  name.classList.add("slider-row-label");
  name.setAttribute("aria-hidden", "true");
  element.append(name, input, slider);

  // The number written, held to the ends, or undefined while it isn't one.
  function typedValue(): number | undefined {
    const text = (unit.trim() ? input.value.replaceAll(unit.trim(), "") : input.value)
      .replace(/\s/g, "")
      .replace("\u2212", "-");
    const number = Number(text);
    return text === "" || !Number.isFinite(number) ? undefined : clamp(number);
  }

  function display(next: number): void {
    if (!typed) input.value = valueText(next);
    slider.setAttribute("aria-valuetext", valueText(next));
    if (filled) showFieldFill(element, slider, neutral);
  }

  function show(next: number): void {
    value = next;
    slider.value = String(placeOf(next));
    display(next);
  }

  function restore(): void {
    if (!slider.disabled) apply(clamp(reset()));
  }

  function draggableLabel(): HTMLSpanElement {
    let drawn: number;
    return createFieldMark(label, glyph ? { glyph } : { letter: label }, {
      slider: { min, max },
      start() {
        if (slider.disabled) return;
        slider.focus({ preventScroll: true });
        return value;
      },
      move(from, steps) {
        drawn = clamp(from + steps * step);
        slider.value = String(placeOf(drawn));
        display(drawn);
        options.preview(drawn);
        return drawn;
      },
      end: (kept) => apply(kept ? drawn : undefined),
      click() {
        input.focus();
        input.select();
      },
      reset: restore,
    });
  }

  function apply(next: number | undefined): void {
    typed = false;
    if (next === undefined || next === value) {
      show(value);
      options.cancel();
      return;
    }
    show(next);
    options.change(next);
  }

  selectOnFocus(input);
  input.addEventListener("input", () => {
    typed = true;
  });
  input.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      apply(typedValue());
      input.select();
    } else if (event.key === "Escape" && typed) {
      // Only then on to the pane, which closes what else is open.
      event.stopPropagation();
      apply(undefined);
      input.select();
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      const by = step * (event.shiftKey ? 10 : 1) * (event.key === "ArrowUp" ? 1 : -1);
      apply(clamp(((typed ? typedValue() : undefined) ?? value) + by));
      input.select();
    }
  });
  input.addEventListener("blur", () => {
    if (typed) apply(typedValue());
  });

  slider.addEventListener("input", () => {
    typed = false;
    const next = valueAt(Number(slider.value));
    display(next);
    options.preview(next);
  });
  slider.addEventListener("change", () => apply(valueAt(Number(slider.value))));
  slider.addEventListener("pointercancel", () => apply(undefined));
  // One step of a logarithmic track can be less than the value's own step,
  // which would round back to the value it left.
  slider.addEventListener("keydown", (event) => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (!logarithmic || by === undefined || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();
    apply(clamp(value + by * step));
  });
  slider.addEventListener("dblclick", restore);

  return {
    element,
    show,
    setDisabled(disabled) {
      input.disabled = disabled;
      slider.disabled = disabled;
    },
  };
}
