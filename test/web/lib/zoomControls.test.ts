// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { createZoomControls, type ZoomControls } from "../../../web/lib/zoomControls.ts";

const made: ZoomControls[] = [];

function controls(range: Parameters<typeof createZoomControls>[0]) {
  const zoom = createZoomControls(range);
  made.push(zoom);
  document.body.append(zoom.element);
  const actions = { zoom: vi.fn(), reset: vi.fn(), fit: vi.fn() };
  zoom.connect(actions);
  const part = <T extends HTMLElement>(name: string) => zoom.element.querySelector(`.zoom-controls-${name}`) as T;
  return {
    zoom,
    actions,
    button: part<HTMLButtonElement>("button"),
    popover: part<HTMLElement>("popover"),
    slider: part<HTMLInputElement>("slider"),
    value: part<HTMLElement>("value"),
    reset: part<HTMLButtonElement>("reset"),
    fit: part<HTMLButtonElement>("fit"),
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
  it("names the zoom on its button, opening a slider with Reset to 100%, beside Fit view", () => {
    const { button, popover, slider, reset, fit } = controls({ min: 0.25, max: 2 });
    expect(button.textContent).toBe("100%");
    expect(button.getAttribute("aria-label")).toBe("Zoom");
    expect([popover.hidden, button.getAttribute("aria-expanded")]).toEqual([true, "false"]);
    expect([slider.type, slider.min, slider.max, slider.value]).toEqual(["range", "25", "200", "100"]);
    expect(reset.getAttribute("aria-label")).toBe("Reset zoom to 100%");
    expect(reset.querySelector("svg")).not.toBeNull();
    expect(fit.getAttribute("aria-label")).toBe("Fit view");
  });

  it("opens on its button, and closes on a click outside, or on Escape's dismiss", () => {
    const { zoom, button, popover, slider, fit } = controls({ min: 0.25, max: 2 });
    button.click();
    expect([zoom.isOpen(), button.getAttribute("aria-expanded")]).toEqual([true, "true"]);
    slider.click();
    expect(zoom.isOpen()).toBe(true);
    fit.click();
    expect(popover.hidden).toBe(true);

    button.click();
    zoom.dismiss();
    expect([zoom.isOpen(), document.activeElement]).toEqual([false, button]);
  });

  it("acts as told once connected, the slider by its zoom", () => {
    const { actions, slider, value, reset, fit } = controls({ min: 0.25, max: 2 });
    slide(slider, 150);
    expect(actions.zoom).toHaveBeenCalledWith(1.5);
    expect(value.textContent).toBe("150%");
    reset.click();
    fit.click();
    expect([actions.reset, actions.fit].map((action) => action.mock.calls.length)).toEqual([1, 1]);
  });

  it("shows a zoom on its button and slider, a zoom past the slider's ends pinning the thumb", () => {
    const { zoom, button, value, slider } = controls({ min: 0.25, max: 2 });
    zoom.show(0.754);
    expect([button.textContent, value.textContent, slider.value]).toEqual(["75%", "75%", "75"]);
    zoom.show(3);
    expect([button.textContent, slider.value]).toEqual(["300%", "200"]);
    expect(slider.getAttribute("aria-valuetext")).toBe("300%");
  });

  // 10% to 800% is eightyfold: linear, all of 10% to 100% would sit in the
  // slider's first ninth.
  it("multiplies the zoom alike for equal travel on a logarithmic slider", () => {
    const { zoom, actions, slider } = controls({ min: 0.1, max: 8, logarithmic: true });
    expect([slider.min, slider.max]).toEqual(["0", "1000"]);
    zoom.show(1);
    const middle = Number(slider.value);
    expect(middle).toBeGreaterThan(500);
    expect(middle).toBeLessThan(550);
    slide(slider, 1000);
    expect(actions.zoom.mock.calls.at(-1)?.[0]).toBeCloseTo(8);
    slide(slider, 0);
    expect(actions.zoom.mock.calls.at(-1)?.[0]).toBeCloseTo(0.1);

    // A zoom the slider made shows where the thumb was left.
    slide(slider, 333);
    zoom.show(actions.zoom.mock.calls.at(-1)?.[0]);
    expect(slider.value).toBe("333");
  });

  it("stops listening for outside clicks once disposed", () => {
    const { zoom, button } = controls({ min: 0.25, max: 2 });
    button.click();
    zoom.dispose();
    document.body.click();
    expect(zoom.isOpen()).toBe(true);
  });
});
