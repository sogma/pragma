// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createZoomControls, type ZoomControls } from "../../../web/lib/zoomControls.ts";

const made: ZoomControls[] = [];

function controls(range: Parameters<typeof createZoomControls>[0]) {
  const zoom = createZoomControls(range);
  made.push(zoom);
  document.body.append(zoom.element);
  const actions = { zoom: vi.fn(), reset: vi.fn(), fit: vi.fn(), fitted: vi.fn(() => false) };
  zoom.connect(actions);
  const part = <T extends HTMLElement>(selector: string) => zoom.element.querySelector(selector) as T;
  return {
    zoom,
    actions,
    input: part<HTMLInputElement>(".slider-field-input"),
    chevron: part<HTMLButtonElement>(".slider-field-chevron"),
    slider: part<HTMLInputElement>(".slider-field-slider"),
    reset: part<HTMLButtonElement>(".slider-field-reset"),
    fit: part<HTMLButtonElement>(".zoom-controls-fit"),
  };
}

const slide = (slider: HTMLInputElement, position: number) => {
  slider.value = String(position);
  slider.dispatchEvent(new Event("input"));
};

afterEach(() => {
  for (const zoom of made.splice(0)) {
    zoom.dispose();
    zoom.element.remove();
  }
});

describe("createZoomControls", () => {
  it("names the zoom in a flat field, its slider with Reset to 100%, beside Fit view", () => {
    const { zoom, input, slider, reset, fit } = controls({ min: 0.25, max: 2 });
    expect(zoom.element.firstElementChild?.className).toBe("slider-field slider-field-flat");
    expect([input.value, input.getAttribute("aria-label")]).toEqual(["100%", "Zoom"]);
    expect([slider.min, slider.max, slider.value]).toEqual(["25", "200", "100"]);
    expect(reset.getAttribute("aria-label")).toBe("Reset zoom to 100%");
    expect(fit.getAttribute("aria-label")).toBe("Fit view");
  });

  it("zooms as the slider moves and once a typed zoom is entered, resets and fits through its own actions", () => {
    const { actions, input, slider, reset, fit } = controls({ min: 0.25, max: 2 });
    slide(slider, 150);
    expect(actions.zoom).toHaveBeenLastCalledWith(1.5);
    expect(input.value).toBe("150%");
    input.value = "18";
    input.dispatchEvent(new Event("input"));
    expect(actions.zoom).toHaveBeenCalledTimes(1);
    input.value = "180";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(actions.zoom).toHaveBeenLastCalledWith(1.8);
    reset.click();
    fit.click();
    expect([actions.reset, actions.fit].map((action) => action.mock.calls.length)).toEqual([1, 1]);
  });

  it("shows a zoom as a whole percent, and closes on Fit view and on Escape's dismiss", () => {
    const { zoom, input, chevron, slider, fit } = controls({ min: 0.25, max: 2 });
    zoom.show(0.754);
    expect([input.value, slider.value]).toEqual(["75%", "75"]);
    chevron.click();
    expect(zoom.isOpen()).toBe(true);
    fit.click();
    expect(zoom.isOpen()).toBe(false);
    chevron.click();
    zoom.dismiss();
    expect([zoom.isOpen(), document.activeElement]).toEqual([false, input]);
  });

  it("goes to 100% from a fitted view, named for what a click would do", () => {
    const { actions, fit } = controls({ min: 0.25, max: 2 });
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

  // 10% to 800% is eightyfold: linear, all of 10% to 100% would sit in the
  // slider's first ninth.
  it("keeps the thumb where the slider left it on a logarithmic slider", () => {
    const { zoom, actions, slider } = controls({ min: 0.1, max: 8, logarithmic: true });
    expect([slider.min, slider.max]).toEqual(["0", "1000"]);
    slide(slider, 333);
    zoom.show(actions.zoom.mock.calls.at(-1)?.[0]);
    expect(slider.value).toBe("333");
  });
});
