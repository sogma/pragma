// A layer mask's controls: its thumbnail and the chain that ties it to its
// layer, in the layer's row, and its settings in the Controls tab.
import { type LayerMask, MASK_LIMITS } from "../../src/protocol/canvasMask.ts";
import { maskDrawing, svgShape } from "./canvasMaskDrawing.ts";
import { el, iconButton } from "./dom.ts";
import { createNumberBox } from "./numberBox.ts";
import { createSwitch } from "./toggleRow.ts";

export interface MaskThumb {
  /** The layer's name. */
  layer: string;
  mask: LayerMask;
  picked: boolean;
  /** What draws its picture over a canvas this large; none for a picture that
   * isn't there. */
  drawn?: { id: string; canvas: { width: number; height: number } };
  pick(): void;
}

export function maskThumb({ layer, mask, picked, drawn, pick }: MaskThumb): HTMLButtonElement {
  const button = el("button", "canvas-layer-thumb canvas-layer-mask");
  button.type = "button";
  button.setAttribute("aria-label", `Mask of ${layer}`);
  button.setAttribute("aria-pressed", String(picked));
  button.dataset.tooltip = drawn ? "Mask" : `${mask.src}, missing`;
  button.classList.toggle("missing", !drawn);
  button.classList.toggle("picked", picked);
  const canvas = el("span", "canvas-layer-thumb-canvas");
  canvas.append(drawn ? maskDrawing(drawn.id, drawn.canvas) : el("span", "canvas-layer-missing-glyph"));
  if (mask.hidden) {
    const off = svgShape("svg", { class: "canvas-mask-off", viewBox: "0 0 34 23", "aria-hidden": "true" });
    const slash = () => svgShape("path", { d: "M4 19.5 30 3.5" });
    off.append(slash(), slash());
    canvas.append(off);
  }
  button.append(canvas);
  button.addEventListener("click", pick);
  return button;
}

/** The chain between a layer's thumbnail and its mask's: whether the two move
 * together. Unlinked, it shows under the pointer or the keyboard alone. */
export function maskChain(layer: string, linked: boolean, editable: boolean, flip: () => void): HTMLButtonElement {
  const label = `Move ${layer} and its mask together`;
  const button = iconButton(
    "canvas-mask-chain",
    label,
    linked ? "Unlink the mask from its layer" : "Link the mask to its layer",
  );
  button.setAttribute("aria-pressed", String(linked));
  button.disabled = !editable;
  button.append(el("span", "canvas-mask-chain-glyph"));
  button.addEventListener("click", flip);
  return button;
}

type MaskSettings = Pick<LayerMask, "softness" | "opacity" | "hidden">;

export interface MaskFieldsOptions {
  /** Draws a change and keeps nothing. */
  preview(change: MaskSettings): void;
  change(change: MaskSettings): void;
  cancel(): void;
  invert(): void;
}

export interface MaskFields {
  readonly element: HTMLElement;
  show(mask: LayerMask, editable: boolean): void;
}

export function createMaskFields({ preview, change, cancel, invert }: MaskFieldsOptions): MaskFields {
  const soft = (value: number): MaskSettings => ({ softness: value || undefined });
  const shown = (percent: number): MaskSettings => ({ opacity: percent === 100 ? undefined : percent / 100 });
  const softness = createNumberBox({
    label: "Softness",
    mark: { glyph: "var(--icon-blur)" },
    filled: true,
    min: 0,
    max: MASK_LIMITS.softness,
    step: 1,
    unit: " px",
    reset: 0,
    preview: (value) => preview(soft(value)),
    change: (value) => change(soft(value ?? 0)),
    cancel,
  });
  const opacity = createNumberBox({
    label: "Mask opacity",
    mark: { glyph: "var(--icon-opacity)" },
    filled: true,
    min: 0,
    max: 100,
    step: 1,
    unit: "%",
    reset: 100,
    preview: (value) => preview(shown(value)),
    change: (value) => change(shown(value ?? 100)),
    cancel,
  });
  const inverting = el("button", "btn", "Invert");
  inverting.type = "button";
  inverting.addEventListener("click", invert);
  const row = el("div", "canvas-mask-fields");
  row.append(softness.element, opacity.element, inverting);
  const use = createSwitch("Use the mask", true, (on) => change({ hidden: on ? undefined : true }));
  const used = el("div", "canvas-mask-use");
  used.append(el("span", "", "Use the mask"), use);
  const element = el("div", "canvas-mask-settings");
  element.append(row, used);
  return {
    element,
    show(mask, editable) {
      softness.show(mask.softness ?? 0);
      opacity.show(Math.round((mask.opacity ?? 1) * 100));
      softness.setDisabled(!editable);
      opacity.setDisabled(!editable);
      inverting.disabled = use.disabled = !editable;
      use.setAttribute("aria-checked", String(!mask.hidden));
    },
  };
}
