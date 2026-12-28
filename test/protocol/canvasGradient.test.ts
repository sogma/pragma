import { describe, expect, it } from "vitest";
import {
  gradientId,
  gradientMarkup,
  gradientRows,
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

describe("a gradient's pixels", () => {
  const line = (text: string, width: number, { row = 0, height = 1, left = 0, count = width } = {}) => {
    const pixels = new Float32Array(count * 4);
    gradientRows(parseGradient(text) as LayerGradient, { width, height })(pixels, left, row);
    return Array.from({ length: count }, (_, i) => [...pixels.subarray(i * 4, i * 4 + 4)]);
  };

  it("lie between two stops at each one's middle, the color and the opacity apart and neither rounded", () => {
    const pixels = line("linear 0 0 100 0, #000a00 0 0, #ff6400 1 100", 10);
    for (const [i, pixel] of pixels.entries()) {
      const share = (i + 0.5) / 10;
      expect(pixel).toEqual([255 * share, 10 + 90 * share, 0, 255 * share].map(Math.fround));
    }
  });

  it("hold the outermost stops' colors past them, and take the last of several at one place", () => {
    const text = "linear 0 0 100 0, #ff0000 1 30, #00ff00 1 50, #ffffff 1 50, #0000ff 0.2 50, #0000ff 0.2 90";
    // The middle of the third of five is at 50%.
    expect(line(text, 5)).toEqual([
      [255, 0, 0, 255],
      [255, 0, 0, 255],
      [0, 0, 255, 51],
      [0, 0, 255, 51],
      [0, 0, 255, 51],
    ]);
  });

  it("follow a slanted line and a circle, in any part of a row", () => {
    const size = { height: 20, row: 14 };
    const slanted = line("linear 0 0 100 100, #000000 1 0, #ffffff 1 100", 10, size);
    // How far along the line from 0, 0 to 10, 20 each lies.
    expect(slanted.map(([r]) => r)).toEqual(
      Array.from({ length: 10 }, (_, x) => Math.fround((255 * ((x + 0.5) * 10 + 14.5 * 20)) / 500)),
    );
    const circle = "radial 50 50 50 100, #000000 1 0, #ffffff 1 100";
    const round = line(circle, 10, size);
    for (const [x, [r]] of round.entries()) expect(r).toBeCloseTo((255 * Math.hypot(x - 4.5, 4.5)) / 10, 3);
    expect(line(circle, 10, { ...size, left: 3, count: 4 })).toEqual(round.slice(3, 7));
  });
});
