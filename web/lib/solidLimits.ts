// How finely a shape is made solid, and when there is too much in it. Apart
// from the code that makes one, which loads only with the first.

/** The size to give a text's letters, and the least and the most to give the
 * longer side of an image, for a mesh as fine as either is drawn. */
export const TEXT_UNITS = 380;
export const IMAGE_UNITS = { least: 1000, most: 2700 } as const;
/** The widest bevel a mesh can take. */
export const WIDEST_BEVEL = 64;

/** A shape has too much in it to make solid. */
export class TooDetailed extends Error {}
