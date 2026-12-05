// A user's order for a fixed set of items, kept by id: the inspector's tabs,
// the sections under the space tree. Saved empty for the default, and kept
// across versions that add or drop an item.

/** `first` as it is, then each id of `rest` it lacks, after the id `rest`
 * has before it, or at the start when `rest` has none. */
export function mergeOrder(first: readonly string[], rest: readonly string[]): string[] {
  const merged = [...first];
  rest.forEach((id, index) => {
    if (!merged.includes(id)) merged.splice(index === 0 ? 0 : merged.indexOf(rest[index - 1]) + 1, 0, id);
  });
  return merged;
}

export const sameOrder = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id, index) => id === b[index]);
