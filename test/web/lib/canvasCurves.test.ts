// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { type Curves, IDENTITY_CURVE, MAX_CURVE_POINTS } from "../../../src/protocol/curves.ts";
import { createCurvesEditor } from "../../../web/lib/canvasCurves.ts";
import { must } from "../../../web/lib/dom.ts";

afterEach(() => {
  document.body.replaceChildren();
});

function setup(curves: Curves = {}, editable = true) {
  const actions = { preview: vi.fn(), change: vi.fn(), cancel: vi.fn() };
  const editor = createCurvesEditor(actions);
  document.body.append(editor.element);
  editor.show(curves, editable);
  const graph = must<HTMLElement>(".canvas-curves-graph");
  graph.getBoundingClientRect = () => new DOMRect(20, 30, 255, 255);
  const pointer = (type: string, x: number, y: number, target = graph) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, bubbles: true, cancelable: true, clientX: x + 20, clientY: 285 - y }),
    );
  const point = (i: number) => graph.querySelectorAll<HTMLButtonElement>(".canvas-curves-point")[i];
  const button = (label: string) => {
    const found = [...editor.element.querySelectorAll("button")].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === label,
    );
    if (!found) throw new Error(`No ${label} button`);
    return found;
  };
  const input = must<HTMLInputElement>('input[type="text"][aria-label="Input"]');
  const output = must<HTMLInputElement>('input[type="text"][aria-label="Output"]');
  return { actions, editor, graph, pointer, point, button, input, output };
}

const key = (target: HTMLElement, key: string, shiftKey = false) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }));
const enter = (field: HTMLInputElement, value: string) => {
  field.focus();
  field.value = value;
  field.dispatchEvent(new Event("input"));
  key(field, "Enter");
};

