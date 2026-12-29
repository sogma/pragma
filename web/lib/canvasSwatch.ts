import { openColorPicker } from "./colorPicker.ts";
import { el } from "./dom.ts";

export function createCanvasSwatch(options: {
  label: string;
  fallback?: string;
  /** The value that stands for no color, which the picker then offers. */
  none?: string;
  preview(color: string): void;
  change(color: string): void;
  cancel(): void;
}) {
  const element = el("button", "form-input canvas-text-swatch");
  element.type = "button";
  element.dataset.tooltip = "Color";
  const fill = el("span", "canvas-text-swatch-fill");
  element.append(fill);
  let current: string;
  const paint = (color: string) => {
    const empty = color === options.none;
    fill.classList.toggle("is-empty", empty);
    fill.style.background = empty ? "" : color;
  };
  element.addEventListener("click", () => {
    const { none } = options;
    const fallback = none === undefined ? (options.fallback ?? current) : undefined;
    openColorPicker({
      anchor: element,
      value: current === none ? "" : current,
      fallback,
      onPick: (hex) => options.change(hex || (none ?? fallback ?? current)),
      onPreview: (hex) => {
        paint(hex);
        options.preview(hex);
      },
      onPreviewEnd: () => {
        paint(current);
        options.cancel();
      },
    });
  });
  return {
    element,
    show(color: string, editable: boolean) {
      current = color;
      element.setAttribute("aria-label", `${options.label}: ${color}`);
      paint(color);
      element.disabled = !editable;
    },
  };
}

const NO_COLOR = "none";

/** A swatch for a color that may be left out, `undefined` while it is. */
export function createOptionalSwatch(options: {
  label: string;
  preview(color: string | undefined): void;
  change(color: string | undefined): void;
  cancel(): void;
}) {
  const own = (color: string) => (color === NO_COLOR ? undefined : color);
  const { element, show } = createCanvasSwatch({
    label: options.label,
    none: NO_COLOR,
    preview: (color) => options.preview(own(color)),
    change: (color) => options.change(own(color)),
    cancel: options.cancel,
  });
  return {
    element,
    show: (color: string | undefined, editable: boolean) => show(color ?? NO_COLOR, editable),
  };
}
