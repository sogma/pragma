// Which canvas is drawn next. One at a time has the threads, and all of them
// share one budget of memory, which each takes its part of before it loads an
// image. So of many asked for at once, only the next in line loads while one
// is drawn.
//
// What is on screen goes ahead of what isn't. A drawing that has started is
// finished.
//
// One the whole budget is too small for gets fewer threads, and is refused
// where one is still too many: a computer out of memory stops the server.
import { totalmem } from "node:os";
import type { Asked } from "./imageProcessor.ts";

/** What a drawing takes, from its first image loaded to its PNG. */
export interface DrawingCost {
  /** The most it is worth. Without any, the main thread draws it. */
  threads: number;
  /** The memory it takes however many threads there are. */
  bytes: number;
  /** The memory each thread adds. */
  threadBytes: number;
}

/** A drawing that has its memory. */
export interface DrawingPlace {
  /** The threads there is memory for. */
  threads: number;
  /** Draws once it is its turn, which one that needs no threads never waits
   * for. */
  draw<T>(work: () => Promise<T>): Promise<T>;
  /** Gives the memory back. */
  leave(): void;
}

interface Waiting {
  threads: number;
  /** All the memory it takes. */
  bytes: number;
  asked: Asked;
  /** Gives it its memory; gone once it has. */
  enter?: () => void;
  /** Gives it the threads; there once its images are loaded. */
  start?: () => void;
}

const MB = 1024 ** 2;
const GB = 1024 ** 3;

// What stays free for the rest of Pragma and the computer.
const KEPT_FREE = 2 * GB;

function drawingMemory(): number {
  // In a container, the computer's memory says nothing of the container's
  // limit. Without a limit this is 0 or far more than there is.
  const total = Math.min(totalmem(), process.constrainedMemory() || Number.POSITIVE_INFINITY);
  return Math.max(total - KEPT_FREE, total / 2);
}

const sized = (bytes: number, round: (value: number) => number): string =>
  bytes < GB ? `${round(bytes / MB)} MB` : `${round((bytes * 10) / GB) / 10} GB`;

// The most threads a drawing is worth that all of the memory is enough for.
function threadsFor({ threads, bytes, threadBytes }: DrawingCost, memory: number): number {
  let count = threads;
  while (count > 1 && bytes + count * threadBytes > memory) count--;
  const needed = bytes + count * threadBytes;
  if (needed <= memory) return count;
  const [takes, most] = [sized(needed, Math.ceil), sized(memory, Math.floor)];
  throw new Error(`It takes about ${takes} of memory to draw, and only ${most} can be used on this computer.`);
}

export function createDrawingTurns(memory: () => number = drawingMemory) {
  // Those yet to be drawn, as they came.
  let line: Waiting[] = [];
  let taken = 0;
  let drawing = false;

  function next(): void {
    const ordered = [...line.filter(({ asked }) => asked.onScreen), ...line.filter(({ asked }) => !asked.onScreen)];
    const large = ordered.filter(({ threads }) => threads > 0);
    // The first in line has the threads kept for it while it loads, or an
    // export that loaded before it would hold up what is on screen.
    const turn = drawing ? undefined : large.find(({ enter }) => !enter);
    if (turn?.start) {
      drawing = true;
      line = line.filter((each) => each !== turn);
      large.splice(large.indexOf(turn), 1);
      turn.start();
    }
    for (const each of ordered) {
      const { threads, bytes, enter } = each;
      if (!enter || (threads > 0 && each !== large[0])) continue;
      // Those after one that has to wait do too, or it might wait for good.
      // Alone it always goes: a container's limit can drop while it waits.
      if (taken > 0 && taken + bytes > memory()) break;
      taken += bytes;
      each.enter = undefined;
      if (!threads) line = line.filter((other) => other !== each);
      enter();
    }
  }

  return {
    /** Resolves once there is memory for the drawing, and rejects at once where
     * there never is. `asked` is read again whenever one is chosen. */
    enter: (cost: DrawingCost, asked: Asked = {}): Promise<DrawingPlace> =>
      new Promise((resolve) => {
        const threads = threadsFor(cost, memory());
        const bytes = cost.bytes + threads * cost.threadBytes;
        const place: DrawingPlace = {
          threads,
          async draw(work) {
            if (threads) {
              await new Promise<void>((start) => {
                waiting.start = start;
                next();
              });
            }
            try {
              return await work();
            } finally {
              if (threads) {
                drawing = false;
                next();
              }
            }
          },
          leave() {
            line = line.filter((each) => each !== waiting);
            taken -= bytes;
            next();
          },
        };
        const waiting: Waiting = { threads, bytes, asked, enter: () => resolve(place) };
        line.push(waiting);
        next();
      }),
  };
}

/** The turns every canvas is drawn in. */
export const drawingTurns = createDrawingTurns();
