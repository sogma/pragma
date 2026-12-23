// A PDF the user adds to an assistant turn, from the space or from outside it,
// is read for its text once, as the turn is sent, and the thread keeps that
// text as Markdown with a heading for each page, never the PDF. Every later
// turn hands the model the text again, as it does any text file the thread
// keeps.
import { CHAT_TEXT_MAX_BYTES, chatPdfTextName } from "../protocol/chatFiles.ts";
import { PdfPasswordError, type PdfText, pdfTextReader } from "./pdfText.ts";
import { keepChatFile } from "./threads.ts";

/** How long one PDF may take to read. */
export const PDF_READ_MS = 30_000;

/** A PDF the assistant can't read, its message said to the user. */
export class UnreadablePdf extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnreadablePdf";
  }
}

const encoder = new TextEncoder();

// Room under the thread's cap for the line saying where the text stops.
const CLOSING_BYTES = 200;

/** The text of the PDF `data`, as the thread keeps it. Rejects with an
 * UnreadablePdf naming the PDF by `name`, and with the reason once `signal`
 * aborts. `readMs` is for tests. */
export async function pdfAsMarkdown(
  data: Uint8Array,
  name: string,
  signal: AbortSignal,
  readMs = PDF_READ_MS,
): Promise<string> {
  const limit = AbortSignal.timeout(readMs);
  let read: PdfText;
  try {
    read = await pdfTextReader().read(data, {
      maxChars: CHAT_TEXT_MAX_BYTES,
      signal: AbortSignal.any([signal, limit]),
    });
  } catch (error) {
    if (signal.aborted) throw error;
    if (limit.aborted) throw new UnreadablePdf(`"${name}" took too long to read.`);
    if (error instanceof PdfPasswordError) {
      throw new UnreadablePdf(`"${name}" opens only with a password, so the assistant can't read it.`);
    }
    throw new UnreadablePdf(`"${name}" couldn't be read as a PDF: ${(error as Error).message}`);
  }
  const pages = read.pages.map(tidy);
  if (!pages.some((page) => /[\p{L}\p{N}]/u.test(page))) {
    throw new UnreadablePdf(`"${name}" has no text to read: its pages may be scanned pictures.`);
  }
  return markdownOf(pages, read.pageCount);
}

/** Reads a PDF and keeps its text with the thread, resolving with the name
 * the text took there. */
export async function keepChatPdf(
  spaceRoot: string,
  thread: string,
  name: string,
  data: Uint8Array,
  signal: AbortSignal,
  sandboxId?: string,
): Promise<string> {
  const markdown = await pdfAsMarkdown(data, name, signal);
  return keepChatFile(spaceRoot, thread, chatPdfTextName(name), encoder.encode(markdown), sandboxId);
}

// A page's text without control characters, trailing spaces or runs of
// blank lines.
function tidy(text: string): string {
  return text
    .replace(/\p{Cc}/gu, (control) => (control === "\n" || control === "\t" ? control : ""))
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// The pages under their headings, as many as fit the thread's cap on a text
// file, the last cut within itself when even the first doesn't fit.
function markdownOf(pages: readonly string[], pageCount: number): string {
  const budget = CHAT_TEXT_MAX_BYTES - CLOSING_BYTES;
  const sections: string[] = [];
  let bytes = 0;
  let cut = false;
  for (const [at, page] of pages.entries()) {
    const section = `## Page ${at + 1}\n\n${page || "(No text on this page: it may be a scanned picture.)"}`;
    const size = encoder.encode(section).length + 2;
    if (bytes + size > budget) {
      if (sections.length === 0) sections.push(cutToBytes(section, budget));
      cut = true;
      break;
    }
    sections.push(section);
    bytes += size;
  }
  if (cut || sections.length < pageCount) {
    sections.push(`(The text stops here, on page ${sections.length} of ${pageCount}.)`);
  }
  return `${sections.join("\n\n")}\n`;
}

function cutToBytes(text: string, bytes: number): string {
  return new TextDecoder().decode(encoder.encode(text).slice(0, bytes)).replace(/�$/, "");
}
