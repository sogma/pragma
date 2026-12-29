// A text layer's glyphs as an SVG of their outlines, laid out as a browser
// lays out a canvas's text layer (docs/protocol.md's "Canvas layers"): the
// one module that imports a font library, reached only through the image
// processor, which draws the SVG. The library loads on first use, as the
// image library does.
//
// Lines break where CSS `white-space: pre-line` breaks them in the text this
// writes: a browser's line breaking covers more scripts, and the reference
// tests in test/e2e/canvasText.spec.ts hold the two together for the cases
// written.
import type { Font, FontCollection } from "fontkit";
import { type FaceWeight, type FontWeights, REGULAR_WEIGHT, weightsOf } from "../protocol/textWeight.ts";
import type { VignetteFrame } from "../protocol/vignette.ts";
import type { StackText } from "./imageProcessor.ts";

type Fontkit = typeof import("fontkit");
let loading: Promise<Fontkit> | undefined;
const load = () => {
  loading ??= import("fontkit");
  return loading;
};

/** A text layer's ink, `width` × `height` pixels with its top left corner
 * at `left`, `top` from the layer's box's, and an SVG of the part in
 * `window`, a box in the same pixels: all of it without one. */
export interface TextOutlines {
  /** Empty space in the layout box counts toward the rotation center. */
  boxWidth: number;
  boxHeight: number;
  /** What a browser takes a filter's box to be: the layout box, grown to hold
   * each line at its font's height, and the ink with half the line drawn
   * along it. */
  frame: VignetteFrame;
  left: number;
  top: number;
  width: number;
  height: number;
  svg(window?: { left: number; top: number; width: number; height: number }): string;
}

/** What a text layer's outlines are laid out from. */
export type TextSetting = Pick<
  StackText,
  "text" | "fonts" | "weight" | "thicken" | "size" | "lineHeight" | "tracking" | "color" | "align" | "width"
>;

/** A stroke along the glyphs' outlines: twice its width centered on them
 * and drawn beneath them for one outside, or its width over them. */
export interface OutlineStroke {
  width: number;
  color: string;
  position: "outside" | "center";
}

interface OutlineLimits {
  shaping: number;
  paths: number;
}

/** The text's outlines, or undefined when it draws no ink. Rejects when no
 * font it names can be read. A thickened text takes no stroke. */
export async function textOutlines(
  setting: TextSetting,
  stroke?: OutlineStroke,
  limits?: OutlineLimits,
): Promise<TextOutlines | undefined> {
  const fontkit = await load();
  const fonts = setting.fonts.flatMap((entry) => {
    const font = readFont(fontkit, entry.data, entry.postscriptName);
    return font ? [varied(font, setting)] : [];
  });
  if (!fonts.length) throw new Error("None of its fonts could be read.");
  return outlines(setting, fonts, stroke, limits);
}

/** The weights the font in a file comes in, undefined for one that can't be
 * read. */
export async function fontWeights(data: Uint8Array): Promise<FontWeights | undefined> {
  const font = readFont(await load(), data);
  try {
    return font && weightsOf([faceWeight(font)]);
  } catch {
    return undefined;
  }
}

// A variable font's weights are named by its instances that change no other
// axis: one of its condensed ones draws other letters than the text is set in.
function faceWeight(font: Font): FaceWeight {
  const weight = font["OS/2"]?.usWeightClass || REGULAR_WEIGHT;
  const name = font.getName("preferredSubfamily") || font.subfamilyName || undefined;
  const { wght, ...others } = font.variationAxes ?? {};
  if (!wght) return { weight, name };
  const instances = Object.entries(font.namedVariations).flatMap(([instance, at]) =>
    at && Object.entries(others).every(([axis, usual]) => at[axis] === usual?.default)
      ? [{ weight: at.wght, name: instance }]
      : [],
  );
  return { weight, name, range: [wght.min, wght.max], instances };
}

