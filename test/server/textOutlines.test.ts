import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_FONT_WEIGHTS, defaultFontFile } from "../../src/protocol/textWeight.ts";
import { fontWeights, layLines, type TextSetting, textOutlines } from "../../src/server/textOutlines.ts";
import { variableFont } from "../support/fonts.ts";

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

  it("starts a line wider than its box at the left edge, however it is aligned", async () => {
    const [left, center, right] = await Promise.all(
      (["left", "center", "right"] as const).map((align) => textOutlines(setting({ width: 30, align }))),
    );
    expect(left?.width).toBeGreaterThan(30);
    expect(center?.svg()).toBe(left?.svg());
    expect(right?.svg()).toBe(left?.svg());
    expect(right?.frame).toEqual(left?.frame);
    // A shorter line of the same text is still lined up.
    const lines = (align: "left" | "right") => textOutlines(setting({ text: "HHHH\nI", width: 60, align }));
    expect((await lines("right"))?.svg()).not.toBe((await lines("left"))?.svg());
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

  it("sets a variable font at the text's weight, no further than its ends", async () => {
    const fonts = [{ data: new Uint8Array(variableFont({ weight: { min: 300, usual: 400, max: 700 } })) }];
    const across = async (weight?: number) => {
      const drawn = await textOutlines(setting({ text: "I", fonts, weight }));
      return [drawn?.width, drawn?.boxWidth];
    };
    // Its letter is a tenth of its weight wide at this size, with 5 pixels on
    // each side.
    expect(await across()).toEqual([40, 50]);
    expect(await across(650)).toEqual([65, 75]);
    expect(await across(100)).toEqual([30, 40]);
    expect(await across(900)).toEqual([70, 80]);
    // A font of one weight is the face for it already.
    expect((await textOutlines(setting({ weight: 900 })))?.svg()).toBe((await textOutlines(setting()))?.svg());
  });

  it("thickens letters with a line in their own color, by a share of their size and moving none of them", async () => {
    const places = (svg?: string) => svg?.match(/matrix\([^)]*\)" d="[^"]*"/g);
    const plain = await textOutlines(setting({ text: "Hi Hi\nHi", width: 160 }));
    const thick = await textOutlines(setting({ text: "Hi Hi\nHi", width: 160, thicken: 2 }));
    if (!plain || !thick) throw new Error("no ink");
    expect([thick.boxWidth, thick.boxHeight]).toEqual([plain.boxWidth, plain.boxHeight]);
    expect(places(thick.svg())).toEqual(places(plain.svg()));
    expect(thick.svg()).toContain('<g fill="#c0392b" stroke="#c0392b">');
    expect(thick.svg()).not.toContain('fill="none"');
    // In the font's own units, 1024 to the size: 2% of it on each side.
    const line = (svg?: string) => Number(/stroke-width="([\d.]+)"/.exec(svg ?? "")?.[1]);
    expect(line(thick.svg())).toBeCloseTo(0.04 * 1024, 2);
    expect(thick.frame.y).toBeLessThanOrEqual(plain.frame.y);
    const twice = await textOutlines(setting({ thicken: 2, size: 200 }));
    expect(line(twice?.svg())).toBe(line(thick.svg()));
  });

  it("counts what thickens its letters as ink, and draws no stroke of its own along them", async () => {
    const wide = (fields: Partial<TextSetting>) => textOutlines(setting({ text: "HHHH", width: 20, ...fields }));
    const [plain, thick] = [await wide({}), await wide({ thicken: 10 })];
    if (!plain || !thick) throw new Error("no ink");
    expect(thick.left).toBeLessThanOrEqual(plain.left - 10);
    expect(thick.width).toBeGreaterThanOrEqual(plain.width + 20);
    expect(thick.frame.x).toBe(plain.left - 10);
    const stroked = await textOutlines(setting({ thicken: 1 }), { width: 3, color: "#00ff00", position: "outside" });
    expect(stroked?.svg()).toBe((await textOutlines(setting({ thicken: 1 })))?.svg());
  });

  // Measured in Chromium at 100px in DINish: "AV" kerned spans 106 pixels,
  // and 126 with 10px letter-spacing; "fi" spans 56 as a ligature, 53 as two
  // letters, and 73 spaced.
  it("tracks as letter-spacing does: after each character, the line's last included, kerned but no ligatures", async () => {
    const box = async (fields: Partial<TextSetting>) => (await textOutlines(setting(fields)))?.boxWidth ?? Number.NaN;
    expect(await box({ text: "AV" })).toBeCloseTo(106, 0);
    expect(await box({ text: "AV", tracking: 100 })).toBeCloseTo(126, 0);
    expect(await box({ text: "AV", tracking: -100 })).toBeCloseTo(86, 0);
    expect(await box({ text: "fi" })).toBeCloseTo(56, 0);
    expect(await box({ text: "fi", tracking: 100 })).toBeCloseTo(73, 0);
    expect(await box({ text: "A B", tracking: 100 })).toBeCloseTo((await box({ text: "A B" })) + 30, 3);
    // An accent is no character of its own, but part of the one before it,
    // composed with it (é) or drawn as a glyph of its own (x́).
    for (const text of ["e\u0301", "x\u0301"])
      expect(await box({ text, tracking: 100 })).toBeCloseTo((await box({ text })) + 10, 3);
  });

  it("counts a line's last tracking where it breaks and lines it up", async () => {
    const full = (await textOutlines(setting({ text: "AA AA", tracking: 100 })))?.boxWidth ?? 0;
    expect((await textOutlines(setting({ text: "AA AA", tracking: 100, width: Math.ceil(full) })))?.boxHeight).toBe(
      120,
    );
    expect(
      (await textOutlines(setting({ text: "AA AA", tracking: 100, width: Math.floor(full) - 3 })))?.boxHeight,
    ).toBe(240);
    const left = await textOutlines(setting({ text: "AV", tracking: 200, width: 400 }));
    const right = await textOutlines(setting({ text: "AV", tracking: 200, width: 400, align: "right" }));
    if (!left || !right) throw new Error("no ink");
    expect(right.left - left.left).toBeCloseTo(400 - 146, 0);
  });

  // Measured as the box a browser gives a filter on the same text.
  it("frames a vignette by the text's box, grown to hold its lines, its ink and half the stroke drawn", async () => {
    const boxed = await textOutlines(setting({ width: 600, lineHeight: 2 }));
    expect(boxed?.frame).toEqual({ x: 0, y: 0, width: 600, height: 200 });
    const free = await textOutlines(setting());
    const spilled = await textOutlines(setting({ width: 10 }));
    if (!free || !spilled) throw new Error("no ink");
    expect(spilled.boxWidth).toBe(10);
    expect(spilled.frame.width).toBeCloseTo(free.boxWidth, 3);
    const tall = await textOutlines(setting({ text: "Å", lineHeight: 0.4 }));
    if (!tall) throw new Error("no ink");
    expect(tall.top).toBeLessThan(0);
    expect(tall.frame.y).toBeLessThanOrEqual(tall.top);
    expect(tall.frame.height).toBeGreaterThan(tall.boxHeight);
    for (const [position, half] of [
      ["outside", 30],
      ["center", 15],
    ] as const) {
      const { frame } = (await textOutlines(setting(), { width: 30, color: "#00ff00", position })) ?? {};
      expect(frame?.x).toBe(free.left - half);
      expect(frame && frame.x + frame.width).toBe(free.left + free.width + half);
    }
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

describe("the weights in a font's file", () => {
  it("are its face's own, as each file of Pragma's font is named", async () => {
    for (const each of DEFAULT_FONT_WEIGHTS.named)
      expect(await fontWeights(readFileSync(`web/public/${defaultFontFile(each.weight)}`))).toEqual({ named: [each] });
  });

  it("are the hundreds a variable one reaches, by its instances that change nothing else", async () => {
    const others = [{ tag: "wdth", min: 75, usual: 100, max: 100 }];
    const instances = [
      { name: "Narrow Bold", at: [700, 75] },
      { name: "Fett", at: [700, 100] },
    ];
    const font = variableFont({ weight: { min: 350, usual: 400, max: 700 }, others, instances });
    expect(await fontWeights(font)).toEqual({
      named: [
        { weight: 400, name: "Regular" },
        { weight: 500, name: "Medium" },
        { weight: 600, name: "SemiBold" },
        { weight: 700, name: "Fett" },
      ],
      range: [350, 700],
    });
  });

  it("are unknown for a file that can't be read", async () => {
    expect(await fontWeights(new Uint8Array([1, 2, 3, 4]))).toBeUndefined();
  });
});
