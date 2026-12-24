// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type AreaTool, createCanvasArea } from "../../../web/lib/canvasArea.ts";

const ALT = { altKey: true };

afterEach(() => vi.restoreAllMocks());

// The canvas lies at the window's corner at 100%, so its pixels are the
// pointer's.
function made() {
  const changed = vi.fn();
  const altHeld = vi.fn();
  const waits = { lasso: false };
  const same = (x: number, y: number) => ({ x, y });
  const area = createCanvasArea({
    toCanvas: same,
    toStage: (point) => point,
    zoom: () => 1,
    bounds: () => ({ width: 400, height: 200 }),
    changed,
    hearsAlt: () => waits.lasso,
    altHeld,
  });
  onTestFinished(() => area.dispose());
  const at = (type: string, x: number, y: number, more: PointerEventInit) =>
    new PointerEvent(type, { button: 0, clientX: x, clientY: y, ...more });
  const press = (x: number, y: number, more: PointerEventInit = {}, tool: AreaTool = "freehand") =>
    area.press(at("pointerdown", x, y, more), tool);
  const move = (x: number, y: number, more: PointerEventInit = {}) =>
    window.dispatchEvent(at("pointermove", x, y, more));
  const lift = (x: number, y: number, more: PointerEventInit = {}) => window.dispatchEvent(at("pointerup", x, y, more));
  const click = (x: number, y: number, more: PointerEventInit = {}, tool: AreaTool = "freehand") => {
    move(x, y, more);
    press(x, y, more, tool);
    lift(x, y, more);
  };
  const key = (type: "keydown" | "keyup", name: string, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent(type, { key: name, cancelable: true, ...more });
    window.dispatchEvent(event);
    return event;
  };
  const letGoOfAlt = () => key("keyup", "Alt");
  const points = () => {
    const shape = area.current();
    return shape?.kind === "polygon" ? shape.points.map(({ x, y }) => [x, y]) : undefined;
  };
  // The points of the line on the stage, whose pixels lie half a pixel off.
  const drawn = () =>
    area.element
      .querySelector(".canvas-area-ants")
      ?.getAttribute("d")
      ?.match(/[\d.]+ [\d.]+/g)
      ?.map((pair) => pair.split(" ").map((each) => Number(each) - 0.5));
  return { area, changed, altHeld, waits, press, move, lift, click, key, letGoOfAlt, drawn, points };
}

describe("the Lasso", () => {
  it("draws freehand while pressed, and closes as the button lifts", () => {
    const { area, press, move, lift, points } = made();
    press(10, 10);
    expect(area.outline()).toBe("freehand");
    move(50, 10);
    move(50, 60);
    lift(50, 60);
    expect(points()).toEqual([
      [10, 10],
      [50, 10],
      [50, 60],
    ]);
    expect(area.outline()).toBeUndefined();
  });

  it("selects nothing from a click without Alt", () => {
    const { area, click } = made();
    click(10, 10);
    expect(area.current()).toBeUndefined();
    expect(area.drawing()).toBe(false);
  });
});

