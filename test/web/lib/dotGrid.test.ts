// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { dotGridLayout, moveDotGrid } from "../../../web/lib/dotGrid.ts";

const at = (zoom: number, x = 0, y = 0) => dotGridLayout({ x, y, zoom });

// The dots a layout shows, as [spacing, opacity] pairs: the kept ones two
// steps apart, and the ones between them at one step unless faded out.
function shown(zoom: number): [number, number][] {
  const { step, fade } = at(zoom);
  if (fade > 0.99) return [[step, 1]];
  if (fade < 0.01) return [[step * 2, 1]];
  return [
    [step * 2, 1],
    [step, fade],
  ];
}

describe("dotGridLayout", () => {
  it("puts every dot 24px apart at 100%", () => {
    expect(at(1)).toEqual({ step: 24, x: 0, y: 0, fade: 1 });
  });

  it("spreads the dots as the view zooms in, each one the same size", () => {
    expect(at(2)).toMatchObject({ step: 48, fade: 1 });
    expect(at(3)).toMatchObject({ step: 72, fade: 1 });
  });

  it("fades every other dot as they close in from 16px to 12px, then shows the rest at twice the spacing", () => {
    expect(at(16 / 24).fade).toBeCloseTo(1);
    expect(at(14 / 24).fade).toBeCloseTo(0.5);
    expect(at(0.5)).toMatchObject({ step: 12, fade: 0 });
    expect(at(0.4375)).toMatchObject({ step: 21, fade: 1 });
    expect(at(0.2).step).toBeCloseTo(19.2);
    expect(at(0.02).step).toBeCloseTo(15.36);
  });

  it("starts new dots between the others past 96px, fading in until 64px apart", () => {
    expect(at(3.875)).toMatchObject({ step: 93, fade: 1 });
    expect(at(4)).toMatchObject({ step: 48, fade: 0 });
    expect(at(4.5)).toMatchObject({ step: 54, fade: 0.375 });
    expect(at(5.5)).toMatchObject({ step: 66, fade: 1 });
    expect(at(32)).toMatchObject({ step: 48, fade: 0 });
  });

  it("draws the same dots on both sides of every change of spacing", () => {
    for (const edge of [0.5, 0.25, 0.125, 4, 8, 16]) {
      const below = shown(edge * 0.9999);
      const above = shown(edge * 1.0001);
      expect(below).toHaveLength(1);
      expect(above).toHaveLength(1);
      expect(below[0][0]).toBeCloseTo(above[0][0], 1);
    }
  });

  it("keeps one kept dot on the content's origin as the view pans", () => {
    expect(at(1, 30, -10)).toMatchObject({ x: 30, y: 38 });
    expect(at(1, 48 * 1000 + 5, -48 * 1000 - 5)).toMatchObject({ x: 5, y: 43 });
    const zoomed = at(1.5, -1000, 250);
    expect(((-1000 - zoomed.x) / (zoomed.step * 2)) % 1).toBeCloseTo(0);
    expect(((250 - zoomed.y) / (zoomed.step * 2)) % 1).toBeCloseTo(0);
  });
});

describe("moveDotGrid", () => {
  it("hands the stylesheet the spacing, the place of a kept dot and the fade", () => {
    const element = document.createElement("div");
    moveDotGrid(element, { x: 31, y: -10, zoom: 0.625 });
    expect(element.style.getPropertyValue("--dot-step")).toBe("15px");
    expect(element.style.getPropertyValue("--dot-x")).toBe("1px");
    expect(element.style.getPropertyValue("--dot-y")).toBe("20px");
    expect(element.style.getPropertyValue("--dot-fade")).toBe("0.75");
  });
});
