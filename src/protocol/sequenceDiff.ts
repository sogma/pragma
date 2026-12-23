// The one LCS diff: over any two sequences, of lines, words or characters.

export type DiffOpType = "equal" | "add" | "remove";

export interface DiffOp<T> {
  type: DiffOpType;
  value: T;
}

// Beyond this many cells the LCS table isn't worth building: the sequences
// are cut at values they share and each piece compared alone, or, sharing
// none, all of one is removed and all of the other added.
const MAX_TABLE_CELLS = 4_000_000;

// Where each value that occurs exactly once sits, in order.
function onlyOnce<T>(values: readonly T[]): Map<T, number> {
  const at = new Map<T, number>();
  const repeated = new Set<T>();
  values.forEach((value, index) => {
    if (at.has(value)) repeated.add(value);
    else at.set(value, index);
  });
  for (const value of repeated) at.delete(value);
  return at;
}

/** Pairs of positions holding a value that occurs once in each sequence, the
 * most of them that run in the same order in both. */
function sharedAnchors<T>(a: readonly T[], b: readonly T[]): [number, number][] {
  const inB = onlyOnce(b);
  interface Link {
    a: number;
    b: number;
    prior?: Link;
  }
  // tails[k] ends the run of k + 1 pairs whose last position in b is lowest.
  const tails: Link[] = [];
  for (const [value, index] of onlyOnce(a)) {
    const at = inB.get(value);
    if (at === undefined) continue;
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (tails[mid].b < at) low = mid + 1;
      else high = mid;
    }
    tails[low] = { a: index, b: at, prior: tails[low - 1] };
  }
  const pairs: [number, number][] = [];
  for (let link = tails.at(-1); link; link = link.prior) pairs.push([link.a, link.b]);
  return pairs.reverse();
}

/** Longest-common-subsequence diff of two sequences. A shared prefix and
 * suffix are trimmed first, so the O(n·m) table only ever covers the part that
 * actually differs — for a small edit in a large file that's a handful of
 * cells rather than millions. */
export function diffSeq<T>(a: readonly T[], b: readonly T[]): DiffOp<T>[] {
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) lo++;

  let aHi = a.length;
  let bHi = b.length;
  while (aHi > lo && bHi > lo && a[aHi - 1] === b[bHi - 1]) {
    aHi--;
    bHi--;
  }

  const ops: DiffOp<T>[] = [];
  for (let i = 0; i < lo; i++) ops.push({ type: "equal", value: a[i] });

  const midA = a.slice(lo, aHi);
  const midB = b.slice(lo, bHi);
  const n = midA.length;
  const m = midB.length;

  const anchors = n * m > MAX_TABLE_CELLS ? sharedAnchors(midA, midB) : [];
  if (anchors.length) {
    let i = 0;
    let j = 0;
    for (const [atA, atB] of anchors) {
      for (const op of diffSeq(midA.slice(i, atA), midB.slice(j, atB))) ops.push(op);
      ops.push({ type: "equal", value: midA[atA] });
      i = atA + 1;
      j = atB + 1;
    }
    for (const op of diffSeq(midA.slice(i), midB.slice(j))) ops.push(op);
  } else if (n === 0 || m === 0 || n * m > MAX_TABLE_CELLS) {
    for (let i = 0; i < n; i++) ops.push({ type: "remove", value: midA[i] });
    for (let j = 0; j < m; j++) ops.push({ type: "add", value: midB[j] });
  } else {
    // table[i][j] = LCS length of midA[i:] and midB[j:].
    const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        table[i][j] = midA[i] === midB[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (midA[i] === midB[j]) {
        ops.push({ type: "equal", value: midA[i] });
        i++;
        j++;
      } else if (table[i + 1][j] >= table[i][j + 1]) {
        ops.push({ type: "remove", value: midA[i] });
        i++;
      } else {
        ops.push({ type: "add", value: midB[j] });
        j++;
      }
    }
    while (i < n) ops.push({ type: "remove", value: midA[i++] });
    while (j < m) ops.push({ type: "add", value: midB[j++] });
  }

  for (let k = bHi; k < b.length; k++) ops.push({ type: "equal", value: b[k] });

  return ops;
}
