// How a date or a time is written wherever one shows, in the reader's own
// locale: one form per meaning. A surface picks the form for what it shows
// and never formats a date itself, so two surfaces showing one moment say it
// alike.

const DATE_TIME = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" });

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

// A moment that doesn't parse reads Unknown: a formatter throws on it.
function written(when: Date | string | number, form: Intl.DateTimeFormat): string {
  const date = new Date(when);
  return Number.isNaN(date.getTime()) ? "Unknown" : form.format(date);
}

/** A moment in full: its date and its time. */
export function dateTimeLabel(when: Date | string | number): string {
  return written(when, DATE_TIME);
}

/** A day: its date alone. */
export function dateLabel(when: Date | string | number): string {
  return written(when, DATE);
}

/** A moment as a list row's end shows it: by the clock on its own day, by
 * its date after that. */
export function shortWhen(time: number, now = Date.now()): string {
  const date = new Date(time);
  return sameDay(date, new Date(now)) ? TIME.format(date) : DAY.format(date);
}

const SECOND = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND;
const SINCE_UNITS: readonly (readonly [string, number])[] = [
  ["y", 365 * DAY_MS],
  ["w", 7 * DAY_MS],
  ["d", DAY_MS],
  ["h", 60 * 60 * SECOND],
  ["m", 60 * SECOND],
  ["s", SECOND],
];

/** How long ago a moment was, in its largest whole unit alone: 45s, 12m, 1h,
 * 3d, 2w, 1y. `next` is how long until that reading changes, so a surface
 * showing it knows when to write it again. */
export function timeSince(time: number, now = Date.now()): { text: string; next: number } {
  if (!Number.isFinite(time)) return { text: "Unknown", next: Number.POSITIVE_INFINITY };
  const past = Math.max(0, now - time);
  const [unit, size] = SINCE_UNITS.find(([, size]) => past >= size) ?? ["s", SECOND];
  return { text: `${Math.floor(past / size)}${unit}`, next: size - (past % size) };
}

/** A moment in a list that runs back over days: by the clock on its own day,
 * Yesterday the day after, and its date from then on. */
export function dayWhen(time: number, now = Date.now()): string {
  const date = new Date(time);
  if (sameDay(date, new Date(now))) return TIME.format(date);
  return sameDay(date, new Date(now - DAY_MS)) ? "Yesterday" : DAY.format(date);
}

/** A version's moment: the same, with the time beside the day it names. */
export function versionWhen(time: number, now = Date.now()): string {
  const today = sameDay(new Date(time), new Date(now));
  return today ? dayWhen(time, now) : `${dayWhen(time, now)} ${TIME.format(time)}`;
}
