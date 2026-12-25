import { listen } from "./disposable.ts";
import { el, iconButton } from "./dom.ts";
import { createFrostHeader } from "./frostHeader.ts";

export interface Stored<T> {
  get(): T;
  set(value: T): void;
}

export interface SectionSpec {
  title: string;
  glyph: string;
  body: HTMLElement;
  open: Stored<boolean>;
  // A button or group of buttons beside the title while open.
  action?: HTMLElement;
  onToggle?(open: boolean): void;
}

export function sectionGlyph(glyph: string): HTMLElement {
  const icon = el("span", "section-glyph");
  icon.dataset.glyph = glyph;
  return icon;
}

export function createSectionAction(label: string, glyph: string, run: () => void): HTMLButtonElement {
  const button = iconButton("section-action", label);
  button.append(sectionGlyph(glyph));
  button.addEventListener("click", run);
  return button;
}

// A fold takes its content's height. In a stack the header stays over an
// independent scroller and the resize edge must reach outside its clip.
export function createSection(spec: SectionSpec, stack?: { handle: HTMLElement }) {
  const { body, action, open } = spec;
  const element = el("section", stack ? "sidebar-section stack-section" : "sidebar-section fold-section");
  const clip = el("div", "section-clip");
  clip.append(body);
  let header: HTMLElement;
  if (stack) {
    body.classList.add("stack-section-body", "scroll-end-fade");
    body.setAttribute("role", "region");
    body.setAttribute("aria-label", spec.title);
    header = createFrostHeader(body, "section-header");
    element.append(stack.handle);
  } else {
    header = el("div", "section-header");
    body.classList.add("fold-section-body");
    element.append(header);
  }
  element.append(clip);

  const toggle = el("button", "section-toggle");
  toggle.type = "button";
  toggle.append(
    el("span", "disclosure section-chevron"),
    sectionGlyph(spec.glyph),
    el("span", "section-label section-title", spec.title),
  );
  header.append(toggle);
  if (action) header.append(action);

  const show = (expanded: boolean) => {
    element.classList.toggle("open", expanded);
    toggle.setAttribute("aria-expanded", String(expanded));
    // Keep the body in layout for the slide, but out of the tab order as
    // soon as it starts closing.
    body.inert = !expanded;
    if (action) action.hidden = !expanded;
    if (stack) stack.handle.hidden = !expanded;
  };
  const refresh = () => show(open.get());
  refresh();
  const setOpen = (expanded: boolean) => {
    if (expanded === open.get()) return;
    open.set(expanded);
    show(expanded);
    spec.onToggle?.(expanded);
  };
  // A stack's count past the buttons is also a target for folding.
  const click = listen(stack ? header : toggle, "click", (event) => {
    if (!action?.contains(event.target as Node)) setOpen(!open.get());
  });
  return { element, header, toggle, setOpen, refresh, dispose: () => click.dispose() };
}
