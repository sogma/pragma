import { el } from "../lib/dom.ts";
import { diffWords } from "../lineDiff.ts";

export function wordDiff(before: string, after: string): HTMLSpanElement | string {
  if (before === after) return before;
  const box = el("span", "flow-word-diff");
  // A space at a wrap can otherwise paint a lone mark on the previous line.
  function change(mark: "del" | "ins", text: string) {
    const words = text.trim() || text;
    const start = text.indexOf(words);
    box.append(text.slice(0, start), el(mark, undefined, words), text.slice(start + words.length));
  }
  let at = 0;
  for (const { from, to, insert } of diffWords(before, after)) {
    box.append(before.slice(at, from));
    if (from < to) change("del", before.slice(from, to));
    if (insert) change("ins", insert);
    at = to;
  }
  box.append(before.slice(at));
  return box;
}
