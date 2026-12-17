import { openColorPicker } from "./colorPicker.ts";
import { el } from "./dom.ts";

export function createCanvasSwatch(options: {
  label: string;
  fallback?: string;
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
  element.addEventListener("click", () => {
    const fallback = options.fallback ?? current;
    openColorPicker({
      anchor: element,
      value: current,
      fallback,
      onPick: (hex) => options.change(hex || fallback),
      onPreview: (hex) => {
        fill.style.background = hex;
        options.preview(hex);
      },
      onPreviewEnd: () => {
        fill.style.background = current;
        options.cancel();
      },
    });
  });
  return {
    element,
    show(color: string, editable: boolean) {
      current = color;
      element.setAttribute("aria-label", `${options.label}: ${color}`);
      fill.style.background = color;
      element.disabled = !editable;
    },
  };
}
