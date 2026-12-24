// Sections pinned under a sidebar panel's scroller. Closed, a section is its
// header alone, at the panel's foot; open, it rises to the height it was
// left at. Which are open, how tall each is and their order are the caller's
// to keep.
//
// A drag on an open section's top edge trades height across that edge only:
// with the nearest open section above it, else with the scroller. Dragging
// the line between two open sections leaves the scroller where it was.
//
// A press on a header that travels lifts its section: those it passes step
// aside, and it lands in its slot when let go. Escape puts it back.
import { type Disposable, DisposableStore, listen } from "./disposable.ts";
import { el } from "./dom.ts";
import { createFrostHeader } from "./frostHeader.ts";
import { carryFrom } from "./listCarry.ts";
import { pixelToken, wirePanelResize } from "./panelResize.ts";
import { mergeOrder, sameOrder } from "./savedOrder.ts";

export interface Stored<T> {
  get(): T;
  set(value: T): void;
}

export interface StackSectionSpec {
  // Its name in the saved order.
  id: string;
  title: string;
  // One of web/styles/section-stack.css's glyphs, drawn after the chevron.
  glyph: string;
  body: HTMLElement;
  // In the header, shown while the section is open and pointed at or focused.
  actions?: HTMLElement[];
  open: Stored<boolean>;
  // Where a drag left it, in px; absent keeps the stylesheet's default.
  height: Stored<number | undefined>;
  // After a click opens it. A section that starts open is its owner's to fill.
  onOpen?(): void;
}

export interface StackSection {
  readonly element: HTMLElement;
  readonly header: HTMLElement;
  isOpen(): boolean;
  // Trailing text in the header, such as a count; "" clears it.
  setCount(text: string): void;
  // Takes no room at all, header included: a section with nothing to list.
  setHidden(hidden: boolean): void;
  // As a click on its header does, `onOpen` included.
  setOpen(open: boolean): void;
}

export interface SectionStack extends Disposable {
  readonly element: HTMLElement;
  // In the specs' order, whatever order they stand in.
  readonly sections: readonly StackSection[];
  // Whether they stand in the specs' order, for a reset to offer.
  isDefaultOrder(): boolean;
  resetOrder(): void;
}

/** An icon button for a section's header, drawn with one of its glyphs. */
export function createSectionAction(label: string, glyph: string, run: () => void): HTMLButtonElement {
  const button = el("button", "icon-button stack-section-action");
  button.type = "button";
  button.setAttribute("aria-label", label);
  const icon = el("span", "stack-section-glyph");
  icon.dataset.glyph = glyph;
  button.append(icon);
  button.addEventListener("click", run);
  return button;
}

/** What a click opens a section by: its chevron, glyph and title. */
export function createSectionToggle(title: string, glyph: string): HTMLButtonElement {
  const toggle = el("button", "stack-section-toggle");
  toggle.type = "button";
  const icon = el("span", "stack-section-glyph");
  icon.dataset.glyph = glyph;
  toggle.append(
    el("span", "disclosure stack-section-chevron"),
    icon,
    el("span", "section-label stack-section-title", title),
  );
  return toggle;
}

