// The one order groups come in wherever rows are grouped by a value: a Class
// view's groups (docs/protocol.md's Class views) and a sizes Table's
// (docs/protocol.md's Sizes).
import { compareSortValues } from "./folderSort.ts";

export interface OrderedGroup<T> {
  // The value the group's items share as text, "" for the items with none.
  value: string;
  items: T[];
}

/** Items grouped by `keyOf`, each group keeping the items' order: `options`
 * in their order, then any other values in natural order, then the items
 * with none. */
export function groupInOrder<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  options: readonly string[] = [],
): OrderedGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const rank = (key: string) => (key === "" ? 2 : options.includes(key) ? 0 : 1);
  return [...groups.keys()]
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (rank(a) === 0 ? options.indexOf(a) - options.indexOf(b) : compareSortValues(a, b)),
    )
    .map((value) => ({ value, items: groups.get(value) ?? [] }));
}