// The name picks a face from a collection only: given with a single font,
// the library reads it as a named instance and throws for a font with none.
function readFont(fontkit: Fontkit, data: Uint8Array, postscriptName?: string): Font | undefined {
  try {
    const made: Font | FontCollection = fontkit.create(data);
    if (!("fonts" in made)) return made;
    return made.fonts.find((each) => each.postscriptName === postscriptName) ?? made.fonts[0];
  } catch {
    return undefined;
  }
}

// A variable font at the instance a browser sets the text in: the weight
// asked for, and its optical size at the text's size in pixels.
function varied(font: Font, { size, weight = REGULAR_WEIGHT }: TextSetting): Font {
  const axes = font.variationAxes ?? {};
  const settings: Record<string, number> = {};
  if (axes.wght) settings.wght = clamp(weight, axes.wght.min, axes.wght.max);
  if (axes.opsz) settings.opsz = clamp(size, axes.opsz.min, axes.opsz.max);
  return Object.keys(settings).length ? font.getVariation(settings) : font;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

interface Placed {
  font: Font;
  path: string;
  x: number;
  y: number;
  ink: { left: number; top: number; right: number; bottom: number };
}

// A line wider than its box by less than this still fits: a browser measures
// in sixty-fourths of a pixel.
const FIT = 1 / 64;

function outlines(
  setting: TextSetting,
  fonts: Font[],
  stroke?: OutlineStroke,
  limits?: OutlineLimits,
): TextOutlines | undefined {
  const { size } = setting;
  const spacing = (size * (setting.tracking ?? 0)) / 1000;
  // Wrapping may shape many growing prefixes of a single line. Limit
  // the total work of a preview as well as the length of the input.
  let shaping = 0;
  let pathLength = 0;
  const shape = (line: string) => {
    shaping += line.length;
    if (limits && shaping > limits.shaping) throw new Error("Text layout too complex");
    return shapeLine(line, fonts, size, spacing);
  };
  const lines = layLines(setting.text, (line) => shape(line).width, setting.width);
  const primary = fonts[0];
  const { ascent, descent } = metrics(primary, size);
  const lineHeight = size * setting.lineHeight;
  const shaped = lines.map(shape);
  const boxWidth = setting.width ?? Math.max(0, ...shaped.map((line) => line.width));
  const boxHeight = lines.length * lineHeight;
  // Half of what is drawn along an outline lies on each side of it: twice an
  // outside stroke's width, and twice what the letters are thickened by.
  const thickened = (2 * size * (setting.thicken ?? 0)) / 100;
  const lined = thickened || (stroke ? (stroke.position === "outside" ? 2 * stroke.width : stroke.width) : 0);
  const bounds = { left: 0, top: 0, right: boxWidth, bottom: boxHeight };
  const placed: Placed[] = [];
  shaped.forEach((line, index) => {
    // A line wider than its box starts at the left edge however it is aligned,
    // as CSS sets it.
    const spare = Math.max(0, boxWidth - line.width);
    let x = setting.align === "center" ? spare / 2 : setting.align === "right" ? spare : 0;
    const baseline = Math.floor(index * lineHeight + (lineHeight - (ascent + descent)) / 2) + ascent;
    bounds.left = Math.min(bounds.left, x);
    bounds.top = Math.min(bounds.top, baseline - ascent);
    bounds.right = Math.max(bounds.right, x + line.width);
    bounds.bottom = Math.max(bounds.bottom, baseline + descent);
    for (const run of line.runs) {
      const scale = size / run.font.unitsPerEm;
      run.glyphs.forEach((glyph, n) => {
        const position = run.positions[n];
        const gx = x + position.xOffset * scale;
        const gy = baseline - position.yOffset * scale;
        x += position.xAdvance * scale + run.after[n];
        const path = glyph.path.toSVG();
        pathLength += path.length;
        if (limits && pathLength > limits.paths) throw new Error("Text outlines too large");
        const { bbox } = glyph;
        if (!path || !Number.isFinite(bbox.minX) || bbox.maxX <= bbox.minX) return;
        placed.push({
          font: run.font,
          path,
          x: gx,
          y: gy,
          ink: {
            left: gx + bbox.minX * scale,
            right: gx + bbox.maxX * scale,
            top: gy - bbox.maxY * scale,
            bottom: gy - bbox.minY * scale,
          },
        });
      });
    }
  });
  if (!placed.length) return undefined;
  // The glyphs' ink and `reach` pixels around it, in whole pixels.
  const inked = (reach: number) => ({
    left: Math.floor(Math.min(...placed.map((glyph) => glyph.ink.left)) - reach),
    top: Math.floor(Math.min(...placed.map((glyph) => glyph.ink.top)) - reach),
    right: Math.ceil(Math.max(...placed.map((glyph) => glyph.ink.right)) + reach),
    bottom: Math.ceil(Math.max(...placed.map((glyph) => glyph.ink.bottom)) + reach),
  });
  // A miter reaches out to twice the stroke's width at a sharp corner, past
  // which its join is beveled.
  const { left, top, right, bottom } = inked(2 * lined);
  const width = right - left;
  const height = bottom - top;
  const edge = inked(lined / 2);
  const frame = { x: Math.min(bounds.left, edge.left), y: Math.min(bounds.top, edge.top) };
  const paths = (stroked: boolean) =>
    placed.map((glyph) => {
      const scale = size / glyph.font.unitsPerEm;
      const matrix = `${number(scale)} 0 0 -${number(scale)} ${number(glyph.x)} ${number(glyph.y)}`;
      const line = stroked ? ` stroke-width="${number(lined / scale)}"` : "";
      return `<path transform="matrix(${matrix})" d="${glyph.path}"${line}/>`;
    });
  // A browser strokes a run of text whole, then fills it whole, or the other
  // way round: a glyph's stroke never lies over the fill of one beside it.
  const thick = thickened ? ` stroke="${setting.color}"` : "";
  const fill = `<g fill="${setting.color}"${thick}>${paths(thickened > 0).join("")}</g>`;
  const outline = stroke && !thickened && `<g fill="none" stroke="${stroke.color}">${paths(true).join("")}</g>`;
  const ink = !outline ? fill : stroke.position === "outside" ? outline + fill : fill + outline;
  return {
    boxWidth,
    boxHeight,
    frame: {
      ...frame,
      width: Math.max(bounds.right, edge.right) - frame.x,
      height: Math.max(bounds.bottom, edge.bottom) - frame.y,
    },
    left,
    top,
    width,
    height,
    svg: (window = { left, top, width, height }) =>
      `<svg xmlns="http://www.w3.org/2000/svg" width="${window.width}" height="${window.height}" viewBox="${window.left} ${window.top} ${window.width} ${window.height}">${ink}</svg>`,
  };
}

function number(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

// The ascent and descent a browser places a line's text by, in whole
// pixels: the font's typographic ones where it asks for them, otherwise its
// horizontal header's.
function metrics(font: Font, size: number): { ascent: number; descent: number } {
  const scale = size / font.unitsPerEm;
  const os2 = font["OS/2"];
  const typo = os2?.fsSelection?.useTypoMetrics === true;
  const ascent = typo && os2 ? os2.typoAscender : font.ascent;
  const descent = typo && os2 ? os2.typoDescender : font.descent;
  return { ascent: Math.round(ascent * scale), descent: Math.round(-descent * scale) };
}

interface ShapedLine {
  width: number;
  runs: {
    font: Font;
    glyphs: ReturnType<Font["layout"]>["glyphs"];
    positions: ReturnType<Font["layout"]>["positions"];
    /** The tracking's pixels after each glyph. */
    after: number[];
  }[];
}

// Tracking is CSS letter-spacing: `spacing` pixels after each grapheme
// cluster, the last on a line included, so it counts toward the line's width
// and where it breaks. With any set, a browser drops optional ligatures.
const NO_LIGATURES = { liga: false, clig: false };
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

// A line set in the first font that has each character, a space or a mark
// staying in the font before it, as a browser falls back font by font.
function shapeLine(line: string, fonts: Font[], size: number, spacing: number): ShapedLine {
  const runs: { font: Font; text: string }[] = [];
  for (const char of line) {
    const last = runs.at(-1);
    const font =
      last && JOINS.test(char)
        ? last.font
        : (fonts.find((each) => each.hasGlyphForCodePoint(char.codePointAt(0) ?? 0)) ?? fonts[0]);
    if (last?.font === font) last.text += char;
    else runs.push({ font, text: char });
  }
  let width = 0;
  const shaped = runs.map(({ font, text }) => {
    const run = font.layout(text, spacing ? NO_LIGATURES : undefined);
    const after = spacing ? clusterEnds(run.glyphs).map((end) => (end ? spacing : 0)) : run.glyphs.map(() => 0);
    width += run.positions.reduce((sum, position) => sum + position.xAdvance, 0) * (size / font.unitsPerEm);
    width += after.reduce((sum, each) => sum + each, 0);
    return { font, glyphs: run.glyphs, positions: run.positions, after };
  });
  return { width, runs: shaped };
}

// Whether each glyph ends a grapheme cluster of the code points the glyphs
// were shaped from, not of the text: a font may compose a letter and its
// accent into one character. A glyph shaped from none, as a part of a
// character drawn in two, belongs to the one before it.
function clusterEnds(glyphs: ReturnType<Font["layout"]>["glyphs"]): boolean[] {
  const shaped = glyphs.map((glyph) => String.fromCodePoint(...glyph.codePoints)).join("");
  const ends = new Set<number>();
  let count = 0;
  for (const { segment } of graphemes.segment(shaped)) {
    count += [...segment].length;
    ends.add(count);
  }
  let at = 0;
  return glyphs.map((glyph, n) => {
    at += glyph.codePoints.length;
    const next = glyphs[n + 1];
    return ends.has(at) && !(next && next.codePoints.length === 0);
  });
}

const JOINS = /[\s\p{M}\u200c\u200d]/u;

/** The lines `text` is set in as CSS `white-space: pre-line` sets it: a line
 * per line of the text, runs of spaces as one and none at a line's ends,
 * and within `width`, when set, a line breaking where the next word would
 * overrun it. A line feed ending the text starts no line. */
export function layLines(text: string, measure: (line: string) => number, width?: number): string[] {
  if (text === "") return [];
  const paragraphs = text.replace(/\r\n?/g, "\n").split("\n");
  if (paragraphs.length > 1 && paragraphs.at(-1) === "") paragraphs.pop();
  return paragraphs.flatMap((paragraph) => {
    const collapsed = paragraph.replace(/[ \t]+/g, " ").trim();
    if (width === undefined) return [collapsed];
    const lines: string[] = [];
    let line = "";
    for (const piece of pieces(collapsed)) {
      const candidate = line + piece;
      if (line && measure(candidate.trimEnd()) > width + FIT) {
        lines.push(line.trimEnd());
        line = piece;
      } else {
        line = candidate;
      }
    }
    lines.push(line.trimEnd());
    return lines;
  });
}

const IDEOGRAPH = /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\u{20000}-\u{3134f}]/u;
const DASH = /[-\u2010\u2013\u2014]/;
const LETTER = /\p{L}/u;

// A line of text cut where a line may break: after a space, after a hyphen
// or dash between letters, and on either side of an ideograph.
function pieces(line: string): string[] {
  const chars = [...line];
  const out: string[] = [];
  let current = "";
  chars.forEach((char, index) => {
    if (IDEOGRAPH.test(char) && current && !current.endsWith(" ")) {
      out.push(current);
      current = "";
    }
    current += char;
    const next = chars[index + 1];
    if (next === undefined) return;
    const breaks =
      char === " " ||
      (DASH.test(char) && LETTER.test(chars[index - 1] ?? "") && LETTER.test(next)) ||
      (IDEOGRAPH.test(char) && next !== " ");
    if (breaks) {
      out.push(current);
      current = "";
    }
  });
  if (current) out.push(current);
  return out;
}
