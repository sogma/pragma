// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type PathLine, parsePath, pathText } from "../../../src/protocol/canvasPath.ts";
import { type CanvasPenDeps, createCanvasPen, type PenTool } from "../../../web/lib/canvasPen.ts";

const ALT = { altKey: true };
const SHIFT = { shiftKey: true };
const CTRL = { ctrlKey: true };

afterEach(() => vi.restoreAllMocks());

// The canvas lies at the window's corner at 100%, so its pixels are the
// pointer's, and a path's text is its line in them.
function made(tool: PenTool = "pen", text?: string) {
  const state = { tool, line: text === undefined ? undefined : parsePath(text), smoothing: 40, layers: text ? 1 : 0 };
  let drawn: PathLine | undefined;
  const kept: (string | undefined)[] = [];
  const deps: CanvasPenDeps = {
    toCanvas: (x, y) => ({ x, y }),
    toStage: (place) => place,
    zoom: () => 1,
    tool: () => state.tool,
    path: (asDrawn) => (asDrawn && drawn) || state.line,
    stroked: () => false,
    preview: (line) => (drawn = line),
    cancel: () => (drawn = undefined),
    keep(line, fresh, then) {
      drawn = undefined;
      then();
      state.line = line;
      state.layers += line ? Number(fresh) : -1;
      kept.push(line && pathText(line));
    },
    smoothing: () => state.smoothing,
    changed: vi.fn(),
  };
  const pen = createCanvasPen(deps);
  const stage = document.createElement("div");
  stage.append(pen.element);
  document.body.append(stage);
  onTestFinished(() => {
    pen.dispose();
    stage.remove();
  });
  let time = 0;
  const event = (type: string, x: number, y: number, more: PointerEventInit) => {
    const made = new PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, ...more });
    Object.defineProperty(made, "timeStamp", { value: time });
    return made;
  };
  const move = (x: number, y: number, more: PointerEventInit = {}) =>
    stage.dispatchEvent(event("pointermove", x, y, more));
  const press = (x: number, y: number, more: PointerEventInit = {}) => {
    move(x, y, more);
    pen.press(event("pointerdown", x, y, more));
  };
  const lift = (x: number, y: number, more: PointerEventInit = {}) =>
    stage.dispatchEvent(event("pointerup", x, y, more));
  const click = (x: number, y: number, more: PointerEventInit = {}) => {
    time += 1000;
    press(x, y, more);
    lift(x, y, more);
  };
  const doubleClick = (x: number, y: number) => {
    click(x, y);
    time -= 900;
    click(x, y);
  };
  const drag = (x: number, y: number, toX: number, toY: number, more: PointerEventInit = {}) => {
    time += 1000;
    press(x, y);
    move((x + toX) / 2, (y + toY) / 2, more);
    move(toX, toY, more);
    lift(toX, toY, more);
  };
  const key = (type: "keydown" | "keyup", name: string, more: KeyboardEventInit = {}) =>
    window.dispatchEvent(new KeyboardEvent(type, { key: name, ...more }));
  const line = () => state.line && pathText(state.line);
  const shownLine = () => pen.element.querySelector(".canvas-pen-line")?.getAttribute("d");
  const hint = () => pen.hint("Alt");
  return { pen, state, kept, press, move, lift, click, doubleClick, drag, key, line, shownLine, hint };
}

