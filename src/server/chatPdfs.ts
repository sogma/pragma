// An attachment keeps a snapshot with its thread. Reads of a focused PDF
// must still resolve the file and check its version on every request.
import path from "node:path";
import { CHAT_PDF_MAX_BYTES, CHAT_TEXT_MAX_BYTES, chatPdfTextName, isChatPdf } from "../protocol/chatFiles.ts";
import { CHAT_ANSWER_LIMIT } from "./assistantReading.ts";
import { passageWithDefaults, type TextPassage, textPassage } from "./chatAttachments.ts";
import { contentFiles } from "./contentFiles.ts";
import { isClosedLibraryPath } from "./libraries.ts";
import { PdfPasswordError, type PdfText, pdfTextReader } from "./pdfText.ts";
import { resolveRootedPath } from "./rootedFiles.ts";
import { keepChatFile } from "./threads.ts";
import { contentViewVersion } from "./workArea/contentView.ts";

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
const PAGE_BREAK = "\n\n";

interface ChatPdf {
  text: string;
  pageEnds: number[];
  page?: number;
  pageCount: number;
  clippedPage: boolean;
}

// Bound both large documents and many small page reads. Only completed
// extractions are shared: a pending job belongs to its turn's abort signal.
const CACHE_CHARS = 8 * 1024 * 1024;
const CACHE_ENTRIES = 64;
const recent = new Map<string, ChatPdf>();
let retained = 0;

function cached(key: string) {
  const pdf = recent.get(key);
  if (pdf) {
    recent.delete(key);
    recent.set(key, pdf);
  }
  return pdf;
}

function remember(key: string, pdf: ChatPdf) {
  if (recent.has(key)) return;
  recent.set(key, pdf);
  retained += pdf.text.length;
  for (const [oldest, entry] of recent) {
    if (recent.size <= CACHE_ENTRIES && retained <= CACHE_CHARS) break;
    recent.delete(oldest);
    retained -= entry.text.length;
  }
}

export function pdfSizeProblem(name: string, size: number): string | undefined {
  if (size > CHAT_PDF_MAX_BYTES) {
    return `"${name}" is over the ${CHAT_PDF_MAX_BYTES / (1024 * 1024)} MB the assistant takes of a PDF.`;
  }
}

