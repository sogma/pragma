// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { easeResize } from "../../../web/lib/easeResize.ts";

// jsdom lays nothing out, so each part's height is set here and its place is
// the sum of what is above it, as a column's is. The box adds 100 to its
// content: its header and padding.
const heights = new Map<Element, number>();
const FRAME = 100;
let width = 400;

function heightOf(element: Element): number {
  if (!element.isConnected || (element as HTMLElement).hidden) return 0;
  return heights.get(element) ?? [...element.children].reduce((sum, child) => sum + heightOf(child), 0);
}

function topOf(element: Element, root: Element): number {
  if (element === root || !element.parentElement) return 0;
  let top = topOf(element.parentElement, root);
  for (const sibling of element.parentElement.children) {
    if (sibling === element) break;
    top += heightOf(sibling);
  }
  return top;
}

interface Run {
  part: Element;
  frames: Keyframe[];
  timing: KeyframeAnimationOptions;
  cancel: ReturnType<typeof vi.fn>;
  onfinish: (() => void) | null;
}
let runs: Run[] = [];
let progress = 0;
let report: () => void = () => undefined;
const observed = new Set<Element>();
const disconnect = vi.fn();

const add = (parent: Element, name: string, height?: number): HTMLElement => {
  const part = document.createElement("div");
  part.id = name;
  if (height !== undefined) heights.set(part, height);
  parent.append(part);
  return part;
};

/** A box over its content's parts, 40, 60 and 30 tall, its first layout read. */
function setup() {
  const room = add(document.body, "room");
  const box = add(room, "box");
  const content = add(box, "content");
  const [top, middle, foot] = [add(content, "top", 40), add(content, "middle", 60), add(content, "foot", 30)];
  box.getBoundingClientRect = () => ({ width, height: heightOf(content) + FRAME }) as DOMRect;
  const easing = easeResize(box, content, room);
  report();
  return { room, box, content, top, middle, foot, easing };
}

/** What moved since the last look, by part. */
function moved(): Record<string, Keyframe[]> {
  const seen = Object.fromEntries(runs.map(({ part, frames }) => [part.id, frames]));
  runs = [];
  return seen;
}

beforeEach(() => {
  runs = [];
  progress = 0;
  width = 400;
  heights.clear();
  observed.clear();
  disconnect.mockClear();
  document.body.replaceChildren();
  document.documentElement.style.setProperty("--panel-slide-duration", "0.18s");
  document.documentElement.style.setProperty("--panel-slide-easing", "ease-out");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        report = callback;
      }
      observe = (part: Element) => observed.add(part);
      disconnect = disconnect;
    },
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return { top: topOf(this, document.body), height: heightOf(this) } as DOMRect;
  });
  HTMLElement.prototype.animate = function (this: HTMLElement, frames, timing) {
    const run: Run = {
      part: this,
      frames: frames as Keyframe[],
      timing: timing as KeyframeAnimationOptions,
      cancel: vi.fn(),
      onfinish: null,
    };
    runs.push(run);
    return Object.assign(run, { effect: { getComputedTiming: () => ({ progress }) } }) as unknown as Animation;
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  document.documentElement.removeAttribute("style");
});