describe("the Pen", () => {
  it("draws corners and curves, one change a press, a layer from the second point on", () => {
    const { pen, state, kept, click, drag, line } = made();
    click(10, 10);
    expect([pen.drawing(), kept.length, pen.shown().first]).toEqual([true, 0, { x: 10, y: 10 }]);
    click(60, 10);
    expect([line(), state.layers]).toEqual(["M10 10 L60 10", 1]);
    drag(110, 60, 120, 90);
    expect(line()).toBe("M10 10 L60 10 C60 10 100 30 110 60");
    // The handle the drag pulled out bends the next curve.
    click(60, 120);
    expect(line()).toBe("M10 10 L60 10 C60 10 100 30 110 60 C120 90 60 120 60 120");
    expect([kept.length, state.layers, pen.picked()]).toEqual([3, 1, { x: 60, y: 120, kind: "corner", isEnd: true }]);
  });

  it("closes on the first point, a drag bending both sides of it", () => {
    const { pen, click, drag, line, move, hint } = made();
    click(10, 10);
    click(100, 10);
    click(100, 100);
    move(14, 13);
    expect([pen.mark(), hint()]).toEqual(["close", "Click to close the path"]);
    drag(12, 12, 32, 12);
    expect(line()).toBe("M10 10 C32 12 100 10 100 10 L100 100 C100 100 -12 8 10 10 Z");
    expect(pen.drawing()).toBe(false);
  });

  it("ends with Enter's end, and goes on from either end", () => {
    const { pen, click, line, move, state } = made();
    click(10, 10);
    click(60, 10);
    pen.end();
    expect([pen.drawing(), pen.picked()]).toEqual([false, { x: 60, y: 10, kind: "corner", isEnd: true }]);
    move(60, 10);
    expect(pen.mark()).toBe("continue");
    click(60, 10);
    click(90, 40);
    expect(line()).toBe("M10 10 L60 10 L90 40");
    pen.end();
    // From the first one, the line runs the other way.
    click(10, 10);
    click(10, 80);
    expect(line()).toBe("M90 40 L60 10 L10 10 L10 80");
    expect(state.layers).toBe(1);
  });

  it("starts another path away from one that ended", () => {
    const { pen, click, line, state } = made("pen", "M10 10 L60 10");
    click(10, 100);
    expect([pen.shown().first, line()]).toEqual([{ x: 10, y: 100 }, "M10 10 L60 10"]);
    click(60, 100);
    expect([line(), state.layers]).toEqual(["M10 100 L60 100", 2]);
  });

  it("adds a point on the line, deletes one by a click and moves one by a drag", () => {
    const { pen, click, drag, move, line } = made("pen", "M10 10 L110 10 L110 110 L10 110 Z");
    move(60, 13);
    expect(pen.mark()).toBe("add");
    click(60, 13);
    expect(line()).toMatch(/^M10 10 L(60|59\.99\d+|60\.0\d+) 10 L110 10 L110 110 L10 110 Z$/);
    move(110, 110);
    expect(pen.mark()).toBe("delete");
    click(110, 110);
    expect(line()).toMatch(/ L110 10 L10 110 Z$/);
    drag(110, 10, 130, 0);
    expect(line()).toMatch(/ L130 0 L10 110 Z$/);
    expect(pen.picked()).toMatchObject({ x: 130, y: 0 });
  });

  it("adds a point and moves it in one drag", () => {
    const { drag, line, kept } = made("pen", "M10 10 L110 10");
    drag(60, 10, 60, 50);
    expect([line(), kept.length]).toEqual(["M10 10 L60 50 L110 10", 1]);
  });

  it("makes a corner of a point with Alt, or bends one, and moves an end with Ctrl", () => {
    const { pen, click, line, key, move } = made("pen", "M10 60 C10 10 60 10 60 60 L110 60");
    move(60, 60);
    key("keydown", "Alt", ALT);
    expect(pen.mark()).toBe("convert");
    key("keyup", "Alt");
    expect(pen.mark()).toBe("delete");
    click(60, 60, ALT);
    expect(line()).toBe("M10 60 C10 10 60 60 60 60 L110 60");
    const pull = made("pen", "M10 60 L60 60 L110 60");
    pull.move(60, 60);
    pull.press(60, 60, ALT);
    pull.move(80, 40, ALT);
    pull.lift(80, 40, ALT);
    expect(pull.line()).toBe("M10 60 C10 60 40 80 60 60 C80 40 110 60 110 60");
    pull.press(110, 60, CTRL);
    pull.move(120, 90, CTRL);
    pull.lift(120, 90, CTRL);
    expect(pull.line()).toBe("M10 60 C10 60 40 80 60 60 C80 40 120 90 120 90");
  });

  it("pulls a picked point's handles, both on one line unless Alt parts them", () => {
    const { press, move, lift, line } = made("pen", "M10 60 C10 40 40 60 60 60 C80 60 110 40 110 60");
    // Picked by a drag back to where it was.
    press(60, 60);
    move(70, 60);
    move(60, 60);
    lift(60, 60);
    press(80, 60);
    move(60, 80);
    lift(60, 80);
    expect(line()).toBe("M10 60 C10 40 60 40 60 60 C60 80 110 40 110 60");
    press(60, 80);
    move(90, 90, ALT);
    lift(90, 90, ALT);
    expect(line()).toBe("M10 60 C10 40 60 40 60 60 C90 90 110 40 110 60");
  });

  it("holds a point and a handle to eighths of a turn with Shift", () => {
    const { click, line, drag } = made();
    click(10, 10);
    click(100, 14, SHIFT);
    expect(line()).toBe("M10 10 L100 10");
    drag(100, 100, 130, 104, SHIFT);
    expect(line()).toMatch(/ C100 10 (69\.\d+|70) 100 100 100$/);
  });

  it("drops a press held down without a trace, and the first point after it", () => {
    const { pen, click, press, move, line, kept } = made();
    click(10, 10);
    press(60, 10);
    move(80, 30);
    expect([pen.busy(), pen.canTakeBack()]).toEqual([true, true]);
    pen.takeBack();
    expect([pen.busy(), pen.drawing(), line(), kept.length]).toEqual([false, true, undefined, 0]);
    pen.takeBack();
    expect([pen.drawing(), pen.canTakeBack()]).toEqual([false, false]);
  });

  it("deletes the last point being drawn back to the first, then the picked one", () => {
    const { pen, click, line, state } = made();
    for (const [x, y] of [
      [10, 10],
      [60, 10],
      [60, 60],
    ] as const)
      click(x, y);
    expect(pen.deletePoint()).toBe(true);
    expect([line(), pen.drawing()]).toEqual(["M10 10 L60 10", true]);
    pen.deletePoint();
    expect([state.layers, pen.shown().first]).toEqual([0, { x: 10, y: 10 }]);
    pen.deletePoint();
    expect([pen.drawing(), pen.canDeletePoint(), pen.deletePoint()]).toEqual([false, false, false]);
  });

  it("takes the path away with the last two of its points", () => {
    const { click, line, state } = made("pen", "M10 10 L60 10 L60 60");
    click(60, 10);
    expect(line()).toBe("M10 10 L60 60");
    click(60, 60, CTRL);
    expect(state.layers).toBe(1);
  });

  it("takes up what an Undo step knew: the path being drawn, its loose handle and its direction", () => {
    const { pen, state, click, drag, line } = made("pen", "M10 10 L60 10");
    click(10, 10);
    drag(10, 80, 40, 100);
    const [before, was] = [pen.shown(), state.line];
    click(100, 100);
    const after = line();
    state.line = was;
    pen.restore(before);
    expect(pen.drawing()).toBe(true);
    click(100, 100);
    expect(line()).toBe(after);
  });

  it("draws the line on to the pointer, its points, and the ring that closes it", () => {
    const { pen, click, move, shownLine } = made();
    click(10, 10);
    move(40, 40);
    expect(shownLine()).toBe("M10 10M10 10L40 40");
    click(60, 10);
    click(60, 60);
    const part = (name: string) => pen.element.querySelector(`.canvas-pen-${name}`)?.getAttribute("d") ?? "";
    expect([part("points").match(/M/g)?.length, part("picked").match(/M/g)?.length, part("start")]).toEqual([2, 1, ""]);
    move(12, 12);
    expect(part("start")).not.toBe("");
  });
});

