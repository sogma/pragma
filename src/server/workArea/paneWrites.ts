import type { HandedAnswer, HandedWrite, PutFileResponse } from "../../protocol/api.ts";
import { revisionOf } from "../spaceFiles.ts";
import { WorkAreaError } from "./spaceFS.ts";
import { check } from "./spaceSnapshot.ts";

// How long a window has to answer, and again to save what it took.
const ANSWER_MS = 10_000;
// How long a window's ask is held open while there is nothing to hand it.
const ASK_MS = 25_000;
// Saves remembered for a window that never heard its answer.
const REMEMBERED = 100;

/** What a write means to the host: its checks, and the write itself with the
 * text the window's own copy of the file came to. `saved` answers the window,
 * since the file can hold more than it sent: a site page's dates. */
export interface PaneWrite<T extends { saved: PutFileResponse }> {
  check(): Promise<void>;
  save(content: string): Promise<T>;
}

interface Handed {
  readonly page: string;
  readonly write: HandedWrite;
  /** The window is making the change, and is not asked again. */
  taken: boolean;
  answer(said: HandedAnswer): Promise<void>;
  save(content: string): Promise<PutFileResponse>;
}

export type PaneWrites = ReturnType<typeof createPaneWrites>;

const refusal = (code: "busy" | "conflict" | "closed", message: string) => new WorkAreaError(code, message);

/** Hands an agent's change to a file open in a window to that window, so it
 * lands in the pane as one edit the user can undo and never under edits still
 * on their way to disk.
 *
 * A save that names an operation is that operation or nothing: one the host
 * gave up on is refused, or a change it called unmade would be made. */
export function createPaneWrites({ answerMs = ANSWER_MS, askMs = ASK_MS } = {}) {
  const waiting = new Map<string, Handed>();
  const asks = new Map<string, () => void>();
  const saved = new Map<string, { sent: string; answer: PutFileResponse }>();

  const nextFor = (page: string) =>
    [...waiting.values()].find((handed) => handed.page === page && !handed.taken)?.write;

  /** Answers what `write.save` did, or undefined when the window doesn't have
   * the file open. Never call it holding the space's lock. */
  async function hand<T extends { saved: PutFileResponse }>(
    page: string,
    write: HandedWrite,
    { check: allowed, save }: PaneWrite<T>,
    signal: AbortSignal,
  ) {
    const { operation, path } = write;
    const { promise, resolve, reject } = Promise.withResolvers<T | undefined>();
    const late = () => reject(refusal("busy", `“${path}” is open in a window that didn't answer.`));
    let timer = setTimeout(late, answerMs);
    // Once taken it is on screen, and its save follows at once.
    const stop = () => {
      if (!handed.taken) reject(refusal("closed", "The turn ended"));
    };
    signal.addEventListener("abort", stop, { once: true });
    const handed: Handed = {
      page,
      write,
      taken: false,
      async answer(said) {
        if (said === "leave") return resolve(undefined);
        if (said === "changed") return reject(refusal("conflict", "The file changed"));
        if (said === "refuse") return reject(refusal("busy", `“${path}” is open and can't take a change right now.`));
        check(!handed.taken, "conflict", "This change was already taken");
        handed.taken = true;
        clearTimeout(timer);
        try {
          await allowed();
        } catch (error) {
          reject(error);
          throw error;
        }
        timer = setTimeout(late, answerMs);
      },
      async save(content) {
        check(handed.taken, "conflict", "This change was never taken");
        clearTimeout(timer);
        try {
          const result = await save(content);
          saved.set(operation, { sent: revisionOf(content), answer: result.saved });
          for (const old of saved.keys()) if (saved.size > REMEMBERED) saved.delete(old);
          resolve(result);
          return result.saved;
        } catch (error) {
          reject(error);
          throw error;
        }
      },
    };
    waiting.set(operation, handed);
    asks.get(page)?.();
    try {
      signal.throwIfAborted();
      return await promise;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      waiting.delete(operation);
    }
  }

  return {
    hand,
    /** The next write for the window that calls itself `page`, waiting for one
     * a while. A window has one ask open: a newer one ends it. */
    async next(page: string, signal: AbortSignal): Promise<HandedWrite | undefined> {
      const ready = nextFor(page);
      if (ready || signal.aborted) return ready;
      asks.get(page)?.();
      const { promise, resolve } = Promise.withResolvers<void>();
      const wake = () => resolve();
      const timer = setTimeout(wake, askMs);
      signal.addEventListener("abort", wake, { once: true });
      asks.set(page, wake);
      await promise;
      clearTimeout(timer);
      signal.removeEventListener("abort", wake);
      if (asks.get(page) !== wake) return undefined;
      asks.delete(page);
      return nextFor(page);
    },
    async answer(operation: string, said: HandedAnswer): Promise<void> {
      const handed = waiting.get(operation);
      check(handed, "conflict", "This change is no longer waiting for an answer");
      await handed.answer(said);
    },
    /** Saves what a pane made of a write it took. The same save sent again,
     * its answer lost on the way, gets the same answer. */
    async save(operation: string, path: string, content: string): Promise<PutFileResponse> {
      const before = saved.get(operation);
      if (before?.sent === revisionOf(content)) return before.answer;
      const handed = waiting.get(operation);
      check(handed?.write.path === path, "conflict", "This change is no longer waiting to be saved");
      try {
        return await handed.save(content);
      } catch {
        // The window takes a conflict as final, and anything else as a save
        // to send again.
        throw refusal("conflict", "The change wasn't saved");
      }
    },
  };
}
