// The typing dots' build-up while a reply is on its way: over ten seconds
// chat.css's juggle quickens from its 1.4s loop to 1.2s and its throws rise
// by half, then it holds. Both are multiples of the stylesheet's own, and the
// room the dots juggle in is sized for throws raised by half: a higher top
// needs more room.
const BUILD_MS = 10_000;
const TOP_RATE = 1.4 / 1.2;
const TOP_ARC = 1.5;

// playbackRate quickens the loop and keeps each dot's place in it, where a
// new duration would make the dots jump. Hiding the dots while another chat
// shows drops their animations and showing them again starts new ones, so
// every frame sets the rate on whichever run, until the returned stop. The
// stop lets the arc go, so the next wait starts from the first throw's height.
export function buildUpJuggle(dots: HTMLElement): () => void {
  if (typeof dots.getAnimations !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) {
    return () => {};
  }
  const start = performance.now();
  let stopped = false;
  const step = (now: number): void => {
    if (stopped) return;
    const t = Math.max(0, Math.min(1, (now - start) / BUILD_MS));
    const ease = t * t * (3 - 2 * t);
    const rate = 1 + (TOP_RATE - 1) * ease;
    // A run gets its rate only once it has started: the browser restarts the
    // start of a run still waiting on the compositor whenever its rate
    // changes, so a rate changed every frame would hold the dots still until
    // the build-up ends.
    for (const animation of dots.getAnimations({ subtree: true })) {
      if (!animation.pending && animation.playbackRate !== rate) animation.playbackRate = rate;
    }
    dots.style.setProperty("--juggle-arc", String(1 + (TOP_ARC - 1) * ease));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
  return () => {
    stopped = true;
    dots.style.removeProperty("--juggle-arc");
  };
}
