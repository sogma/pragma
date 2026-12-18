// The switch between reading view and editing: the editor toolbar's, and
// the one a row's card shows for itself alone. It is named for editing and
// pressed while editing, as reading is always there and editing only where
// the file can change. Its looks are controls.css's; a caller adds its own
// class for where it sits.
//
// Its hover text says what a click does, and its name stays "Editing": a
// screen reader reads the pressed state beside the name.
import { iconButton } from "./dom.ts";

export interface ReadingToggle {
  readonly element: HTMLButtonElement;
  /** Shows the switch for a tab in reading view, or editing. */
  draw(reading: boolean): void;
}

export function createReadingToggle(className: string): ReadingToggle {
  const element = iconButton(`reading-toggle icon-toggle ${className}`, "Editing");
  const icon = document.createElement("span");
  icon.className = "reading-toggle-icon";
  element.append(icon);
  function draw(reading: boolean): void {
    element.setAttribute("aria-pressed", String(!reading));
    element.dataset.tooltip = reading ? "Turn on editing" : "Turn off editing";
  }
  draw(false);
  return { element, draw };
}
