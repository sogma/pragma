// The files a chat keeps besides its log: the images made in it and the files
// a writer adds to a turn from outside the space. A chat keeps a raster
// image, which the copilot looks at, or a text file it reads: Markdown, plain
// text, CSV or HTML. Read alike by the host that keeps one and the composer
// that refuses any other kind before it is sent.
import { rasterImageMediaTypeForPath } from "./types.ts";

const TEXT_MEDIA_TYPES: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".html": "text/html",
};

/** The most bytes a chat keeps of one image a writer adds. */
export const CHAT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** The most bytes a chat keeps of one text file a writer adds. */
export const CHAT_TEXT_MAX_BYTES = 2 * 1024 * 1024;

/** The most things one turn carries. */
export const CHAT_ATTACHMENTS_MAX = 20;

/** What the composer says to a file of a kind no chat keeps. */
export const CHAT_FILE_KINDS = "an image, or a .md, .txt, .csv or .html file";

function textMediaType(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? undefined : TEXT_MEDIA_TYPES[name.slice(dot).toLowerCase()];
}

/** Whether a chat keeps a file of this name as text, for the copilot to
 * read. */
export function isChatTextFile(name: string): boolean {
  return textMediaType(name) !== undefined;
}

/** The media type a chat keeps a file of this name as, or undefined for a
 * kind it keeps none of. */
export function chatFileMediaType(name: string): string | undefined {
  return rasterImageMediaTypeForPath(name) ?? textMediaType(name);
}

/** The most bytes a chat keeps of a file of this name. */
export function chatFileMaxBytes(name: string): number {
  return isChatTextFile(name) ? CHAT_TEXT_MAX_BYTES : CHAT_IMAGE_MAX_BYTES;
}
