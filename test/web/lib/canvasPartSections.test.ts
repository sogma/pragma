// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPartSections, keepPinned, type ShownPart } from "../../../web/lib/canvasPartSections.ts";
import { el, iconButton } from "../../../web/lib/dom.ts";

type Kind = "levels" | "film" | "shadow";
interface Part {
  at: number;
}

// The page as it lies: jsdom lays nothing out.
let shown = true;
let sized: () => void = () => undefined;

beforeEach(() => {
  shown = true;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(changed: () => void) {
        sized = changed;
      }
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function setup({ reduced = false } = {}) {
  vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
  const scroller = el("div");
  const layerHead = el("div");
  const layerToggle = el("button");
  layerHead.append(layerToggle);
  Object.defineProperty(layerHead, "offsetHeight", { value: 36 });
  const scrollTo = vi.fn<(to: ScrollToOptions) => void>(({ top = 0 }) => {
    scroller.scrollTop = top;
    scroller.dispatchEvent(new Event("scroll"));
  });
  Object.assign(scroller, { scrollTo, checkVisibility: () => shown });
  const folded = new Set<Kind>();
  const fields: Record<string, { show: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>; part(): Part }> =
    {};
  const parts = { now: [] as ShownPart<Kind, Part>[] };
  const openMenu = vi.fn<(part: Part, point: { x: number; y: number }, afterDelete: () => void) => void>();
  const deleteFromMenu = (kind: Kind) => {
    toggle(kind).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    const choice = openMenu.mock.lastCall;
    expect.assert(choice);
    const [{ at }, , afterDelete] = choice;
    parts.now = parts.now.filter(({ part }) => part.at !== at).map((each, index) => ({ ...each, part: { at: index } }));
    sections.show(parts.now);
    afterDelete();
  };
  const sections = createPartSections<Kind, Part>({
    scroller,
    layerHead,
    folded,
    createEye(press) {
      const eye = iconButton("eye", "Toggle visibility");
      eye.addEventListener("click", press);
      return eye;
    },
    createFields(kind, part) {
      const element = el("div", `fields-${kind}`);
      element.append(el("input"));
      const made = { show: vi.fn(), dispose: vi.fn(), part };
      fields[kind] = made;
      return { element, show: made.show, dispose: made.dispose };
    },
    drawHead: ({ bar }, { at }) => {
      bar.dataset.at = String(at);
    },
    toggleHidden: vi.fn(),
    openMenu,
    refresh: () => sections.show(parts.now),
  });
  scroller.append(layerHead, sections.element);
  document.body.append(scroller);
  const show = (...kinds: Kind[]) => {
    parts.now = kinds.map((kind, at) => ({ kind, name: kind, part: { at } }));
    sections.show(parts.now);
  };
  const section = (kind: Kind) => sections.element.querySelector<HTMLElement>(`[aria-label="${kind}"]`) as HTMLElement;
  const toggle = (kind: Kind) =>
    section(kind).querySelector<HTMLButtonElement>(".canvas-section-toggle") as HTMLElement;
  const order = () => [...sections.element.children].map((each) => each.getAttribute("aria-label"));
  return {
    sections,
    scroller,
    layerToggle,
    scrollTo,
    folded,
    fields,
    show,
    section,
    toggle,
    openMenu,
    deleteFromMenu,
    order,
  };
}

describe("the sections of a layer's parts", () => {
  it("keeps the section of a kind it still shows as the others come and go around it", () => {
    const { show, section, order, fields } = setup();
    show("levels", "film");
    const film = section("film");
    const input = film.querySelector("input") as HTMLInputElement;
    input.focus();
    show("film", "shadow");
    expect(order()).toEqual(["film", "shadow"]);
    expect(section("film")).toBe(film);
    expect(document.activeElement).toBe(input);
    expect(fields.film.part()).toEqual({ at: 0 });
    expect(fields.levels.dispose).toHaveBeenCalledTimes(1);
    expect(fields.film.dispose).not.toHaveBeenCalled();
  });

  it("finds the part whose section holds an element, its place now", () => {
    const { show, section, sections, layerToggle } = setup();
    show("levels", "film");
    const field = section("film").querySelector("input") as HTMLInputElement;
    expect(sections.partAt(field)).toEqual({ at: 1 });
    show("film");
    expect(sections.partAt(field)).toEqual({ at: 0 });
    expect(sections.partAt(layerToggle)).toBeUndefined();
  });

  it("builds what a section holds once it is open, and shows it again only while it is", () => {
    const { show, sections, toggle, section, folded, fields } = setup();
    folded.add("film");
    show("levels", "film");
    expect(fields.film).toBeUndefined();
    toggle("film").click();
    expect(folded.has("film")).toBe(false);
    expect(fields.film.show).toHaveBeenCalledTimes(1);
    sections.update("film");
    expect(fields.film.show).toHaveBeenCalledTimes(2);
    toggle("film").click();
    expect(toggle("film").getAttribute("aria-expanded")).toBe("false");
    expect(section("film").classList.contains("folded")).toBe(true);
    expect(section("film").querySelector<HTMLElement>(".fields-film")?.hidden).toBe(true);
    sections.update("film");
    expect(fields.film.show).toHaveBeenCalledTimes(2);
  });

  it("opens the menu at the pointer or below the focused header without unfolding it", () => {
    const { show, toggle, folded, openMenu, order } = setup();
    folded.add("shadow");
    show("levels", "shadow");
    const button = toggle("shadow");
    const bar = button.parentElement;
    expect.assert(bar);
    expect(bar.children).toHaveLength(2);
    vi.spyOn(bar, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 64, 300, 32));
    const mouse = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 42, clientY: 80 });
    expect(button.dispatchEvent(mouse)).toBe(false);
    expect(openMenu).toHaveBeenCalledWith({ at: 1 }, { x: 42, y: 80 }, expect.any(Function));
    for (const keys of [{ key: "ContextMenu" }, { key: "F10", shiftKey: true }]) {
      const event = new KeyboardEvent("keydown", { ...keys, bubbles: true, cancelable: true });
      expect(button.dispatchEvent(event)).toBe(false);
      expect(openMenu).toHaveBeenLastCalledWith({ at: 1 }, { x: 20, y: 96 }, expect.any(Function));
    }
    expect(folded.has("shadow")).toBe(true);
    expect(order()).toEqual(["levels", "shadow"]);
  });

  it("gives the focus to the heading after the one taken off, or before it, or the layer's", () => {
    const { show, deleteFromMenu, toggle, layerToggle } = setup();
    show("levels", "film", "shadow");
    deleteFromMenu("levels");
    expect(document.activeElement).toBe(toggle("film"));
    deleteFromMenu("shadow");
    expect(document.activeElement).toBe(toggle("film"));
    deleteFromMenu("film");
    expect(document.activeElement).toBe(layerToggle);
  });

  it("scrolls a section to under the layer's heading and flashes it, at once for reduced motion", () => {
    for (const reduced of [false, true]) {
      const { show, sections, section, scroller, scrollTo } = setup({ reduced });
      show("levels", "film");
      scroller.scrollTop = 100;
      vi.spyOn(section("film"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 400, 300, 90));
      sections.reveal(1);
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 464, behavior: reduced ? "instant" : "smooth" });
      expect(section("film").querySelector(".canvas-part-head")?.classList.contains("flash")).toBe(true);
      sections.toTop();
      expect(scrollTo).toHaveBeenLastCalledWith({ top: 0, behavior: "instant" });
      scroller.remove();
    }
  });

  it("holds the last scroll asked for behind another tab, and makes it at once when back", () => {
    const { show, sections, section, scrollTo } = setup();
    show("levels", "film");
    vi.spyOn(section("film"), "getBoundingClientRect").mockReturnValue(new DOMRect(0, 400, 300, 90));
    shown = false;
    sized();
    sections.toTop(true);
    sections.reveal(1);
    expect(scrollTo).not.toHaveBeenCalled();
    shown = true;
    sized();
    expect(scrollTo.mock.calls).toEqual([[{ top: 364, behavior: "instant" }]]);
    sized();
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("goes back to where it was scrolled once the sidebar has it again", () => {
    const { show, sections, scroller } = setup();
    show("levels", "film");
    sized();
    scroller.scrollTop = 300;
    scroller.dispatchEvent(new Event("scroll"));
    // Off the page, and back, an element is at its top.
    const visit = () => {
      shown = false;
      sized();
      scroller.scrollTop = 0;
      shown = true;
      sized();
    };
    visit();
    expect(scroller.scrollTop).toBe(300);
    shown = false;
    sized();
    sections.toTop();
    shown = true;
    sized();
    expect(scroller.scrollTop).toBe(0);
    visit();
    expect(scroller.scrollTop).toBe(0);
  });
});

describe("a pinned heading that folds", () => {
  it("scrolls its section back to it, and leaves one lying below it alone", () => {
    const scroller = el("div");
    const section = el("div");
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 50, 300, 700));
    const top = vi.spyOn(section, "getBoundingClientRect");
    scroller.scrollTop = 500;
    top.mockReturnValue(new DOMRect(0, -114, 300, 30));
    keepPinned(scroller, section, 36);
    expect(scroller.scrollTop).toBe(300);
    top.mockReturnValue(new DOMRect(0, 200, 300, 30));
    keepPinned(scroller, section, 36);
    expect(scroller.scrollTop).toBe(300);
  });
});
