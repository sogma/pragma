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
      new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x + 20, clientY: 285 - y }),
    );
  const point = (i: number) => graph.querySelectorAll<HTMLButtonElement>(".canvas-curves-point")[i];
  const button = (label: string) => {
    const found = [...editor.element.querySelectorAll("button")].find(
      (each) => (each.getAttribute("aria-label") ?? each.textContent) === label,
    );
    if (!found) throw new Error(`No ${label} button`);
    return found;
  };
  const input = must<HTMLInputElement>('[aria-label="Input"]');
  const output = must<HTMLInputElement>('[aria-label="Output"]');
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

  it("edits independent channels with the number boxes and resets one or all", () => {
    const rgb = [
      [0, 24],
      [255, 255],
    ] as const;
    const { actions, button, input, output } = setup({ rgb });
    button("B").click();
    expect(actions.change).not.toHaveBeenCalled();
    expect(button("Reset channel").disabled).toBe(true);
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
    button("Reset channel").click();
    expect(actions.change).toHaveBeenLastCalledWith({ rgb });
    button("Reset all").click();
    expect(actions.change).toHaveBeenLastCalledWith({});
    expect(button("Reset all").disabled).toBe(true);
  });

  it("adds and nudges by keyboard, keeping Delete on points and protecting the two ends", () => {
    const { actions, button, point, input, output } = setup({ rgb: IDENTITY_CURVE });
    expect(button("Reset channel").disabled).toBe(true);
    point(0).focus();
    key(point(0), "Enter");
    expect([input.value, output.value]).toEqual(["128", "128"]);
    expect(document.activeElement).toBe(point(1));
    key(point(1), "ArrowUp", true);
    key(point(1), "ArrowLeft");
    expect([input.value, output.value]).toEqual(["127", "138"]);
    enter(input, "255");
    expect(input.value).toBe("254");
    const outside = vi.fn();
    document.body.addEventListener("keydown", outside, { once: true });
    point(1).focus();
    expect(key(point(1), "Backspace")).toBe(false);
    expect(actions.change).toHaveBeenLastCalledWith({});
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
    button("Reset all").click();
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
    const { editor, output, actions } = setup(original);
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
    expect(must<HTMLInputElement>('[aria-label="Output"]').value).toBe("12");
  });

  it("drops a pending drag or number when Undo replaces the curve", () => {
    const { actions, editor, pointer, output } = setup();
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
    expect(output.value).toBe("15");
    output.focus();
    key(output, "ArrowUp");
    editor.show({}, true);
    output.dispatchEvent(new Event("blur"));
    expect(must<HTMLInputElement>('[aria-label="Output"]').value).toBe("0");
    expect(actions.cancel).toHaveBeenCalledTimes(2);
    expect(actions.change).not.toHaveBeenCalled();
  });
});
