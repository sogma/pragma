// A list's times written as how long ago, kept current: every drawn one is
// written again when the soonest of them changes, each second while one
// reads in seconds. While `live` says the list is out of sight, no clock
// runs; whoever brings it back writes it again.
//
// A timer set past about 24 days fires at once, so no wait runs past an
// hour, or a year-old moment would rewrite itself without end.
import { timeSince } from "./dateText.ts";

const HOUR = 60 * 60 * 1000;

export interface SinceTime {
  span: HTMLElement;
  at: number;
}

export interface SinceClock {
  /** Writes these spans, in place of the ones shown before, and keeps them current. */
  show(times: readonly SinceTime[]): void;
  /** Writes the shown spans again now. */
  write(): void;
}

export function createSinceClock(live: () => boolean): SinceClock {
  let times: readonly SinceTime[] = [];
  let clock: ReturnType<typeof setTimeout> | undefined;
  function write(): void {
    clearTimeout(clock);
    clock = undefined;
    const now = Date.now();
    let next = Number.POSITIVE_INFINITY;
    for (const { span, at } of times) {
      const since = timeSince(at, now);
      span.textContent = since.text;
      next = Math.min(next, since.next);
    }
    if (live() && next !== Number.POSITIVE_INFINITY) clock = setTimeout(tick, Math.min(next, HOUR));
  }
  function tick(): void {
    clock = undefined;
    if (live()) write();
  }
  return {
    show(shown) {
      times = shown;
      write();
    },
    write,
  };
}
