import { describe, expect, it } from "vitest";
import { formatUsage, isTokenUsage, sumUsage } from "../../src/protocol/tokenUsage.ts";

describe("token accounting", () => {
  it("leaves missing counts unknown and keeps a reported zero", () => {
    expect(sumUsage([])).toBeUndefined();
    expect(sumUsage([undefined, {}])).toBeUndefined();
    expect(sumUsage([{ input: 0, output: 0 }])).toEqual({ input: 0, output: 0 });
    expect(sumUsage([{ output: 1 }])).toEqual({ output: 1, partial: true });
    expect(formatUsage({ output: 1, partial: true })).toBe("1 token out · partial");
  });

  it("adds only reported totals and drops incomplete breakdowns", () => {
    const a = { input: 1500, cachedInput: 1100, output: 100, reasoning: 24 };
    const b = { input: 100, output: 70, reasoning: 20 };
    expect(sumUsage([a, b])).toEqual({ input: 1600, output: 170, reasoning: 44 });
    expect(sumUsage([a, undefined, b])).toEqual({ input: 1600, output: 170, partial: true });
    expect(sumUsage([{ ...a, partial: true }, b])?.partial).toBe(true);
  });

  it("only accepts numeric counts and the partial flag from a log or an error", () => {
    expect(isTokenUsage({ input: 0, output: 2, partial: true })).toBe(true);
    for (const usage of [
      null,
      [],
      {},
      { input: -1 },
      { output: 1.5 },
      { input: 3, cachedInput: "3" },
      { input: 1, extra: "private" },
      { output: 3, partial: "yes" },
    ])
      expect(isTokenUsage(usage)).toBe(false);
  });
});
