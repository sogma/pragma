// An element's start tag read from text as written, each attribute with its
// place, so a writer can patch one and keep every other byte.
import { decodeHTMLAttribute } from "entities/decode";

export interface Attribute {
  /** Lowercased. */
  name: string;
  value: string;
  /** From the name's first character to the value's last, quotes included. */
  start: number;
  end: number;
}

export interface StartTag {
  start: number;
  /** Just past its `>`, or the text's end. */
  end: number;
  /** Where a new attribute goes: before `>` or `/>`. */
  insertAt: number;
  attributes: Attribute[];
}

// A start tag's attributes with their places, read as HTML reads them: a
// name runs to whitespace, `/`, `>` or `=`; a value is quoted or runs to
// whitespace or `>`; a name written twice keeps its first value.
export function readStartTag(html: string, start: number): StartTag {
  let i = start + 1;
  while (i < html.length && !/[\s/>]/.test(html[i])) i++;
  const attributes: Attribute[] = [];
  let insertAt = i;
  while (i < html.length) {
    while (i < html.length && /[\s/]/.test(html[i])) i++;
    if (i >= html.length || html[i] === ">") break;
    const nameStart = i;
    while (i < html.length && !/[\s/>=]/.test(html[i])) i++;
    const name = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < html.length && /\s/.test(html[j])) j++;
    let raw = "";
    if (html[j] === "=") {
      j++;
      while (j < html.length && /\s/.test(html[j])) j++;
      const quote = html[j];
      if (quote === '"' || quote === "'") {
        const close = html.indexOf(quote, j + 1);
        const stop = close === -1 ? html.length : close;
        raw = html.slice(j + 1, stop);
        i = Math.min(stop + 1, html.length);
      } else {
        const valueStart = j;
        while (j < html.length && !/[\s>]/.test(html[j])) j++;
        raw = html.slice(valueStart, j);
        i = j;
      }
    }
    if (!attributes.some((a) => a.name === name)) {
      attributes.push({ name, value: decodeHTMLAttribute(raw), start: nameStart, end: i });
    }
    insertAt = i;
  }
  const end = Math.min(i + 1, html.length);
  return { start, end, insertAt, attributes };
}
