// One choice among a few, as segments on a grey track with the chosen one
// filled: a proposal's Original, Changes and Edited. Its looks are
// segmented.css's. Compact, a segment shows its glyph alone, and its name
// moves to the segment's accessible name and tooltip, where it would
// otherwise repeat the visible word.
import { el } from "./dom.ts";

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  // Sets the segment's --segmented-icon.
  className: string;
}

export interface Segmented<T extends string> {
  readonly element: HTMLElement;
  /** Marks `value` as the one chosen, or none. */
  select(value: T | undefined): void;
  /** Glyphs alone, for a narrow place. */
  setCompact(compact: boolean): void;
  /** Says more than the name in `value`'s tooltip. Its accessible name stays. */
  setTooltip(value: T, tooltip: string): void;
  /** Shows `value` faint and lets no click pick it, with why in its tooltip.
   * It keeps focus and the pointer, which reading why takes. */
  setUnavailable(value: T, why: string): void;
}

/** A group named `label` of `options`; a click on one calls `onPick` with
 * its value and leaves marking it to the caller's `select`. */
export function createSegmented<T extends string>(
  label: string,
  options: readonly SegmentedOption<T>[],
  onPick: (value: T) => void,
): Segmented<T> {
  const element = el("div", "segmented");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", label);
  const buttons = options.map((option) => {
    const button = el("button", `segmented-option ${option.className}`);
    button.type = "button";
    button.setAttribute("aria-pressed", "false");
    const icon = el("span", "segmented-icon");
    icon.setAttribute("aria-hidden", "true");
    button.append(icon, el("span", "segmented-label", option.label));
    button.addEventListener("click", () => {
      if (button.getAttribute("aria-disabled") !== "true") onPick(option.value);
    });
    return button;
  });
  element.append(...buttons);
  const buttonOf = (value: T) => buttons[options.findIndex((option) => option.value === value)];
  return {
    element,
    select(value) {
      options.forEach((option, index) => {
        buttons[index].setAttribute("aria-pressed", String(option.value === value));
      });
    },
    setCompact(compact) {
      element.classList.toggle("is-compact", compact);
      options.forEach((option, index) => {
        const button = buttons[index];
        if (compact) {
          button.setAttribute("aria-label", option.label);
          button.dataset.tooltip ??= option.label;
        } else {
          button.removeAttribute("aria-label");
          delete button.dataset.tooltip;
        }
      });
    },
    setTooltip(value, tooltip) {
      buttonOf(value).dataset.tooltip = tooltip;
    },
    setUnavailable(value, why) {
      buttonOf(value).setAttribute("aria-disabled", "true");
      buttonOf(value).dataset.tooltip = why;
    },
  };
}
