// How heavy a canvas's text is drawn (docs/protocol.md's "Canvas layers"): the
// weight of its font it is set in, by CSS's own matching, and how much its
// letters are thickened past that. The picture, the editor and the Weight menu
// must agree on both, or a pick would save as another weight than it showed.

import type { StrokePosition } from "./canvasFile.ts";
import { wordsOf } from "./canvasObject.ts";

/** How heavy a text layer's letters are. */
export interface TextWeight {
  /** As CSS counts one; absent is 400. */
  weight?: number;
  /** The percent of the text's size its letters grow by on each side, moving
   * nothing; absent is 0. */
  thicken?: number;
}

export const REGULAR_WEIGHT = 400;
export const WEIGHT_LIMITS = { weight: { min: 1, max: 1000 }, thicken: { min: 0, max: 10 } } as const;

const WHOLE = /^\d+$/;
const DECIMAL = /^(?:\d+(?:\.\d*)?|\.\d+)$/;

/** The weight, then how much the letters are thickened. A value out of range
 * is refused. */
export function parseWeight(text: string): TextWeight | undefined {
  const [first, second = "0", ...rest] = wordsOf(text);
  const [weight, thicken] = [Number(first), Number(second)];
  if (rest.length || !WHOLE.test(first) || !DECIMAL.test(second)) return undefined;
  if (weight < WEIGHT_LIMITS.weight.min || weight > WEIGHT_LIMITS.weight.max) return undefined;
  if (thicken > WEIGHT_LIMITS.thicken.max) return undefined;
  return { ...(weight === REGULAR_WEIGHT ? {} : { weight }), ...(thicken ? { thicken } : {}) };
}

/** Undefined for a text at 400 with nothing added, which the file leaves out. */
export function weightValue({ weight = REGULAR_WEIGHT, thicken }: TextWeight): string | undefined {
  if (thicken) return `${weight} ${Math.round(thicken * 1000) / 1000}`;
  return weight === REGULAR_WEIGHT ? undefined : String(weight);
}

/** A weight of a font and what the font calls it: "SemiBold", "Heavy". */
export interface FontWeight {
  weight: number;
  name: string;
}

/** The weights a font comes in. */
export interface FontWeights {
  /** Those to pick from, lightest first: one for each of its faces, or each
   * hundred a variable font reaches. */
  named: readonly FontWeight[];
  /** The ends of a variable font, which draws every weight between them. */
  range?: readonly [min: number, max: number];
}

/** What a font file says of one face: its weight, what the face is called
 * beside its family, and for a variable one its ends and the weights it names. */
export interface FaceWeight {
  weight: number;
  name?: string;
  range?: readonly [min: number, max: number];
  instances?: readonly FontWeight[];
}

/** Pragma's own font, which text is set in where its layer names no other, and
 * in which any letter its own font lacks is. */
export const DEFAULT_FONT_WEIGHTS: FontWeights = {
  named: [
    { weight: 300, name: "Light" },
    { weight: 400, name: "Regular" },
    { weight: 500, name: "Medium" },
    { weight: 600, name: "SemiBold" },
    { weight: 700, name: "Bold" },
    { weight: 800, name: "Heavy" },
    { weight: 900, name: "Black" },
  ],
};

/** The file of that font's face for text at `weight`, from the folder the
 * interface is served from. */
export function defaultFontFile(weight = REGULAR_WEIGHT): string {
  return `fonts/dinish/DINish-${weightName(DEFAULT_FONT_WEIGHTS, weight)}.woff2`;
}

const USUAL_NAMES = [
  ...["Thin", "ExtraLight", "Light", "Regular", "Medium"],
  ...["SemiBold", "Bold", "ExtraBold", "Black", "ExtraBlack"],
];
const usualName = (weight: number): string => USUAL_NAMES[weight / 100 - 1] ?? String(weight);
const HUNDREDS = USUAL_NAMES.map((_, i) => (i + 1) * 100);

/** The weights a family's faces come in, two of one weight taken as one. A
 * variable face's ends count only where a hundred lies between them: some old
 * fonts number their weights in a scale of their own. */
export function weightsOf(faces: readonly FaceWeight[]): FontWeights {
  const names = new Map<number, string>();
  let range: FontWeights["range"];
  for (const { weight, name, range: ends, instances } of faces) {
    const reached = ends ? HUNDREDS.filter((each) => each >= ends[0] && each <= ends[1]) : [];
    if (reached.length) range ??= ends;
    const own = (each: number) => instances?.find((instance) => instance.weight === each)?.name;
    for (const each of reached) if (!names.has(each)) names.set(each, own(each) ?? usualName(each));
    if (!reached.length && !names.has(weight)) names.set(weight, name ?? usualName(weight));
  }
  const named = [...names].map(([weight, name]) => ({ weight, name })).sort((a, b) => a.weight - b.weight);
  return { named, ...(range ? { range } : {}) };
}

/** Where a face of weight `has` comes in the order CSS tries a family's faces
 * in for text at `wanted`, the least first: from 400 to 500 the heavier ones up
 * to 500, then the lighter ones; under 400 the lighter ones; over 500 the
 * heavier ones. */
export function weightRank(has: number, wanted: number): number {
  const away = Math.abs(has - wanted);
  const heavier = has > wanted;
  if (!away || (heavier && wanted >= 400 && has <= 500)) return away;
  return away + (heavier === wanted > 500 ? 1000 : 2000);
}

/** The weight `font` draws text at `wanted` in. */
export function drawnWeight({ named, range }: FontWeights, wanted = REGULAR_WEIGHT): number {
  const within = range && Math.min(range[1], Math.max(range[0], wanted));
  const has = [...(within === undefined ? [] : [within]), ...named.map(({ weight }) => weight)];
  return has.sort((a, b) => weightRank(a, wanted) - weightRank(b, wanted))[0] ?? REGULAR_WEIGHT;
}

/** What `font` calls the weight it draws text at `wanted` in. */
export function weightName(font: FontWeights, wanted?: number): string {
  const drawn = drawnWeight(font, wanted);
  return font.named.find(({ weight }) => weight === drawn)?.name ?? usualName(drawn);
}

/** Whether a text's stroke is drawn along its letters' outlines. One inside
 * isn't, nor any on a thickened text: CSS lines a letter once, and there the
 * line is the thickening. Those go around the drawn text, as an image's do. */
export const linesLetters = <Stroke extends { position: StrokePosition }>(
  stroke: Stroke,
  { thicken }: TextWeight,
): stroke is Stroke & { position: Exclude<StrokePosition, "inside"> } => stroke.position !== "inside" && !thicken;
