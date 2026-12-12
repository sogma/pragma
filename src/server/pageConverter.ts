// How the host turns a web page's HTML into Markdown. Every feature reaches a
// converter through this interface and never a library itself; only the
// default implementation imports one. A host with another converter installs
// it before any page is read.
import { Worker } from "node:worker_threads";

export interface ConvertedPage {
  /** The page's title, or "" when it names none. */
  title: string;
  markdown: string;
}

export interface PageConverter {
  /** `url` is the page's own, which its relative links resolve against.
   * `rough` asks for a faster, plainer pass, for a page the full one ran out
   * of time on. Rejects once `signal` aborts. */
  convert(html: string, url: string, options: { rough: boolean; signal: AbortSignal }): Promise<ConvertedPage>;
}

let installed: PageConverter | undefined;

export function installPageConverter(converter: PageConverter): void {
  installed = converter;
}

export function pageConverter(): PageConverter {
  installed ??= workerPageConverter();
  return installed;
}

/** What the worker is handed, and what it answers. */
export interface PageConverterJob {
  html: string;
  url: string;
  rough: boolean;
}
export type PageConverterReply = { page: ConvertedPage } | { error: string };

// Run from source, this module and the worker are .ts files side by side; in
// the npm bundle the worker is its own entry point, built beside this code as
// .mjs (scripts/pack-npm.mjs). Bundlers don't follow this URL, so renaming the
// worker means renaming that entry point too.
const WORKER_URL = new URL(
  import.meta.url.endsWith(".ts") ? "./pageConverterWorker.ts" : "./pageConverterWorker.mjs",
  import.meta.url,
);

// The default converter, in a thread of its own for each page: converting
// never pauses, so the only way to stop one that runs too long is to stop its
// thread.
function workerPageConverter(): PageConverter {
  return {
    convert(html, url, { rough, signal }) {
      signal.throwIfAborted();
      const job: PageConverterJob = { html, url, rough };
      const worker = new Worker(WORKER_URL, { workerData: job });
      let stop = () => {};
      return new Promise<ConvertedPage>((resolve, reject) => {
        stop = () => reject(signal.reason);
        signal.addEventListener("abort", stop, { once: true });
        worker.once("message", (reply: PageConverterReply) => {
          if ("page" in reply) resolve(reply.page);
          else reject(new Error(reply.error));
        });
        worker.once("error", reject);
        worker.once("exit", (code) => reject(new Error(`The page converter stopped with exit code ${code}.`)));
      }).finally(() => {
        signal.removeEventListener("abort", stop);
        void worker.terminate();
      });
    },
  };
}
