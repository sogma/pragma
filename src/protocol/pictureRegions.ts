// The pictures a user adds to an assistant turn, and the regions they select
// on one: each a box in fractions of the picture as it shows, its orientation
// applied, and an optional label. The prompt names a picture `@image_1`, and
// a region by its mention, the label folded to lowercase letters, digits and
// underscores.
//
// Read alike by the composer that writes the mentions and the host that
// draws and cuts the regions for the model.
import { parseRootedPath } from "./rootedPath.ts";
import { isPictureFile, rasterImageMediaTypeForPath } from "./types.ts";

/** A region's box: `[x, y, width, height]`, each a fraction of the
 * picture's width or height, from its top left corner. */
export type RegionBox = readonly [number, number, number, number];

export interface PictureRegion {
  /** What the user called it; left out, it goes by its number. */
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

/** A turn's attachment, as far as its mentions go: an entry by its path, a
 * folder said so, or a file the thread keeps by its name. */
export interface MentionedAttachment {
  path?: string;
  folder?: true;
  file?: string;
  regions?: readonly PictureRegion[];
}

/** A picture's mentions, without their @. */
export interface PictureMentions {
  /** `image_<n>`, `n` its place among the turn's pictures. */
  image: string;
  /** Each of its regions', in order. */
  regions: string[];
}

/** Whether an attachment is a picture the model is shown: a raster image's
 * file, or a canvas in the space as its flattened picture, never a folder. */
export function isPictureAttachment(attached: MentionedAttachment): boolean {
  if (attached.folder === true) return false;
  if (attached.file !== undefined) return rasterImageMediaTypeForPath(attached.file) !== undefined;
  if (attached.path === undefined) return false;
  try {
    return isPictureFile(parseRootedPath(attached.path));
  } catch {
    return false;
  }
}

/** The mentions a turn's attachments go by, in order, or undefined for one
 * that isn't a picture. A region's is its label folded, or `region_<n>` for
 * one with none, `n` its place among all of the turn's regions. One a
 * picture or an earlier region took gets `_2`, `_3` and on. */
export function attachmentMentions(attached: readonly MentionedAttachment[]): (PictureMentions | undefined)[] {
  let pictures = 0;
  const images = attached.map((each) => (isPictureAttachment(each) ? `image_${++pictures}` : undefined));
  const taken = new Set(images.filter((image) => image !== undefined));
  let place = 0;
  return attached.map((each, at) => {
    const image = images[at];
    if (image === undefined) return undefined;
    const regions = (each.regions ?? []).map((region) => {
      place += 1;
      const stem = mentionStem(region.label) || `region_${place}`;
      let mention = stem;
      for (let count = 2; taken.has(mention); count++) mention = `${stem}_${count}`;
      taken.add(mention);
      return mention;
    });
    return { image, regions };
  });
}
