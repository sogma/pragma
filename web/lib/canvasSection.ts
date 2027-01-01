// One part of the selected canvas layer's settings: a name that folds it, the
// part's own controls beside the name, and what it sets below.
import type { MenuItem } from "../services/menus.ts";
import { el, iconButton } from "./dom.ts";
import { type PickerMenus, togglePickerMenu } from "./picker.ts";

export function createSettingsSection(name: string, controls: readonly HTMLElement[]) {
  const element = el("section", "canvas-section");
  const head = el("div", "canvas-section-head");
  const fold = el("button", "canvas-section-toggle");
  fold.type = "button";
  fold.append(el("span", "disclosure"), el("span", "section-label", name));
  fold.setAttribute("aria-expanded", "true");
  head.append(fold, ...controls);
  const body = el("div", "canvas-section-body");
  fold.addEventListener("click", () => {
    body.hidden = !body.hidden;
    fold.setAttribute("aria-expanded", String(!body.hidden));
  });
  element.append(head, body);
  return { element, body };
}

/** The eye that switches a part off and keeps its values. */
export function createSectionEye(name: string, toggle: () => void) {
  const element = iconButton("icon-toggle canvas-section-eye", `${name} enabled`);
  element.append(el("span", "canvas-layer-eye-glyph"));
  element.addEventListener("click", toggle);
  return {
    element,
    show(on: boolean, editable: boolean) {
      element.disabled = !editable;
      element.setAttribute("aria-pressed", String(on));
      element.dataset.tooltip = `${on ? "Hide" : "Show"} ${name.toLowerCase()}`;
    },
  };
}

export function createSectionReset(name: string, reset: () => void) {
  const button = iconButton("canvas-slider-reset", `Reset ${name}`);
  button.append(el("span", "canvas-slider-reset-glyph"));
  button.addEventListener("click", reset);
  return button;
}

export function createSectionPresets(name: string, menus: PickerMenus, items: () => MenuItem[]): HTMLButtonElement {
  const label = `${name} presets`;
  const button = iconButton("canvas-section-presets", label);
  button.setAttribute("aria-haspopup", "menu");
  button.addEventListener("click", () => togglePickerMenu(menus, button, { ariaLabel: label, align: "end", items }));
  return button;
}
