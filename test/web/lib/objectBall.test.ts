// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ObjectView } from "../../../src/protocol/canvasObject.ts";
import { createObjectBall, draggedView, turnedView, wrappedTurn } from "../../../web/lib/objectBall.ts";

const VIEW: ObjectView = { turn: 10, tilt: 5, lens: 50 };

afterEach(() => document.body.replaceChildren());

describe("turning a view", () => {
  it("goes round without an end, and stops a tilt at the top and the bottom", () => {
    expect([190, 180, -180, 360, -540].map(wrappedTurn)).toEqual([-170, -180, -180, 0, -180]);
    expect(turnedView({ ...VIEW, turn: 175 }, 10, 200, false)).toEqual({ turn: -175, tilt: 90, lens: 50 });
    expect(turnedView(VIEW, 0, -200, false).tilt).toBe(-90);
  });

  it("keeps to steps of 15° with Shift", () => {
    expect(turnedView(VIEW, 12, 12, true)).toEqual({ turn: 15, tilt: 15, lens: 50 });
  });

  it("follows the pointer as it moves over the layer, however the layer stands", () => {
    expect(draggedView(VIEW, { x: 40, y: 0 }, 0, false)).toMatchObject({ turn: 30, tilt: 5 });
    expect(draggedView(VIEW, { x: 40, y: 0 }, 90, false)).toMatchObject({ turn: 10, tilt: -15 });
    expect(draggedView(VIEW, { x: 40, y: 20 }, 180, false)).toMatchObject({ turn: -10, tilt: -5 });
  });
});

describe("the ball", () => {
  function setup() {
    const preview = vi.fn((view: ObjectView) => ball.show(view));
    const end = vi.fn();
    const press = vi.fn();
    const ball = createObjectBall({ press, preview, end });
    const [globe, label] = ball.elements;
    document.body.append(...ball.elements);
    ball.show(VIEW);
    const key = (type: string, name: string, more: KeyboardEventInit = {}) =>
      globe.dispatchEvent(new KeyboardEvent(type, { key: name, bubbles: true, cancelable: true, ...more }));
    return { ball, globe, label, preview, end, press, key };
  }

  it("says how the object stands, and hides where it can't be turned", () => {
    const { ball, globe, label } = setup();
    expect(globe.getAttribute("aria-valuetext")).toBe("Turn 10°, tilt 5°");
    expect(label.hidden).toBe(true);
    ball.show({ ...VIEW, turn: -32 });
    expect(label.textContent).toBe("Turn −32° · Tilt 5°");
    ball.show(undefined);
    expect(globe.hidden).toBe(true);
  });

  it("leans its lines with the object, and keeps a roll as it turns", () => {
    const { ball, globe, key, preview } = setup();
    const lines = () => [...globe.querySelectorAll("path")].map((line) => line.getAttribute("d"));
    const upright = lines();
    ball.show({ ...VIEW, roll: 90 });
    expect(lines()).not.toEqual(upright);
    key("keydown", "ArrowRight");
    expect(preview).toHaveBeenLastCalledWith({ ...VIEW, turn: 15, roll: 90 });
  });

  it("turns by the arrow keys, and keeps one change once the key is let go", () => {
    const { key, preview, end, label } = setup();
    key("keydown", "ArrowRight");
    key("keydown", "ArrowRight");
    expect(label.hidden).toBe(false);
    expect(preview).toHaveBeenLastCalledWith({ ...VIEW, turn: 20 });
    expect(end).not.toHaveBeenCalled();
    key("keyup", "ArrowRight");
    expect(end).toHaveBeenCalledExactlyOnceWith({ ...VIEW, turn: 20 }, true);
    expect(label.hidden).toBe(true);
    key("keydown", "ArrowUp", { shiftKey: true });
    expect(preview).toHaveBeenLastCalledWith({ ...VIEW, turn: 15, tilt: -15 });
  });

  it("drops what the keys drew on Escape, and leaves an Escape with nothing to drop alone", () => {
    const { key, end } = setup();
    expect(key("keydown", "Escape")).toBe(true);
    key("keydown", "ArrowLeft");
    expect(key("keydown", "Escape")).toBe(false);
    expect(end).toHaveBeenCalledExactlyOnceWith(expect.anything(), false);
  });
});
