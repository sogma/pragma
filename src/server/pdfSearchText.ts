// The text of each PDF the Search view searches, page by page. A read takes
// a thread and a whole parse, far too slow to repeat on every search, so the
// pages are kept while the file's stats still match. Kept in memory only:
// the first search after a launch reads each PDF again.
import { contentFiles } from "./contentFiles.ts";
import { pdfTextReader } from "./pdfText.ts";
import { type ContentView, currentContentView } from "./workArea/contentView.ts";

// So one huge PDF can't hold a search up or fill the host's memory.
const MAX_CHARS = 1_000_000;
export const PDF_READS_AT_ONCE = 4;
const READ_TIMEOUT_MS = 30_000;

interface Kept {
  stamp: string;
  pages: Promise<string[]>;
}

const diskPages = new Map<string, Kept>();
const views = new WeakMap<ContentView, Map<string, Kept>>();
let running = 0;
const waiting: (() => void)[] = [];

// A finished read hands its turn straight to the next one waiting, so a read
// arriving in between can't take it as well.
async function inTurn<T>(read: () => Promise<T>): Promise<T> {
  if (running < PDF_READS_AT_ONCE) running++;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await read();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running--;
  }
}

async function readPages(filePath: string): Promise<string[]> {
  const data = new Uint8Array(await contentFiles.readBytes(filePath));
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  return (await pdfTextReader().read(data, { maxChars: MAX_CHARS, signal })).pages;
}

/** Each page's text of the PDF at `filePath`, in order, through the page
 * that passed the cap. None for a PDF that can't be read, one with a
 * password included: it waits for the file to change before it is read
 * again. A read that timed out is tried again by the next search. */
export async function pdfPages(filePath: string): Promise<string[]> {
  const view = currentContentView();
  const kept = view ? (views.get(view) ?? new Map<string, Kept>()) : diskPages;
  if (view) views.set(view, kept);
  const stats = await contentFiles.lstat(filePath).catch(() => undefined);
  if (!stats?.isFile()) {
    kept.delete(filePath);
    return [];
  }
  // The inode is in the stamp because a save replaces the file, which a
  // coarse-mtime filesystem can't show.
  const stamp = `${stats.size}:${stats.mtimeMs}:${stats.ino}`;
  const found = kept.get(filePath);
  if (found?.stamp === stamp) return found.pages;
  const entry: Kept = {
    stamp,
    pages: inTurn(() => readPages(filePath)).catch((error: unknown) => {
      if ((error as Error).name === "TimeoutError" && kept.get(filePath) === entry) kept.delete(filePath);
      return [];
    }),
  };
  kept.set(filePath, entry);
  return entry.pages;
}
