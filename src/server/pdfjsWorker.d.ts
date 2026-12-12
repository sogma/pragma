// The PDF library ships no types for its worker module, which
// pdfjsPdfText.ts hands to the library whole.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
