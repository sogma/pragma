import type { SyntaxNode } from "@lezer/common";

/** A callout's kind, the word in its quote's `[!NOTE]` line, in any case. */
export type CalloutType = "note" | "tip" | "important" | "warning" | "caution";

/** The title a callout shows for its marker. */
export const CALLOUT_TITLES: Readonly<Record<CalloutType, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

export interface Callout {
  type: CalloutType;
  /** The `[!TYPE]` marker as written. */
  marker: { from: number; to: number };
  /** The quote's first paragraph, which opens with the marker's line. */
  paragraph: SyntaxNode;
  /** Where that paragraph's text after the marker's line starts: its end when there is none. */
  body: number;
}

// Only the five words, and only alone on the line: text after the marker
// leaves the quote a plain one, so a note reads the same in every app that
// knows the syntax.
const MARKER = /^[ \t]*\[!(note|tip|important|warning|caution)\][ \t]*$/i;

/** The callout `quote` opens with, if its first block is a paragraph whose first line is a marker. */
export function quoteCallout(quote: SyntaxNode, slice: (from: number, to: number) => string): Callout | undefined {
  let paragraph = quote.firstChild;
  while (paragraph?.name === "QuoteMark") paragraph = paragraph.nextSibling;
  if (paragraph?.name !== "Paragraph") return undefined;
  const text = slice(paragraph.from, paragraph.to);
  const end = text.indexOf("\n");
  const line = end === -1 ? text : text.slice(0, end);
  const match = MARKER.exec(line);
  if (!match) return undefined;
  const from = paragraph.from + line.indexOf("[");
  return {
    type: match[1].toLowerCase() as CalloutType,
    marker: { from, to: from + match[1].length + 3 },
    paragraph,
    body: end === -1 ? paragraph.to : paragraph.from + end + 1,
  };
}