describe("easeResize", () => {
  it("stays still for the layout it opens with, and for a change that keeps its height", () => {
    const { top, middle } = setup();
    heights.set(top, 60);
    heights.set(middle, 40);
    report();
    expect(runs).toEqual([]);
  });

  it("eases the box, slides what is under an added part, and fades that part in as it is uncovered", () => {
    const { box, content, middle, foot } = setup();
    const added = document.createElement("div");
    added.id = "added";
    heights.set(added, 50);
    content.insertBefore(added, middle);
    report();
    expect(runs.every(({ timing }) => timing.duration === 180 && timing.easing === "ease-out")).toBe(true);
    expect(moved()).toEqual({
      box: [{ height: "230px" }, { height: "280px" }],
      added: [
        { offset: 0, opacity: 0, clipPath: "inset(-8px -8px 50px)" },
        { offset: 1, clipPath: "inset(-8px -8px 0px)" },
      ],
      middle: [{ offset: 0, translate: "0 -50px" }],
      foot: [{ offset: 0, translate: "0 -50px" }],
    });
    expect(box.classList.contains("is-resizing")).toBe(true);
    expect(box.style.getPropertyValue("--resizing-content")).toBe("180px");
    expect(foot.style.cssText).toBe("");
  });

  it("slides what is left up when a part is hidden, and lets go of the box at the end", () => {
    const { box, middle } = setup();
    middle.hidden = true;
    report();
    const edge = runs.find(({ part }) => part === box);
    const all = [...runs];
    expect(moved()).toEqual({
      box: [{ height: "230px" }, { height: "170px" }],
      foot: [{ offset: 0, translate: "0 60px" }],
    });
    edge?.onfinish?.();
    expect(all.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true);
    expect(box.className).toBe("");
    expect(box.style.getPropertyValue("--resizing-content")).toBe("");
  });

  it("carries on from where it is when the content changes again on the way", () => {
    const { middle } = setup();
    middle.hidden = true;
    report();
    moved();
    progress = 0.75; // 15px of the 60 left to go
    middle.hidden = false;
    report();
    const { box, middle: back, foot } = moved();
    expect(box).toEqual([{ height: "185px" }, { height: "230px" }]);
    expect(foot).toEqual([{ offset: 0, translate: "0 -45px" }]);
    expect(back[0]).toMatchObject({ opacity: 0 });
  });

  it("moves a nested part only by what its own parent doesn't carry it", () => {
    const { top, middle } = setup();
    heights.delete(middle);
    const first = add(middle, "first", 20);
    add(middle, "second", 40);
    report();
    moved();
    heights.set(top, 50);
    heights.set(first, 25);
    report();
    expect(moved()).toEqual({
      box: [{ height: "230px" }, { height: "245px" }],
      top: [{ offset: 0, clipPath: "inset(-8px -8px 10px)" }, expect.anything()],
      middle: [{ offset: 0, translate: "0 -10px", clipPath: "inset(-8px -8px 5px)" }, expect.anything()],
      first: [{ offset: 0, clipPath: "inset(-8px -8px 5px)" }, expect.anything()],
      second: [{ offset: 0, translate: "0 -5px" }],
      foot: [{ offset: 0, translate: "0 -15px" }],
    });
  });

  it("shows a redrawn list's rows at once, uncovering only what it grew by", () => {
    const { middle } = setup();
    heights.delete(middle);
    add(middle, "old", 60);
    report();
    moved();
    middle.replaceChildren();
    add(middle, "one", 40);
    add(middle, "two", 40);
    report();
    expect(moved()).toEqual({
      box: [{ height: "230px" }, { height: "250px" }],
      middle: [{ offset: 0, clipPath: "inset(-8px -8px 20px)" }, expect.anything()],
      foot: [{ offset: 0, translate: "0 -20px" }],
    });
  });

  it("follows at once a new width, a resized window, a text box dragged taller, and a reduced-motion setting", () => {
    const { content, room, middle } = setup();
    const grow = () => {
      heights.set(middle, (heights.get(middle) ?? 0) + 10);
      report();
    };
    width = 300;
    grow();
    Object.defineProperty(room, "clientHeight", { configurable: true, value: 500 });
    grow();
    const box = document.createElement("textarea");
    heights.set(box, 50);
    content.append(box);
    report();
    moved();
    heights.set(box, 70);
    report();
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    grow();
    expect(runs).toEqual([]);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    grow();
    expect(runs).not.toEqual([]);
  });

  it("watches a part added later, and stops with everything it started when disposed", async () => {
    const { box, content, easing } = setup();
    const late = add(content, "late", 20);
    await Promise.resolve();
    expect(observed).toContain(late);
    report();
    const all = [...runs];
    easing.dispose();
    expect(disconnect).toHaveBeenCalled();
    expect(all.length).toBeGreaterThan(0);
    expect(all.every(({ cancel }) => cancel.mock.calls.length === 1)).toBe(true);
    expect(box.className).toBe("");
  });
});
