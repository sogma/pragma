// Table, Class and Flow files read in the browser as the server reads them
// (src/protocol/tableFile.ts, classFile.ts, flowFile.ts), for text that isn't
// on disk yet: an assistant change, or an edit still queued to save. Blank text
// is a new, empty file; text that isn't one is none, never an empty file,
// since saving that back would erase the file.
import { readClassPage } from "../../src/protocol/classReader.ts";
import { emptyGraph, readGraph } from "../../src/protocol/flowGraph.ts";
import { readMetadataBlock, readTablePage } from "../../src/protocol/tableReader.ts";
import { type ClassFile, emptyClass, emptyTable, type FlowFile, type TableFile } from "../../src/protocol/types.ts";

export function readTableHtml(html: string): TableFile | undefined {
  if (!html.trim()) return emptyTable();
  return readTablePage(new DOMParser().parseFromString(html, "text/html"));
}

export function readClassHtml(html: string): ClassFile | undefined {
  if (!html.trim()) return emptyClass();
  return readClassPage(new DOMParser().parseFromString(html, "text/html"));
}

export function readFlowHtml(html: string): Omit<FlowFile, "html"> | undefined {
  if (!html.trim()) return { version: "1.0", graph: emptyGraph() };
  const page = new DOMParser().parseFromString(html, "text/html");
  const root = page.documentElement;
  if (root.getAttribute("data-format") !== "flow") return undefined;
  const block = page.querySelector('script[data-role="graph"]')?.textContent?.trim();
  try {
    return {
      version: root.getAttribute("data-format-version") || "1.0",
      name: page.querySelector("head > title")?.textContent?.trim() || undefined,
      metadata: readMetadataBlock(page),
      graph: block ? readGraph(JSON.parse(block)) : emptyGraph(),
    };
  } catch {
    return undefined;
  }
}