export function createSectionStack(
  scroller: HTMLElement,
  specs: readonly StackSectionSpec[],
  order: Stored<readonly string[]>,
): SectionStack {
  const store = new DisposableStore();
  const element = el("div", "section-stack");

  const parts = specs.map((spec) => {
    const section = el("section", "stack-section");
    const handle = el("div", "resize-handle ns");
    spec.body.classList.add("stack-section-body", "scroll-end-fade");
    spec.body.setAttribute("role", "region");
    spec.body.setAttribute("aria-label", spec.title);
    const clip = el("div", "stack-section-clip");
    clip.append(spec.body);
    const header = createFrostHeader(spec.body, "stack-section-header");
    const toggle = createSectionToggle(spec.title, spec.glyph);
    const actions = el("span", "stack-section-actions");
    actions.append(...(spec.actions ?? []));
    // Past the actions, so outside the toggle, which can't hold buttons. The
    // toggle's name carries the count instead, so it is read out once.
    const count = el("span", "stack-section-count");
    count.setAttribute("aria-hidden", "true");
    header.append(toggle, actions, count);
    section.append(handle, clip);
    element.append(section);

    const setHeight = (px: number) => section.style.setProperty("--section-height", `${px}px`);
    const stored = spec.height.get();
    if (stored !== undefined) setHeight(stored);
    const show = (open: boolean) => {
      section.classList.toggle("open", open);
      toggle.setAttribute("aria-expanded", String(open));
      spec.body.hidden = !open;
      handle.hidden = !open;
    };
    show(spec.open.get());
    const setOpen = (open: boolean) => {
      if (open === spec.open.get()) return;
      spec.open.set(open);
      show(open);
      if (open) spec.onOpen?.();
    };
    // A click anywhere on the header but its actions opens or closes the
    // section, the count past them included.
    store.add(
      listen(header, "click", (event) => {
        if (!actions.contains(event.target as Node)) setOpen(!spec.open.get());
      }),
    );

    const part: StackSection & {
      spec: StackSectionSpec;
      handle: HTMLElement;
      toggle: HTMLButtonElement;
      actions: HTMLElement;
      setHeight(px: number): void;
    } = {
      element: section,
      header,
      spec,
      handle,
      toggle,
      actions,
      setHeight,
      isOpen: () => spec.open.get(),
      setCount: (text) => {
        count.textContent = text;
        toggle.setAttribute("aria-label", text ? `${spec.title} ${text}` : spec.title);
      },
      setHidden: (hidden) => {
        section.hidden = hidden;
      },
      setOpen,
    };
    return part;
  });

  type Part = (typeof parts)[number];
  const visible = (part: Part) => !part.element.hidden;
  const shown = (part: Part) => part.isOpen() && visible(part);
  const height = (node: HTMLElement) => node.getBoundingClientRect().height;

  // ---- order ----

  const defaultOrder = specs.map((spec) => spec.id);
  let ordered: Part[] = [];
  // A section the saved order lacks goes after the one it follows by default.
  const place = () => {
    ordered = mergeOrder([...new Set(order.get())], defaultOrder).flatMap((id) =>
      parts.filter((part) => part.spec.id === id),
    );
    element.append(...ordered.map((part) => part.element));
  };
  place();

  // Puts `part` at `slot` among the other visible sections, a hidden one
  // keeping its place, and saves the order with the places of ids not here.
  const moveTo = (part: Part, slot: number) => {
    const rest = ordered.filter((each) => each !== part);
    const others = rest.filter(visible);
    if (others.length === 0) return;
    const at = slot < others.length ? rest.indexOf(others[slot]) : rest.indexOf(others[others.length - 1]) + 1;
    const next = rest.map((each) => each.spec.id);
    next.splice(at, 0, part.spec.id);
    order.set(mergeOrder(next, order.get()));
    place();
  };

  for (const part of parts) {
    store.add(
      listen(part.header, "pointerdown", (event: Event) => {
        if (!(event instanceof PointerEvent)) return;
        if (event.button !== 0 || part.actions.contains(event.target as Node)) return;
        carryFrom(event, {
          list: element,
          items: ordered.filter(visible).map((each) => each.element),
          item: part.element,
          onDrop: (to) => moveTo(part, to),
        });
      }),
    );
    // Alt+Up and Alt+Down move the section past the next one shown.
    store.add(
      listen(part.toggle, "keydown", (event: Event) => {
        if (!(event instanceof KeyboardEvent)) return;
        const step = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        const line = ordered.filter(visible);
        const slot = line.indexOf(part) + step;
        if (slot < 0 || slot >= line.length) return;
        moveTo(part, slot);
        part.toggle.focus();
      }),
    );
  }

  // ---- heights ----

  for (const part of parts) {
    // What the edge trades with, fixed when a drag starts.
    let above: (typeof parts)[number] | undefined;
    let pair = 0;
    store.add(
      wirePanelResize({
        handle: part.handle,
        axis: "ns",
        minSize: pixelToken("--stack-section-min-height"),
        beginDrag: () => {
          above = ordered.slice(0, ordered.indexOf(part)).reverse().find(shown);
          const own = height(part.element);
          const bottom = part.element.getBoundingClientRect().bottom;
          pair = above ? own + height(above.element) : 0;
          const room = above
            ? height(above.element) - pixelToken("--stack-section-min-height")
            : height(scroller) - pixelToken("--stack-scroller-min-height");
          const max = own + Math.max(0, room);
          return (event) => Math.min(max, bottom - event.clientY);
        },
        apply: (px) => {
          part.setHeight(px);
          above?.setHeight(pair - px);
        },
        commit: (px) => {
          part.spec.height.set(px);
          above?.spec.height.set(pair - px);
        },
      }),
    );
  }

  return {
    element,
    sections: parts,
    isDefaultOrder: () =>
      sameOrder(
        ordered.map((part) => part.spec.id),
        defaultOrder,
      ),
    resetOrder: () => {
      order.set([]);
      place();
    },
    dispose: () => store.dispose(),
  };
}
