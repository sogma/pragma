// The one module that imports a chart library (test/web/chartBoundary.test.ts
// holds it to that). Everything else speaks ChartSpec and rows, so a Plot
// release that breaks its API is absorbed here and never reaches a saved Flow.
// Callers load it with import(), so Plot's weight arrives with the first chart.
import * as Plot from "@observablehq/plot";
import type { ChartSpec } from "../../src/protocol/types.ts";

// Marks and axes draw in currentColor, and web/styles/chart.css points color
// at theme tokens, so a drawn chart follows a theme switch without a redraw.
// A token can't go in a mark's fill directly: Plot writes it as an SVG
// attribute, where var() doesn't resolve.
const CHART_CLASS = "chart";
const MARKS_CLASS = "chart-marks";
const LEVEL_CLASS = "chart-level";

/** Draws `rows` as `spec` describes, `width` by `height` pixels (0.6 of the
 * width when no height is given); the SVG scales down with its container from
 * there. Values are table text: a `y` that doesn't read as a number is no
 * data, never zero — a gap in a line, and no bar, point or category at all,
 * since Plot stacks bars and would draw it as a zero. */
export function drawChart(
  spec: ChartSpec,
  rows: readonly Record<string, unknown>[],
  width: number,
  height = Math.round(width * 0.6),
  names: ReadonlyMap<string, string> = new Map(),
): Element {
  const xLabel = names.get(spec.x) ?? spec.x;
  const text = (value: unknown) => (value == null ? "" : String(value).trim());
  const xs = rows.map((row) => text(row[spec.x]));
  // Numbers under a line or points are places on a scale; anything else keeps
  // the rows' own order, where Plot would sort the categories.
  const numericX = spec.type !== "bar" && xs.length > 0 && xs.every((x) => x !== "" && Number.isFinite(Number(x)));
  const all = rows.map((row, i) => {
    const y = text(row[spec.y]);
    return { x: numericX ? Number(xs[i]) : xs[i], y: y === "" ? Number.NaN : Number(y) };
  });
  const data = spec.type === "line" ? all : all.filter((point) => Number.isFinite(point.y));
  // Plot joins a line's points in the order given, which over a scale would
  // double back on itself.
  if (spec.type === "line" && numericX) data.sort((a, b) => Number(a.x) - Number(b.x));
  const categories = numericX ? [] : [...new Set(data.map((point) => String(point.x)))];
  // Plot neither tilts nor shortens category labels, so past roughly a
  // label's width per category they overlap: tilt them, cut at a dozen
  // characters, and give them the margin to hang into.
  const crowded = categories.reduce((sum, label) => sum + Math.min(label.length, 12) + 2, 0) * 6 > width - 60;
  return Plot.plot({
    className: CHART_CLASS,
    // Inline, over the white Plot's own stylesheet sets (web/styles/chart.css).
    style: "--plot-background: var(--chart-background)",
    width,
    height,
    marginLeft: 48,
    marginBottom: crowded ? 64 : undefined,
    x: { domain: numericX ? undefined : categories },
    y: { label: names.get(spec.y) ?? spec.y, grid: true },
    marks: [
      Plot.axisX(
        crowded ? { label: xLabel, tickRotate: -35, lineWidth: 7, textOverflow: "ellipsis" } : { label: xLabel },
      ),
      Plot.ruleY([0]),
      markOf(spec.type, data),
      ...(spec.level === undefined ? [] : levelMarks(spec.level)),
    ],
  });
}

function markOf(type: ChartSpec["type"], data: { x: string | number; y: number }[]): Plot.Markish {
  const channels = { x: "x", y: "y", className: MARKS_CLASS };
  if (type === "line") return Plot.lineY(data, { ...channels, stroke: "currentColor", marker: "circle" });
  if (type === "points") return Plot.dot(data, { ...channels, fill: "currentColor", r: 3 });
  return Plot.barY(data, { ...channels, fill: "currentColor" });
}

// The level counts toward the y scale, so it shows however far the data is.
function levelMarks(level: number): Plot.Markish[] {
  return [
    Plot.ruleY([level], { stroke: "currentColor", strokeDasharray: "5 4", className: LEVEL_CLASS }),
    Plot.text([level], {
      y: (value: number) => value,
      text: (value: number) => String(value),
      fill: "currentColor",
      frameAnchor: "right",
      textAnchor: "end",
      dy: -7,
      className: LEVEL_CLASS,
    }),
  ];
}
