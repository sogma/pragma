// A Prompt's text beside its own images (docs/flow-nodes.md, prompt): what
// its `text` output writes for them, and its text once one is added or goes.
import { markdownLinkText } from "./markdownLinks.ts";
import { referenceMentions } from "./referenceMentions.ts";
import { formatRootPath } from "./relativeReference.ts";
import { basenameOf, type RootedPath } from "./rootedPath.ts";
import { imageMediaTypeForPath, splitDocumentName } from "./types.ts";

/** An image's name as a Prompt shows it: its file name without the
 * extension. */
export function promptImageName(path: string): string {
  return splitDocumentName(basenameOf(path)).stem;
}

/** A Markdown link to an entry by its path from the root, an embed for an
 * image: unlike a note's own links, it names the same entry in whatever
 * document the text is written into. */
export function rootLink(target: RootedPath, folder = false): string {
  const path = formatRootPath(target, folder, "markdown");
  if (imageMediaTypeForPath(target.path)) return `![${markdownLinkText(promptImageName(target.path))}](${path})`;
  const name = basenameOf(target.path) || target.path;
  return `[${markdownLinkText(folder ? name : splitDocumentName(name).stem)}](${path})`;
}

/** The text with each mention of one of its images written as a Markdown
 * embed of that image by its path from the root: a note written from it
 * shows the pictures, and a Generate node reads none as its own pin's. A
 * mention past the images, or of one read from no file, stays as typed. */
export function embedPromptImages(text: string, images: readonly (RootedPath | undefined)[]): string {
  let spelled = "";
  let from = 0;
  for (const { start, end, pin } of referenceMentions(text, "image")) {
    const image = images[pin - 1];
    if (!image) continue;
    spelled += `${text.slice(from, start)}${rootLink(image)}`;
    from = end;
  }
  return spelled + text.slice(from);
}

/** The text once image `removed` leaves its Prompt: each of its mentions
 * goes with it, since the mention was that picture, along with one space it
 * would leave stray, and every later image's steps down a place. */
export function withoutPromptImage(text: string, removed: number): string {
  let kept = "";
  let from = 0;
  for (const { start, end, pin } of referenceMentions(text, "image")) {
    if (pin < removed) continue;
    if (pin > removed) {
      kept += `${text.slice(from, start)}@image_${pin - 1}`;
      from = end;
      continue;
    }
    const before = start > 0 ? text[start - 1] : "";
    const after = text[end] ?? "";
    if (after === " " && (before === "" || before === " ")) {
      kept += text.slice(from, start);
      from = end + 1;
    } else {
      // A space before a mention ending its line or clause goes with it.
      kept += text.slice(from, before === " " && !/\w/.test(after) ? start - 1 : start);
      from = end;
    }
  }
  return kept + text.slice(from);
}