describe("the picked point's settings", () => {
  it("move it, set its kind, and open or close the path", () => {
    const { pen, line, drag } = made("pen", "M10 10 L60 10 L60 60 L10 60 Z");
    expect(pen.picked()).toBeUndefined();
    drag(60, 10, 70, 10);
    expect(pen.with({ y: 0 })?.points[1]).toEqual({ x: 70, y: 0 });
    expect(line()).toBe("M10 10 L70 10 L60 60 L10 60 Z");
    pen.change({ x: 60 });
    expect(line()).toBe("M10 10 L60 10 L60 60 L10 60 Z");
    pen.change({ kind: "mirrored" });
    expect(pen.picked()?.kind).toBe("mirrored");
    pen.change({ kind: "corner" });
    pen.change({ closed: false });
    expect(line()).toBe("M10 10 L60 10 L60 60 L10 60");
    pen.change({ closed: true });
    expect(line()).toMatch(/Z$/);
  });
});

describe("the Curvature pen", () => {
  it("runs the line through its points, and turns one into a corner by a double-click", () => {
    const { pen, click, doubleClick, line, state } = made("curvature");
    click(100, 0);
    click(200, 100);
    click(100, 200);
    click(0, 100);
    click(100, 0);
    expect(state.line?.closed).toBe(true);
    expect(state.line?.points.every((point) => point.in && point.out)).toBe(true);
    const round = line();
    doubleClick(200, 100);
    expect(state.line?.points[1]).toEqual({ x: 200, y: 100 });
    doubleClick(200, 100);
    expect(line()).toBe(round);
    expect(pen.picked()).toMatchObject({ x: 200, y: 100 });
  });

  it("moves an end by a drag and goes on from it by a click", () => {
    const { pen, drag, click, line, state } = made("curvature", "M10 10 L60 10");
    drag(60, 10, 60, 40);
    expect([line(), pen.drawing()]).toEqual(["M10 10 L60 40", false]);
    click(60, 40);
    expect(pen.drawing()).toBe(true);
    click(120, 40);
    expect(state.line?.points).toHaveLength(3);
    expect(state.line?.points[1].in).toBeDefined();
  });
});

