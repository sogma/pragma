// The Weight menu of a canvas's text: the weights its font comes in, each named
// in itself, over a slider that thickens the letters past them.
import {
  drawnWeight,
  type FontWeights,
  REGULAR_WEIGHT,
  type TextWeight,
  weightName,
} from "../../src/protocol/textWeight.ts";
import { el, must } from "./dom.ts";
import { type PickerMenu, setPickerName } from "./picker.ts";

// Where the slider stops, in percent. Past the last, the letters of most fonts
// close up.
const STOPS = [0, 0.5, 1, 1.5, 2, 2.5, 3];

/** How much letters are thickened, in words. */
export const thickenWords = (thicken = 0): string => (thicken ? `${Number(thicken.toFixed(2))}%` : "Off");

export interface WeightMenuOptions {
  /** The text as it was when the menu opened. */
  layer: TextWeight;
  font: FontWeights;
  /** The CSS font-family list the text is drawn in. */
  family: string;
  /** Draws the change without saving it, until `cancel` draws what is saved. */
  preview(change: TextWeight): void;
  cancel(): void;
  change(change: TextWeight): void;
}

export function weightMenu({ layer, font, family, preview, cancel, change }: WeightMenuOptions): PickerMenu {
  const drawn = drawnWeight(font, layer.weight);
  // A variable font draws any weight between its ends. One the file sets
  // between the ones listed has a row of its own.
  const listed = font.named.some(({ weight }) => weight === drawn);
  const weights = [...font.named, ...(listed ? [] : [{ weight: drawn, name: weightName(font, drawn) }])];
  const inWeight = (weight: number): TextWeight => ({ weight: weight === REGULAR_WEIGHT ? undefined : weight });
  const thickened = (value: string): TextWeight => ({ thicken: Number(value) || undefined });
  const { thicken = 0 } = layer;
  const stops = [...new Set([...STOPS, thicken])].sort((a, b) => a - b);
  return {
    ariaLabel: "Weight",
    items: () =>
      weights
        .toSorted((a, b) => a.weight - b.weight)
        .map(({ weight, name }) => ({
          label: name,
          font: family,
          style: { "font-weight": String(weight) },
          checked: () => weight === drawn,
          preview: { show: () => preview(inWeight(weight)), end: cancel },
          // The one checked may stand for a weight the font lacks, which
          // another font might have.
          run: () => {
            if (weight !== drawn) change(inWeight(weight));
          },
        })),
    slider: {
      label: "Thicken",
      stops: stops.map((stop) => ({ value: String(stop), label: thickenWords(stop) })),
      value: String(thicken),
      preview: { show: (value) => preview(thickened(value)), end: cancel },
      change: (value) => change(thickened(value)),
    },
  };
}

/** Names on its picker the weight a text is drawn in and what it is thickened
 * by. */
export function showWeight(button: HTMLElement, font: FontWeights, { weight, thicken }: TextWeight): void {
  const name = weightName(font, weight);
  setPickerName(button, name);
  if (thicken) {
    must(".picker-name", button).append(" ", el("span", "canvas-weight-thicken", `+${thickenWords(thicken)}`));
  }
  button.setAttribute("aria-label", `Weight: ${name}${thicken ? `, thickened ${thickenWords(thicken)}` : ""}`);
}
