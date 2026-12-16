// Which references a model gets, and the words its prompt names them in: one
// rule for every prompt that goes out with references, a Flow's Generate
// nodes' and a chat image card's (docs/model-support.md).
import { DEFAULT_MENTIONS, type MentionKind, mentionedPins, spellMentions } from "../protocol/referenceMentions.ts";

/** A prompt that can't go as written: it names a reference that isn't sent. */
export class ReferencesRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReferencesRefused";
  }
}

function takesText(model: string, kind: MentionKind, limit: number | undefined): string {
  const noun = kind === "audio" ? "audio reference" : `reference ${kind}`;
  return limit ? `${model} takes ${limit} ${noun}${limit === 1 ? "" : "s"}` : `${model} takes no ${noun}s`;
}

/** The references of one kind a model gets, and the prompt naming them in
 * its words for one. Past the number the model takes, the rest are left out
 * and said so, and a prompt naming one of those is refused. */
export function keptReferences<T extends { pin: number }>(
  prompt: string,
  kind: MentionKind,
  given: readonly T[],
  limit: number | undefined,
  words: string | undefined,
  model: string,
): { prompt: string; kept: T[]; warnings: string[] } {
  const kept = limit === undefined ? [...given] : given.slice(0, limit);
  const leftOut = given.slice(kept.length).map((reference) => `${kind}_${reference.pin}`);
  const takes = takesText(model, kind, limit);
  for (const pin of mentionedPins(prompt, kind)) {
    if (leftOut.includes(`${kind}_${pin}`)) {
      throw new ReferencesRefused(`The prompt names @${kind}_${pin}, but ${takes}, so ${kind}_${pin} was left out`);
    }
  }
  let spelled: string;
  try {
    const pins = kept.map((reference) => reference.pin);
    spelled = spellMentions(prompt, kind, pins, words ?? DEFAULT_MENTIONS[kind]);
  } catch (error) {
    throw new ReferencesRefused(error instanceof Error ? error.message : String(error));
  }
  const warnings = leftOut.length
    ? [`${takes}, so ${leftOut.join(", ")} ${leftOut.length === 1 ? "was" : "were"} left out`]
    : [];
  return { prompt: spelled, kept, warnings };
}
