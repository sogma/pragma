// The switch between reading view and editing: the editor toolbar's, and
// the one a surface covering the toolbar shows in its place. Its looks are
// controls.css's; a caller adds its own class for where it sits.
import { iconButton } from "./dom.ts";

export interface ReadingToggle {
  readonly element: HTMLButtonElement;
  /** Shows the switch for a tab in reading view, or editing. */
  draw(reading: boolean): void;
}

export function createReadingToggle(className: string): ReadingToggle {
  const element = iconButton(`reading-toggle ${className}`, "");
  const icon = document.createElement("span");
  icon.className = "reading-toggle-icon";
  element.append(icon);
  function draw(reading: boolean): void {
    element.setAttribute("aria-pressed", String(reading));
    element.setAttribute("aria-label", reading ? "Switch to editing" : "Switch to reading view");
  }
  draw(false);
  return { element, draw };
}
