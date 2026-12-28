// The `media` pins of a node that changes media. Each carries an image, a clip
// or a sound, whichever the node's own setting says, so a wire still joins two
// pins of one type.

/** The pin media comes in on, and the one it leaves by. */
export const MEDIA_PORT = "media";

/** What a node's `media` pins carry, by the port type it is. */
export const MEDIA_KIND_KEY = "mediaKind";

export type MediaKind = "image" | "video" | "audio";

/** The kinds a type's `media` pins can carry, a new node's first. */
export type MediaKinds = readonly [MediaKind, ...MediaKind[]];

/** What a node's `media` pins carry. A kind its type can't take reads as a new
 * node's, so a wire of that kind shows as the mismatch it is. */
export function mediaKindOf(kinds: MediaKinds, config: Readonly<Record<string, unknown>>): MediaKind {
  return kinds.find((kind) => kind === config[MEDIA_KIND_KEY]) ?? kinds[0];
}
