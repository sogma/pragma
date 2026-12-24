// The notes linking to a pane's open document, the Links tab's Backlinks. An
// answer for a document no longer shown, or one a later ask overtook, is
// dropped.
import type { Backlink } from "../core/apiClient.ts";

export interface LinkedFromDeps {
  read(path: string): Promise<Backlink[]>;
  /** Writes every pending save now. */
  flush(): Promise<unknown>;
  /** The document the pane shows. */
  shown(): string | undefined;
  /** An answer for the document shown landed. */
  changed(): void;
}

export interface LinkedFrom {
  ask(path: string): void;
  /** The last answer for `path`, undefined while there is none. */
  answerFor(path: string | undefined): readonly Backlink[] | undefined;
}

export function createLinkedFrom(deps: LinkedFromDeps): LinkedFrom {
  let answered: { path: string; backlinks: readonly Backlink[] } | undefined;
  let asks = 0;
  return {
    ask(path) {
      const ask = ++asks;
      // The note just left may link here, its save still under way. Only for a
      // newly shown document: the space changes with every save, and a flush on
      // each would write what is typed as it is typed.
      const read = () => deps.read(path);
      const answer = answered?.path === path ? read() : deps.flush().then(read);
      answer.then(
        (backlinks) => {
          if (ask !== asks || deps.shown() !== path) return;
          answered = { path, backlinks };
          deps.changed();
        },
        () => undefined,
      );
    },
    answerFor: (path) => (answered?.path === path ? answered?.backlinks : undefined),
  };
}
