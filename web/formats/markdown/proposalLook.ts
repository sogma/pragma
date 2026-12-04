// Text a proposal would insert into a note, drawn as the formatted view
// draws the note: a run's look on its text, a link's label alone, an escape
// without its backslash. The syntax shows faint beside a change, as the
// removed text's does, and hides in Result. Block syntax, a list's or a
// heading's mark, stays as written: the line it lands in has its own look.
import { language } from "@codemirror/language";
import type { EditorState, Extension } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { proposalInsertLook } from "../../editProposal.ts";
import { el } from "../../lib/dom.ts";
import { wikilinkShown } from "./formatting.ts";
import { AS_WRITTEN, RUN_CLASSES, RUN_DELIMITERS } from "./marks.ts";

type Into = HTMLElement | DocumentFragment;

function drawInsert(text: string, state: EditorState, syntax: boolean): Node {
  const out = document.createDocumentFragment();
  const parser = state.facet(language)?.parser;
  if (!parser) {
    out.append(text);
    return out;
  }

  const shown = (into: Into, from: number, to: number) => {
    if (syntax && from < to) into.append(el("span", "cm-shown-syntax", text.slice(from, to)));
  };

  // The text of `[from, to)` inside `node`, each child drawn in turn.
  const drawChildren = (
    node: SyntaxNode,
    into: Into,
    from: number,
    to: number,
    isMark: (child: SyntaxNode) => boolean,
  ) => {
    let pos = from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.to <= from || child.from >= to) continue;
      if (child.from > pos) into.append(text.slice(pos, child.from));
      if (isMark(child)) shown(into, child.from, child.to);
      else drawNode(child, into);
      pos = child.to;
    }
    if (pos < to) into.append(text.slice(pos, to));
  };

  const drawNode = (node: SyntaxNode, into: Into): void => {
    const delimiter = RUN_DELIMITERS[node.name];
    if (delimiter) {
      const run = el("span", RUN_CLASSES[node.name]);
      into.append(run);
      drawChildren(node, run, node.from, node.to, (child) => child.name === delimiter);
      return;
    }
    if (AS_WRITTEN.has(node.name)) {
      into.append(text.slice(node.from, node.to));
      return;
    }
    if (node.name === "Link") {
      const [open, close] = node.getChildren("LinkMark");
      if (open && close) {
        shown(into, node.from, open.to);
        const label = el("span", "cm-md-anchor");
        into.append(label);
        drawChildren(node, label, open.to, close.from, () => false);
        shown(into, close.from, node.to);
        return;
      }
    }
    if (node.name === "Wikilink") {
      const [open, close] = node.getChildren("WikilinkMark");
      if (open && close) {
        const raw = text.slice(open.to, close.from);
        const part = wikilinkShown(raw) ?? { from: 0, to: raw.length };
        shown(into, node.from, open.to + part.from);
        into.append(el("span", "cm-md-anchor", raw.slice(part.from, part.to)));
        shown(into, open.to + part.to, node.to);
        return;
      }
    }
    if (node.name === "Escape") {
      shown(into, node.from, node.from + 1);
      into.append(text.slice(node.from + 1, node.to));
      return;
    }
    drawChildren(node, into, node.from, node.to, () => false);
  };

  drawChildren(parser.parse(text).topNode, out, 0, text.length, () => false);
  return out;
}

/** A note's look for the text a proposal would insert. */
export const markdownProposalLook: Extension = proposalInsertLook.of(drawInsert);
