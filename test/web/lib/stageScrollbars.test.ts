// @vitest-environment jsdom
import type { Viewport } from "@xyflow/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../../web/lib/dom.ts";
import { createStageScrollbars, rangeOn, thumbOn } from "../../../web/lib/stageScrollbars.ts";

describe("thumbOn", () => {
  it("shows no thumb while the whole range fits the view", () => {
    expect(thumbOn({ start: 0, end: 400 }, 400, 380)).toBeUndefined();
    expect(thumbOn({ start: -0.5, end: 400 }, 400, 380)).toBeUndefined();
  });

  it("sizes the thumb by the share of the range in view and places it by the view's place", () => {
    // Half the range in view, at its start.
    expect(thumbOn({ start: 0, end: 800 }, 400, 400)).toEqual({ start: 0, length: 200 });
    // Half in view, at its end.
    expect(thumbOn({ start: -400, end: 400 }, 400, 400)).toEqual({ start: 200, length: 200 });
    // A quarter of the range before the view, a quarter after.
    expect(thumbOn({ start: -200, end: 600 }, 400, 400)).toEqual({ start: 100, length: 200 });
  });

  it("keeps a thumb long enough to grab over a long range", () => {
    expect(thumbOn({ start: 0, end: 400_000 }, 400, 400)?.length).toBe(20);
  });
});

describe("rangeOn", () => {
  it("widens the content to the view, so a view past the content still has a place", () => {
    expect(rangeOn(100, 300, 400)).toEqual({ start: 0, end: 400 });
    expect(rangeOn(-200, 300, 400)).toEqual({ start: -200, end: 400 });
    expect(rangeOn(500, 900, 400)).toEqual({ start: 0, end: 900 });
  });
});

describe("createStageScrollbars", () => {
  let observed: ResizeObserverCallback | undefined;
  let stage: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: ResizeObserverCallback) {
          observed = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    stage = document.createElement("div");
    document.body.append(stage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  // A 400 × 300 stage with tracks of the same lengths.
  function setUp(content = { left: 0, top: 0, right: 400, bottom: 300 }) {
    const panTo = vi.fn<(view: Viewport, duration?: number) => void>();
    const bars = createStageScrollbars({ stage, panTo });
    const [x, y] = bars.elements;
    document.body.append(...bars.elements);
    const sized = (target: Element, width: number, height: number) =>
      ({ target, contentRect: { width, height } }) as unknown as ResizeObserverEntry;
    observed?.([sized(stage, 400, 300), sized(x, 400, 8), sized(y, 8, 300)], {} as ResizeObserver);
    bars.setContent(content);
    bars.show({ x: 0, y: 0, zoom: 1 });
    const thumbOf = (bar: HTMLElement) => must<HTMLElement>(".stage-scrollbar-thumb", bar);
    return { bars, panTo, x, y, thumbOf };
  }

  const shows = (bar: HTMLElement) => bar.classList.contains("is-overflowing");

  it("shows a bar only on an axis where content lies outside the view", () => {
    const { bars, x, y } = setUp();
    expect([shows(x), shows(y)]).toEqual([false, false]);
    bars.setContent({ left: 0, top: 0, right: 800, bottom: 300 });
    expect([shows(x), shows(y)]).toEqual([true, false]);
    bars.setContent(undefined);
    expect([shows(x), shows(y)]).toEqual([false, false]);
  });

  it("measures the content at the view's zoom and pan", () => {
    const { bars, x, y, thumbOf } = setUp({ left: 0, top: 0, right: 200, bottom: 150 });
    bars.show({ x: 0, y: 0, zoom: 4 });
    expect([shows(x), shows(y)]).toEqual([true, true]);
    expect(thumbOf(x).style.width).toBe("200px");
    bars.show({ x: -400, y: 0, zoom: 4 });
    expect(thumbOf(x).style.transform).toBe("translateX(200px)");
  });

  it("pans by the thumb's travel, the range held while it drags", () => {
    const { bars, panTo, x, thumbOf } = setUp({ left: 0, top: 0, right: 800, bottom: 300 });
    thumbOf(x).dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientX: 10, bubbles: true }));
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 110 }));
    // 200px of thumb travel over 400px of range outside the view.
    expect(panTo).toHaveBeenLastCalledWith({ x: -200, y: 0, zoom: 1 });
    bars.show({ x: -200, y: 0, zoom: 1 });
    // Content that shrinks meanwhile leaves the thumb under the pointer.
    bars.setContent({ left: 0, top: 0, right: 400, bottom: 300 });
    expect(thumbOf(x).style.transform).toBe("translateX(100px)");
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 1000 }));
    expect(panTo).toHaveBeenLastCalledWith({ x: -400, y: 0, zoom: 1 });
    window.dispatchEvent(new MouseEvent("pointerup"));
    bars.show({ x: -400, y: 0, zoom: 1 });
    // Let go, the range is the content and the view again.
    expect(thumbOf(x).style.transform).toBe("translateX(200px)");
  });

  it("pages toward a press on the track, never past the range", () => {
    const { bars, panTo, y } = setUp({ left: 0, top: 0, right: 400, bottom: 600 });
    y.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientY: 250, bubbles: true }));
    expect(panTo).toHaveBeenLastCalledWith({ x: 0, y: -262.5, zoom: 1 }, 150);
    bars.show({ x: 0, y: -262.5, zoom: 1 });
    y.dispatchEvent(new MouseEvent("pointerdown", { button: 0, clientY: 290, bubbles: true }));
    expect(panTo).toHaveBeenLastCalledWith({ x: 0, y: -300, zoom: 1 }, 150);
  });

  it("pans along a bar under the wheel", () => {
    const { panTo, x } = setUp({ left: -300, top: 0, right: 400, bottom: 300 });
    x.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, cancelable: true }));
    expect(panTo).not.toHaveBeenCalled();
    x.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, cancelable: true }));
    expect(panTo).toHaveBeenLastCalledWith({ x: 100, y: 0, zoom: 1 }, undefined);
  });
});
