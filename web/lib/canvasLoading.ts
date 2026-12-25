// Holds a canvas that has just opened until what it draws is in: the stage
// takes a pan or a zoom and no edit, and the tools beside it take nothing. The
// layers and the settings, in the sidebars, take edits throughout.
//
// Held from the first moment, it is muted only once the wait shows. Most
// canvases are in within a few frames, where a mute would be a flicker. Until
// one or the other, the stage draws no layer (web/styles/canvas-loading.css).
import { buildSpinner } from "./dom.ts";
import { sharpenPicture, softenPicture } from "./focusIn.ts";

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
  begin(arrivals: () => readonly Promise<unknown>[], tile?: LoadingTile): void;
  dropTile(): void;
  end(): void;
}

interface LoadingTile {
  side: HTMLElement;
  image: HTMLImageElement;
}

// Start before the stage requests its layers. A folder of large images
// can otherwise fill every connection ahead of the small copy.
export function loadingTile(side: HTMLElement, url: string): LoadingTile {
  const image = document.createElement("img");
  image.className = "canvas-loading-tile";
  image.alt = "";
  image.fetchPriority = "high";
  image.src = url;
  return { side, image };
}

export interface CanvasLoadingParts {
  stage: HTMLElement;
  /** The column of tools that edit on the stage. */
  tools: HTMLElement;
  ended(): void;
}

export function createCanvasLoading({ stage, tools, ended }: CanvasLoadingParts): CanvasLoading {
  const cover = document.createElement("div");
  cover.className = "canvas-loading";
  tools.classList.add("canvas-loading-tools");
  let hold: { timers: number[] } | undefined;
  let tile: HTMLImageElement | undefined;
  let soft: HTMLElement | undefined;

  // A late or missing tile costs no time. A new input also takes away
  // any blur still lifting from the last one.
  function dropTile(sharpen = false): void {
    if (tile) {
      tile.onload = null;
      tile.remove();
      tile.removeAttribute("src");
      tile = undefined;
    }
    if (!soft) return;
    if (sharpen) sharpenPicture(soft);
    else {
      soft.remove();
      soft = undefined;
    }
  }

  function mute(on: boolean): void {
    for (const each of [cover, tools]) each.classList.toggle("is-muted", on);
    if (on) stage.setAttribute("aria-busy", "true");
    else stage.removeAttribute("aria-busy");
  }

  function show(on: boolean): void {
    stage.classList.toggle("is-loading", on);
    tools.inert = on;
  }

  function end(sharpen = false): void {
    dropTile(sharpen);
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
    begin(arrivals, preview) {
      end();
      const seen = new Set<Promise<unknown>>();
      const waiting = () => arrivals().filter((each) => !seen.has(each));
      let waits = waiting();
      if (!waits.length) {
        preview?.image.removeAttribute("src");
        return;
      }
      const mine = {
        timers: [
          window.setTimeout(() => mute(true), MUTE_AFTER_MS),
          window.setTimeout(() => cover.append(buildSpinner()), SPIN_AFTER_MS),
          window.setTimeout(end, LET_GO_AFTER_MS),
        ],
      };
      hold = mine;
      show(true);
      if (preview) {
        const { image, side } = preview;
        tile = image;
        image.onload = () => {
          if (tile !== image) return;
          soft = softenPicture();
          side.after(image, soft);
        };
      }
      void (async () => {
        while (waits.length) {
          for (const each of waits) seen.add(each);
          await Promise.allSettled(waits);
          if (hold !== mine) return;
          waits = waiting();
        }
        end(true);
      })();
    },
    dropTile,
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
