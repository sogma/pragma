import { describe, expect, it } from "vitest";
import {
  type ChannelMixer,
  formatMixer,
  isDefaultMixer,
  mixerMatrix,
  parseMixer,
  withMix,
} from "../../src/protocol/channelMixer.ts";

describe("a channel mixer", () => {
  it.each([
    ["r(80 20 0 0)", { r: [80, 20, 0, 0] }],
    ["r(0 0 100 0) b(100 0 0 0)", { r: [0, 0, 100, 0], b: [100, 0, 0, 0] }],
    ["g(-200 200 0 -5) gray(21 72 7 0)", { g: [-200, 200, 0, -5], gray: [21, 72, 7, 0] }],
  ] as [string, ChannelMixer][])("reads %s and writes it back", (written, mixer) => {
    expect(parseMixer(written)).toEqual(mixer);
    expect(formatMixer(mixer)).toBe(written);
  });

  it("reads mixes in any order and spacing, and writes them in one", () => {
    expect(formatMixer(parseMixer("  b(1  2 3 4)   r( 5 6 7 -0 ) ") ?? {})).toBe("r(5 6 7 0) b(1 2 3 4)");
  });

  it("leaves out a channel that stays as it is, and writes red's where all do", () => {
    expect(parseMixer("r(100 0 0 0) g(0 100 0 0) b(0 0 90 0)")).toEqual({ b: [0, 0, 90, 0] });
    expect(parseMixer("g(0 100 0 0)")).toEqual({});
    expect(formatMixer({})).toBe("r(100 0 0 0)");
    expect(
      [{}, { r: [100, 0, 0, 0] }, { r: [99, 0, 0, 0] }, { gray: [21, 72, 7, 0] }].map(isDefaultMixer as never),
    ).toEqual([true, true, false, false]);
  });

  it.each([
    "",
    "r()",
    "r(100 0 0)",
    "r(100 0 0 0 0)",
    "r(201 0 0 0)",
    "g(0 -201 0 0)",
    "b(0 0 1.5 0)",
    "b(0 0 50% 0)",
    "rgb(100 0 0 0)",
    "r(90 0 0 0) r(80 0 0 0)",
    "r(90 0 0 0), g(0 80 0 0)",
    "constructor(90 0 0 0)",
  ])("refuses %j", (written) => {
    expect(parseMixer(written)).toBeUndefined();
  });

  it("is a row a channel, one it has no mix for its own", () => {
    expect(mixerMatrix({ r: [80, 20, 0, -10] })).toEqual([
      [0.8, 0.2, 0, -0.1],
      [0, 1, 0, 0],
      [0, 0, 1, 0],
    ]);
  });

  it("gives all three its gray and keeps their own for when it goes", () => {
    const swapped = parseMixer("r(0 0 100 0)") ?? {};
    const gray = withMix(swapped, "gray", [40, 40, 20, 0]);
    expect(mixerMatrix(gray)).toEqual(Array(3).fill([0.4, 0.4, 0.2, 0]));
    expect(withMix(gray, "gray", undefined)).toEqual(swapped);
    expect(withMix(swapped, "r", [100, 0, 0, 0])).toEqual({});
  });
});
