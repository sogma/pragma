// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type AreaShape, coveredRows } from "../../../src/protocol/canvasArea.ts";
import { type AreaTool, createCanvasArea } from "../../../web/lib/canvasArea.ts";
import { SELECTION_BRUSH_DEFAULTS, type SelectionBrushSettings } from "../../../web/lib/selectionBrushSettings.ts";

const ALT = { altKey: true };
const NO_KEYS = { shiftKey: false, altKey: false };
const ALT_KEYS = { shiftKey: false, altKey: true };

afterEach(() => vi.restoreAllMocks());

// The canvas lies at the window's corner at 100%, so its pixels are the
// pointer's.
function made() {
  const changed = vi.fn();
  const kept = vi.fn();
  const waits: { tool?: AreaTool | "wand" | "cloneStamp" } = {};
  const brush: SelectionBrushSettings = { ...SELECTION_BRUSH_DEFAULTS, size: 10 };
  const same = (x: number, y: number) => ({ x, y });
  const area = createCanvasArea({
    toCanvas: same,
    toStage: (point) => point,
    zoom: () => 1,
    bounds: () => ({ width: 400, height: 200 }),
    waiting: () => waits.tool,
    brush: () => (waits.tool === "selectionBrush" ? brush : undefined),
    changed,
    kept,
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
  // What the status bar says while an outline is under way.
  const outline = () => {
    const said = area.drawing() ? area.hint("Alt") : undefined;
    if (said?.startsWith("Hold Alt")) return "freehand";
    if (said?.startsWith("Let go")) return "straight";
    if (said?.endsWith("to close")) return said.includes("double-click") ? "polygon" : "held";
    return said;
  };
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
  return { area, changed, kept, waits, brush, press, move, lift, click, key, letGoOfAlt, drawn, points, outline };
}

describe("the Selection brush", () => {
  it("keeps a one-pixel hole between pixel centers through later strokes", () => {
    const { area, brush, waits, click } = made();
    area.set({ kind: "rectangle", x: 0, y: 0, width: 100, height: 100 });
    waits.tool = "selectionBrush";
    brush.size = 1;
    click(50, 50, ALT, waits.tool);
    brush.size = 10;
    click(100, 75, {}, waits.tool);
    const shape = area.current();
    if (!shape) throw new Error("Expected a brushed area");
    const box = { x: 49, y: 49, width: 2, height: 2 };
    let hole = 4;
    coveredRows(shape, box, box, (_, shares) => {
      hole -= shares[0] + shares[1];
    });
    expect(hole).toBeGreaterThan(0.5);
    expect(hole).toBeLessThan(1);
  });

  it("keeps a fast stroke up to its release, once, at the size and mode of its press", () => {
    const { area, brush, waits, press, lift, kept, key } = made();
    waits.tool = "selectionBrush";
    press(30, 25, {}, waits.tool);
    expect(area.busy()).toBe(true);
    expect(area.current()).toBeUndefined();
    brush.size = 30;
    key("keydown", "Alt", ALT);
    expect(area.brushMode()).toBe("add");
    expect(area.hint("Alt")).toBe("Adding to the selection");
    lift(70, 25, ALT);
    expect(area.brushMode()).toBe("subtract");
    expect(area.size()).toEqual({ width: 50, height: 10 });
    expect(area.hint("Alt")).toBe("Subtracting from the selection");
    expect(kept).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it("lets Shift add in Subtract mode and previews a cut without changing the selection", () => {
    const { area, brush, waits, press, click, move, kept } = made();
    waits.tool = "selectionBrush";
    brush.mode = "subtract";
    click(50, 50, {}, waits.tool);
    expect(kept).not.toHaveBeenCalled();
    click(50, 50, { shiftKey: true }, waits.tool);
    const first = area.selected();
    expect(first?.shape).toEqual({ kind: "ellipse", x: 45, y: 45, width: 10, height: 10 });
    press(45, 50, {}, waits.tool);
    move(55, 50);
    expect(area.element.querySelector("mask path")?.getAttribute("stroke")).toBe("black");
    expect(area.selected()).toBe(first);
    expect(area.clear()).toBe(true);
    expect(area.busy()).toBe(false);
    expect(area.selected()).toBe(first);
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it("ignores a second pointer and drops unfinished strokes on cancellation or blur", () => {
    const { area, waits, press, lift, move, kept } = made();
    waits.tool = "selectionBrush";
    for (const event of [new PointerEvent("pointercancel", { pointerId: 1 }), new Event("blur")]) {
      press(50, 50, { pointerId: 1 }, waits.tool);
      press(10, 10, { pointerId: 2 }, waits.tool);
      move(20, 20, { pointerId: 2 });
      lift(20, 20, { pointerId: 2 });
      expect(area.busy()).toBe(true);
      window.dispatchEvent(event);
      expect(area.busy()).toBe(false);
      lift(60, 60, { pointerId: 1 });
      expect(kept).not.toHaveBeenCalled();
    }
  });
});

describe("the Lasso", () => {
  it("draws freehand while pressed, and closes as the button lifts", () => {
    const { press, move, lift, points, outline } = made();
    press(10, 10);
    expect(outline()).toBe("freehand");
    move(50, 10);
    move(50, 60);
    lift(50, 60);
    expect(points()).toEqual([
      [10, 10],
      [50, 10],
      [50, 60],
    ]);
    expect(outline()).toBeUndefined();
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
    const { area, changed, press, move, lift, key, letGoOfAlt, drawn, points, outline } = made();
    press(10, 10);
    move(30, 12);
    move(50, 10);
    changed.mockClear();
    key("keydown", "Alt", ALT);
    expect(outline()).toBe("straight");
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
    expect(outline()).toBe("freehand");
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
    const { press, move, lift, points, outline } = made();
    press(10, 10);
    move(50, 10);
    move(60, 40, ALT);
    move(100, 10, ALT);
    expect(outline()).toBe("straight");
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
    const { area, press, move, lift, click, key, letGoOfAlt, drawn, points, outline } = made();
    press(10, 10);
    move(50, 10);
    move(60, 20);
    key("keydown", "Alt", ALT);
    lift(60, 20, ALT);
    expect(outline()).toBe("held");
    expect(area.current()).toBeUndefined();

    move(100, 90, ALT);
    expect(drawn()?.at(-1)).toEqual([100, 90]);
    click(100, 100, ALT);
    move(20, 150, ALT);
    expect(outline()).toBe("held");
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
    const { press, move, lift, click, letGoOfAlt, points, outline } = made();
    click(10, 10, ALT);
    press(100, 10, ALT);
    letGoOfAlt();
    expect(outline()).toBe("freehand");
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

    area.clear();
    three();
    press(60, 60, ALT);
    move(12, 11, ALT);
    lift(12, 11, ALT);
    expect(points()).toHaveLength(4);
    expect(area.drawing()).toBe(false);

    area.clear();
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
    const { area, press, move, lift, click, key, outline } = made();
    click(10, 10, ALT);
    click(100, 10, ALT);
    press(100, 100, ALT);
    move(90, 110, ALT);
    expect(key("keydown", "Escape", ALT).defaultPrevented).toBe(true);
    lift(90, 110, ALT);
    expect(outline()).toBeUndefined();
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

  it("tells that a waiting Lasso would draw straight, from Alt down to its letting go, and none before", () => {
    const { area, changed, waits, click, key, letGoOfAlt } = made();
    key("keydown", "Alt", ALT);
    expect(area.straight()).toBe(false);
    letGoOfAlt();
    expect(changed).not.toHaveBeenCalled();

    waits.tool = "freehand";
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(true);
    key("keydown", "Alt", ALT);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(area.straight()).toBe(true);
    click(10, 10, ALT);
    click(100, 10, ALT);
    click(100, 100, ALT);
    expect(area.straight()).toBe(true);
    // Closed, and the next click would take away from it.
    click(10, 10, ALT);
    expect(area.straight()).toBe(false);
    expect(letGoOfAlt().defaultPrevented).toBe(true);

    area.clear();
    key("keydown", "Alt", ALT);
    expect(area.straight()).toBe(true);
    window.dispatchEvent(new Event("blur"));
    expect(area.straight()).toBe(false);
  });

  it("tells of Alt pressed and let go partway through a drag", () => {
    const { area, press, move, lift, key, letGoOfAlt } = made();
    press(10, 10);
    move(50, 10);
    expect(area.straight()).toBe(false);
    key("keydown", "Alt", ALT);
    expect(area.straight()).toBe(true);
    move(90, 40, ALT);
    letGoOfAlt();
    expect(area.straight()).toBe(false);
    move(60, 60);
    lift(60, 60);
    expect(area.straight()).toBe(false);
  });

  it("leaves a Polygon lasso's outline open when Alt is let go", () => {
    const { click, letGoOfAlt, outline } = made();
    click(10, 10, ALT);
    click(100, 10, ALT, "polygon");
    click(100, 100, {}, "polygon");
    letGoOfAlt();
    expect(outline()).toBe("polygon");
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

const SHIFT = { shiftKey: true };
const rectangle = (x: number, y: number, width: number, height: number) => ({ kind: "rectangle", x, y, width, height });

describe("one selection, joined by keys", () => {
  // A rectangle selected by the Marquee, and what each further drag draws.
  function selected() {
    const all = made();
    const { press, move, lift } = all;
    const box = (
      from: [number, number],
      to: [number, number],
      more: PointerEventInit = {},
      tool: AreaTool = "rectangle",
    ) => {
      press(...from, more, tool);
      move(...to, more);
      lift(...to, more);
    };
    box([10, 10], [50, 40]);
    all.kept.mockClear();
    all.changed.mockClear();
    const outlines = () => {
      const shape = all.area.current();
      return shape?.kind === "outlines" ? shape.outlines : undefined;
    };
    return { ...all, box, outlines };
  }

  it("adds with Shift and takes away with Alt, whatever tool draws", () => {
    const { area, box, outlines, press, move, lift } = selected();
    box([30, 20], [70, 60], SHIFT);
    expect(outlines()).toEqual([[10, 10, 50, 10, 50, 20, 70, 20, 70, 60, 30, 60, 30, 40, 10, 40]]);

    // The Lasso, freehand though Alt is held: that key says to take away.
    press(0, 0, ALT);
    for (const [x, y] of [
      [80, 0],
      [80, 30],
      [0, 30],
    ]) {
      move(x, y, ALT);
    }
    lift(0, 30, ALT);
    expect(outlines()).toEqual([[10, 30, 70, 30, 70, 60, 30, 60, 30, 40, 10, 40]]);
    expect(area.selected()?.parts.map(({ takes }) => takes)).toEqual([undefined, undefined, true]);
  });

  it("keeps the earlier selection in view while adding, and gives it back when a new one is dropped", () => {
    const { area, press, move, drawn, key } = selected();
    press(100, 100, SHIFT, "rectangle");
    move(120, 130, SHIFT);
    expect(drawn()).toHaveLength(8);
    area.clear();
    expect(area.current()).toEqual(rectangle(10, 10, 40, 30));

    press(100, 100, {}, "rectangle");
    move(120, 130);
    expect(drawn()).toHaveLength(4);
    expect(key("keydown", "Escape", SHIFT).defaultPrevented).toBe(true);
    expect(area.current()).toEqual(rectangle(10, 10, 40, 30));
    expect(drawn()?.[0]).toEqual([10, 10]);
  });

  it("deselects on a plain click, and leaves the selection on one that would join it", () => {
    const { area, click, kept } = selected();
    click(200, 100, SHIFT, "rectangle");
    click(200, 100, ALT, "ellipse");
    click(200, 100, SHIFT);
    expect(area.current()).toEqual(rectangle(10, 10, 40, 30));
    expect(kept).not.toHaveBeenCalled();
    const was = area.selected();
    click(200, 100, {}, "rectangle");
    expect(area.current()).toBeUndefined();
    expect(kept.mock.calls).toEqual([[was]]);
  });

  it("clears once nothing is left, and takes away nothing where nothing is", () => {
    const { area, box, kept } = selected();
    box([100, 100], [150, 150], ALT);
    expect(kept).not.toHaveBeenCalled();
    box([0, 0], [80, 80], ALT);
    expect(area.current()).toBeUndefined();
    expect(kept).toHaveBeenCalledTimes(1);
  });

  it("draws a square with Shift only once the key that joined is let go", () => {
    const { area, press, move, lift, key, changed } = selected();
    press(100, 100, SHIFT, "rectangle");
    move(160, 120, SHIFT);
    expect(area.hint("Alt")).toBe("Adding 60 × 20");
    key("keydown", "Shift", SHIFT);
    expect(area.hint("Alt")).toBe("Adding 60 × 20");
    key("keyup", "Shift");
    changed.mockClear();
    // Down again with the pointer at rest.
    key("keydown", "Shift", SHIFT);
    expect(changed).toHaveBeenCalled();
    expect(area.hint("Alt")).toBe("Adding 60 × 60");
    lift(160, 120, SHIFT);
    expect(area.size()).toEqual({ width: 150, height: 150 });
  });

  it("bends the Lasso with Alt only once the key that took away is let go", () => {
    const { area, press, move, key, letGoOfAlt, outline } = selected();
    press(20, 20, ALT);
    move(30, 20, ALT);
    key("keydown", "Alt", { ...ALT, repeat: true });
    expect(area.hint("Alt")).toBe("Drag around what to take away");
    letGoOfAlt();
    expect(outline()).toBe("freehand");
    key("keydown", "Alt", ALT);
    expect(outline()).toBe("straight");
  });

  it("says what a press would do, by the pointer and in the status bar", () => {
    const { area, waits, move, key } = selected();
    const sign = () => {
      const each = area.element.querySelector<SVGElement>(".canvas-area-sign");
      return each?.style.display === "none" ? undefined : [each?.getAttribute("d"), each?.getAttribute("transform")];
    };
    key("keydown", "Shift", SHIFT);
    expect(sign()).toBeUndefined();
    key("keyup", "Shift");

    const said: unknown[] = [];
    for (const tool of ["rectangle", "polygon", "wand"] as const) {
      waits.tool = tool;
      move(60, 50, SHIFT);
      said.push(area.hint("Alt"));
      move(60, 50, ALT);
      said.push(area.hint("Alt"));
    }
    expect(said).toEqual([
      "Drag to add to the selection",
      "Drag to take away from the selection",
      "Click around an area to add it",
      "Click around an area to take it away",
      "Click to add to the selection",
      "Click to take away from the selection",
    ]);
    expect(sign()).toEqual(["M2 6h8", "translate(69 58)"]);
    // The Selection brush's ring carries its own.
    waits.tool = "selectionBrush";
    move(60, 50, ALT);
    expect(sign()).toBeUndefined();
    waits.tool = "wand";
    move(60, 50);
    expect(sign()).toBeUndefined();
    expect(area.hint("Alt")).toBeUndefined();
  });

  it("tracks Alt for Clone Stamp without subtracting from a selection, and releases it on blur", () => {
    const { area, waits, key, changed } = selected();
    waits.tool = "cloneStamp";
    const before = area.current();
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(true);
    expect(area.altHeld()).toBe(true);
    expect(area.hint("Alt")).toBeUndefined();
    window.dispatchEvent(new Event("blur"));
    expect(area.altHeld()).toBe(false);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(area.current()).toBe(before);
  });

  it("holds Alt back from the browser's menu wherever it would take away", () => {
    const { area, waits, key, letGoOfAlt } = selected();
    waits.tool = "rectangle";
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(true);
    expect(letGoOfAlt().defaultPrevented).toBe(true);
    area.clear();
    expect(key("keydown", "Alt", ALT).defaultPrevented).toBe(false);
  });

  it("takes whole pixels with a rectangle", () => {
    const { area, box } = selected();
    box([20.4, 20.6], [60.7, 50.2]);
    expect(area.current()).toEqual(rectangle(20, 21, 41, 29));
  });

  it("moves a very long line in steps, which each repaint all of it", () => {
    const { area } = made();
    const long = () => area.element.querySelector(".canvas-area-ants")?.classList.contains("is-long");
    const around = (count: number): AreaShape => ({
      kind: "polygon",
      points: Array.from({ length: count }, (_, at) => ({ x: at % 400, y: (at * 7) % 200 })),
    });
    area.set(around(20_000));
    expect(long()).toBe(true);
    area.set(around(20));
    expect(long()).toBe(false);
  });

  it("moves with its layers, parts and all", () => {
    const { area, box } = selected();
    box([30, 20], [70, 60], SHIFT);
    area.move({ x: 100, y: -10 });
    expect(area.selected()?.parts.map(({ shape }) => shape)).toEqual([
      rectangle(110, 0, 40, 30),
      rectangle(130, 10, 40, 40),
    ]);
    expect(area.size()).toEqual({ width: 60, height: 50 });
  });
});

describe("what the wand takes", () => {
  const press = { x: 5, y: 6, layer: { at: [0] } };
  const taken = (shape: AreaShape) => ({ parts: [{ shape, press }], shape });
  const square = { kind: "rectangle", x: 0, y: 0, width: 20, height: 20 } as const;

  it("shows in the selection's place until it ends, as one step", () => {
    const { area, kept, drawn } = made();
    area.set(square);
    const { takes, parts, show, end } = area.take({ shiftKey: false, altKey: false });
    expect([takes, parts, area.busy()]).toEqual([false, [], true]);
    // Nothing to show: what was selected stays in view.
    expect(drawn()).toHaveLength(4);
    show({ kind: "outlines", outlines: [[1, 1, 9, 1, 9, 9]] });
    expect(drawn()).toHaveLength(3);
    expect(area.current()).toEqual(square);
    const was = area.selected();
    end(taken({ ...square, x: 40 }));
    expect(area.current()).toEqual({ ...square, x: 40 });
    expect(kept.mock.calls).toEqual([[was]]);
    expect(area.busy()).toBe(false);
  });

  it("joins as the press's keys say, given the parts it joins", () => {
    const { area } = made();
    expect(area.take(ALT_KEYS).takes).toBe(false);
    area.set(square);
    const taking = area.take(ALT_KEYS);
    expect(taking.takes).toBe(true);
    expect(taking.parts).toEqual([{ shape: square }]);
  });

  it("is dropped by Escape, and kept as it shows when another tool draws", () => {
    const { area, kept, press, move, lift } = made();
    area.set(square);
    const dropped = area.take(NO_KEYS);
    dropped.show({ ...square, x: 40 });
    area.clear();
    expect(dropped.over).toBe(true);
    dropped.end(taken({ ...square, x: 60 }));
    expect(area.current()).toEqual(square);
    expect(kept).not.toHaveBeenCalled();

    const left = area.take(NO_KEYS);
    left.show({ ...square, x: 40 });
    press(100, 100, SHIFT, "rectangle");
    move(120, 120, SHIFT);
    lift(120, 120, SHIFT);
    expect(left.over).toBe(true);
    expect(area.selected()?.parts).toHaveLength(2);
    expect(kept).toHaveBeenCalledTimes(2);
  });

  it("is taken anew in its own place, without a step", () => {
    const { area, kept } = made();
    area.set(square);
    expect(area.retake()).toBeUndefined();
    area.set({ parts: [{ shape: square }, { shape: square, press, takes: true }], shape: square });
    const again = area.retake();
    expect(again?.press).toEqual(press);
    expect(again?.taking.takes).toBe(true);
    expect(again?.taking.parts).toEqual([{ shape: square }]);
    again?.taking.end(taken({ ...square, x: 40 }));
    expect(area.current()).toEqual({ ...square, x: 40 });
    expect(kept).not.toHaveBeenCalled();
  });
});
