import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { layLines, type TextSetting, textOutlines } from "../../src/server/textOutlines.ts";

const DINISH = new Uint8Array(readFileSync("web/public/fonts/dinish/DINish-Regular.woff2"));
const COURIER = new Uint8Array(readFileSync("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"));

// Ten pixels a character, so a line's width is its length.
const tens = (line: string) => line.length * 10;

describe("laying out a text layer's lines", () => {
  it("sets a line per line of its text, runs of spaces as one and none at a line's ends", () => {
    expect(layLines("  Big   sale \n\n\tall  week  ", tens)).toEqual(["Big sale", "", "all week"]);
    expect(layLines("one\r\ntwo\rthree", tens)).toEqual(["one", "two", "three"]);
  });

  it("starts no line for a line feed ending the text, and none for no text", () => {
    expect(layLines("one\n", tens)).toEqual(["one"]);
    expect(layLines("one\n\n", tens)).toEqual(["one", ""]);
    expect(layLines("\n", tens)).toEqual([""]);
    expect(layLines("", tens)).toEqual([]);
  });

  it("breaks a line before the word that would overrun its box, a word too long for it on a line of its own", () => {
    expect(layLines("aa bb cc dd", tens, 50)).toEqual(["aa bb", "cc dd"]);
    expect(layLines("aa bb cc dd", tens, 49)).toEqual(["aa", "bb", "cc", "dd"]);
    expect(layLines("a enormously b", tens, 50)).toEqual(["a", "enormously", "b"]);
    expect(layLines("aa bb", tens, 50 - 1 / 128)).toEqual(["aa bb"]);
  });

  it("breaks after a hyphen or dash between letters, and on either side of an ideograph", () => {
    expect(layLines("well-known", tens, 60)).toEqual(["well-", "known"]);
    expect(layLines("ab x-5", tens, 20)).toEqual(["ab", "x-5"]);
    expect(layLines("日本語", tens, 20)).toEqual(["日本", "語"]);
  });
});

const setting = (fields: Partial<TextSetting> = {}): TextSetting => ({
  text: "Hi",
  fonts: [{ data: DINISH }],
  size: 100,
  lineHeight: 1.2,
  color: "#c0392b",
  align: "left",
  ...fields,
});

describe("a text layer's outlines", () => {
  it("places its ink on the lines' baselines, in its color", async () => {
    const one = await textOutlines(setting());
    const two = await textOutlines(setting({ text: "Hi\nHi" }));
    if (!one || !two) throw new Error("no ink");
    expect(one.left).toBeGreaterThanOrEqual(0);
    expect(one.left).toBeLessThan(20);
    expect(one.top).toBeGreaterThan(0);
    expect(one.top + one.height).toBeLessThan(120);
    expect(two.height - one.height).toBe(120);
    expect(one.svg()).toContain('<g fill="#c0392b">');
  });

  it("lines up each line in its box", async () => {
    const left = await textOutlines(setting({ width: 600 }));
    const center = await textOutlines(setting({ width: 600, align: "center" }));
    const right = await textOutlines(setting({ width: 600, align: "right" }));
    if (!left || !center || !right) throw new Error("no ink");
    expect(center.left - left.left).toBeCloseTo((right.left - left.left) / 2, 0);
    expect(right.left + right.width).toBeLessThanOrEqual(600);
    expect(right.left + right.width).toBeGreaterThan(580);
  });

  it("sets a character its font lacks in the next font that has it", async () => {
    const alone = await textOutlines(setting({ text: "√" }));
    const backed = await textOutlines(setting({ text: "√", fonts: [{ data: DINISH }, { data: COURIER }] }));
    expect(backed?.width).toBeGreaterThan(0);
    expect(backed?.svg()).not.toBe(alone?.svg());
  });

  it("draws the part of its ink in a window, at that window's size", async () => {
    const outlines = await textOutlines(setting());
    expect(outlines?.svg({ left: 5, top: 10, width: 30, height: 40 })).toMatch(
      /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" width="30" height="40" viewBox="5 10 30 40">/,
    );
  });

  it("strokes its outlines whole beneath its fill for a stroke outside, or over it centered, its ink grown to hold one", async () => {
    const plain = await textOutlines(setting());
    const outside = await textOutlines(setting(), { width: 3, color: "#00ff00", position: "outside" });
    const center = await textOutlines(setting(), { width: 3, color: "#00ff00", position: "center" });
    if (!plain || !outside || !center) throw new Error("no ink");
    const stroked = outside.svg();
    expect(stroked.indexOf('<g fill="none" stroke="#00ff00">')).toBeLessThan(stroked.indexOf('<g fill="#c0392b">'));
    expect(center.svg().indexOf('<g fill="none" stroke="#00ff00">')).toBeGreaterThan(
      center.svg().indexOf('<g fill="#c0392b">'),
    );
    // In the glyphs' own units: twice the width outside, the width centered.
    const width = (svg: string) => Number(/stroke-width="([\d.]+)"/.exec(svg)?.[1]);
    expect(width(stroked)).toBeCloseTo(2 * width(center.svg()), 2);
    expect(outside.left).toBeLessThanOrEqual(plain.left - 6);
    expect(outside.width).toBeGreaterThanOrEqual(plain.width + 12);
  });

  it("draws nothing for text with no ink", async () => {
    expect(await textOutlines(setting({ text: "  \n " }))).toBeUndefined();
    expect(await textOutlines(setting({ text: "" }))).toBeUndefined();
  });

  it("counts repeated shaping for wrapping and bounds path data in a preview", async () => {
    const layer = setting({ text: "a b c d", width: 1000 });
    await expect(textOutlines(layer, undefined, { shaping: 10, paths: 10000 })).rejects.toThrow(
      "Text layout too complex",
    );
    await expect(textOutlines(layer, undefined, { shaping: 1000, paths: 10 })).rejects.toThrow(
      "Text outlines too large",
    );
    expect((await textOutlines(layer))?.svg()).toContain("<path");
  });

  it("reads a single font named as an installed family's face names it", async () => {
    const named = await textOutlines(setting({ fonts: [{ data: COURIER, postscriptName: "CourierPrime-Regular" }] }));
    expect(named?.svg()).toBe((await textOutlines(setting({ fonts: [{ data: COURIER }] })))?.svg());
  });

  it("skips a font it can't read, and refuses when it can read none", async () => {
    const bogus = { data: new Uint8Array([1, 2, 3, 4]) };
    expect((await textOutlines(setting({ fonts: [bogus, { data: DINISH }] })))?.svg()).toBe(
      (await textOutlines(setting()))?.svg(),
    );
    await expect(textOutlines(setting({ fonts: [bogus] }))).rejects.toThrow("None of its fonts could be read.");
  });
});
