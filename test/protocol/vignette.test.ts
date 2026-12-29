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
const OVAL: Vignette = { color: "#125ec4", amount: 50, size: 75, softness: 50 };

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
  const color = [matrix[4], matrix[9], matrix[14]].map((channel) => Math.round(channel * 255));
  const table = numbers(attributes("feFuncA")[0].get("tableValues"));
  return (x: number, y: number) => {
    const sum = pictures.reduce((total, picture, index) => total + picture(x, y) * shares[index], 0);
    const step = Math.min(1, Math.max(0, matrix[15] * sum + matrix[19])) * (table.length - 1);
    const entry = Math.min(table.length - 2, Math.floor(step));
    return { color, alpha: between(table[entry], table[entry + 1], step - entry) };
  };
}

describe("a vignette's values", () => {
  it("reads a color and whole numbers, writing a lowercase color and leaving out a roundness of 0", () => {
    expect(parseVignette("  #125Ec4 50 75   50 ")).toEqual(OVAL);
    expect(parseVignette("#125ec4 50 75 50  -40")).toEqual({ ...OVAL, roundness: -40 });
    expect(formatVignette({ ...OVAL, color: "#125EC4", roundness: 0 })).toBe("#125ec4 50 75 50");
    for (const text of ["#125ec4 50 75 50 0", "#125ec4 50 75 50 -0"]) expect(parseVignette(text)).toEqual(OVAL);
    for (const text of [
      "#000000 100 0 1",
      "#125ec4 0 75 50",
      "#ffffff 100 100 100",
      "#123456 0 75 50 -100",
      "#123456 0 75 50 100",
    ]) {
      const read = parseVignette(text);
      expect(read && formatVignette(read)).toBe(text);
    }
  });

  it("requires an explicit six-digit color even at zero amount", () => {
    for (const text of [
      "-50 75 50",
      "50 75 50",
      "0 75 50 -40",
      "black 0 75 50",
      "123456 0 75 50",
      "#fff 0 75 50",
      "#ff00gg 0 75 50",
      "#12345678 0 75 50",
    ]) {
      expect(parseVignette(text), text).toBeUndefined();
    }
  });

  it("refuses signed amounts and values out of range, missing, extra or not whole", () => {
    for (const text of [
      "",
      "1 2",
      "1 2 3 4 5",
      "-1 0 1",
      "-0 0 1",
      "+5 0 1",
      "101 0 1",
      "0 -1 1",
      "0 101 1",
      "0 0 0",
      "0 0 101",
      "0 0 1 101",
      "0 0 1 -101",
      "0.5 0 1",
      "50% 0 1",
      "a 0 1",
      "0 0 1 0.5",
    ]) {
      expect(parseVignette(`#000000 ${text}`), text).toBeUndefined();
    }
  });
});

describe("how a vignette draws", () => {
  it("shows none of it within the oval and all of it past the edge, half at its size", () => {
    const share = (distance: number) => vignetteShare(OVAL, distance);
    expect([0, 0.5, 0.75, 1].map(share)).toEqual([0, 0, 0.5, 1]);
    expect(share(0.625)).toBeCloseTo(0.15625, 6);
    // A wide edge around a small oval has begun at the center.
    expect(vignetteShare({ ...OVAL, size: 0, softness: 100 }, 0)).toBe(0.5);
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
        const vignette = { ...OVAL, size: 60, roundness };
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

  it("draws the chosen color with the coverage the formula gives", () => {
    const frame = { x: 10, y: -20, width: 400, height: 300 };
    for (const vignette of [
      { ...OVAL, color: "#000000", roundness: 100 },
      { ...OVAL, amount: 90, size: 60, softness: 40, roundness: 35 },
      { ...OVAL, amount: 70, roundness: 3 },
      { ...OVAL, amount: 90, size: 60, softness: 40, roundness: -35 },
      { ...OVAL, amount: 70, size: 80, softness: 60, roundness: -100 },
      OVAL,
      { ...OVAL, amount: 0 },
      { ...OVAL, amount: 80, size: 20, softness: 100 },
      { ...OVAL, amount: 100, size: 100, softness: 60 },
      { color: "#ffffff", amount: 100, size: 10, softness: 10 },
    ]) {
      const draw = drawn(vignetteSteps(vignette, "SourceGraphic", frame));
      expect(draw(frame.x, frame.y).color).toEqual([...Buffer.from(vignette.color.slice(1), "hex")]);
      for (let x = 10; x <= 410; x += 25) {
        for (let y = -20; y <= 280; y += 25) {
          const distance = vignetteDistance(vignette, ((x - 210) / 200) ** 2, ((y - 130) / 150) ** 2, frame);
          const { alpha } = draw(x, y);
          const wanted = (vignetteShare(vignette, distance) * vignette.amount) / 100;
          expect(Math.abs(alpha - wanted), `${formatVignette(vignette)} at ${x} ${y}`).toBeLessThan(0.025);
        }
      }
      // What an element paints past its frame is covered in full where the
      // edge ends within it.
      if (vignette.size + vignette.softness / 2 <= 100) expect(draw(-300, -200).alpha).toBe(vignette.amount / 100);
    }
  });

  it("stretches the same pictures whatever its values, which a browser loads once", () => {
    const pictures = (vignette: Vignette) =>
      [...vignetteSteps(vignette, "SourceGraphic").matchAll(/href="([^"]*)"/g)].map(([, href]) => href);
    const small = { color: "#ffffff", amount: 90, size: 5, softness: 1 };
    const [oval, ...none] = pictures(OVAL);
    expect(oval).toMatch(/^data:image\/bmp;base64,/);
    expect(none).toEqual([]);
    expect(pictures(small)).toEqual([oval]);
    expect(pictures({ ...small, roundness: 100 })).toEqual([oval]);
    expect(pictures({ ...small, roundness: 40 })).toEqual([oval, oval]);
    const [box] = pictures({ ...OVAL, roundness: -100 });
    expect(pictures({ ...small, roundness: -40 })).toEqual([oval, box]);
  });
});
