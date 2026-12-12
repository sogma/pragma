// The default page converter: Defuddle on linkedom's DOM. The only module
// that imports either, so another library replaces this file alone.
import { Defuddle } from "defuddle/node";
import { parseHTML } from "linkedom";
import type { ConvertedPage } from "./pageConverter.ts";

// The parts of linkedom's document touched here: the server's types carry no
// DOM.
interface ParsedDocument {
  URL: string;
  styleSheets?: unknown[];
  defaultView: { getComputedStyle?: () => { display: string } } | null;
}

export async function convertWithDefuddle(html: string, url: string, rough: boolean): Promise<ConvertedPage> {
  const { document } = parseHTML(html) as unknown as { document: ParsedDocument };
  // Defuddle reads three things linkedom leaves out. Without the URL a page's
  // relative links stay relative, and its readers for particular sites never
  // recognize them.
  document.URL = url;
  document.styleSheets ??= [];
  const view = document.defaultView;
  if (view && !view.getComputedStyle) view.getComputedStyle = () => ({ display: "" });
  const result = await Defuddle(document as unknown as Parameters<typeof Defuddle>[0], url, {
    markdown: true,
    // Its async readers fetch some sites' content from other services, which
    // the link doesn't name, and only the page's own site may be contacted.
    useAsync: false,
    // Matching class and id names against clutter words is the pass whose
    // time grows with the square of a big table's size.
    ...(rough && { removePartialSelectors: false }),
  });
  return { title: result.title, markdown: result.content };
}
