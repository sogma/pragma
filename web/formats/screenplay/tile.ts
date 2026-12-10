// A screenplay's gallery tile and card: its opening, as the host lists it,
// each line read by the element rules the editor reads it with. The marks
// that force an element are left off, as print leaves them, and so is a
// heading's scene number: the tile is too narrow for its margins. A tile lays
// the lines out as the printed page does; a card shows them as plain lines.
import { fountainToken, isForcedSceneHeading, settledToken } from "../../../src/protocol/fountainElements.ts";
import { sceneNumber } from "../../../src/protocol/fountainSceneNumber.ts";
import { type ScreenplayFont, wearScreenplayFont } from "./settings.ts";

const ELEMENTS: Record<string, string> = {
  "fountain-scene-heading": "heading",
  "fountain-character": "cue",
  "fountain-character-dual": "cue",
  "fountain-parenthetical": "parenthetical",
  "fountain-dialogue": "dialogue",
  "fountain-transition": "transition",
  "fountain-centered": "centered",
};

/** One line of an opening as print shows it, with its element. */
interface PrintedLine {
  element: string;
  text: string;
  afterBlank: boolean;
}

function printedLines(opening: string): PrintedLine[] {
  const lines = opening.split("\n");
  const found: PrintedLine[] = [];
  let afterBlank = true;
  let inDialogue = false;
  lines.forEach((line, index) => {
    const trimmed = line.trim();
    if (trimmed === "") {
      afterBlank = true;
      inDialogue = false;
      return;
    }
    const read = fountainToken(trimmed, afterBlank, inDialogue);
    const token = settledToken(read.token, lines[index + 1]);
    found.push({
      element: ELEMENTS[token] ?? "action",
      text: printed(trimmed, token),
      afterBlank: afterBlank && index > 0,
    });
    afterBlank = false;
    inDialogue = read.inDialogue;
  });
  return found;
}

/** The text of a tile showing the Fountain `opening`, in the font picked. */
export function screenplayTileText(opening: string, font: ScreenplayFont): HTMLElement {
  const text = document.createElement("div");
  text.className = "screenplay-tile";
  wearScreenplayFont(text, font);
  for (const line of printedLines(opening)) {
    const paragraph = document.createElement("p");
    paragraph.className = `screenplay-tile-line is-${line.element}`;
    paragraph.classList.toggle("is-after-blank", line.afterBlank);
    paragraph.textContent = line.text;
    text.append(paragraph);
  }
  return text;
}

/** A card's text for the Fountain `opening`: a line per printed line, the
 * blank lines between them left out, as a note's card has none. */
export function screenplayCardText(opening: string): string {
  return printedLines(opening)
    .map((line) => line.text)
    .join("\n");
}

// A line as print shows it: without the mark that forces its element.
function printed(line: string, token: string): string {
  if (token === "fountain-scene-heading") {
    const heading = isForcedSceneHeading(line) ? line.slice(1) : line;
    const number = sceneNumber(heading);
    return (number ? heading.slice(0, number.from) : heading).trim();
  }
  if (token === "fountain-character" || token === "fountain-character-dual") {
    const cue = line.startsWith("@") ? line.slice(1) : line;
    return (cue.endsWith("^") ? cue.slice(0, -1) : cue).trim();
  }
  if (token === "fountain-centered") return line.slice(1, -1).trim();
  if (token === "fountain-transition" && line.startsWith(">")) return line.slice(1).trim();
  if (token === "fountain-action" && line.startsWith("!")) return line.slice(1);
  return line;
}
