import type { ChatReviewSummary } from "../../src/protocol/api.ts";
import { iconButton } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";

export type ChatReviews = ReturnType<typeof createChatReviews>;

export function sameReview(a: ChatReviewSummary, b: ChatReviewSummary): boolean {
  return (
    a.id === b.id &&
    a.setId === b.setId &&
    a.version === b.version &&
    a.jobs === b.jobs &&
    a.recoveries === b.recoveries &&
    a.paths.length === b.paths.length &&
    a.paths.every((path, index) => path === b.paths[index])
  );
}

/** A pending path has one owner in the editor's sandbox. Recoverable versions
 * belong to a thread too, but never mark a kept page as pending. */
export function createChatReviews(refresh: () => void) {
  const summaries = new Emitter<ReadonlyMap<string, ChatReviewSummary> | undefined>(undefined);
  const owners = new Map<string, string>();
  let open: (id: string, path: string) => void;
  return {
    refresh,
    enabled: () => summaries.get() !== undefined,
    subscribe: (listener: () => void) => summaries.subscribe(listener),
    thread: (id: string) => summaries.get()?.get(id),
    owner: (path: string) => owners.get(path),
    update(next: ChatReviewSummary[] | undefined) {
      const current = summaries.get();
      const updated = next && new Map<string, ChatReviewSummary>();
      let changed = current?.size !== next?.length;
      for (const review of next ?? []) {
        const previous = current?.get(review.id);
        const same = previous && sameReview(previous, review);
        updated?.set(review.id, same ? previous : review);
        if (!same) changed = true;
      }
      if (!changed) return;
      owners.clear();
      for (const review of next ?? []) {
        if (review.setId) for (const path of review.paths) owners.set(path, review.id);
      }
      summaries.set(updated);
    },
    onOpen(listener: typeof open) {
      open = listener;
    },
    mark(path: string) {
      const button = iconButton("chat-review-mark", "Review pending changes in this thread");
      button.tabIndex = -1;
      button.addEventListener("pointerdown", (event) => event.stopPropagation());
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const id = owners.get(path);
        if (id) open?.(id, path);
      });
      return button;
    },
  };
}
