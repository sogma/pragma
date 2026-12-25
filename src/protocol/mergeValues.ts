import { canonicalize } from "./canonical.ts";

export const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

// Only "kept" reports a conflicting edit. When both sides arrived at
// the same value, there is nothing to apply or report.
export function decide(base: unknown, theirs: unknown, live: unknown): "keep" | "take" | "kept" {
  if (same(theirs, base) || same(live, theirs)) return "keep";
  return same(live, base) ? "take" : "kept";
}

export function keysOf(records: readonly object[]): string[] {
  return [...new Set(records.flatMap((record) => Object.keys(record)))];
}