// Bind the read to the file on screen. Resolve it again even for a cached
// page, since a library can close or move between calls in one reply.
export function currentPdfReader(spaceRoot: string, address: string, expected: string) {
  const filePath = path.resolve(expected);
  const name = path.basename(filePath);
  const unavailable = new UnreadablePdf("The open PDF is unavailable.");
  function version() {
    if (isClosedLibraryPath(spaceRoot, address)) throw unavailable;
    const resolved = resolveRootedPath(spaceRoot, address, "read");
    if (resolved.filePath !== filePath || !isChatPdf(resolved.rooted.path)) throw unavailable;
    const stats = contentFiles.statSync(filePath);
    if (!stats.isFile()) throw unavailable;
    const problem = pdfSizeProblem(name, stats.size);
    if (problem) throw new UnreadablePdf(problem);
    const { dev, ino, size, mtimeMs, ctimeMs } = stats;
    return JSON.stringify([spaceRoot, address, filePath, contentViewVersion(stats), dev, ino, size, mtimeMs, ctimeMs]);
  }
  async function read(signal: AbortSignal, page?: number) {
    signal.throwIfAborted();
    try {
      const stamp = version();
      const whole = cached(stamp);
      if (whole && (page === undefined || page <= whole.pageEnds.length)) return whole;
      if (whole && page !== undefined && page > whole.pageCount) throw missingPage(name, whole.pageCount);
      const key = page === undefined ? stamp : `${stamp}:${page}`;
      const found = page !== undefined && cached(key);
      if (found) return found;

      const bytes = await contentFiles.readBytes(filePath);
      const pdf = await extractPdf(bytes, name, signal, { page });
      signal.throwIfAborted();
      if (version() !== stamp) throw unavailable;
      remember(key, pdf);
      return pdf;
    } catch (error) {
      signal.throwIfAborted();
      throw error instanceof UnreadablePdf ? error : unavailable;
    }
  }

  // Parallel page requests in one reply must not each start a worker and
  // load a separate copy of the file at once.
  let ready = Promise.resolve();
  return (signal = new AbortController().signal, page?: number) => {
    const result = ready.then(() => read(signal, page));
    ready = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}

type PdfPassage = TextPassage & { page?: number; summary?: boolean };

export function pdfPassageWithDefaults({ page, summary, query, offset, length }: PdfPassage) {
  const longer = summary && page === undefined && !query;
  return passageWithDefaults({ page, query, offset, length: length ?? (longer ? CHAT_ANSWER_LIMIT : undefined) });
}

// Use the parser's page boundaries. A printed "## Page 2" can look exactly
// like a page heading in the combined text.
export function pdfPassage(pdf: ChatPdf, input: PdfPassage) {
  const { page, ...passage } = pdfPassageWithDefaults(input);
  const availablePages = page === undefined ? pdf.pageEnds.length : pdf.pageCount;
  let text = pdf.text;
  if (page !== undefined) {
    const index = page - (pdf.page ?? 1);
    const end = pdf.pageEnds[index];
    if (end === undefined) throw new Error(`Only pages 1–${pdf.pageEnds.length} are available in this PDF.`);
    text = text.slice(index === 0 ? 0 : pdf.pageEnds[index - 1] + PAGE_BREAK.length, end);
  }
  return {
    availablePages,
    ...((pdf.clippedPage || availablePages < pdf.pageCount) && { truncated: true, totalPages: pdf.pageCount }),
    ...textPassage(text, passage),
  };
}

function missingPage(name: string, count: number) {
  return new UnreadablePdf(`"${name}" has ${count} pages. Request a page from 1 to ${count}.`);
}

/** The text of the PDF `data`, as the thread keeps it. Rejects with an
 * UnreadablePdf naming the PDF by `name`, and with the reason once `signal`
 * aborts. `readMs` is for tests. */
export async function pdfAsMarkdown(
  data: Uint8Array,
  name: string,
  signal: AbortSignal,
  readMs?: number,
): Promise<string> {
  return (await extractPdf(data, name, signal, { readMs })).text;
}

async function extractPdf(
  data: Uint8Array,
  name: string,
  signal: AbortSignal,
  { readMs = PDF_READ_MS, page }: { readMs?: number; page?: number },
): Promise<ChatPdf> {
  const limit = AbortSignal.timeout(readMs);
  let read: PdfText;
  try {
    read = await pdfTextReader().read(data, {
      maxChars: CHAT_TEXT_MAX_BYTES,
      page,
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
  if (page !== undefined && !pages.length) throw missingPage(name, read.pageCount);
  if (page === undefined && !pages.some((text) => /[\p{L}\p{N}]/u.test(text))) {
    throw new UnreadablePdf(`"${name}" has no text to read: its pages may be scanned pictures.`);
  }
  return markdownOf(pages, read.pageCount, page);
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
function markdownOf(pages: readonly string[], pageCount: number, page?: number): ChatPdf {
  const budget = CHAT_TEXT_MAX_BYTES - CLOSING_BYTES;
  const sections: string[] = [];
  let bytes = 0;
  let clippedPage = false;
  for (const [at, text] of pages.entries()) {
    const section = `## Page ${page ?? at + 1}\n\n${text || "(No text on this page: it may be a scanned picture.)"}`;
    const size = encoder.encode(section).length + PAGE_BREAK.length;
    if (bytes + size > budget) {
      if (sections.length === 0) {
        sections.push(cutToBytes(section, budget));
        clippedPage = true;
      }
      break;
    }
    sections.push(section);
    bytes += size;
  }
  const truncated = clippedPage || (page === undefined && sections.length < pageCount);
  const end = truncated ? `\n\n(The text stops here, on page ${page ?? sections.length} of ${pageCount}.)` : "";
  // Keep only offsets alongside the joined text so a cached document
  // doesn't also retain the original strings for every page.
  let position = 0;
  const pageEnds = sections.map((section, at) => {
    position += (at ? PAGE_BREAK.length : 0) + section.length;
    return position;
  });
  return { pageEnds, page, pageCount, clippedPage, text: `${sections.join(PAGE_BREAK)}${end}\n` };
}

function cutToBytes(text: string, bytes: number): string {
  return new TextDecoder().decode(encoder.encode(text).slice(0, bytes)).replace(/�$/, "");
}
