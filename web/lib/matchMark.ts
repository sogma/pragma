// Marks where a search was found in a line of text.
import { el } from "./dom.ts";

/** `text` with every case-insensitive occurrence of `needle` in a <mark>,
 * starting at most `lead` characters before the first one. */
export function markedText(text: string, needle: string, lead: number): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const first = lower.indexOf(target);
  let at = first > lead ? first - lead : 0;
  if (at > 0) fragment.append("…");
  while (target) {
    const found = lower.indexOf(target, at);
    if (found === -1) break;
    fragment.append(text.slice(at, found), el("mark", "match-mark", text.slice(found, found + target.length)));
    at = found + target.length;
  }
  fragment.append(text.slice(at));
  return fragment;
}
