export const MATCH_ROWS_NODE_TYPE = "matchRows";
export const MATCH_ROWS_MIN_SCORE = 70;
export const MATCH_ROWS_LIMIT = 3;

type Row = Record<string, unknown>;
export type MatchRow = Row & { match_score: number };

// Reordering characters for free gives an upper bound on the unchanged
// ones. Only pay for the histogram when it can save a large distance grid.
function sharedCharacters(a: string[], b: string[]): number {
  const counts = new Map<string, number>();
  for (const char of a) counts.set(char, (counts.get(char) ?? 0) + 1);
  let shared = 0;
  for (const char of b) {
    const left = counts.get(char);
    if (!left) continue;
    counts.set(char, left - 1);
    shared++;
  }
  return shared;
}

// After covering the length difference every extra insertion must pair
// with a deletion. Only compute that diagonal band, closing both edges
// so discarded cells can never shorten a later path.
function distance(a: string[], b: string[], budget: number): number {
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const height = endA - start;
  const width = endB - start;
  if (!height || !width) return height + width;

  const deletions = Math.floor((budget + height - width) / 2);
  const insertions = Math.floor((budget + width - height) / 2);
  const costs = new Int32Array(width + 1);
  for (let j = 0; j <= width; j++) costs[j] = j;
  for (let i = 1; i <= height; i++) {
    const first = Math.max(1, i - deletions);
    const last = Math.min(width, i + insertions);
    let diagonal = costs[first - 1];
    let best = first === 1 ? i : budget + 1;
    costs[first - 1] = best;
    for (let j = first; j <= last; j++) {
      const above = costs[j];
      const cost = a[start + i - 1] === b[start + j - 1] ? diagonal : 1 + Math.min(diagonal, above, costs[j - 1]);
      costs[j] = cost;
      diagonal = above;
      best = Math.min(best, cost);
    }
    if (best > budget) return best;
    if (last < width) costs[last + 1] = budget + 1;
  }
  return costs[width];
}

// The half point matters: a 69.5 rounds up to 70. Reserve 100 for
// identical text even when rounding would hide an edit in a long passage.
function similarity(query: string[], value: string, minimum: number): number {
  const chars = Array.from(value);
  const length = Math.max(query.length, chars.length);
  const budget = Math.floor(((201 - 2 * minimum) * length) / 200);
  if (Math.abs(query.length - chars.length) > budget) return -1;
  if (length * budget > 1_000_000) {
    const shared = sharedCharacters(query, chars);
    if (length - shared > budget) return -1;
    if (!shared) return 0;
  }
  const edits = distance(chars, query, budget);
  return Math.min(99, Math.round((100 * (length - edits)) / length));
}

export function rankedRows(input: unknown, query: string, minimum: number, limit: number, read: (row: Row) => string) {
  if (!Array.isArray(input)) throw new Error("Match Rows needs a list of rows");
  const text = Array.from(query);
  // A tie keeps input order. Each score only needs its first limit rows
  // even when the count covers the entire input.
  const byScore: Row[][] = [];
  let count = 0;
  for (const row of input) {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new Error("Match Rows needs a list of rows");
    if (Object.hasOwn(row, "match_score")) throw new Error('A row already has a "match_score" field');
    const value = read(row);
    if (!query) continue;
    const score = value === query ? 100 : minimum === 100 ? -1 : similarity(text, value, minimum);
    if (score < minimum) continue;
    count++;
    byScore[score] ??= [];
    if (byScore[score].length < limit) byScore[score].push(row);
  }
  const rows: MatchRow[] = [];
  for (let score = 100; score >= minimum && rows.length < limit; score--) {
    for (const row of byScore[score] ?? []) {
      rows.push({ ...row, match_score: score });
      if (rows.length === limit) break;
    }
  }
  return { rows, count };
}
