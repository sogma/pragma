import { describe, expect, it } from "vitest";
import { readSvgRoot, svgAtSize, svgLength, svgOwnSize, viewBoxSize } from "../../src/protocol/svgSize.ts";

describe("an SVG's own size", () => {
  it("reads a length in CSS pixels, 96 to the inch, and none from a percentage or a font's unit", () => {
    expect([svgLength("40"), svgLength("40px"), svgLength("1in"), svgLength("72pt"), svgLength("2.54cm")]).toEqual([
      40, 40, 96, 96, 96,
    ]);
    expect([svgLength("50%"), svgLength("2em"), svgLength("auto"), svgLength(null)]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("reads a viewBox's extent, and none from one that has no area", () => {
    expect(viewBoxSize("0 0 120,60")).toEqual({ width: 120, height: 60 });
    expect([viewBoxSize("0 0 0 60"), viewBoxSize("0 0 10"), viewBoxSize(undefined)]).toEqual([
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("takes its width and height, its viewBox's shape for one it doesn't set, else the viewBox, else 300 × 150", () => {
    expect(svgOwnSize({ width: "1in", height: "48" })).toEqual({ width: 96, height: 48 });
    expect(svgOwnSize({ width: "40", viewBox: "0 0 120 60" })).toEqual({ width: 40, height: 20 });
    expect(svgOwnSize({ height: "30", viewBox: "0 0 120 60" })).toEqual({ width: 60, height: 30 });
    expect(svgOwnSize({ width: "100%", viewBox: "0 0 120 60" })).toEqual({ width: 120, height: 60 });
    expect(svgOwnSize({ width: "20" })).toEqual({ width: 20, height: 150 });
    expect(svgOwnSize({})).toEqual({ width: 300, height: 150 });
  });
});

describe("an SVG's root", () => {
  it("is found past a declaration, comments and a doctype with an internal subset", () => {
    const text = `﻿<?xml version="1.0"?>
<!-- drawn by hand -->
<!DOCTYPE svg [ <!ENTITY ink "#222"> ]>
<svg:svg xmlns:svg="http://www.w3.org/2000/svg" width="12" viewBox="0 0 6 3"><svg:path d="M0 0"/></svg:svg>`;
    expect(readSvgRoot(text)).toMatchObject({ width: "12", viewBox: "0 0 6 3" });
  });

  it("is none for text that doesn't open with one", () => {
    expect(readSvgRoot("<html><svg></svg></html>")).toBeUndefined();
    expect(readSvgRoot("<!-- never closed <svg>")).toBeUndefined();
    expect(readSvgRoot("not markup")).toBeUndefined();
  });
});

describe("an SVG drawn at a size", () => {
  it("sizes its root and keeps every other byte, its own viewBox included", () => {
    const text = '<?xml version="1.0"?>\n<svg width="2in" class="logo" height="1in" viewBox="0 0 4 2"><rect/></svg>\n';
    expect(svgAtSize(text, { width: 40, height: 20 })).toBe(
      '<?xml version="1.0"?>\n<svg class="logo" viewBox="0 0 4 2" width="40" height="20" style="width: 40px !important; height: 20px !important"><rect/></svg>\n',
    );
    expect(svgAtSize(text, { width: 40, height: 20 }, 0.75)).toContain(
      'width="30" height="15" style="width: 30px !important; height: 15px !important"',
    );
  });

  it("sizes its root over a width and height its own CSS sets, keeping the rest of its style", () => {
    expect(
      svgAtSize(`<svg viewBox="0 0 1 1" style='width: 100%; fill: "red" & blue;'/>`, { width: 40, height: 20 }),
    ).toBe(
      '<svg viewBox="0 0 1 1" width="40" height="20" style="width: 100%; fill: &quot;red&quot; &amp; blue; width: 40px !important; height: 20px !important"/>',
    );
  });

  it("stretches one with no viewBox from its own width and height, the image's for one it doesn't set", () => {
    expect(svgAtSize('<svg width="10" height="5" preserveAspectRatio="xMinYMin"/>', { width: 60, height: 30 })).toBe(
      '<svg width="60" height="30" style="width: 60px !important; height: 30px !important" viewBox="0 0 10 5" preserveAspectRatio="none"/>',
    );
    expect(svgAtSize('<svg width="10"><g/></svg>', { width: 60, height: 30 })).toBe(
      '<svg width="60" height="30" style="width: 60px !important; height: 30px !important" viewBox="0 0 10 30" preserveAspectRatio="none"><g/></svg>',
    );
    expect(svgAtSize("<svg>", { width: 60, height: 30 })).toBe(
      '<svg width="60" height="30" style="width: 60px !important; height: 30px !important" viewBox="0 0 60 30" preserveAspectRatio="none">',
    );
  });

  it("is none for text that isn't an SVG", () => {
    expect(svgAtSize("<png/>", { width: 1, height: 1 })).toBeUndefined();
  });
});
