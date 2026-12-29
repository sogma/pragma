// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { glyphLoops } from "../../../web/lib/glyphLoops.ts";
import { type Loop, loopArea } from "../../../web/lib/outlineLoops.ts";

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

  describe("with a line along them", () => {
    // Paints a path as the box around it, as its line reaches: all these
    // letters are bars.
    let drawings = 0;
    const paint = () => {
      vi.stubGlobal(
        "Path2D",
        class {
          constructor(readonly d: string) {}
        },
      );
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
        drawings++;
        const { width, height } = this;
        const alpha = new Uint8Array(width * height);
        let place = [1, 0, 0];
        const cover = (path: unknown, reach: number) => {
          const [scale, right, down] = place;
          const given = (path as { d: string }).d.match(/-?[\d.]+/g)?.map(Number) ?? [];
          const along = (axis: number, moved: number) => {
            const values = given.filter((_, i) => i % 2 === axis).map((value) => value * scale + moved);
            return [Math.min(...values) - reach * scale, Math.max(...values) + reach * scale];
          };
          const [across, up] = [along(0, right), along(1, down)];
          for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++) {
              const inside = x + 0.5 > across[0] && x + 0.5 < across[1] && y + 0.5 > up[0] && y + 0.5 < up[1];
              if (inside) alpha[y * width + x] = 255;
            }
        };
        const context = {
          lineWidth: 1,
          setTransform: (a: number, _b: number, _c: number, _d: number, e: number, f: number) => {
            place = [a, e, f];
          },
          fill: (path: unknown) => cover(path, 0),
          stroke: (path: unknown) => cover(path, context.lineWidth / 2),
          getImageData: () => {
            const data = new Uint8ClampedArray(width * height * 4);
            for (const [at, value] of alpha.entries()) data[at * 4 + 3] = value;
            return { data, width, height };
          },
        };
        return context as unknown as RenderingContext;
      } as typeof HTMLCanvasElement.prototype.getContext);
    };
    afterEach(() => {
      drawings = 0;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    });
    const sides = (loop: Loop) => {
      const [xs, ys] = [loop.map(({ x }) => x), loop.map(({ y }) => y)];
      return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    };
    const bar = (at: string, line: number) =>
      `<path transform="matrix(${at})" d="M50 0L50 700L450 700L450 0Z" stroke-width="${line}"/>`;

    it("are traced past it, where the letter lies", () => {
      paint();
      // A tenth of a pixel to its units, its left side at 5 + 10 and its foot
      // 80 down: 40 wide, 70 high and 2 more on each side, twice as large.
      const [loop, ...rest] = drawn(bar("0.1 0 0 -0.1 10 80", 40), 2);
      expect(rest).toEqual([]);
      expect(loopArea(loop)).toBeGreaterThan(0);
      const wanted = [(15 - 2 - 100) * 2, (55 + 2 - 100) * 2, (50 - 80 - 2) * 2, (50 - 10 + 2) * 2];
      for (const [n, side] of sides(loop).entries()) expect(Math.abs(side - wanted[n])).toBeLessThan(0.5);
    });

    it("are traced once for each letter, however often it is set", () => {
      paint();
      const loops = drawn(bar("0.1 0 0 -0.1 10 80", 40) + bar("0.1 0 0 -0.1 90 80", 40));
      expect(drawings).toBe(1);
      const [first, second] = loops.map(sides);
      expect(second[0] - first[0]).toBeCloseTo(80, 6);
      expect(second.slice(2)).toEqual(first.slice(2));
      drawn(bar("0.1 0 0 -0.1 10 80", 40) + bar("0.2 0 0 -0.2 10 80", 40) + bar("0.1 0 0 -0.1 10 80", 20));
      expect(drawings).toBe(4);
    });
  });

  it("are none for letters with nothing to draw", () => {
    expect(drawn("")).toEqual([]);
    expect(drawn('<path transform="matrix(1 0 0 1 0 0)" d=""/>')).toEqual([]);
    expect(drawn('<path transform="matrix(1 0 0 1 0 0)" d="" stroke-width="4"/>')).toEqual([]);
  });
});
