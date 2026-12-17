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
  const panZoom = createPanZoom({
    domNode: stage,
    minZoom: 0.1,
    maxZoom: 4,
    viewport: { x: 10, y: 20, zoom: 2 },
    onPanZoom: (viewport) => moves.push(viewport),
    onPanZoomEnd: (viewport) => ends.push(viewport),
  });
  const pressed = vi.fn();
  layer.addEventListener("pointerdown", pressed);
  layer.addEventListener("mousedown", pressed);
  field.addEventListener("pointerdown", pressed);
  return { stage, layer, field, moves, ends, panZoom, pressed };
}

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

  it("ends when the middle button is let go while another stays down", async () => {
    const { stage, layer, moves, ends } = setUp();
    press(layer, "pointerdown", { button: 1, buttons: 4, clientX: 0, clientY: 0 });
    press(stage, "pointermove", { buttons: 5, clientX: 10, clientY: 0 });
    press(stage, "pointermove", { buttons: 1, clientX: 50, clientY: 0 });
    expect(moves.at(-1)).toEqual({ x: 20, y: 20, zoom: 2 });
    expect(captured.size).toBe(0);
    await settle();
    expect(ends).toHaveLength(1);
  });

  it("leaves text being edited, and every other button, to what lies under the pointer", () => {
    const { stage, layer, field, moves, pressed } = setUp();
    const onField = press(field, "pointerdown", { button: 1, buttons: 4 });
    expect(onField.defaultPrevented).toBe(false);
    press(layer, "pointerdown", { button: 0, buttons: 1 });
    expect(pressed).toHaveBeenCalledTimes(2);
    press(stage, "pointermove", { buttons: 4, clientX: 50, clientY: 50 });
    expect(moves).toEqual([]);
  });

  it("stops listening once destroyed", () => {
    const { layer, panZoom, pressed } = setUp();
    panZoom.destroy();
    press(layer, "pointerdown", { button: 1, buttons: 4 });
    expect(pressed).toHaveBeenCalledTimes(1);
  });
});
