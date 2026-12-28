import type { InlineImageMediaType, RasterImageMediaType } from "../protocol/types.ts";

/** What a picture made from another is encoded as: a photo stays a JPEG, a
 * WebP or an AVIF becomes a WebP, a type a model takes; anything else becomes
 * a PNG, which keeps clear parts clear, a GIF's included. */
export function keptType(from: RasterImageMediaType): InlineImageMediaType {
  if (from === "image/jpeg") return "image/jpeg";
  return from === "image/webp" || from === "image/avif" ? "image/webp" : "image/png";
}
