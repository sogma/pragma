// Where an `<img>` on a card loads a picture from. A file comes through the
// raw route, by the digest it was read with, so a changed one is a new
// address and the page never holds its bytes itself.
import type { PickedImagePayload } from "../../src/protocol/api.ts";
import { isMediaStep, type MediaGraph } from "../../src/protocol/mediaValue.ts";
import { type FlowReadResult, rawFileUrl } from "../core/apiClient.ts";
import { treePath } from "../core/paths.ts";

export const dataUrlOf = ({ mediaType, data }: PickedImagePayload): string => `data:${mediaType};base64,${data}`;

/** The picture an image pin carries, undefined for one still to be drawn. */
export const imageUrl = (image: MediaGraph): string | undefined => sourceUrl(image, image.id);

/** One of the pictures it is made from, undefined for a step. */
export function sourceUrl({ parts, files }: MediaGraph, id: string): string | undefined {
  const part = parts[id];
  if (isMediaStep(part)) return undefined;
  if (part.data !== undefined) return dataUrlOf({ mediaType: part.mediaType, data: part.data });
  const file = files.find((each) => each.id === id);
  return file && rawFileUrl(treePath(file.path), id);
}

/** The picture a granted read found at `path`, spelled as the tree does. */
export function readUrl(path: string, read: Extract<FlowReadResult, { kind: "image" }>): string {
  return "data" in read ? dataUrlOf(read) : rawFileUrl(path, read.digest);
}
