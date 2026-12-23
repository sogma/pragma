import { describe, expect, it } from "vitest";
import {
  formatVignette,
  parseVignette,
  type Vignette,
  vignetteDistance,
  vignetteShare,
  vignetteSteps,
} from "../../src/protocol/vignette.ts";

const numbers = (text: string | undefined) => (text ?? "").split(" ").map(Number);

// Works a vignette's filter steps out as a browser does: the color laid over a
// point and how much of it, 0 to 1.
function drawn(steps: string) {
  const attributes = (tag: string) =>
    [...steps.matchAll(new RegExp(`<${tag} ([^>]*)>`, "g"))].map(
      ([, text]) => new Map([...text.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]) => [name, value])),
    );
  const between = (from: number, to: number, share: number) => from + (to - from) * share;
  const pictures = attributes("feImage").map((image) => {
    const box = ["x", "y", "width", "height"].map((name) => Number(image.get(name)));
    const fit = image.get("preserveAspectRatio") === "none" ? box.slice(2) : Array(2).fill(Math.min(box[2], box[3]));
    const [left, top] = [0, 1].map((axis) => box[axis] + (box[axis + 2] - fit[axis]) / 2);
    const file = Buffer.from(image.get("href")?.split(",")[1] ?? "", "base64");
    const [side, pixels] = [file.readInt32LE(18), file.readUInt32LE(10)];
    const within = (value: number) => Math.min(side - 1, Math.max(0, value));
    const sum = (column: number, row: number) => {
      const entry = 54 + 4 * file[pixels + within(row) * side + within(column)];
      return (file[entry] + file[entry + 1] + file[entry + 2]) / 255;
    };
    return (x: number, y: number) => {
      const [u, v] = [((x - left) / fit[0]) * side - 0.5, ((y - top) / fit[1]) * side - 0.5];
      if (Math.min(u, v) < -0.5 || Math.max(u, v) > side - 0.5) return 0;
      const [column, row] = [Math.floor(u), Math.floor(v)];
      const across = (line: number) => between(sum(column, line), sum(column + 1, line), u - column);
      return between(across(row), across(row + 1), v - row);
    };
  });
  const mix = attributes("feComposite").find((step) => step.get("operator") === "arithmetic");
  const shares = mix ? [Number(mix.get("k3")), Number(mix.get("k2"))] : [1];
  const matrix = numbers(attributes("feColorMatrix").at(-1)?.get("values"));
  const table = numbers(attributes("feFuncA")[0].get("tableValues"));
  return (x: number, y: number) => {
    const sum = pictures.reduce((total, picture, index) => total + picture(x, y) * shares[index], 0);
    const step = Math.min(1, Math.max(0, matrix[15] * sum + matrix[19])) * (table.length - 1);
    const entry = Math.min(table.length - 2, Math.floor(step));
    return { color: matrix[4], alpha: between(table[entry], table[entry + 1], step - entry) };
  };
}

describe("a vignette's values", () => {
  it("reads whole numbers and writes them back, a roundness of 0 left out", () => {
    expect(parseVignette("  -50 75   50 ")).toEqual({ amount: -50, size: 75, softness: 50 });
    expect(parseVignette("-50 75 50  -40")).toEqual({ amount: -50, size: 75, softness: 50, roundness: -40 });
    for (const text of ["-50 75 50 0", "-50 75 50 -0"]) expect(parseVignette(text)).toEqual(parseVignette("-50 75 50"));
    for (const text of ["-100 0 1", "0 75 50", "100 100 100", "0 75 50 -100", "0 75 50 100"]) {
      const read = parseVignette(text);
      expect(read && formatVignette(read)).toBe(text);
    }
    expect(parseVignette("-0 75 50")).toEqual({ amount: 0, size: 75, softness: 50 });
  });

  it("refuses a value out of range, missing, extra or not whole", () => {
    for (const text of [
      "",
      "1 2",
      "1 2 3 4 5",
      "-101 0 1",
      "101 0 1",
      "0 -1 1",
      "0 101 1",
      "0 0 0",
      "0 0 101",
      "0 0 1 101",
      "0 0 1 -101",
    ]) {
      expect(parseVignette(text), text).toBeUndefined();
    }
    for (const text of ["0.5 0 1", "50% 0 1", "+5 0 1", "a 0 1", "0 0 1 0.5"])
      expect(parseVignette(text), text).toBeUndefined();
  });
});

