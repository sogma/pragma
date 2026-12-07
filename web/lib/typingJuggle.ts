// The juggling dots' cascade (typing-juggle.css draws them): three balls
// thrown in turn from hand to hand, timed in beats, a throw every sixth of
// the loop. Script moves them so one throw can fly longer than the rest;
// the hands and the catch row below match the stylesheet's box.

// Over the wait's first ten seconds the loop quickens from 1.4s to 1.2s and
// the throws rise by half, then hold.
const BUILD_MS = 10_000;
const TOP_RATE = 1.4 / 1.2;
const TOP_ARC = 1.5;
const BEATS_PER_MS = 6 / 1400;

// Every throw crosses to the other hand and is thrown again three beats on:
// HOLD of them in the hand, the rest in flight.
const HOLD = 1.2;
const FLIGHT = 3 - HOLD;
const RISE = 12;
const SCOOP = 4.4;
const CATCH_ROW = 18.2;

// Across, a hand carries a caught ball on past its catch for the first tenth
// of the hold, then brings it in to throw, on curves that meet a normal
// throw's speed at both ends.
type Hand = { throwX: number; catchX: number; pastX: number };
const RIGHT: Hand = { throwX: 13.5, catchX: 20.5, pastX: 20.73 };
const LEFT: Hand = { throwX: 7.5, catchX: 0.5, pastX: 0.27 };
const PAST_SHARE = 0.101;
const easeOut = cubicBezier(0.333, 0.687, 0.667, 1);
const easeIn = cubicBezier(0.333, 0, 0.667, 0.802);

// Now and then a burst of throws twice as high, which under the same gravity
// fly √2 times as long. The hand holds each of them that much less, so the
// beat never changes and the balls still cross.
const HIGH = 2;
const HIGH_FLIGHT = FLIGHT * Math.sqrt(HIGH);
const BURST_THROWS = 6;
const FIRST_BURST_MS = 2_500;
const BURST_GAP_MS = [4_000, 10_000] as const;

export interface DotPlace {
  x: number;
  y: number;
}

// Where the three dots are `beat` beats in, with throws `arc` times the first
// ones' height; `flightOf` gives the beats in the air of the throw made on a
// beat. Ball n is thrown on the beats n, n + 3, n + 6…, the right hand
// throwing on even beats.
export function dotsAt(beat: number, arc: number, flightOf: (thrown: number) => number): DotPlace[] {
  return [0, 1, 2].map((ball) => {
    const thrown = ball + 3 * Math.floor((beat - ball) / 3);
    const from = thrown % 2 === 0 ? RIGHT : LEFT;
    const to = from === RIGHT ? LEFT : RIGHT;
    const flight = flightOf(thrown);
    const since = beat - thrown;
    if (since < flight) {
      const share = since / flight;
      const rise = RISE * arc * (flight / FLIGHT) ** 2;
      return { x: from.throwX + (to.catchX - from.throwX) * share, y: CATCH_ROW - rise * 4 * share * (1 - share) };
    }
    // The scoop deepens with a longer hold and with the faster of the catch
    // and the next throw, so its speed keeps its share of the ball's.
    const hold = 3 - flight;
    const share = (since - flight) / hold;
    const depth = SCOOP * arc * (hold / HOLD) * (Math.max(flight, flightOf(thrown + 3)) / FLIGHT);
    const x =
      share < PAST_SHARE
        ? to.catchX + (to.pastX - to.catchX) * easeOut(share / PAST_SHARE)
        : to.pastX + (to.throwX - to.pastX) * easeIn((share - PAST_SHARE) / (1 - PAST_SHARE));
    return { x, y: CATCH_ROW + depth * 4 * share * (1 - share) };
  });
}

// Juggles `dots`' three spans until the returned stop, which hands them back
// to the stylesheet's resting row. Under reduced motion they stay there.
export function startJuggle(dots: HTMLElement, random: () => number = Math.random): () => void {
  if (typeof requestAnimationFrame !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    return () => {};
  }
  const balls = [...dots.children] as HTMLElement[];
  const start = performance.now();
  let last = start;
  let beat = 0;
  let burst: { first: number; last: number } | undefined;
  let nextBurst = FIRST_BURST_MS + random() * (BURST_GAP_MS[1] - BURST_GAP_MS[0]);
  let frame = 0;
  let stopped = false;

  const flightOf = (thrown: number): number =>
    burst && thrown >= burst.first && thrown <= burst.last ? HIGH_FLIGHT : FLIGHT;
  const place = (arc: number): void => {
    dotsAt(beat, arc, flightOf).forEach(({ x, y }, i) => {
      balls[i]?.style.setProperty("translate", `${x}px ${y}px`);
    });
  };

  const step = (now: number): void => {
    if (stopped) return;
    const t = Math.max(0, Math.min(1, (now - start) / BUILD_MS));
    const ease = t * t * (3 - 2 * t);
    beat += Math.max(0, now - last) * (1 + (TOP_RATE - 1) * ease) * BEATS_PER_MS;
    last = now;
    // A ball's place in the hand depends on the throw it was caught from and
    // the one it makes next, so a burst is set two beats ahead and kept until
    // its last ball is thrown again: neither throw changes while it is held.
    if (!burst && now - start >= nextBurst) {
      const first = Math.ceil(beat + 2);
      burst = { first, last: first + BURST_THROWS - 1 };
    } else if (burst && beat >= burst.last + 3) {
      burst = undefined;
      nextBurst = now - start + BURST_GAP_MS[0] + random() * (BURST_GAP_MS[1] - BURST_GAP_MS[0]);
    }
    place(1 + (TOP_ARC - 1) * ease);
    frame = requestAnimationFrame(step);
  };
  // Placed before the first frame, so the dots never show at rest.
  place(1);
  frame = requestAnimationFrame(step);
  return () => {
    stopped = true;
    cancelAnimationFrame(frame);
    for (const ball of balls) ball.style.removeProperty("translate");
  };
}

// A CSS cubic-bezier timing function, solved for its progress by bisection.
function cubicBezier(x1: number, y1: number, x2: number, y2: number): (x: number) => number {
  const at = (t: number, a: number, b: number): number => 3 * (1 - t) ** 2 * t * a + 3 * (1 - t) * t ** 2 * b + t ** 3;
  return (x) => {
    let low = 0;
    let high = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (low + high) / 2;
      if (at(mid, x1, x2) < x) low = mid;
      else high = mid;
    }
    return at((low + high) / 2, y1, y2);
  };
}
