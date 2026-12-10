// A note's gallery tile and card: its opening, as the host lists it, read
// back into its blocks. A tile draws each block as the page draws its kind,
// at the tile's size; a card shows the blocks' words, a line apiece.
import { type OpeningRun, openingLineText, readNoteOpening } from "../../../src/protocol/markdownTitle.ts";

/** The text of a tile showing the Markdown `opening`. Every block is a
 * paragraph, a heading's included, so a gallery adds nothing to the page's
 * outline. */
export function noteTileText(opening: string): HTMLElement {
  const text = document.createElement("div");
  text.className = "note-tile";
  for (const line of readNoteOpening(opening)) {
    const paragraph = document.createElement("p");
    paragraph.className = `note-tile-line is-${line.kind}`;
    if (line.kind === "heading") paragraph.classList.add(`is-level-${line.level}`);
    if (line.quoted) paragraph.classList.add("is-quote");
    if (line.kind === "item" && !line.continued) {
      if (line.task) paragraph.classList.add("is-task", `is-${line.task}`);
      else paragraph.dataset.marker = line.marker === "-" ? "•" : line.marker;
    }
    paragraph.append(...line.runs.map(runNode));
    text.append(paragraph);
  }
  return text;
}

function runNode(run: OpeningRun): Node {
  if (!run.strong && !run.em) return document.createTextNode(run.text);
  const outer = document.createElement(run.strong ? "strong" : "em");
  const inner = run.strong && run.em ? outer.appendChild(document.createElement("em")) : outer;
  inner.textContent = run.text;
  return outer;
}

/** A card's text for the Markdown `opening`: each block's words, a line
 * apiece, its marks left out. */
export function noteCardText(opening: string): string {
  return readNoteOpening(opening).map(openingLineText).join("\n");
}
