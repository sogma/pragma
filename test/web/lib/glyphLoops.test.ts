import { describe, expect, it } from "vitest";
import { glyphLoops } from "../../../web/lib/glyphLoops.ts";
import { loopArea } from "../../../web/lib/outlineLoops.ts";

const drawn = (paths: string, scale = 1) =>
  glyphLoops({ svg: `<svg xmlns="http://www.w3.org/2000/svg">${paths}</svg>`, boxWidth: 200, boxHeight: 100 }, scale);

describe("letters as loops", () => {
  it("lie about the middle of the text's box, y pointing up", () => {
    const [loop] = drawn('<path transform="matrix(2 0 0 2 100 50)" d="M0 0L10 0L10 -10L0 -10Z" fill="#000"/>', 3);
    expect(loop).toEqual([
      { x: 0, y: 0 },
      { x: 60, y: 0 },
      { x: 60, y: 60 },
      { x: 0, y: 60 },
    ]);
  });

  it("run the way that has the letter on their left, its holes the other, whichever way the font has them", () => {
    const outer = ["M0 0L30 0L30 -30L0 -30Z", "M0 0L0 -30L30 -30L30 0Z"];
    const inner = ["M10 -10L10 -20L20 -20L20 -10Z", "M10 -10L20 -10L20 -20L10 -20Z"];
    for (const way of [0, 1]) {
      const loops = drawn(`<path transform="matrix(1 0 0 1 0 0)" d="${outer[way]}${inner[way]}"/>`);
      expect(loops.map((loop) => Math.round(loopArea(loop)))).toEqual([900, -100]);
    }
  });

  it("follow a curve closely, more so the larger it is drawn", () => {
    // A half circle of two cubic curves, and one of quadratic ones.
    const k = 5.5228;
    const cubic = `M-10 0C-10 ${-k} ${-k} -10 0 -10C${k} -10 10 ${-k} 10 0Z`;
    const loops = [1, 40].map((scale) => drawn(`<path transform="matrix(1 0 0 1 100 50)" d="${cubic}"/>`, scale)[0]);
    expect(loops[1].length).toBeGreaterThan(loops[0].length * 3);
    for (const { x, y } of loops[1]) expect(Math.abs(Math.hypot(x, y) - 400)).toBeLessThan(400 * 0.001);
    const [quadratic] = drawn('<path transform="matrix(1 0 0 1 100 50)" d="M-10 0Q0 -20 10 0Z"/>', 10);
    expect(Math.max(...quadratic.map(({ y }) => y))).toBeCloseTo(100, 0);
  });

  it("are none for letters with nothing to draw", () => {
    expect(drawn("")).toEqual([]);
    expect(drawn('<path transform="matrix(1 0 0 1 0 0)" d=""/>')).toEqual([]);
  });
});
