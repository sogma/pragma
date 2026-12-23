import { describe, expect, it } from "vitest";
import {
  gradientId,
  gradientMarkup,
  gradientText,
  type LayerGradient,
  parseGradient,
} from "../../src/protocol/canvasGradient.ts";

const FADE = "linear 50 0 50 100, #000000 0 0, #000000 0.8 100";
const stops = (count: number) => Array.from({ length: count }, (_, i) => `#ffffff 1 ${i}`).join(", ");

describe("a gradient's text", () => {
  it("reads as its type, its two points and its stops, and is written back alike", () => {
    expect(parseGradient(FADE)).toEqual({
      type: "linear",
      from: { x: 50, y: 0 },
      to: { x: 50, y: 100 },
      stops: [
        { color: "#000000", opacity: 0, place: 0 },
        { color: "#000000", opacity: 0.8, place: 100 },
      ],
    });
    for (const text of [
      FADE,
      "radial 50 50 100 50, #ff8000 1 0, #ffffff 0.5 40, #0040ff 1 40, #0040ff 0 100",
      "linear -12.5 0 230.25 99.9, #ff8000 1 20, #0040ff 1 20",
      `radial 0 0 1 1, ${stops(16)}`,
    ]) {
      expect(gradientText(parseGradient(text) as LayerGradient)).toBe(text);
    }
    expect(gradientText(parseGradient("  linear  .5 0 1 1 ,#FF8000 1.0 0,#0040FF .5 100 ") as LayerGradient)).toBe(
      "linear 0.5 0 1 1, #ff8000 1 0, #0040ff 0.5 100",
    );
  });

  it("is refused for a type, a line, a color or a stop it can't have", () => {
    for (const text of [
      "",
      "linear",
      "conic 50 0 50 100, #000000 0 0, #000000 1 100",
      "linear 50 0 50, #000000 0 0, #000000 1 100",
      "linear 50 0 50 100 0, #000000 0 0, #000000 1 100",
      "linear 50% 0 50 100, #000000 0 0, #000000 1 100",
      "linear 1e3 0 50 100, #000000 0 0, #000000 1 100",
      `linear ${"9".repeat(400)} 0 50 100, #000000 0 0, #000000 1 100`,
      "linear 50 20 50 20.0, #000000 0 0, #000000 1 100",
      "linear 50 0 50 100, #000000 0 0",
      "linear 50 0 50 100, black 0 0, #000000 1 100",
      "linear 50 0 50 100, #000 0 0, #000000 1 100",
      "linear 50 0 50 100, #000000 1.1 0, #000000 1 100",
      "linear 50 0 50 100, #000000 -1 0, #000000 1 100",
      "linear 50 0 50 100, #000000 1 0, #000000 1 101",
      "linear 50 0 50 100, #000000 1 0, #000000 1 50.5",
      "linear 50 0 50 100, #000000 1 60, #000000 1 40",
      "linear 50 0 50 100, #000000 1 0, #000000 1 100,",
      `linear 50 0 50 100, ${stops(17)}`,
    ]) {
      expect(parseGradient(text), text).toBeUndefined();
    }
  });
});

describe("a gradient's element", () => {
  const box = { width: 200, height: 100 };
  const read = (text: string) => parseGradient(text) as LayerGradient;

  it("runs in the box's pixels, a radial one a circle that reaches its end", () => {
    expect(gradientMarkup(read("linear 25 10 100 110, #ff8000 1 0, #0040ff 0.5 45"), box)).toMatch(
      /^<linearGradient id="[\w-]+" gradientUnits="userSpaceOnUse" x1="50" y1="10" x2="200" y2="110"><stop offset="0" stop-color="#ff8000"\/><stop offset="0.45" stop-color="#0040ff" stop-opacity="0.5"\/><\/linearGradient>$/,
    );
    // 30 across and 40 down.
    expect(gradientMarkup(read("radial 50 50 65 90, #ff8000 1 0, #0040ff 1 100"), box)).toMatch(
      /^<radialGradient id="[\w-]+" gradientUnits="userSpaceOnUse" cx="100" cy="50" r="50">/,
    );
  });

  it("has an id of its own for each gradient and size", () => {
    const line = (points: string) => gradientId(read(`linear ${points}, #ff8000 1 0, #0040ff 1 100`), box);
    const ids = [
      line("0.5 1 1 1"),
      line("0 5.1 1 1"),
      line("0 5 1 1"),
      line("0 -5 1 1"),
      gradientId(read("linear 0 5 1 1, #ff8000 1 0, #0040ff 0.9 100"), box),
      gradientId(read("linear 0 5 1 1, #ff8000 1 0, #0040fe 1 100"), box),
      gradientId(read("radial 0 5 1 1, #ff8000 1 0, #0040ff 1 100"), box),
      gradientId(read("linear 0 5 1 1, #ff8000 1 0, #0040ff 1 100"), { width: 201, height: 100 }),
    ];
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).toMatch(/^[\w-]+$/);
    expect(line("0 5 1 1")).toBe(line("0.0 5.00 1 1"));
  });
});
