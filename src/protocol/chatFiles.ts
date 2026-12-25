// The files a thread keeps besides its log: the images made in it and the files
// a user adds to a turn from outside the space. A thread keeps a raster
// image, which the assistant looks at, or a text file it reads: Markdown, plain
// text, CSV or HTML. Read alike by the host that keeps one and the composer
// that refuses any other kind before it is sent.
//
// A PDF is taken too, from the space or from outside it, and kept as its text.
import type { ChatRequestBody } from "./api.ts";
import { pdfMediaTypeForPath, rasterImageMediaTypeForPath } from "./types.ts";

const TEXT_MEDIA_TYPES: Record<string, string> = {
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".html": "text/html",
};

/** The most bytes a thread keeps of one image a user adds. */
export const CHAT_IMAGE_MAX_BYTES = 20 * 1024 * 1024;

/** ACP carries every image in one JSON message. Bound the decoded total
 * before preparing the copies for the model. */
export const CHAT_TURN_IMAGE_MAX_BYTES = 32 * 1024 * 1024;

export function chatTurnImageMaxBytes(agent: ChatRequestBody["agent"]): number {
  return agent === "antigravity" ? 30 * 1024 * 1024 : CHAT_TURN_IMAGE_MAX_BYTES;
}

// Additional prompt blocks can turn a local slash command into a model request.
export function isAgentCommand(message: string): boolean {
  return /^\s*\/[\w:-]+(?:\s|$)/.test(message);
}

/** The most bytes a thread keeps of one text file a user adds. */
export const CHAT_TEXT_MAX_BYTES = 2 * 1024 * 1024;

/** The most bytes of a PDF a user adds that are read for its text. */
export const CHAT_PDF_MAX_BYTES = 32 * 1024 * 1024;

/** The most things one turn carries. */
export const CHAT_ATTACHMENTS_MAX = 20;

/** What the composer says to a file of a kind the assistant doesn't take. */
export const CHAT_FILE_KINDS = "an image, a PDF, or a .md, .txt, .csv or .html file";

function textMediaType(name: string): string | undefined {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? undefined : TEXT_MEDIA_TYPES[name.slice(dot).toLowerCase()];
}

/** Whether a thread keeps a file of this name as text, for the assistant to
 * read. */
export function isChatTextFile(name: string): boolean {
  return textMediaType(name) !== undefined;
}

/** The media type a thread keeps a file of this name as, or undefined for a
 * kind it keeps none of. */
export function chatFileMediaType(name: string): string | undefined {
  return rasterImageMediaTypeForPath(name) ?? textMediaType(name);
}

/** Whether a file of this name is a PDF, which a thread keeps as its text. */
export function isChatPdf(name: string): boolean {
  return pdfMediaTypeForPath(name) !== undefined;
}

/** Whether the assistant takes a file of this name from outside the space:
 * one a thread keeps, or a PDF. */
export function isChatUpload(name: string): boolean {
  return chatFileMediaType(name) !== undefined || isChatPdf(name);
}

/** The most bytes the assistant takes of a file of this name. */
export function chatFileMaxBytes(name: string): number {
  if (isChatPdf(name)) return CHAT_PDF_MAX_BYTES;
  return isChatTextFile(name) ? CHAT_TEXT_MAX_BYTES : CHAT_IMAGE_MAX_BYTES;
}

/** The name a thread keeps a PDF's text under, the PDF's own with `.md`. */
export function chatPdfTextName(name: string): string {
  return `${name}.md`;
}
