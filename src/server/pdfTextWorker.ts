// The thread a PDF is read in (pdfText.ts): handed one PDF, it answers once
// and is stopped.
import { workerData } from "node:worker_threads";
import { PdfPasswordError, type PdfTextJob, type PdfTextReply } from "./pdfText.ts";
import { answerWorkerJob } from "./workerJob.ts";

// The PDF library warns as it loads that it can't draw pages, which reading
// text never needs, on every PDF. Nothing else runs in this thread, so its warnings are
// muted while the library loads; the reader's own options mute the rest.
const warn = console.warn;
console.warn = () => {};
const { readWithPdfjs } = await import("./pdfjsPdfText.ts").finally(() => {
  console.warn = warn;
});

const { data, maxChars, page } = workerData as PdfTextJob;
let reply: PdfTextReply;
try {
  reply = { text: await readWithPdfjs(data, maxChars, page) };
} catch (error) {
  reply =
    error instanceof PdfPasswordError
      ? { error: error.message, password: true }
      : { error: error instanceof Error ? error.message : String(error) };
}
answerWorkerJob(reply);
