// The sections under a layer's settings in a canvas's Controls tab, one for
// each of its adjustments and effects. Folding one folds its kind on every
// layer. The layer's heading stays pinned at the top of the tab, and the
// heading of the section being read under it.
import { el, must } from "./dom.ts";
import { flash } from "./flash.ts";

/** What a section holds, built when it is first open. */
export interface PartFields {
  element: HTMLElement;
  /** Shows the part as it is now, a field in use keeping its focus and its
   * typing. */
  show(): void;
  dispose?(): void;
}

/** What of a section's heading shows how its part is. */
export interface PartHead {
  bar: HTMLElement;
  glyph: HTMLElement;
  eye: HTMLButtonElement;
}

export interface ShownPart<Kind extends string, Part> {
  kind: Kind;
  name: string;
  part: Part;
}

export interface PartSectionsOptions<Kind extends string, Part> {
  /** The tab, which scrolls. */
  scroller: HTMLElement;
  /** The layer's heading, pinned at the tab's top. */
  layerHead: HTMLElement;
  /** The kinds folded. */
  folded: Set<Kind>;
  createEye(press: () => void): HTMLButtonElement;
  /** `part` is read when it is needed: another part's removal moves it. */
  createFields(kind: Kind, part: () => Part): PartFields;
  drawHead(head: PartHead, part: Part): void;
  toggleHidden(part: Part): void;
  openMenu(part: Part, point: { x: number; y: number }, afterDelete: () => void): void;
  /** A section was folded or opened, and waits to be shown so. */
  refresh(): void;
}

interface Section<Kind, Part> {
  kind: Kind;
  part: Part;
  element: HTMLElement;
  toggle: HTMLButtonElement;
  head: PartHead;
  fields?: PartFields;
}

/** Keeps a pinned heading under the pointer that folds what it heads: without
 * it, `section` could end above where its heading is pinned, `line` pixels
 * down the tab, and take the heading out of view. */
export function keepPinned(scroller: HTMLElement, section: HTMLElement, line = 0): void {
  const above = scroller.getBoundingClientRect().top + line - section.getBoundingClientRect().top;
  if (above > 0) scroller.scrollTop -= above;
}

export function createPartSections<Kind extends string, Part>(options: PartSectionsOptions<Kind, Part>) {
  const { scroller, layerHead, folded } = options;
  const element = el("div", "canvas-part-sections");
  let sections: Section<Kind, Part>[] = [];

  // Nothing scrolls while another tab shows, so the last scroll asked for
  // waits, and is made at once when this tab is back. With none, it is put
  // back where it was: the sidebar takes it off the page while a file beside
  // the canvas has the focus, and an element taken off forgets.
  let waiting: ((smooth: boolean) => void) | undefined;
  let scrolled = 0;
  let away = false;
  const shows = () => scroller.checkVisibility?.() !== false;
  scroller.addEventListener("scroll", () => {
    scrolled = scroller.scrollTop;
  });
  const watch = new ResizeObserver(() => {
    const back = away && shows();
    away = !shows();
    if (!back) return;
    if (waiting) waiting(false);
    else scroller.scrollTop = scrolled;
    waiting = undefined;
    scrolled = scroller.scrollTop;
  });
  watch.observe(scroller);
  function whenShown(scroll: (smooth: boolean) => void, smooth: boolean): void {
    waiting = shows() ? undefined : scroll;
    if (!waiting) scroll(smooth);
  }

  function scrollTo(top: number, smooth: boolean): void {
    const still = !smooth || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    scroller.scrollTo?.({ top, behavior: still ? "instant" : "smooth" });
  }

  function create({ kind, name, part }: ShownPart<Kind, Part>): Section<Kind, Part> {
    const root = el("div", "canvas-part-section");
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", name);
    const toggle = el("button", "canvas-section-toggle");
    toggle.type = "button";
    const glyph = el("span", "canvas-layer-part-glyph");
    toggle.append(el("span", "disclosure"), glyph, el("span", "ellipsis canvas-part-name", name));
    const eye = options.createEye(() => options.toggleHidden(section.part));
    const bar = el("div", "canvas-part-head");
    bar.append(toggle, eye);
    const pinned = el("div", "canvas-pinned-head flash-heading");
    pinned.append(bar);
    root.append(pinned);
    const section: Section<Kind, Part> = { kind, part, element: root, toggle, head: { bar, glyph, eye } };
    toggle.addEventListener("click", () => {
      if (!folded.delete(kind)) folded.add(kind);
      options.refresh();
      keepPinned(scroller, root, layerHead.offsetHeight);
    });
    function openMenu(x: number, y: number): void {
      const at = sections.indexOf(section);
      options.openMenu(section.part, { x, y }, () => {
        // Left on the page, the keyboard's Undo wouldn't reach the canvas.
        const next = sections[at] ?? sections[at - 1];
        (next?.toggle ?? must<HTMLElement>("button", layerHead)).focus({ preventScroll: true });
      });
    }
    bar.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      openMenu(event.clientX, event.clientY);
    });
    bar.addEventListener("keydown", (event) => {
      if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
      event.preventDefault();
      const { left, bottom } = bar.getBoundingClientRect();
      openMenu(left, bottom);
    });
    return section;
  }

  function draw(section: Section<Kind, Part>): void {
    const open = !folded.has(section.kind);
    options.drawHead(section.head, section.part);
    section.toggle.setAttribute("aria-expanded", String(open));
    section.element.classList.toggle("folded", !open);
    if (open && !section.fields) {
      section.fields = options.createFields(section.kind, () => section.part);
      section.fields.element.classList.add("flash-body");
      section.element.append(section.fields.element);
    }
    if (section.fields) section.fields.element.hidden = !open;
    if (open) section.fields?.show();
  }

  function show(parts: readonly ShownPart<Kind, Part>[]): void {
    const held = [...sections];
    sections = parts.map((shown) => {
      const at = held.findIndex(({ kind }) => kind === shown.kind);
      if (at < 0) return create(shown);
      const [section] = held.splice(at, 1);
      section.part = shown.part;
      return section;
    });
    for (const { fields, element: root } of held) {
      fields?.dispose?.();
      root.remove();
    }
    sections.forEach((section, index) => {
      // Taking one out to put it back would lose the focus in it.
      const there = element.children[index];
      if (there !== section.element) element.insertBefore(section.element, there ?? null);
      draw(section);
    });
  }

  return {
    element,
    /** Shows a section for each of these, in order. One it has for a part of
     * the same kind stays, with what is folded, picked and typed in it. */
    show,
    /** The part whose section holds `target`. */
    partAt(target: Element): Part | undefined {
      return sections.find((section) => section.element.contains(target))?.part;
    },
    /** Shows this kind's part again, where its section is open. */
    update(kind: Kind): void {
      if (!folded.has(kind)) sections.find((section) => section.kind === kind)?.fields?.show();
    },
    /** Scrolls the section at `index` to under the layer's heading and flashes
     * what of it `mark` selects, its heading by default. */
    reveal(index: number, mark = ".canvas-part-head"): void {
      const section = sections[index];
      if (!section) return;
      whenShown((smooth) => {
        if (!sections.includes(section)) return;
        const down = section.element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
        scrollTo(scroller.scrollTop + down - layerHead.offsetHeight, smooth);
        flash(must<HTMLElement>(mark, section.element));
      }, true);
    },
    toTop(smooth = false): void {
      whenShown((slides) => scrollTo(0, slides), smooth);
    },
    dispose(): void {
      show([]);
      watch.disconnect();
    },
  };
}
