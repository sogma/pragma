// A label and its value over a slider the row's width: Brightness/Contrast's
// and Hue/Saturation's amounts. The value takes typing; a double click on the
// slider puts back the value that changes nothing. The slider is the shared
// .settings-slider, so it moves and looks as every other one does.
import { el } from "./dom.ts";

export interface SliderRowOptions {
  /** What the slider sets, as its name reads: "Brightness". */
  label: string;
  /** The ends, in the row's unit. A typed value past one is held at it. */
  min: number;
  max: number;
  /** The value a double click on the slider returns to. */
  reset: number;
  /** Written after the number: "%" by default, "°", or "" for none. */
  unit?: string;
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

export function createSliderRow(options: SliderRowOptions): SliderRow {
  const { label, min, max, reset, unit = "%" } = options;
  // Below zero with a minus sign, which typing takes as a hyphen does.
  const valueText = (value: number) => {
    const shown = Math.round(value);
    return `${shown < 0 ? `\u2212${-shown}` : shown}${unit}`;
  };
  const clamp = (value: number) => Math.min(max, Math.max(min, Math.round(value)));
  let value = reset;
  // Text typed since the value was last shown, until it is applied.
  let typed = false;

  const element = el("div", "slider-row");
  const widest = Math.max(...[min, max].map((end) => valueText(end).length));
  element.style.setProperty("--slider-row-chars", String(widest));
  const name = el("span", "slider-row-label", label);
  name.setAttribute("aria-hidden", "true");
  const input = el("input", "form-input form-input-quiet slider-row-value");
  input.type = "text";
  input.inputMode = "numeric";
  input.autocomplete = "off";
  input.spellcheck = false;
  input.setAttribute("aria-label", label);
  const slider = el("input", "settings-slider slider-row-slider");
  slider.type = "range";
  slider.min = String(min);
  slider.max = String(max);
  slider.step = "1";
  slider.setAttribute("aria-label", label);
  element.append(name, input, slider);

  // The number written, held to the ends, or undefined while it isn't one.
  function typedValue(): number | undefined {
    const text = (unit.trim() ? input.value.replaceAll(unit.trim(), "") : input.value)
      .replace(/\s/g, "")
      .replace("\u2212", "-");
    const number = Number(text);
    return text === "" || !Number.isFinite(number) ? undefined : clamp(number);
  }

  function show(next: number): void {
    value = next;
    if (!typed) input.value = valueText(next);
    slider.value = String(next);
    slider.setAttribute("aria-valuetext", valueText(next));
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

  // A press on the number selects it to type over; the press's own mouseup
  // would drop the selection focus makes, so it is selected after it.
  let selectOnUp = false;
  input.addEventListener("pointerdown", () => {
    selectOnUp = document.activeElement !== input;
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
      const by = (event.shiftKey ? 10 : 1) * (event.key === "ArrowUp" ? 1 : -1);
      apply(clamp(((typed ? typedValue() : undefined) ?? value) + by));
      input.select();
    }
  });
  input.addEventListener("blur", () => {
    if (typed) apply(typedValue());
  });

  slider.addEventListener("input", () => {
    typed = false;
    const next = Number(slider.value);
    input.value = valueText(next);
    slider.setAttribute("aria-valuetext", valueText(next));
    options.preview(next);
  });
  slider.addEventListener("change", () => apply(Number(slider.value)));
  slider.addEventListener("dblclick", () => {
    if (!slider.disabled) apply(reset);
  });

  return {
    element,
    show,
    setDisabled(disabled) {
      input.disabled = disabled;
      slider.disabled = disabled;
    },
  };
}
