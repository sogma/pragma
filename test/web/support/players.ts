import { vi } from "vitest";

interface State {
  paused: boolean;
  currentTime: number;
  duration: number;
  readyState: number;
  seeking: boolean;
}

const states = new WeakMap<HTMLMediaElement, State>();

/** What a page's media element reports, for a test to move on. */
export function stateOf(media: HTMLMediaElement): State {
  const known = states.get(media) ?? { paused: true, currentTime: 0, duration: 12, readyState: 4, seeking: false };
  states.set(media, known);
  return known;
}

/** Stands in for the media pipeline jsdom has none of, until the mocks are
 * restored: every element plays, pauses and seeks as it is told. */
export function fakePlayers(): void {
  const media = HTMLMediaElement.prototype;
  for (const key of ["paused", "currentTime", "duration", "readyState", "seeking"] as const) {
    vi.spyOn(media, key as "paused", "get").mockImplementation(function (this: HTMLMediaElement) {
      return stateOf(this)[key] as boolean;
    });
  }
  vi.spyOn(media, "currentTime", "set").mockImplementation(function (this: HTMLMediaElement, to) {
    stateOf(this).currentTime = to;
    this.dispatchEvent(new Event("seeked"));
  });
  vi.spyOn(media, "play").mockImplementation(async function (this: HTMLMediaElement) {
    if (!stateOf(this).paused) return;
    stateOf(this).paused = false;
    this.dispatchEvent(new Event("play"));
  });
  vi.spyOn(media, "pause").mockImplementation(function (this: HTMLMediaElement) {
    if (stateOf(this).paused) return;
    stateOf(this).paused = true;
    this.dispatchEvent(new Event("pause"));
  });
  vi.spyOn(media, "load").mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event("emptied"));
  });
}