describe("the Freeform pen", () => {
  const swept = (pen: ReturnType<typeof made>, places: readonly (readonly [number, number])[]) => {
    pen.press(...places[0]);
    for (const [x, y] of places) pen.move(x, y);
    pen.lift(...(places.at(-1) as [number, number]));
  };
  const wave = Array.from({ length: 100 }, (_, i) => [i * 5, 100 + Math.round(40 * Math.sin(i / 8))] as const);
  const ring = Array.from({ length: 61 }, (_, i) => {
    const turn = (i / 60) * 2 * Math.PI;
    return [Math.round(200 + 80 * Math.cos(turn)), Math.round(200 + 80 * Math.sin(turn))] as const;
  });

  it("follows a drag as one change, closed where it ends on its start", () => {
    const pen = made("freeform");
    swept(pen, wave);
    expect([pen.kept.length, pen.state.line?.closed, pen.pen.drawing()]).toEqual([1, false, false]);
    expect(pen.state.line?.points.length).toBeLessThan(20);
    swept(pen, ring);
    expect([pen.state.layers, pen.state.line?.closed]).toEqual([2, true]);
  });

  it("follows the last drag again for another smoothing, until the path is changed", () => {
    const pen = made("freeform");
    swept(pen, wave);
    const first = pen.line();
    pen.state.smoothing = 0;
    pen.pen.refit(false);
    expect(pen.line()).toBe(first);
    pen.pen.refit(true);
    const close = pen.state.line?.points.length ?? 0;
    pen.state.smoothing = 100;
    pen.pen.refit(true);
    expect(pen.state.line?.points.length).toBeLessThan(close);
    expect(pen.pen.canRefit()).toBe(true);
    pen.state.line = parsePath("M0 0 L10 10");
    expect(pen.pen.canRefit()).toBe(false);
  });

  it("draws nothing for a click", () => {
    const { click, kept, pen } = made("freeform");
    click(50, 50);
    expect([kept.length, pen.busy()]).toEqual([0, false]);
  });
});
