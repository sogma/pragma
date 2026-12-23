// @vitest-environment jsdom
import type { Viewport } from "@xyflow/system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPanZoom } from "../../../web/lib/panZoom.ts";

// A page laid out has pointer capture, which jsdom lacks.
const captured = new Set<number>();
beforeEach(() => {
  captured.clear();
  Object.assign(HTMLElement.prototype, {
    setPointerCapture: (id: number) => captured.add(id),
    releasePointerCapture: (id: number) => captured.delete(id),
    hasPointerCapture: (id: number) => captured.has(id),
  });
});

afterEach(() => {
  document.body.replaceChildren();
});

const press = (target: Element, type: string, init: PointerEventInit) => {
  const event = new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, ...init });
  target.dispatchEvent(event);
  return event;
};

function setUp() {
  const stage = document.createElement("div");
  // A node or a layer, which keeps every other press from the pan.
  const layer = document.createElement("div");
  layer.className = "nopan";
  const field = document.createElement("textarea");
  stage.append(layer, field);
  document.body.append(stage);
  const moves: Viewport[] = [];
  const ends: Viewport[] = [];
  const middle: boolean[] = [];
  const panZoom = createPanZoom({
    domNode: stage,
    minZoom: 0.1,
    maxZoom: 4,
    viewport: { x: 10, y: 20, zoom: 2 },
    onPanZoom: (viewport) => moves.push(viewport),
    onPanZoomEnd: (viewport) => ends.push(viewport),
    onMiddlePan: (active) => middle.push(active),
  });
  const pressed = vi.fn();
  layer.addEventListener("pointerdown", pressed);
  layer.addEventListener("mousedown", pressed);
  field.addEventListener("pointerdown", pressed);
  return { stage, layer, field, moves, ends, middle, panZoom, pressed };
}

// The library's own drag listens for mouse events, the moves on the window.
const drag = (target: Element) => {
  const mouse = (type: string, clientX: number, clientY: number) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX, clientY });
    // jsdom's constructor refuses the test's own window as a view.
    Object.defineProperty(event, "view", { value: window });
    return event;
  };
  target.dispatchEvent(mouse("mousedown", 100, 100));
  window.dispatchEvent(mouse("mousemove", 130, 90));
  window.dispatchEvent(mouse("mouseup", 130, 90));
};

const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("createPanZoom's middle button", () => {
  it("pans by the pointer's travel from over a layer, which never hears the press", async () => {
    const { stage, layer, moves, ends, pressed } = setUp();
    press(layer, "pointerdown", { button: 1, buttons: 4, clientX: 100, clientY: 100 });
    const mouse = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
    layer.dispatchEvent(mouse);
    expect(mouse.defaultPrevented).toBe(true);
    expect(pressed).not.toHaveBeenCalled();
    expect(stage.style.cursor).toBe("grabbing");

    press(stage, "pointermove", { buttons: 4, clientX: 130, clientY: 90 });
    press(stage, "pointermove", { buttons: 4, clientX: 160, clientY: 80 });
    expect(moves.at(-1)).toEqual({ x: 70, y: 0, zoom: 2 });
    await settle();
    expect(ends).toEqual([]);

    press(stage, "pointerup", { button: 1, buttons: 0, clientX: 160, clientY: 80 });
    expect(stage.style.cursor).toBe("");
    expect(captured.size).toBe(0);
    await settle();
    expect(ends).toEqual([{ x: 70, y: 0, zoom: 2 }]);

    press(stage, "pointermove", { buttons: 0, clientX: 300, clientY: 300 });
    expect(moves.at(-1)).toEqual({ x: 70, y: 0, zoom: 2 });
  });

  it("tells the view from its press to its release, which no other button's drag does", () => {
    const { stage, layer, middle, panZoom } = setUp();
    press(layer, "pointerdown", { button: 1, buttons: 4 });
    expect(middle).toEqual([true]);
    press(stage, "pointerup", { button: 1, buttons: 0 });
    expect(middle).toEqual([true, false]);

    panZoom.panAnywhere(true);
    drag(layer);
    expect(middle).toHaveLength(2);
  });

  it("keeps the browser from pasting at the release, wherever it lands, and only a pan's own", async () => {
    const { stage, layer, field } = setUp();
    const release = (target: Element) => {
      const event = new MouseEvent("mouseup", { bubbles: true, cancelable: true, button: 1 });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    for (const target of [field, document.body]) {
      press(layer, "pointerdown", { button: 1, buttons: 4 });
      press(stage, "pointerup", { button: 1, buttons: 0 });
      expect(release(target)).toBe(true);
      await settle();
    }
    press(field, "pointerdown", { button: 1, buttons: 4 });
    expect(release(field)).toBe(false);
  });

  it("ends when the middle button is let go while another stays down", async () => {
    const { stage, layer, moves, ends, middle } = setUp();
    press(layer, "pointerdown", { button: 1, buttons: 4, clientX: 0, clientY: 0 });
    press(stage, "pointermove", { buttons: 5, clientX: 10, clientY: 0 });
    press(stage, "pointermove", { buttons: 1, clientX: 50, clientY: 0 });
    expect(moves.at(-1)).toEqual({ x: 20, y: 20, zoom: 2 });
    expect(captured.size).toBe(0);
    expect(middle).toEqual([true, false]);
    await settle();
    expect(ends).toHaveLength(1);
  });

  it("leaves text being edited, and every other button, to what lies under the pointer", () => {
    const { stage, layer, field, moves, middle, pressed } = setUp();
    const onField = press(field, "pointerdown", { button: 1, buttons: 4 });
    expect(onField.defaultPrevented).toBe(false);
    press(layer, "pointerdown", { button: 0, buttons: 1 });
    expect(pressed).toHaveBeenCalledTimes(2);
    press(stage, "pointermove", { buttons: 4, clientX: 50, clientY: 50 });
    expect(moves).toEqual([]);
    expect(middle).toEqual([]);
  });

  it("stops listening once destroyed", () => {
    const { layer, panZoom, pressed } = setUp();
    panZoom.destroy();
    press(layer, "pointerdown", { button: 1, buttons: 4 });
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});

describe("createPanZoom's panAnywhere", () => {
  it("lets a left drag pan from over a layer, and gives the layer its drag back", async () => {
    const { layer, moves, ends, panZoom } = setUp();
    drag(layer);
    expect(moves).toEqual([]);

    panZoom.panAnywhere(true);
    drag(layer);
    expect(moves.at(-1)).toEqual({ x: 40, y: 10, zoom: 2 });
    await settle();
    expect(ends).toEqual([{ x: 40, y: 10, zoom: 2 }]);

    panZoom.panAnywhere(false);
    drag(layer);
    await settle();
    expect(ends).toHaveLength(1);
  });
});
