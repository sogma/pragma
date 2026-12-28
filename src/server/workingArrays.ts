// The arrays that steps of a drawing work in. A thread draws band after band,
// whose steps ask for much the same sizes in the same order, so it keeps its
// arrays: new ones for each band would pile up before the collector runs. For
// the same reason one that is too small is freed as a larger one takes its
// place.

let kept: Float32Array<ArrayBuffer>[] | undefined;
let taken = 0;

/** Has this thread keep its arrays. Only one that draws a band at a time can:
 * the main thread goes from one canvas to another between two steps. */
export function keepArrays(): void {
  kept ??= [];
}

/** An array of zeros, for as long as the `borrowed` around it lasts. */
export function zeros(length: number): Float32Array {
  if (!kept) return new Float32Array(length);
  const at = taken++;
  if (at < kept.length) {
    if (kept[at].length >= length) return kept[at].subarray(0, length).fill(0);
    kept[at].buffer.transfer(0);
  }
  kept[at] = new Float32Array(length);
  return kept[at];
}

/** Does `step`, whose arrays are free for others after it. */
export async function borrowed<T>(step: () => Promise<T>): Promise<T> {
  const before = taken;
  try {
    return await step();
  } finally {
    taken = before;
  }
}
