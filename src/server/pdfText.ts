// How the host reads the text of a PDF. Every feature reaches a reader
// through this interface and never a library itself; only the default
// implementation imports one. A host with another reader installs it before
// any PDF is read.
import { runWorkerJob } from "./workerJob.ts";

export interface PdfText {
  /** Pages through the one reaching `maxChars`, or just the requested page
   * (1-based). A blank page yields an empty string, a missing page no entry. */
  pages: string[];
  /** How many pages the PDF has. */
  pageCount: number;
}

export interface PdfTextReader {
  /** Rejects with a PdfPasswordError for a PDF that opens only with a
   * password, and once `signal` aborts. */
  read(data: Uint8Array, options: { maxChars: number; page?: number; signal: AbortSignal }): Promise<PdfText>;
}

/** A PDF that opens only with a password. */
export class PdfPasswordError extends Error {
  constructor() {
    super("The PDF opens only with a password.");
    this.name = "PdfPasswordError";
  }
}

let installed: PdfTextReader | undefined;

export function installPdfTextReader(reader: PdfTextReader): void {
  installed = reader;
}

export function pdfTextReader(): PdfTextReader {
  installed ??= workerPdfTextReader();
  return installed;
}

/** What the worker is handed, and what it answers. */
export interface PdfTextJob {
  data: Uint8Array;
  maxChars: number;
  page?: number;
}
export type PdfTextReply = { text: PdfText } | { error: string; password?: true };

// Run from source, this module and the worker are .ts files side by side; in
// the npm bundle the worker is its own entry point, built beside this code as
// .mjs (scripts/pack-npm.mjs). Bundlers don't follow this URL, so renaming the
// worker means renaming that entry point too.
const WORKER_URL = new URL(
  import.meta.url.endsWith(".ts") ? "./pdfTextWorker.ts" : "./pdfTextWorker.mjs",
  import.meta.url,
);

// A PDF is parsed whole, and one built to swell would take the host's memory
// with it: the cap stops its thread instead.
const HEAP_MB = 1024;

// The default reader, in a thread of its own for each PDF.
function workerPdfTextReader(): PdfTextReader {
  return {
    async read(data, { maxChars, page, signal }) {
      const job: PdfTextJob = { data, maxChars, page };
      const reply = await runWorkerJob<PdfTextReply>(WORKER_URL, job, {
        signal,
        name: "PDF reader",
        resourceLimits: { maxOldGenerationSizeMb: HEAP_MB },
      });
      if ("text" in reply) return reply.text;
      throw reply.password ? new PdfPasswordError() : new Error(reply.error);
    },
  };
}
