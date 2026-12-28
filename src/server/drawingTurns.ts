// Which canvas is drawn next. One at a time has the threads, and all of them
// share one budget of memory, which each takes its part of before it loads an
// image. So of many asked for at once, only the next in line loads while one
// is drawn.
//
// What is on screen goes ahead of what isn't. A drawing that has started is
// finished.
import { totalmem } from "node:os";
import type { Asked } from "./imageProcessor.ts";

/** What a drawing takes: threads, none of them started for fewer than two,
 * and memory, from its first image loaded to its PNG. */
export interface DrawingCost {
  threads: number;
  bytes: number;
}

/** A drawing that has its memory. */
export interface DrawingPlace {
  /** Draws once it is its turn, which one that needs no threads never waits
   * for. */
  draw<T>(work: () => Promise<T>): Promise<T>;
  /** Gives the memory back. */
  leave(): void;
}

interface Waiting {
  cost: DrawingCost;
  asked: Asked;
  /** Gives it its memory; gone once it has. */
  enter?: () => void;
  /** Gives it the threads; there once its images are loaded. */
  start?: () => void;
}

// What stays free for the rest of Pragma and the computer.
const KEPT_FREE = 2 * 1024 ** 3;

function drawingMemory(): number {
  // In a container, the computer's memory says nothing of the container's
  // limit. Without a limit this is 0 or far more than there is.
  const total = Math.min(totalmem(), process.constrainedMemory() || Number.POSITIVE_INFINITY);
  return Math.max(total - KEPT_FREE, total / 2);
}

export function createDrawingTurns(memory: () => number = drawingMemory) {
  // Those yet to be drawn, as they came.
  let line: Waiting[] = [];
  let taken = 0;
  let drawing = false;

  function next(): void {
    const ordered = [...line.filter(({ asked }) => asked.onScreen), ...line.filter(({ asked }) => !asked.onScreen)];
    const large = ordered.filter(({ cost }) => cost.threads > 1);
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
      const { cost, enter } = each;
      if (!enter || (cost.threads > 1 && each !== large[0])) continue;
      // One that needs more than there is waits until it is alone. Those after
      // it wait too, or it might never be.
      if (taken > 0 && taken + cost.bytes > memory()) break;
      taken += cost.bytes;
      each.enter = undefined;
      if (cost.threads < 2) line = line.filter((other) => other !== each);
      enter();
    }
  }

  return {
    /** Resolves once there is memory for the drawing. `asked` is read again
     * whenever one is chosen. */
    enter: (cost: DrawingCost, asked: Asked = {}): Promise<DrawingPlace> =>
      new Promise((resolve) => {
        const threaded = cost.threads > 1;
        const place: DrawingPlace = {
          async draw(work) {
            if (threaded) {
              await new Promise<void>((start) => {
                waiting.start = start;
                next();
              });
            }
            try {
              return await work();
            } finally {
              if (threaded) {
                drawing = false;
                next();
              }
            }
          },
          leave() {
            line = line.filter((each) => each !== waiting);
            taken -= cost.bytes;
            next();
          },
        };
        const waiting: Waiting = { cost, asked, enter: () => resolve(place) };
        line.push(waiting);
        next();
      }),
  };
}

/** The turns every canvas is drawn in. */
export const drawingTurns = createDrawingTurns();
