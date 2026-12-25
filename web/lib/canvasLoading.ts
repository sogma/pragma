// Holds a canvas that has just opened until what it draws is in: the stage
// takes a pan or a zoom and no edit, and the parts around it take nothing.
//
// Held from the first moment, it is muted only once the wait shows. Most
// canvases are in within a few frames, where a mute would be a flicker.
import { buildSpinner } from "./dom.ts";

const MUTE_AFTER_MS = 150;
const SPIN_AFTER_MS = 1000;
/** A file that never answers must not keep the canvas from its user. */
export const LET_GO_AFTER_MS = 10_000;

export interface CanvasLoading {
  /** Lies over the stage, so a press lands on no layer and still pans. */
  readonly cover: HTMLElement;
  active(): boolean;
  /** Holds the canvas till each of `arrivals` has settled, and those that
   * joined them meanwhile. One that fails counts as in. */
  begin(arrivals: () => readonly Promise<unknown>[]): void;
  end(): void;
}

export interface CanvasLoadingParts {
  stage: HTMLElement;
  /** What else edits the canvas, wherever in the page it is. */
  around(): readonly HTMLElement[];
  ended(): void;
}

export function createCanvasLoading({ stage, around, ended }: CanvasLoadingParts): CanvasLoading {
  const cover = document.createElement("div");
  cover.className = "canvas-loading";
  let hold: { timers: number[] } | undefined;

  function mute(on: boolean): void {
    for (const each of [cover, ...around()]) each.classList.toggle("is-muted", on);
    if (on) stage.setAttribute("aria-busy", "true");
    else stage.removeAttribute("aria-busy");
  }

  function show(on: boolean): void {
    stage.classList.toggle("is-loading", on);
    for (const part of around()) {
      part.classList.add("canvas-loading-part");
      part.inert = on;
    }
  }

  function end(): void {
    if (!hold) return;
    for (const timer of hold.timers) window.clearTimeout(timer);
    hold = undefined;
    mute(false);
    cover.replaceChildren();
    show(false);
    ended();
  }

  return {
    cover,
    active: () => hold !== undefined,
    begin(arrivals) {
      end();
      const seen = new Set<Promise<unknown>>();
      const waiting = () => arrivals().filter((each) => !seen.has(each));
      let waits = waiting();
      if (!waits.length) return;
      const mine = {
        timers: [
          window.setTimeout(() => mute(true), MUTE_AFTER_MS),
          window.setTimeout(() => cover.append(buildSpinner()), SPIN_AFTER_MS),
          window.setTimeout(end, LET_GO_AFTER_MS),
        ],
      };
      hold = mine;
      show(true);
      void (async () => {
        while (waits.length) {
          for (const each of waits) seen.add(each);
          await Promise.allSettled(waits);
          if (hold !== mine) return;
          waits = waiting();
        }
        end();
      })();
    },
    end,
  };
}

const decoding = new WeakMap<HTMLImageElement, { src: string; done: Promise<void> }>();

/** The picture `img` shows, once a browser has it ready to draw: the same
 * promise each time it is asked for. A page that decodes none (a test's) has
 * none to wait for. */
export function pictureReady(img: HTMLImageElement): Promise<void>[] {
  if (!img.decode) return [];
  const held = decoding.get(img);
  if (held?.src === img.src) return [held.done];
  const done = img.decode();
  decoding.set(img, { src: img.src, done });
  return [done];
}
