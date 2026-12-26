// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { ChartSpec } from "../../../src/protocol/types.ts";
import { drawChart } from "../../../web/chart/plotChart.ts";

const bar: ChartSpec = { type: "bar", x: "Scene", y: "Takes" };

function barHeights(svg: Element): number[] {
  return [...svg.querySelectorAll(".chart-marks rect")].map((rect) => Number(rect.getAttribute("height")));
}

describe("drawChart", () => {
  it("draws one bar per row with a number, leaving out a blank or non-numeric value rather than drawing zero", () => {
    const svg = drawChart(
      bar,
      [
        { Scene: "One", Takes: "3" },
        { Scene: "Two", Takes: "" },
        { Scene: "Three", Takes: "lots" },
        { Scene: "Four", Takes: "5" },
      ],
      400,
    );
    const heights = barHeights(svg);
    expect(heights).toHaveLength(2);
    expect(heights.every((height) => height > 0)).toBe(true);
  });

  it("keeps the rows' own order on the x axis, where Plot would sort it", () => {
    const svg = drawChart(
      bar,
      [
        { Scene: "Zebra", Takes: "1" },
        { Scene: "Apple", Takes: "2" },
      ],
      400,
    );
    const labels = [...svg.querySelectorAll('[aria-label="x-axis tick label"] text')].map((text) => text.textContent);
    expect(labels).toEqual(["Zebra", "Apple"]);
  });

  it("tilts and shortens category labels that wouldn't fit, and leaves ones that would alone", () => {
    const scenes = ["Cold open", "The diner", "Rooftop", "Car chase", "Interrogation at dawn", "Epilogue"];
    const rows = scenes.map((Scene, i) => ({ Scene, Takes: String(i + 1) }));
    const tickLabels = (width: number) => [
      ...drawChart(bar, rows, width).querySelectorAll('[aria-label="x-axis tick label"] text'),
    ];
    // A shortened label keeps its full text as a tooltip, outside the label's own text.
    const shown = (text: Element) => text.firstChild?.textContent;
    const narrow = tickLabels(240);
    expect(narrow.every((text) => /rotate\(-35\)/.test(text.getAttribute("transform") ?? ""))).toBe(true);
    const shortened = narrow.find((text) => shown(text) === "Interrogatio…");
    expect(shortened?.querySelector("title")?.textContent).toBe("Interrogation at dawn");
    const wide = tickLabels(1200);
    expect(wide.some((text) => /rotate/.test(text.getAttribute("transform") ?? ""))).toBe(false);
    expect(wide.map(shown)).toContain("Interrogation at dawn");
  });

  // A Table's rows are keyed by column id; the axes say the column's name.
  it("titles each axis with its column's name where it has one, else with its key", () => {
    const rows = [{ scene: "One", takes: "3" }];
    const titles = (svg: Element) =>
      ["x", "y"].map((axis) => svg.querySelector(`[aria-label="${axis}-axis label"] text`)?.textContent?.trim());
    const named = drawChart(
      { type: "bar", x: "scene", y: "takes" },
      rows,
      400,
      undefined,
      new Map([["scene", "Scene"]]),
    );
    expect(titles(named)).toEqual(["Scene", "↑ takes"]);
  });

  const markPath = (svg: Element) => svg.querySelector(".chart-marks path")?.getAttribute("d") ?? "";
  // Each point's x in a line's path, in the order the line reaches it.
  const reached = (svg: Element) => [...markPath(svg).matchAll(/[ML](-?[\d.]+),/g)].map((match) => Number(match[1]));

  it("joins a line over numbers in order of x, and one over names in the rows' order", () => {
    const line: ChartSpec = { type: "line", x: "x", y: "y" };
    const numbers = reached(
      drawChart(
        line,
        ["10", "9", "2"].map((x, i) => ({ x, y: String(i) })),
        400,
      ),
    );
    expect(numbers).toHaveLength(3);
    expect(numbers).toEqual(numbers.toSorted((a, b) => a - b));
    const rows = ["Zebra", "Apple"].map((x, i) => ({ x, y: String(i) }));
    const svg = drawChart(line, rows, 400);
    const labels = [...svg.querySelectorAll('[aria-label="x-axis tick label"] text')].map((text) => text.textContent);
    expect(labels).toEqual(["Zebra", "Apple"]);
  });

  it("leaves the rows it was handed in their own order", () => {
    const rows = [
      { x: "2", y: "1" },
      { x: "1", y: "2" },
    ];
    drawChart({ type: "line", x: "x", y: "y" }, rows, 400);
    expect(rows.map((row) => row.x)).toEqual(["2", "1"]);
  });

  it("draws a point per row with a number, on a scale over numbers, with no line between them", () => {
    const rows = [
      { x: "1", y: "3" },
      { x: "1", y: "5" },
      { x: "2", y: "" },
      { x: "4", y: "4" },
      { x: "10", y: "4" },
    ];
    const svg = drawChart({ type: "points", x: "x", y: "y" }, rows, 400);
    const at = [...svg.querySelectorAll(".chart-marks circle")].map((dot) => Number(dot.getAttribute("cx")));
    expect(at).toHaveLength(4);
    expect(at[0]).toBe(at[1]);
    // Three apart, then six: a place on a scale, not a category each.
    expect((at[3] - at[2]) / (at[2] - at[1])).toBeCloseTo(2);
    expect(svg.querySelector(".chart-marks path")).toBeNull();
  });

  it("marks a level with its value, in view however far from the data, and none unless one is set", () => {
    const rows = [
      { Scene: "One", Takes: "3" },
      { Scene: "Two", Takes: "4" },
    ];
    const levelOf = (svg: Element) => svg.querySelector("line.chart-level, .chart-level line");
    for (const type of ["bar", "line", "points"] as const) {
      const svg = drawChart({ ...bar, type, level: 50 }, rows, 400, 200);
      const y = Number(levelOf(svg)?.getAttribute("y1"));
      expect(y, type).toBeGreaterThan(0);
      expect(y, type).toBeLessThan(200);
      expect(svg.querySelector("text.chart-level, .chart-level text")?.textContent, type).toBe("50");
    }
    expect(levelOf(drawChart({ ...bar, level: 0 }, rows, 400))).not.toBeNull();
    expect(levelOf(drawChart(bar, rows, 400))).toBeNull();
  });

  it("draws at the height it's given, and at 0.6 of the width without one", () => {
    const rows = [{ Scene: "One", Takes: "3" }];
    expect(drawChart(bar, rows, 500, 180).getAttribute("height")).toBe("180");
    expect(drawChart(bar, rows, 500).getAttribute("height")).toBe("300");
  });

  it("draws marks and axes in currentColor, so the stylesheet's tokens colour them", () => {
    const svg = drawChart({ type: "line", x: "Day", y: "Words" }, [{ Day: "1", Words: "200" }], 400);
    expect(svg.classList.contains("chart")).toBe(true);
    expect(svg.querySelector(".chart-marks")?.getAttribute("stroke")).toBe("currentColor");
    expect(svg.innerHTML).not.toMatch(/#[0-9a-f]{3,6}\b/i);
    // Plot's own stylesheet sets this to white, which only an inline value beats.
    expect(svg.getAttribute("style")).toContain("--plot-background: var(--chart-background)");
  });
});
