// A section as tall as what it holds, folded to its heading by a click on it:
// for a panel whose parts are read whole. A list that scrolls on its own goes
// in a section stack instead, whose heading this shares.
import { el } from "./dom.ts";
import { createSectionToggle, type Stored } from "./sectionStack.ts";

export interface FoldSectionSpec {
  title: string;
  // One of web/styles/section-stack.css's glyphs, drawn after the chevron.
  glyph: string;
  body: HTMLElement;
  // In the heading, shown while the section is open.
  action?: HTMLElement;
  open: Stored<boolean>;
  // After a click opens or closes it.
  onToggle(open: boolean): void;
}

export interface FoldSection {
  readonly element: HTMLElement;
  // As a click on its heading does, `onToggle` included.
  setOpen(open: boolean): void;
  // Shows what `open` holds, once it answers for something else.
  refresh(): void;
}

export function createFoldSection(spec: FoldSectionSpec): FoldSection {
  const section = el("section", "fold-section");
  const heading = el("div", "fold-section-heading");
  const toggle = createSectionToggle(spec.title, spec.glyph);
  heading.append(toggle, ...(spec.action ? [spec.action] : []));
  spec.body.classList.add("fold-section-body");
  section.append(heading, spec.body);
  const show = (open: boolean) => {
    section.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    spec.body.hidden = !open;
    if (spec.action) spec.action.hidden = !open;
  };
  show(spec.open.get());
  const setOpen = (open: boolean) => {
    if (open === spec.open.get()) return;
    spec.open.set(open);
    show(open);
    spec.onToggle(open);
  };
  toggle.addEventListener("click", () => setOpen(!spec.open.get()));
  return { element: section, setOpen, refresh: () => show(spec.open.get()) };
}
