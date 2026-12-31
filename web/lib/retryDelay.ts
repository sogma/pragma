// How long to wait before asking the server again for something nothing else
// can stand in for. There is no "give up" step, so the cap keeps a long
// outage — a laptop asleep, a server restarting, a drive unplugged — down to
// one quiet attempt every 30s rather than a spin.
const RETRY_DELAYS_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

/** The wait after an attempt has failed, the first of them counted as 0. */
export function retryDelayFor(attempt: number): number {
  return RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
}