describe("Curves editor", () => {
  it("previews a new point and its drag, saving once on release", () => {
    const { actions, pointer, input, output, point } = setup();
    pointer("pointerdown", 110, 130);
    pointer("pointermove", 128, 150);
    expect(document.activeElement).toBe(point(1));
    expect([input.value, output.value]).toEqual(["128", "150"]);
    expect(actions.preview).toHaveBeenLastCalledWith({
      rgb: [
        [0, 0],
        [128, 150],
        [255, 255],
      ],
    });
    expect(actions.change).not.toHaveBeenCalled();
    pointer("pointerup", 128, 150);
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({
      rgb: [
        [0, 0],
        [128, 150],
        [255, 255],
      ],
    });
  });

  it("selects without moving on a click and holds a dragged point between its neighbors", () => {
    const { actions, point, pointer } = setup({
      rgb: [
        [0, 0],
        [100, 125],
        [175, 230],
      ],
    });
    pointer("pointerdown", 103, 121, point(1));
    pointer("pointerup", 103, 121);
    expect(actions.change).not.toHaveBeenCalled();
    pointer("pointerdown", 103, 121, point(1));
    pointer("pointermove", 115, 132);
    expect(actions.preview).toHaveBeenLastCalledWith({
      rgb: [
        [0, 0],
        [112, 136],
        [175, 230],
      ],
    });
    pointer("pointermove", 265, -10);
    pointer("pointerup", 265, -10);
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({
      rgb: [
        [0, 0],
        [174, 0],
        [175, 230],
      ],
    });
  });

  it("keeps the coordinate tracks in sync with selection, cancellation and neighboring points", () => {
    const { actions, point, input, output } = setup();
    const x = must<HTMLInputElement>('input[type="range"][aria-label="Input"]');
    const y = must<HTMLInputElement>('input[type="range"][aria-label="Output"]');
    expect(x.disabled && y.disabled).toBe(true);
    point(0).focus();
    expect(x.max).toBe("254");
    y.value = "115";
    y.dispatchEvent(new Event("input", { bubbles: true }));
    expect(output.value).toBe("115");
    expect(point(0).getAttribute("aria-label")).toBe("Point 1, Input 0, Output 115");
    y.dispatchEvent(new PointerEvent("pointercancel"));
    expect([output.value, y.value]).toEqual(["0", "0"]);
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    x.value = "255";
    x.dispatchEvent(new Event("input", { bubbles: true }));
    expect(input.value).toBe("254");
    expect(actions.change).not.toHaveBeenCalled();
    x.dispatchEvent(new Event("change"));
    expect([input.value, x.value]).toEqual(["254", "254"]);
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({
      rgb: [
        [254, 0],
        [255, 255],
      ],
    });
  });

  it("previews deletion past each edge and restores the same point on return", () => {
    const { actions, point, pointer, graph } = setup({
      rgb: [
        [0, 0],
        [100, 140],
        [200, 210],
        [255, 255],
      ],
    });
    const remaining = {
      rgb: [
        [0, 0],
        [200, 210],
        [255, 255],
      ],
    };
    pointer("pointerdown", 100, 140, point(1));
    for (const [x, y] of [
      [-32, 100],
      [100, -32],
      [287, 100],
      [100, 287],
    ]) {
      pointer("pointermove", x, y);
      expect(graph.classList.contains("removing")).toBe(true);
      expect(actions.preview).toHaveBeenLastCalledWith(remaining);
      expect(document.activeElement).toBe(point(1));
      pointer("pointermove", 120, 160);
      expect(graph.classList.contains("removing")).toBe(false);
      expect(actions.preview).toHaveBeenLastCalledWith({
        rgb: [
          [0, 0],
          [120, 160],
          [200, 210],
          [255, 255],
        ],
      });
    }
    pointer("pointermove", -40, 140);
    pointer("pointermove", -60, 140);
    expect(actions.change).not.toHaveBeenCalled();
    pointer("pointerup", -60, 140);
    expect(actions.change).toHaveBeenCalledExactlyOnceWith(remaining);
    expect(graph.querySelectorAll(".canvas-curves-point")).toHaveLength(3);
    expect(graph.classList.contains("removing")).toBe(false);
    expect(graph.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(document.activeElement).toBe(graph);
  });

  it("cancels a pending deletion on Escape or lost capture and drops a new point dragged away", () => {
    const { actions, point, pointer, graph } = setup({
      rgb: [
        [0, 0],
        [128, 190],
        [255, 255],
      ],
    });
    pointer("pointerdown", 128, 190, point(1));
    pointer("pointermove", 128, 300);
    key(point(1), "Escape");
    pointer("pointerup", 128, 300);
    pointer("pointerdown", 128, 190, point(1));
    pointer("pointermove", 128, -40);
    pointer("lostpointercapture", 128, -40);
    expect(document.activeElement).toBe(graph);
    pointer("pointerdown", 70, 60);
    pointer("pointermove", -50, 60);
    pointer("pointerup", -50, 60);
    expect(actions.change).not.toHaveBeenCalled();
    expect(actions.cancel).toHaveBeenCalledTimes(3);
    expect(graph.querySelectorAll(".canvas-curves-point")).toHaveLength(3);
    expect(point(1).getAttribute("aria-label")).toContain("Input 128, Output 190");
  });

  it("keeps the endpoints and uses the release position to decide whether to remove a point", () => {
    const { actions, point, pointer } = setup({
      rgb: [
        [0, 0],
        [128, 160],
        [255, 255],
      ],
    });
    pointer("pointerdown", 0, 0, point(0));
    pointer("pointermove", -50, 10);
    pointer("pointerup", -50, 10);
    expect(actions.change).toHaveBeenLastCalledWith({
      rgb: [
        [0, 10],
        [128, 160],
        [255, 255],
      ],
    });
    pointer("pointerdown", 128, 160, point(1));
    pointer("pointermove", 128, 320);
    pointer("pointerup", 125, 180);
    expect(actions.change).toHaveBeenLastCalledWith({
      rgb: [
        [0, 10],
        [125, 180],
        [255, 255],
      ],
    });
    pointer("pointerdown", 125, 180, point(1));
    pointer("pointerup", 125, 320);
    expect(actions.change).toHaveBeenLastCalledWith({
      rgb: [
        [0, 10],
        [255, 255],
      ],
    });
  });

  it("drops a drag on Escape or loss of the pointer, restoring selection and the original line", () => {
    const { actions, graph, point, pointer, input } = setup();
    const path = must<SVGPathElement>("path:last-child", graph);
    const line = path.getAttribute("d");
    point(1).focus();
    pointer("pointerdown", 110, 130);
    expect(path.getAttribute("d")).not.toBe(line);
    expect(key(point(1), "Escape")).toBe(false);
    pointer("pointerup", 110, 130);
    expect(path.getAttribute("d")).toBe(line);
    expect(input.value).toBe("255");
    pointer("pointerdown", 255, 255, point(1));
    pointer("pointermove", 185, 180);
    pointer("pointercancel", 185, 180);
    expect(actions.cancel).toHaveBeenCalledTimes(2);
    expect(actions.change).not.toHaveBeenCalled();
    expect(input.value).toBe("255");
  });

  it("starts without a selection and resets only the selected point, keeping its input and neighbors", () => {
    const g = [
      [0, 25],
      [255, 240],
    ] as const;
    const { actions, button, graph, point, input, output } = setup({
      rgb: [
        [10, 12],
        [120, 170],
        [230, 230],
      ],
      g,
    });
    expect(graph.querySelector('[aria-pressed="true"]')).toBeNull();
    expect([input.value, output.value]).toEqual(["", ""]);
    expect(input.disabled && output.disabled).toBe(true);
    expect(button("Reset all channels").disabled).toBe(false);
    expect(button("Reset point").disabled).toBe(true);
    point(1).focus();
    const reset = button("Reset point");
    reset.click();
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({
      rgb: [
        [10, 12],
        [120, 120],
        [230, 230],
      ],
      g,
    });
    expect(point(1).getAttribute("aria-pressed")).toBe("true");
    expect([input.value, output.value]).toEqual(["120", "120"]);
    expect(button("Delete point")).toBe(reset);
    expect(reset.disabled).toBe(false);
    button("G").click();
    expect(graph.querySelector('[aria-pressed="true"]')).toBeNull();
    expect(button("Reset all channels").disabled).toBe(false);
    expect(button("Reset point").disabled).toBe(true);
  });

  it("resets every channel with a point selected and clears the selection", () => {
    const { actions, button, graph, point, input, output } = setup({
      rgb: [
        [0, 12],
        [255, 255],
      ],
      r: [
        [0, 0],
        [96, 144],
        [255, 255],
      ],
    });
    button("R").click();
    point(1).focus();
    const all = button("Reset all channels");
    expect(button("Reset point").disabled).toBe(false);
    all.click();
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({});
    expect(document.activeElement).toBe(graph);
    expect(button("R").getAttribute("aria-pressed")).toBe("true");
    expect(graph.querySelector('[aria-pressed="true"]')).toBeNull();
    expect([input.value, output.value]).toEqual(["", ""]);
    expect(button("Reset point").disabled).toBe(true);
    expect(all.disabled).toBe(true);
  });

  it("deletes only the selected diagonal point even when the trash button is double-clicked", () => {
    const g = [
      [0, 25],
      [255, 240],
    ] as const;
    const { actions, button, graph, point, pointer } = setup({
      rgb: [
        [0, 0],
        [90, 90],
        [255, 255],
      ],
      g,
    });
    pointer("pointerdown", 90, 90, point(1));
    pointer("pointerup", 90, 90);
    expect(actions.change).not.toHaveBeenCalled();
    const reset = button("Delete point");
    for (const detail of [1, 2]) {
      reset.dispatchEvent(new PointerEvent("pointerdown"));
      reset.dispatchEvent(new MouseEvent("click", { detail }));
    }
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({ g });
    expect(button("Reset point")).toBe(reset);
    expect(reset.disabled).toBe(true);
    expect(button("Reset all channels").disabled).toBe(false);
    expect(document.activeElement).toBe(graph);
    expect(graph.querySelector('[aria-pressed="true"]')).toBeNull();
  });

  it("returns each endpoint to its own corner even when it lies on the diagonal", () => {
    const { actions, button, point } = setup({
      rgb: [
        [30, 30],
        [210, 240],
      ],
    });
    point(0).focus();
    button("Reset point").click();
    expect(actions.change).toHaveBeenLastCalledWith({
      rgb: [
        [0, 0],
        [210, 240],
      ],
    });
    point(1).focus();
    button("Reset point").click();
    expect(actions.change).toHaveBeenLastCalledWith({});
    expect(button("Reset point").disabled).toBe(true);
  });

  it("doesn't target a neighboring point when undo removes the selection", () => {
    const { actions, editor, button, graph, point, input } = setup();
    point(0).focus();
    key(point(0), "Enter");
    expect(input.value).toBe("128");
    editor.show({}, true);
    expect(document.activeElement).toBe(graph);
    expect(input.value).toBe("");
    expect(button("Reset all channels").disabled).toBe(true);
    key(graph, "ArrowDown");
    expect(actions.change).toHaveBeenCalledTimes(1);
  });

  it("edits independent channels and uses Escape to reach the shared reset from the coordinate row", () => {
    const rgb = [
      [0, 24],
      [255, 255],
    ] as const;
    const { actions, button, input, output, point } = setup({ rgb });
    button("B").click();
    expect(actions.change).not.toHaveBeenCalled();
    const reset = button("Reset all channels");
    expect(reset.disabled).toBe(false);
    expect(reset.previousElementSibling).toBe(button("B").parentElement);
    expect(button("Reset point").parentElement).toBe(input.closest(".canvas-curves-fields"));
    point(0).focus();
    expect(button("Reset point").disabled).toBe(true);
    enter(input, "25");
    expect(document.activeElement).toBe(input);
    enter(output, "37");
    expect(actions.change).toHaveBeenLastCalledWith({
      rgb,
      b: [
        [25, 37],
        [255, 255],
      ],
    });
    key(output, "ArrowUp", true);
    expect(actions.preview).toHaveBeenLastCalledWith({
      rgb,
      b: [
        [25, 47],
        [255, 255],
      ],
    });
    key(output, "Escape");
    expect(output.value).toBe("37");
    expect(button("Reset point").disabled).toBe(false);
    expect(key(output, "Escape")).toBe(false);
    expect(button("Reset all channels")).toBe(reset);
    expect(document.activeElement).toBe(reset);
    expect([input.value, output.value]).toEqual(["", ""]);
    expect(input.disabled && output.disabled).toBe(true);
    actions.change.mockClear();
    reset.click();
    expect(actions.change).toHaveBeenCalledExactlyOnceWith({});
    expect(reset.disabled).toBe(true);
    expect([input.value, output.value]).toEqual(["", ""]);
  });

  it("adds and nudges by keyboard, keeping Delete on points and protecting the two ends", () => {
    const { actions, button, point, input, output } = setup({ rgb: IDENTITY_CURVE });
    expect(button("Reset all channels").disabled).toBe(true);
    point(0).focus();
    key(point(0), "Enter");
    expect([input.value, output.value]).toEqual(["128", "128"]);
    expect(button("Delete point").disabled).toBe(false);
    expect(document.activeElement).toBe(point(1));
    key(point(1), "ArrowUp", true);
    expect(button("Reset point").disabled).toBe(false);
    key(point(1), "ArrowLeft");
    expect([input.value, output.value]).toEqual(["127", "138"]);
    enter(input, "255");
    expect(input.value).toBe("254");
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside, { once: true });
    point(1).focus();
    expect(key(point(1), "Backspace")).toBe(false);
    expect(actions.change).toHaveBeenLastCalledWith({});
    expect(button("Reset all channels").disabled).toBe(true);
    actions.change.mockClear();
    expect(key(point(1), "Delete")).toBe(false);
    expect(actions.change).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener("keydown", outside);
  });

  it("stops adding at the point limit and keeps all edits disabled on a read-only canvas", () => {
    const rgb = Array.from({ length: MAX_CURVE_POINTS }, (_, i) => [i, i] as const);
    const { actions, editor, button, input, pointer, point } = setup({ rgb });
    key(point(0), "Enter");
    pointer("pointerdown", 128, 128);
    pointer("pointerup", 128, 128);
    editor.show({ rgb }, false);
    expect(input.disabled).toBe(true);
    point(1).focus();
    key(point(1), "Delete");
    key(point(1), "ArrowUp");
    expect(button("Delete point").disabled).toBe(true);
    expect(button("Reset all channels").disabled).toBe(true);
    button("Delete point").click();
    key(point(1), "Escape");
    button("Reset all channels").click();
    pointer("pointerdown", 2, 2, point(2));
    pointer("pointermove", 30, 30);
    pointer("pointerup", 30, 30);
    expect(actions.preview).not.toHaveBeenCalled();
    expect(actions.change).not.toHaveBeenCalled();
  });

  it("drops a preview when the inspector goes away", () => {
    const { actions, editor, pointer } = setup();
    pointer("pointerdown", 48, 96);
    editor.dispose();
    pointer("pointerup", 48, 96);
    expect(actions.cancel).toHaveBeenCalledTimes(1);
    expect(actions.change).not.toHaveBeenCalled();
  });

  it("keeps typing through a redraw, but discards it if another edit replaces the curve before blur", () => {
    const original = {};
    const { editor, output, actions, button, point } = setup(original);
    point(0).focus();
    output.focus();
    output.value = "80";
    output.dispatchEvent(new Event("input", { bubbles: true }));
    editor.show(original, true);
    expect(output.value).toBe("80");
    editor.show(
      {
        rgb: [
          [0, 12],
          [255, 255],
        ],
      },
      true,
    );
    output.dispatchEvent(new Event("blur"));
    expect(actions.change).not.toHaveBeenCalled();
    expect(must<HTMLInputElement>('input[type="text"][aria-label="Output"]').value).toBe("12");
    expect(button("Reset point").disabled).toBe(false);
  });

  it("drops a pending drag or number when Undo replaces the curve", () => {
    const { actions, editor, pointer, output, point } = setup();
    pointer("pointerdown", 70, 90);
    editor.show(
      {
        rgb: [
          [10, 15],
          [245, 255],
        ],
      },
      true,
    );
    pointer("pointermove", 120, 164);
    pointer("pointerup", 120, 164);
    expect(output.value).toBe("");
    point(0).focus();
    expect(output.value).toBe("15");
    output.focus();
    key(output, "ArrowUp");
    editor.show({}, true);
    output.dispatchEvent(new Event("blur"));
    expect(must<HTMLInputElement>('input[type="text"][aria-label="Output"]').value).toBe("0");
    expect(actions.cancel).toHaveBeenCalledTimes(2);
    expect(actions.change).not.toHaveBeenCalled();
  });
});
