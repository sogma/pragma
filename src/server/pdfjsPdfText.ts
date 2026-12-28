// The default PDF reader, on the PDF library the viewer uses too. The only
// module that imports it, so another library replaces this file alone.
import nodeModule from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getDocument, VerbosityLevel } from "pdfjs-dist/legacy/build/pdf.mjs";
import * as pdfjsWorker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
import { PdfPasswordError, type PdfText } from "./pdfText.ts";

// Found here, its worker module parses in this thread. Without it the
// library starts one from a file path, which the npm bundle doesn't keep.
(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = pdfjsWorker;

// The character maps for fonts a PDF names without embedding, mostly CJK
// ones. From source and in the desktop app they are read where the package
// keeps them; the npm bundle carries a copy beside its worker
// (scripts/pack-npm.mjs). The library reads them as a file path, never a file
// URL, and only from a folder written with a closing "/", on Windows too.
const CMAPS = `${
  import.meta.url.endsWith(".ts")
    ? path.join(path.dirname(nodeModule.createRequire(import.meta.url).resolve("pdfjs-dist/package.json")), "cmaps")
    : path.join(path.dirname(fileURLToPath(import.meta.url)), "pdf-cmaps")
}/`;

export async function readWithPdfjs(data: Uint8Array, maxChars: number, requested?: number): Promise<PdfText> {
  const task = getDocument({
    data,
    cMapUrl: CMAPS,
    cMapPacked: true,
    verbosity: VerbosityLevel.ERRORS,
  });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    let chars = 0;
    for (let number = requested ?? 1; number <= pdf.numPages && chars < maxChars; number++) {
      const page = await pdf.getPage(number);
      const content = await page.getTextContent();
      let text = "";
      for (const item of content.items) if ("str" in item) text += item.str + (item.hasEOL ? "\n" : "");
      page.cleanup();
      pages.push(text);
      if (requested !== undefined) break;
      chars += text.length;
    }
    return { pages, pageCount: pdf.numPages };
  } catch (error) {
    throw (error as Error).name === "PasswordException" ? new PdfPasswordError() : error;
  } finally {
    await task.destroy();
  }
}
