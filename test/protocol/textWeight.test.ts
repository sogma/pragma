import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_FONT_WEIGHTS,
  defaultFontFile,
  drawnWeight,
  type FontWeights,
  linesLetters,
  parseWeight,
  weightName,
  weightsOf,
  weightValue,
} from "../../src/protocol/textWeight.ts";

const having = (...weights: number[]): FontWeights => ({
  named: weights.map((weight) => ({ weight, name: `W${weight}` })),
});

describe("a text's weight in the file", () => {
  it("reads as written, and is left out at 400 with nothing added", () => {
    for (const [text, weight] of [
      ["600", { weight: 600 }],
      ["600 1.5", { weight: 600, thicken: 1.5 }],
      ["400 0.25", { thicken: 0.25 }],
      ["1", { weight: 1 }],
      ["1000 10", { weight: 1000, thicken: 10 }],
    ] as const) {
      expect(parseWeight(text)).toEqual(weight);
      expect(weightValue(weight)).toBe(text);
    }
    for (const text of ["400", " 400  0 ", "400 0.0"]) expect(parseWeight(text)).toEqual({});
    expect(parseWeight(" 700  .5 ")).toEqual({ weight: 700, thicken: 0.5 });
    expect(weightValue({})).toBeUndefined();
    expect(weightValue({ weight: 400, thicken: 0 })).toBeUndefined();
    expect(weightValue({ thicken: 1 / 3 })).toBe("400 0.333");
  });

  it("is refused past its limits or in other words, never clamped", () => {
    for (const text of [
      "",
      "0",
      "1001",
      "600.5",
      "-600",
      "bold",
      "600 -1",
      "600 10.01",
      "600 1e1",
      "600 2%",
      "600 1 1",
    ])
      expect([text, parseWeight(text)]).toEqual([text, undefined]);
  });
});

describe("the weights a font comes in", () => {
  it("are one for each of its faces, lightest first, by the faces' own names", () => {
    const faces = [
      { weight: 700, name: "Bold" },
      { weight: 400, name: "Book" },
      { weight: 400, name: "Regular" },
      { weight: 450 },
      { weight: 600 },
    ];
    expect(weightsOf(faces)).toEqual({
      named: [
        { weight: 400, name: "Book" },
        { weight: 450, name: "450" },
        { weight: 600, name: "SemiBold" },
        { weight: 700, name: "Bold" },
      ],
    });
    expect(weightsOf([])).toEqual({ named: [] });
  });

  it("are the hundreds a variable font reaches, by its own names where it has them", () => {
    const range = [250, 700] as const;
    const instances = [
      { weight: 300, name: "Fine" },
      { weight: 550, name: "Between" },
    ];
    const { named, range: ends } = weightsOf([{ weight: 400, name: "Regular", range, instances }]);
    expect(ends).toEqual(range);
    expect(named.map(({ weight, name }) => `${weight} ${name}`)).toEqual([
      ...["300 Fine", "400 Regular", "500 Medium", "600 SemiBold", "700 Bold"],
    ]);
    // One that numbers its weights in a scale of its own has its face alone.
    const old = { weight: 400, name: "Regular", range: [0.48, 3.2] as const };
    expect(weightsOf([old])).toEqual({ named: [{ weight: 400, name: "Regular" }] });
  });

  // The steps of CSS Fonts Level 4's "Font Style Matching".
  it("draw a text in the one CSS matches", () => {
    for (const [weights, wanted, drawn] of [
      [[300, 500, 700], undefined, 500],
      [[200, 300, 600], 400, 300],
      [[600, 900], 400, 600],
      [[400, 500, 600], 450, 500],
      [[400, 600], 450, 400],
      [[400, 600], 500, 400],
      [[200, 400], 300, 200],
      [[400, 900], 300, 400],
      [[400, 500, 700], 600, 700],
      [[300, 500], 600, 500],
      [[400, 700], 950, 700],
      [[], 700, 400],
    ] as const)
      expect([weights, wanted, drawnWeight(having(...weights), wanted)]).toEqual([weights, wanted, drawn]);
    const varied: FontWeights = { ...having(300, 400, 500, 600, 700), range: [300, 700] };
    expect([100, 300, 650, 950].map((weight) => drawnWeight(varied, weight))).toEqual([300, 300, 650, 700]);
  });

  it("name the weight drawn, one between a variable font's by its number", () => {
    expect(weightName(DEFAULT_FONT_WEIGHTS)).toBe("Regular");
    expect(weightName(DEFAULT_FONT_WEIGHTS, 750)).toBe("Heavy");
    expect(weightName(having(400), 900)).toBe("W400");
    expect(weightName({ ...having(400, 700), range: [400, 700] }, 650)).toBe("650");
  });

  it("are each a file of Pragma's own font", () => {
    for (const weight of [undefined, 1, 450, 1000, ...DEFAULT_FONT_WEIGHTS.named.map((each) => each.weight)])
      expect(existsSync(`web/public/${defaultFontFile(weight)}`), `${weight}`).toBe(true);
    expect(defaultFontFile(700)).toBe("fonts/dinish/DINish-Bold.woff2");
  });
});

it("lets a stroke follow the letters outside or centered, unless the line along them thickens them", () => {
  const follows = (thicken?: number) =>
    (["outside", "center", "inside"] as const).filter((position) => linesLetters({ position }, { thicken }));
  expect(follows()).toEqual(["outside", "center"]);
  expect(follows(0.5)).toEqual([]);
});
