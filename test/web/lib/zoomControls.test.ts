// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createZoomControls } from "../../../web/lib/zoomControls.ts";

function controls(range = { min: 0.25, max: 2, logarithmic: false }) {
  const zoom = createZoomControls(range);
  document.body.append(zoom.element);
  const actions = {
    zoom: vi.fn(zoom.show),
    reset: vi.fn(() => zoom.show(1)),
    fit: vi.fn(),
    fitted: vi.fn(() => false),
  };
  zoom.connect(actions);
  const part = <T extends HTMLElement>(selector: string) => zoom.element.querySelector(selector) as T;
  const mark = part<HTMLElement>(".field-mark");
  return {
    zoom,
    actions,
    mark,
    input: part<HTMLInputElement>(".number-box-input"),
    fit: part<HTMLButtonElement>(".zoom-controls-fit"),
    pointer: (type: string, clientX: number, shiftKey = false) =>
      mark.dispatchEvent(new PointerEvent(type, { pointerId: 1, bubbles: true, clientX, shiftKey })),
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("createZoomControls", () => {
  it("puts a draggable zoom icon beside the percentage and Fit view", () => {
    const { zoom, mark, input, fit } = controls();
    expect([input.value, input.getAttribute("aria-label")]).toEqual(["100%", "Zoom"]);
    expect(mark.dataset.tooltip).toBe("Zoom");
    expect(mark.querySelector<HTMLElement>(".field-mark-glyph")?.style.getPropertyValue("--glyph")).toBe(
      "var(--icon-zoom-in)",
    );
    expect(zoom.element.querySelector('input[type="range"], [aria-haspopup]')).toBeNull();
    expect(fit.getAttribute("aria-label")).toBe("Fit view");
  });

  it("selects the zoom to type over, zooms only on entry and resets on double click", () => {
    const { actions, mark, input } = controls();
    input.focus();
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
    input.value = "180";
    input.dispatchEvent(new Event("input"));
    expect(actions.zoom).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(actions.zoom).toHaveBeenLastCalledWith(1.8);
    expect(input.value).toBe("180%");
    mark.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(actions.reset).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("100%");
  });

  it("zooms live in either direction and steps ten times faster with Shift", () => {
    const { input, actions, pointer } = controls();
    pointer("pointerdown", 100);
    pointer("pointermove", 80);
    expect(input.value).toBe("90%");
    pointer("pointermove", 110, true);
    expect(input.value).toBe("150%");
    pointer("pointerup", 110);
    expect(actions.zoom.mock.calls).toEqual([[0.9], [1.5]]);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp" }));
    expect(input.value).toBe("151%");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect([input.value, actions.zoom.mock.calls.at(-1)]).toEqual(["150%", [1.5]]);
  });

  it("restores the precise initial view on cancellation even as the pane reports each preview", () => {
    const { zoom, actions, input, pointer } = controls();
    zoom.show(0.754);
    expect(input.value).toBe("75%");
    pointer("pointerdown", 100);
    pointer("pointermove", 120);
    expect(input.value).toBe("85%");
    pointer("pointercancel", 120);
    expect(actions.zoom).toHaveBeenLastCalledWith(0.754);
    expect(input.value).toBe("75%");
    zoom.show(2.75);
    expect(input.value).toBe("275%");
  });

  it("doubles and halves wide zooms for equal drags and holds at both limits", () => {
    const { zoom, input, pointer } = controls({ min: 0.05, max: 32, logarithmic: true });
    zoom.show(4);
    pointer("pointerdown", 100);
    pointer("pointermove", 200);
    expect(input.value).toBe("800%");
    pointer("pointermove", 0);
    expect(input.value).toBe("200%");
    pointer("pointermove", 0, true);
    expect(input.value).toBe("5%");
    pointer("pointermove", 200, true);
    pointer("pointerup", 200);
    expect(input.value).toBe("3200%");
  });

  it("goes to 100% from a fitted view, named for what a click would do", () => {
    const { actions, fit } = controls();
    actions.fitted.mockReturnValue(true);
    fit.dispatchEvent(new PointerEvent("pointerenter"));
    expect(fit.getAttribute("aria-label")).toBe("Zoom to 100%");
    fit.click();
    expect([actions.reset.mock.calls.length, actions.fit.mock.calls.length]).toEqual([1, 0]);
    expect(fit.getAttribute("aria-label")).toBe("Fit view");
    actions.fitted.mockReturnValue(false);
    fit.click();
    expect([actions.reset.mock.calls.length, actions.fit.mock.calls.length]).toEqual([1, 1]);
    expect(fit.getAttribute("aria-label")).toBe("Zoom to 100%");
    fit.dispatchEvent(new FocusEvent("focus"));
    expect(fit.getAttribute("aria-label")).toBe("Fit view");
  });
});