describe("how a vignette draws", () => {
  it("shows none of it within the oval and all of it past the edge, half at its size", () => {
    const share = (distance: number) => vignetteShare({ amount: -50, size: 75, softness: 50 }, distance);
    expect([0, 0.5, 0.75, 1].map(share)).toEqual([0, 0, 0.5, 1]);
    expect(share(0.625)).toBeCloseTo(0.15625, 6);
    // A wide edge around a small oval has begun at the center.
    expect(vignetteShare({ amount: -50, size: 0, softness: 100 }, 0)).toBe(0.5);
  });

  it("turns an oval into a circle above 0 and a rounded rectangle below", () => {
    // How far the shape's middle line lies along the width, the height and the
    // diagonal of a wide frame, for a size of 60.
    const reach = (roundness: number, frame = { width: 300, height: 200 }) =>
      [
        [150, 0],
        [0, 100],
        [150, 100],
      ].map(([x, y]) => {
        const share = (side: number, along: number) => ((2 * along) / side) ** 2;
        const vignette = { amount: -50, size: 60, softness: 50, roundness };
        const edge = vignetteDistance(vignette, share(frame.width, x), share(frame.height, y), frame);
        return Math.round((0.6 / edge) * Math.hypot(x, y) * 10) / 10;
      });
    expect(reach(0)).toEqual([127.3, 84.9, 108.2]);
    expect(reach(100)).toEqual([84.9, 84.9, 84.9]);
    expect(reach(-100)).toEqual([98.1, 65.4, 108.2]);
    expect(reach(50)[1]).toBe(84.9);
    // In a square frame an oval is a circle already.
    const square = { width: 200, height: 200 };
    expect(reach(100, square)).toEqual(reach(0, square));
  });

  it("draws what the formula gives, in black below 0 and white above", () => {
    const frame = { x: 10, y: -20, width: 400, height: 300 };
    for (const vignette of [
      { amount: -50, size: 75, softness: 50, roundness: 100 },
      { amount: -90, size: 60, softness: 40, roundness: 35 },
      { amount: 70, size: 75, softness: 50, roundness: 3 },
      { amount: -90, size: 60, softness: 40, roundness: -35 },
      { amount: 70, size: 80, softness: 60, roundness: -100 },
      { amount: -50, size: 75, softness: 50 },
      { amount: 80, size: 20, softness: 100 },
      { amount: -100, size: 100, softness: 60 },
      { amount: 100, size: 10, softness: 10 },
    ]) {
      const draw = drawn(vignetteSteps(vignette, "SourceGraphic", frame));
      for (let x = 10; x <= 410; x += 25) {
        for (let y = -20; y <= 280; y += 25) {
          const distance = vignetteDistance(vignette, ((x - 210) / 200) ** 2, ((y - 130) / 150) ** 2, frame);
          const { color, alpha } = draw(x, y);
          expect(color).toBe(vignette.amount < 0 ? 0 : 1);
          const wanted = (vignetteShare(vignette, distance) * Math.abs(vignette.amount)) / 100;
          expect(Math.abs(alpha - wanted), `${formatVignette(vignette)} at ${x} ${y}`).toBeLessThan(0.025);
        }
      }
      // What an element paints past its frame is covered in full where the
      // edge ends within it.
      if (vignette.size + vignette.softness / 2 <= 100)
        expect(draw(-300, -200).alpha).toBe(Math.abs(vignette.amount) / 100);
    }
  });

  it("stretches the same pictures whatever its values, which a browser loads once", () => {
    const pictures = (vignette: Vignette) =>
      [...vignetteSteps(vignette, "SourceGraphic").matchAll(/href="([^"]*)"/g)].map(([, href]) => href);
    const [oval, ...none] = pictures({ amount: -50, size: 75, softness: 50 });
    expect(oval).toMatch(/^data:image\/bmp;base64,/);
    expect(none).toEqual([]);
    expect(pictures({ amount: 90, size: 5, softness: 1 })).toEqual([oval]);
    expect(pictures({ amount: 90, size: 5, softness: 1, roundness: 100 })).toEqual([oval]);
    expect(pictures({ amount: 90, size: 5, softness: 1, roundness: 40 })).toEqual([oval, oval]);
    const [box] = pictures({ amount: -50, size: 75, softness: 50, roundness: -100 });
    expect(pictures({ amount: 90, size: 5, softness: 1, roundness: -40 })).toEqual([oval, box]);
  });
});
