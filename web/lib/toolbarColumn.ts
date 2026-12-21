// A column of glyph buttons in the editor toolbar box's look, which a pane
// hangs under the box as its overlay: the Format column, a canvas's Tools. It
// slides in past the group's right edge and back out the same way, and fades
// with the box while the pointer is away from the group (awayFade.ts).

export function createToolbarColumn(className: string, label: string): HTMLElement {
  const element = document.createElement("div");
  element.className = `floating-toolbar toolbar-column fades-when-away ${className}`;
  element.setAttribute("role", "toolbar");
  element.setAttribute("aria-label", label);
  element.setAttribute("aria-orientation", "vertical");
  element.hidden = true;
  return element;
}

export function columnButton(className: string, label: string, glyph?: string): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `icon-button ${className}`;
  button.setAttribute("aria-label", label);
  // Beside the button: below it, a tooltip would cover the next one.
  button.dataset.tooltipSide = "left";
  const icon = document.createElement("span");
  icon.className = "toolbar-column-glyph";
  button.append(icon);
  if (glyph) setColumnGlyph(button, glyph);
  // A press leaves focus where it was, and with it the selection or the
  // keys the button acts on.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  return button;
}

export function setColumnGlyph(button: HTMLElement, glyph: string): void {
  button
    .querySelector<HTMLElement>(".toolbar-column-glyph")
    ?.style.setProperty("--column-glyph", `var(--icon-${glyph})`);
}

export function columnLine(): HTMLElement {
  const line = document.createElement("span");
  line.className = "toolbar-column-line";
  line.setAttribute("aria-hidden", "true");
  return line;
}

// Shown and not on its way out.
export function columnShowing(element: HTMLElement): boolean {
  return !element.hidden && !element.classList.contains("is-closing");
}

export function showColumn(element: HTMLElement, slide: boolean): void {
  const showing = columnShowing(element);
  element.classList.remove("is-closing");
  element.inert = false;
  element.hidden = false;
  if (!slide || showing) return;
  element.classList.add("is-opening");
  element.addEventListener("animationend", () => element.classList.remove("is-opening"), { once: true });
}

// Inert while it slides out, so nothing reaches buttons on their way off.
export function hideColumn(element: HTMLElement, slide: boolean): void {
  if (!columnShowing(element)) return;
  element.classList.remove("is-opening");
  if (!slide) {
    element.hidden = true;
    return;
  }
  element.classList.add("is-closing");
  element.inert = true;
  const done = () => {
    if (!element.classList.contains("is-closing")) return;
    element.classList.remove("is-closing");
    element.inert = false;
    element.hidden = true;
  };
  if (element.getAnimations?.().length) element.addEventListener("animationend", done, { once: true });
  else done();
}
