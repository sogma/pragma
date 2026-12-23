// One tick of the coarsest clock a drive is likely to have. Two changes within
// a tick leave the same times behind.
const TICK = 2_000;

/** Whether a file last changed long enough before it was read at `readAt` that
 * its times tell any later change apart. */
export function isSettled({ ctimeMs, mtimeMs }: { ctimeMs: number; mtimeMs: number }, readAt: number): boolean {
  return Math.max(ctimeMs, mtimeMs) + TICK < readAt;
}
