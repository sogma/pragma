// The regions a writer selects on a picture they add to a copilot turn: each
// a box in fractions of the picture as it shows, its orientation applied, and
// an optional label. The prompt names a region by its mention, the label
// folded to lowercase letters, digits and underscores, as `@image_1` is.
//
// Read alike by the composer that writes the mentions and the host that
// draws and cuts the regions for the model.

/** A region's box: `[x, y, width, height]`, each a fraction of the
 * picture's width or height, from its top left corner. */
export type RegionBox = readonly [number, number, number, number];

export interface PictureRegion {
  /** What the writer called it; left out, it goes by its number. */
  label?: string;
  box: RegionBox;
}

/** The most regions one picture carries. */
export const PICTURE_REGIONS_MAX = 8;

/** The most characters a region's label holds. */
export const REGION_LABEL_MAX = 60;

const inUnit = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

// A box may end a hair past an edge, as fractions add up.
const SLACK = 1e-6;

/** Whether `value` is a box inside the picture with some area. */
export function isRegionBox(value: unknown): value is RegionBox {
  if (!Array.isArray(value) || value.length !== 4 || !value.every(inUnit)) return false;
  const [x, y, width, height] = value;
  return width > 0 && height > 0 && x + width <= 1 + SLACK && y + height <= 1 + SLACK;
}

/** Whether `value` lists a picture's regions: at most PICTURE_REGIONS_MAX,
 * each a box and, when it has one, a label of some text. */
export function isPictureRegions(value: unknown): value is PictureRegion[] {
  if (!Array.isArray(value) || value.length > PICTURE_REGIONS_MAX) return false;
  return value.every((region: unknown) => {
    if (typeof region !== "object" || region === null || Array.isArray(region)) return false;
    const { label, box, ...rest } = region as Record<string, unknown>;
    if (Object.keys(rest).length > 0 || !isRegionBox(box)) return false;
    return label === undefined || (typeof label === "string" && label.length <= REGION_LABEL_MAX);
  });
}

// A label folded to what a mention may hold: accents dropped, lowercase,
// every other run of characters one underscore, none at either end.
function mentionStem(label: string | undefined): string {
  return (label ?? "")
    .normalize("NFD")
    .replace(/\p{Mn}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Each region's mention, without its @, across a turn's pictures in order:
 * its label folded, or `region_<n>` for one with none, `n` its place among
 * all of the turn's regions. A mention an earlier region took gets `_2`,
 * `_3` and on. */
export function regionMentions(pictures: readonly (readonly PictureRegion[] | undefined)[]): string[][] {
  const taken = new Set<string>();
  let place = 0;
  return pictures.map((regions = []) =>
    regions.map((region) => {
      place += 1;
      const stem = mentionStem(region.label) || `region_${place}`;
      let mention = stem;
      for (let count = 2; taken.has(mention); count++) mention = `${stem}_${count}`;
      taken.add(mention);
      return mention;
    }),
  );
}