describe("the Lasso with Alt held", () => {
  it("turns a drag under way into a straight side as it is pressed, and back to freehand as it is let go", () => {
    const { area, changed, press, move, lift, key, letGoOfAlt, drawn, points } = made();
    press(10, 10);
    move(30, 12);
    move(50, 10);
    changed.mockClear();
    key("keydown", "Alt", ALT);
    expect(area.outline()).toBe("straight");
    expect(changed).toHaveBeenCalledTimes(1);

    // One side from where Alt went down, wherever the pointer has been.
    move(70, 60, ALT);
    move(120, 30, ALT);
    move(150, 10, ALT);
    expect(drawn()).toEqual([
      [10, 10],
      [30, 12],
      [50, 10],
      [150, 10],
    ]);

    letGoOfAlt();
    expect(area.outline()).toBe("freehand");
    move(155, 40);
    move(150, 80);
    lift(150, 80);
    expect(points()).toEqual([
      [10, 10],
      [30, 12],
      [50, 10],
      [150, 10],
      [155, 40],
      [150, 80],
    ]);
    expect(area.drawing()).toBe(false);
  });

  it("goes by the pointer's own word for Alt when the key's events went elsewhere", () => {
    const { area, press, move, lift, points } = made();
    press(10, 10);
    move(50, 10);
    move(60, 40, ALT);
    move(100, 10, ALT);
    expect(area.outline()).toBe("straight");
    move(100, 50);
    lift(100, 50);
    expect(points()).toEqual([
      [10, 10],
      [50, 10],
      [100, 10],
      [100, 50],
    ]);
  });

  it("keeps the straight side drawn when Alt and the button are let go together", () => {
    const { press, move, lift, key, letGoOfAlt, points } = made();
    const side = () => {
      press(10, 10);
      move(50, 10);
      key("keydown", "Alt", ALT);
      move(50, 80, ALT);
    };
    const whole = [
      [10, 10],
      [50, 10],
      [50, 80],
    ];
    side();
    letGoOfAlt();
    lift(50, 80);
    expect(points()).toEqual(whole);
    side();
    lift(50, 80, ALT);
    letGoOfAlt();
    expect(points()).toEqual(whole);
  });

  it("stays open as the button lifts, a click adding a corner, and closes when Alt is let go", () => {
    const { area, press, move, lift, click, key, letGoOfAlt, drawn, points } = made();
    press(10, 10);
    move(50, 10);
    move(60, 20);
    key("keydown", "Alt", ALT);
    lift(60, 20, ALT);
    expect(area.outline()).toBe("held");
    expect(area.current()).toBeUndefined();

    move(100, 90, ALT);
    expect(drawn()?.at(-1)).toEqual([100, 90]);
    click(100, 100, ALT);
    move(20, 150, ALT);
    expect(area.outline()).toBe("held");
    letGoOfAlt();
    // The side under way, which no click ended, is left out.
    expect(points()).toEqual([
      [10, 10],
      [50, 10],
      [60, 20],
      [100, 100],
    ]);
    expect(area.drawing()).toBe(false);
  });

  it("starts with straight sides when it is held before the first click", () => {
    const { click, letGoOfAlt, points } = made();
    click(10, 10, ALT);
    click(100, 10, ALT);
    click(100, 100, ALT);
    letGoOfAlt();
    expect(points()).toEqual([
      [10, 10],
      [100, 10],
      [100, 100],
    ]);
  });

  it("goes on freehand from a corner when Alt is let go with the button down", () => {
    const { area, press, move, lift, click, letGoOfAlt, points } = made();
    click(10, 10, ALT);
    press(100, 10, ALT);
    letGoOfAlt();
    expect(area.outline()).toBe("freehand");
    move(110, 20);
    move(100, 40);
    lift(100, 40);
    expect(points()).toEqual([
      [10, 10],
      [100, 10],
      [110, 20],
      [100, 40],
    ]);
  });

  it("closes on its first point, clicked or dragged to, and on a double click", () => {
    const { area, press, move, lift, click, points } = made();
    const three = () => {
      click(10, 10, ALT);
      click(100, 10, ALT);
      click(100, 100, ALT);
    };
    three();
    click(13, 12, ALT);
    expect(points()).toHaveLength(3);
    expect(area.drawing()).toBe(false);

    three();
    press(60, 60, ALT);
    move(12, 11, ALT);
    lift(12, 11, ALT);
    expect(points()).toHaveLength(4);
    expect(area.drawing()).toBe(false);

    three();
    expect(area.current()).toBeUndefined();
    click(101, 100, ALT);
    area.finish();
    expect(points()).toHaveLength(3);
  });

  it("closes when another window takes the keyboard", () => {
    const { click, points } = made();
    click(10, 10, ALT);
    click(100, 10, ALT);
    click(100, 100, ALT);
    window.dispatchEvent(new Event("blur"));
    expect(points()).toHaveLength(3);
  });

  it("selects nothing from fewer than three points", () => {
    const { area, click, letGoOfAlt } = made();
    click(10, 10, ALT);
    click(100, 10, ALT);
    letGoOfAlt();
    expect(area.current()).toBeUndefined();
    expect(area.drawing()).toBe(false);
  });

  it("drops the outline on Escape, a press still drawing included", () => {
    const { area, press, move, lift, click, key } = made();
    click(10, 10, ALT);
    click(100, 10, ALT);
    press(100, 100, ALT);
    move(90, 110, ALT);
    expect(key("keydown", "Escape", ALT).defaultPrevented).toBe(true);
    lift(90, 110, ALT);
    expect(area.outline()).toBeUndefined();
    expect(area.current()).toBeUndefined();
  });

  it("keeps Alt from the browser's menu until it is let go, past a close by click, and not after", () => {
    const { click, key, letGoOfAlt } = made();
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(false);
    click(10, 10, ALT);
    click(100, 10, ALT);
    click(100, 100, ALT);
    click(10, 10, ALT);
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(true);
    expect(letGoOfAlt().defaultPrevented).toBe(true);
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(false);
    expect(letGoOfAlt().defaultPrevented).toBe(false);
  });

  it("tells of Alt from a waiting Lasso to its letting go, once each, and of none before", () => {
    const { altHeld, waits, click, key, letGoOfAlt } = made();
    key("keydown", "Alt", ALT);
    letGoOfAlt();
    expect(altHeld).not.toHaveBeenCalled();

    waits.lasso = true;
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(true);
    key("keydown", "Alt", ALT);
    expect(altHeld.mock.calls).toEqual([[true]]);
    click(10, 10, ALT);
    click(100, 10, ALT);
    click(100, 100, ALT);
    // Closed, and the next click would start straight too.
    click(10, 10, ALT);
    expect(altHeld).toHaveBeenCalledTimes(1);
    expect(letGoOfAlt().defaultPrevented).toBe(true);
    expect(altHeld.mock.calls).toEqual([[true], [false]]);

    key("keydown", "Alt", ALT);
    window.dispatchEvent(new Event("blur"));
    expect(altHeld).toHaveBeenLastCalledWith(false);
  });

  it("tells of Alt pressed and let go partway through a drag", () => {
    const { altHeld, press, move, lift, key, letGoOfAlt } = made();
    press(10, 10);
    move(50, 10);
    expect(altHeld).not.toHaveBeenCalled();
    key("keydown", "Alt", ALT);
    expect(altHeld).toHaveBeenLastCalledWith(true);
    move(90, 40, ALT);
    letGoOfAlt();
    expect(altHeld).toHaveBeenLastCalledWith(false);
    move(60, 60);
    lift(60, 60);
    expect(altHeld).toHaveBeenCalledTimes(2);
  });

  it("leaves a Polygon lasso's outline open when Alt is let go", () => {
    const { area, click, letGoOfAlt } = made();
    click(10, 10, ALT);
    click(100, 10, ALT, "polygon");
    click(100, 100, {}, "polygon");
    letGoOfAlt();
    expect(area.outline()).toBe("polygon");
  });

  it("gives way to a Marquee", () => {
    const { area, press, move, lift, click } = made();
    click(10, 10, ALT);
    press(20, 20, {}, "rectangle");
    move(60, 50);
    lift(60, 50);
    expect(area.current()).toEqual({ kind: "rectangle", x: 20, y: 20, width: 40, height: 30 });
    expect(area.drawing()).toBe(false);
  });
});
