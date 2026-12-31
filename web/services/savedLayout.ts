// The layout this install keeps for the space: its tabs, the pages they have
// shown, and what is folded or zoomed. The page is built from it, so it is
// asked for until it comes. A failed read taken for an empty layout would be
// saved over the real one by the first tab or fold to change, and nothing
// keeps an earlier copy.
import { fetchLayout, type LayoutResponse, requestFailure } from "../core/apiClient.ts";

// Long enough for a server that restarts to come back with nothing said.
const TELL_AFTER_MS = 3_000;
const FIRST_RETRY_MS = 250;
const LAST_RETRY_MS = 2_000;
const ANSWER_MS = 60_000;

/** Resolves once the layout is in, however long that takes. `waiting` hears
 * of a wait long enough to notice, then of each failure after it: why the
 * last ask failed, or undefined while none has. */
export async function readSavedLayout(
  waiting: (failure: string | undefined) => void,
  read: typeof fetchLayout = fetchLayout,
): Promise<LayoutResponse> {
  let failure: string | undefined;
  let telling = false;
  const tell = setTimeout(() => {
    telling = true;
    waiting(failure);
  }, TELL_AFTER_MS);
  // A connection that died under a request never answers it. A space opened
  // for the first time is listed whole before the answer, though, so an ask
  // that ran out of time is followed by a more patient one: at a fixed limit,
  // a space slow to list would never open.
  let patience = ANSWER_MS;
  try {
    for (let retry = FIRST_RETRY_MS; ; retry = Math.min(retry * 2, LAST_RETRY_MS)) {
      const limit = AbortSignal.timeout(patience);
      try {
        return await read(limit);
      } catch (error) {
        if (limit.aborted) patience *= 2;
        failure = requestFailure(error);
        if (telling) waiting(failure);
      }
      await new Promise((resolve) => setTimeout(resolve, retry));
    }
  } finally {
    clearTimeout(tell);
  }
}
