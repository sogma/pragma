// The space's copy of an open file while a thread's pending set changes it,
// which a pane compares the file with. A set keeps the copy it first changed,
// so it is asked for once per set, and again with `fresh` for whether the
// space's own has moved on since.
import type { ThreadReviewOriginalResponse } from "../../src/protocol/api.ts";
import { fetchThreadReviewOriginal } from "../core/apiClient.ts";
import type { ThreadReviews } from "./threadReviews.ts";

export interface PendingOriginalView {
  /** The open file, by space path, or undefined with none to compare. */
  shown(): string | undefined;
  /** The copy to compare the open file with. Its text is null for a file the
   * set adds. */
  compare(original: ThreadReviewOriginalResponse): void;
  /** There is none, or the one of the pending set `setId` is on its way. */
  clear(setId?: string): void;
}

export interface PendingOriginal {
  sync(fresh?: boolean): void;
  /** Compares again with the copy in hand, the open file having changed. */
  redraw(): void;
}

export function createPendingOriginal(
  reviews: Pick<ThreadReviews, "owner" | "thread">,
  view: PendingOriginalView,
): PendingOriginal {
  let held: (ThreadReviewOriginalResponse & { path: string }) | undefined;
  let asks = 0;

  function redraw(): void {
    if (held && held.path === view.shown()) view.compare(held);
  }

  return {
    sync(fresh = false) {
      const path = view.shown();
      const thread = path === undefined ? undefined : reviews.owner(path);
      const setId = thread === undefined ? undefined : reviews.thread(thread)?.setId;
      if (path === undefined || thread === undefined || setId === undefined) {
        held = undefined;
        asks++;
        view.clear();
        return;
      }
      if (held?.path === path && held.setId === setId) {
        redraw();
        if (!fresh) return;
      } else view.clear(setId);
      const ask = ++asks;
      fetchThreadReviewOriginal(thread, path).then(
        (answer) => {
          if (ask !== asks || view.shown() !== path) return;
          held = { ...answer, path };
          redraw();
        },
        // Decided meanwhile, or unread: the next poll or change of the space asks again.
        () => undefined,
      );
    },
    redraw,
  };
}
