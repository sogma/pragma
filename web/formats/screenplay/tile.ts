// A screenplay's gallery tile: its opening, as the host lists it, laid out
// as the printed page is, each line read by the element rules the editor
// reads it with. The marks that force an element are left off, as print
// leaves them, and so is a heading's scene number: the tile is too narrow
// for its margins.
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

/** The text of a tile showing the Fountain `opening`, in the font picked. */
export function screenplayTileText(opening: string, font: ScreenplayFont): HTMLElement {
  const text = document.createElement("div");
  text.className = "screenplay-tile";
  wearScreenplayFont(text, font);
  const lines = opening.split("\n");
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
    const element = ELEMENTS[token] ?? "action";
    const paragraph = document.createElement("p");
    paragraph.className = `screenplay-tile-line is-${element}`;
    paragraph.classList.toggle("is-after-blank", afterBlank && index > 0);
    paragraph.textContent = printed(trimmed, token);
    text.append(paragraph);
    afterBlank = false;
    inDialogue = read.inDialogue;
  });
  return text;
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
