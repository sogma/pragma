// Pragma's own looks, which a player shows its picture through and a
// canvas's LUT layer names (docs/protocol.md's "Canvas layers"): black and
// whites, each a mix of red, green and blue, so a color matrix draws one
// exactly where no LUT can be looked up.
import { type Lut, UNIT_DOMAIN } from "./lutFile.ts";

/** The looks Pragma draws by formula, by the name a stored choice or a file
 * keeps. */
export type LutName = "panchromatic" | "orthochromatic";

/** The looks the Looks menu lists, in its order, each by the name it shows. */
export const LOOKS: readonly { lut: LutName; label: string }[] = [
  { lut: "panchromatic", label: "Panchromatic" },
  { lut: "orthochromatic", label: "Orthochromatic" },
];

/** The share of a color's red, green and blue its gray takes. */
export type GrayMix = readonly [red: number, green: number, blue: number];

// Panchromatic film sees every color. Orthochromatic film is blind to red,
// so reds print dark.
export const PANCHROMATIC_MIX: GrayMix = [0.21, 0.72, 0.07];
export const ORTHOCHROMATIC_MIX: GrayMix = [0, 0.6, 0.4];

const MIXES: Record<LutName, GrayMix> = {
  panchromatic: PANCHROMATIC_MIX,
  orthochromatic: ORTHOCHROMATIC_MIX,
};

/** Whether `lut` names one of those looks, rather than a LUT file. */
export function isBuiltInLook(lut: string): lut is LutName {
  return Object.hasOwn(MIXES, lut);
}

/** A black and white: each color to its `mix` of red, green and blue, in
 * all three channels. */
export function grayLut(mix: GrayMix, size = 33): Lut {
  const table = new Float32Array(size ** 3 * 3);
  const step = 1 / (size - 1);
  let at = 0;
  for (let blue = 0; blue < size; blue++) {
    for (let green = 0; green < size; green++) {
      for (let red = 0; red < size; red++) {
        const gray = (mix[0] * red + mix[1] * green + mix[2] * blue) * step;
        table.fill(gray, at, at + 3);
        at += 3;
      }
    }
  }
  return { size, table, domainMin: UNIT_DOMAIN.min, domainMax: UNIT_DOMAIN.max };
}

/** One of Pragma's looks as a color matrix: one row a channel, its red,
 * green and blue shares, then what is added. */
export function lookMatrix(name: LutName): number[][] {
  const [red, green, blue] = MIXES[name];
  return [0, 1, 2].map(() => [red, green, blue, 0]);
}

/** One of Pragma's looks as a LUT. */
export function lookLut(name: LutName): Lut {
  return grayLut(MIXES[name]);
}
