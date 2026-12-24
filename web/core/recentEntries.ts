// What the editor has shown, newest first: each page once, at the last time it
// was opened. The tab session keeps the list and decides what counts as an
// open.
import type { RecentEntry } from "../../src/protocol/api.ts";

const MAX_RECENT = 50;

function eachOnce(entries: readonly RecentEntry[]): RecentEntry[] {
  const seen = new Set<string>();
  return entries.filter(({ path }) => !seen.has(path) && seen.add(path)).slice(0, MAX_RECENT);
}

/** `entries` with `opened` at the front, its earlier place given up. */
export function withOpened(entries: readonly RecentEntry[], opened: RecentEntry): RecentEntry[] {
  return eachOnce([opened, ...entries]);
}

/** `entries` with each path `rename` gives a new one re-pointed there, or
 * the same list when it renames none. */
export function withMoved(
  entries: readonly RecentEntry[],
  rename: (path: string) => string | undefined,
): readonly RecentEntry[] {
  if (!entries.some(({ path }) => rename(path) !== undefined)) return entries;
  return eachOnce(entries.map((entry) => ({ ...entry, path: rename(entry.path) ?? entry.path })));
}

/** `entries` without the paths `gone` names, or the same list when it holds
 * none of them. */
export function withoutGone(entries: readonly RecentEntry[], gone: (path: string) => boolean): readonly RecentEntry[] {
  return entries.some(({ path }) => gone(path)) ? entries.filter(({ path }) => !gone(path)) : entries;
}
