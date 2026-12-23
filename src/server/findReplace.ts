// The assistant's small edits: passages of a document found by their words
// and replaced, so changing a line doesn't take writing the whole file.
import { z } from "zod";
import { diffSeq } from "../protocol/sequenceDiff.ts";

const change = z.strictObject({ find: z.string().min(1), replace: z.string(), all: z.boolean().optional() });
export type TextChange = z.infer<typeof change>;
export const changesInput = z.array(change).min(1);

/** How to write the changes, for the description of any tool taking them. */
export const CHANGES_DESCRIPTION =
  "Give each passage to find exactly as the document has it, punctuation, spacing and line breaks included, and " +
  "the text to put in its place. A passage must appear once: include text around it when it doesn't, or set all to " +
  "change every place it appears. A call's changes apply in order, all of them or none.";

// Models type a straight quote or a plain space where a document has a curly
// quote or a no-break space, so a passage is found with those alike. Each
// character folds to one: a place in the folded text is a place in the text.
const fold = (text: string) =>
  text
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\u00a0\u202f]/g, " ");
const tokens = (text: string) => text.match(/[\p{L}\p{N}]+|[\s\S]/gu) ?? [];

/** `next`, in the document's own characters wherever it says what `own` does.
 * A mark is the same one only beside the same neighbor: without that, a
 * closing quote could stand in for a new opening one. */
function keepOwn(own: string, next: string): string {
  const [from, to] = [tokens(own), tokens(next)];
  const [was, wants] = [from.map(fold), to.map(fold)];
  let [i, j] = [0, 0];
  let text = "";
  for (const { type } of diffSeq(was, wants)) {
    if (type === "remove") i++;
    else if (type === "add") text += to[j++];
    else {
      const same = was[i - 1] === wants[j - 1] || was[i + 1] === wants[j + 1];
      text += same ? from[i] : to[j];
      i++;
      j++;
    }
  }
  return text;
}

// Every place `find` starts, overlapping ones included: "\n\n" in three line
// breaks is two places, and which one is meant can't be told.
function places(text: string, find: string): number[] {
  const at: number[] = [];
  for (let i = text.indexOf(find); i !== -1; i = text.indexOf(find, i + 1)) at.push(i);
  return at;
}

/** The text with every change made, each on what the one before it left, or
 * why none was, in words for the model. */
export function applyChanges(text: string, changes: readonly TextChange[]): { text: string } | { problem: string } {
  // Models end a line with "\n", whatever the document does.
  const crlf = text.includes("\r\n") && !/(?<!\r)\n/.test(text);
  const typed = (given: string) => (crlf ? given.replace(/\r?\n/g, "\r\n") : given);
  let result = text;
  for (const [index, { all, ...given }] of changes.entries()) {
    const [find, replace] = [typed(given.find), typed(given.replace)];
    const passage = changes.length > 1 ? `Change ${index + 1}: the passage to find` : "The passage to find";
    const exact = places(result, find);
    const alike = places(fold(result), fold(find));
    // A lone mark set to change everywhere is that mark only: “ made « must
    // leave ” and " as they are.
    const at = all && exact.length > 0 && !/[\p{L}\p{N}]/u.test(find) ? exact : alike;
    if (at.length === 0) {
      return {
        problem:
          `${passage} isn't in the document. Nothing changed. Copy it exactly, punctuation, spacing and line ` +
          `breaks included.${index > 0 ? " An earlier change in this call may have altered it." : ""}`,
      };
    }
    if (at.length > 1 && !all) {
      const counting = ", counting curly and straight quotes alike, and no-break and plain spaces";
      return {
        problem:
          `${passage} appears ${at.length} times${exact.length < at.length ? counting : ""}. Nothing changed. ` +
          "Include more of the text around it, or set all to change every one.",
      };
    }
    let next = "";
    let done = 0;
    for (const start of at) {
      if (start < done) continue;
      const own = result.slice(start, start + find.length);
      next += result.slice(done, start) + (own === find ? replace : keepOwn(own, replace));
      done = start + find.length;
    }
    result = next + result.slice(done);
  }
  return result === text
    ? { problem: "Nothing changed: the document already reads as these changes would leave it." }
    : { text: result };
}
