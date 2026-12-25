import type { Setting } from "../services/settings.ts";
import { el } from "./dom.ts";
import { fieldRow } from "./settingsParts.ts";

interface ToggleBinding {
  /** Only a click calls for a repair such as unfolding open documents.
   * Preferences needed before the page opens subscribe at startup. */
  onChange?(value: boolean): void;
}

/** A switch named `label`, showing `checked`. Every switch built in script
 * comes from here, so none goes without a name for a screen reader. Given
 * `onChange`, a click flips it and reports the new state; without one, the
 * caller binds the click. */
export function createSwitch(label: string, checked = false, onChange?: (checked: boolean) => void): HTMLButtonElement {
  const button = el("button", "toggle-switch");
  button.type = "button";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", label);
  button.setAttribute("aria-checked", String(checked));
  if (onChange) {
    button.addEventListener("click", () => {
      const next = button.getAttribute("aria-checked") !== "true";
      button.setAttribute("aria-checked", String(next));
      onChange(next);
    });
  }
  return button;
}

/** Follow the setting so the switch reflects a late server response or
 * a refused save that flips it back. */
export function bindToggle(button: HTMLElement, setting: Setting<boolean>, binding: ToggleBinding = {}): void {
  setting.subscribe((value) => button.setAttribute("aria-checked", String(value)));
  button.addEventListener("click", () => {
    const next = !setting.get();
    setting.set(next);
    binding.onChange?.(next);
  });
}

export interface ToggleRow extends ToggleBinding {
  /** The switch's name, and the row's title unless `shownTitle` takes its
   * place. */
  title: string;
  /** Shown as the row's title where the dialog around it already names the
   * switch; the switch keeps `title` as its name for a screen reader. */
  shownTitle?: Node;
  description: string;
  setting: Setting<boolean>;
}

/** A Settings row: its name and what it does, and a switch for `setting`. */
export function toggleSettingRow(options: ToggleRow): HTMLDivElement {
  const title = el("div");
  title.append(options.shownTitle ?? options.title);
  const button = createSwitch(options.title);
  bindToggle(button, options.setting, options);
  return fieldRow(title, options.description, button);
}
