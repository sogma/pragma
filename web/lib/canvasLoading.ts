// Holds a canvas that has just opened until what it draws is in: the stage
// takes a pan or a zoom and no edit, and the tools beside it take nothing. The
// layers and the settings, in the sidebars, take edits throughout.
//
// Held from the first moment, it is muted only once the wait shows. Most
// canvases are in within a few frames, where a mute would be a flicker.
import type { CanvasFileResponse, CanvasTileSources } from "../../src/protocol/api.ts";
import { buildSpinner, el } from "./dom.ts";
import { type SoftPicture, softenPicture } from "./focusIn.ts";
import { canAnimate } from "./pictureZoom.ts";

const MUTE_AFTER_MS = 150;
const SPIN_AFTER_MS = 1000;
const TILE_AFTER_MS = 5000;
// Both the server tile and the stage sample fit in 512 by 512 pixels.
const PREVIEW_LIMIT = 8;
/** A file that never answers must not keep the canvas from its user. */
export const LET_GO_AFTER_MS = 10_000;

export interface CanvasLoading {
  /** Lies over the stage, so a press lands on no layer and still pans. */
  readonly cover: HTMLElement;
  active(): boolean;
  tile(side: HTMLElement, file: CanvasFileResponse, url: string): LoadingTile;
  clearPreviews(): void;
  /** Holds the canvas till each of `arrivals` has settled, and those that
   * joined them meanwhile. One that fails counts as in. */
  begin(arrivals: Arrivals, tile?: LoadingTile): void;
  saved(arrivals: Arrivals): void;
  dropTile(): void;
  end(): void;
}

type Picture = HTMLImageElement | HTMLCanvasElement;
type Arrivals = () => readonly Promise<unknown>[];
type TileFile = Pick<CanvasFileResponse, "path" | "revision" | "images" | "fonts" | "luts">;

function pictureKey({ revision, images, fonts, luts }: TileFile): string {
  return JSON.stringify([revision, images, fonts, luts]);
}

function tileSources({ images, fonts, luts }: TileFile): CanvasTileSources {
  return Object.fromEntries(
    [images, fonts, luts].flatMap((files) =>
      Object.entries(files).map(([src, { path, version }]) => [src, { path, version }]),
    ),
  );
}

// A picture can bring more files with it. Count each once across all
// batches, and release the stage even if a failed decode rules out a tile.
async function settled(
  arrivals: Arrivals,
  first: readonly Promise<unknown>[],
  active: () => boolean,
  soft?: SoftPicture,
): Promise<boolean> {
  const seen = new Set<Promise<unknown>>();
  let complete = true;
  let waits = [...new Set(first)];
  while (waits.length) {
    const done = seen.size;
    for (const each of waits) seen.add(each);
    const arrived = soft?.assets(done, seen.size);
    const results = await Promise.allSettled(arrived ? waits.map((each) => each.finally(arrived)) : waits);
    if (!active()) return false;
    if (results.some(({ status }) => status === "rejected")) complete = false;
    waits = [...new Set(arrivals())].filter((each) => !seen.has(each));
  }
  return complete;
}

interface LoadingTile {
  side: HTMLElement;
  image: Picture;
  remember?(picture: Picture): void;
}

export interface CanvasLoadingParts {
  stage: HTMLElement;
  /** The column of tools that edit on the stage. */
  tools: HTMLElement;
  capture(keep: (image: HTMLCanvasElement) => void): () => void;
  current(): TileFile | undefined;
  putTile(path: string, revision: string, sources: CanvasTileSources, tile: Blob): Promise<void>;
  ended(): void;
}

export function createCanvasLoading({
  stage,
  tools,
  capture,
  current,
  putTile,
  ended,
}: CanvasLoadingParts): CanvasLoading {
  const cover = document.createElement("div");
  cover.className = "canvas-loading";
  tools.classList.add("canvas-loading-tools");
  let hold: { timers: number[] } | undefined;
  const previews = new Map<string, { version: string; picture: Picture; shared: boolean }>();
  let tile: LoadingTile | undefined;
  let preview: HTMLElement | undefined;
  let cancelCapture: (() => void) | undefined;
  let timer = 0;
  let generation = 0;

  function remember(path: string, version: string, picture: Picture, shared: boolean) {
    previews.delete(path);
    previews.set(path, { version, picture, shared });
    if (previews.size > PREVIEW_LIMIT) previews.delete(previews.keys().next().value as string);
  }

  function cancelTile(): void {
    window.clearTimeout(timer);
    generation++;
  }

  function saved(arrivals: Arrivals, lookup?: LoadingTile): void {
    cancelTile();
    timer = window.setTimeout(() => {
      // A gallery tile can finish loading after the live layers beat it.
      if (lookup?.image instanceof HTMLImageElement && lookup.image.naturalWidth) {
        lookup.remember?.(lookup.image);
        return;
      }
      const file = current();
      if (file) void cacheTile(file, arrivals);
    }, TILE_AFTER_MS);
  }

  // Reuse the sample kept for a quick tab switch. A save or a change to a
  // linked picture needs a fresh sample, after its own assets have landed.
  async function cacheTile(file: TileFile, arrivals: Arrivals) {
    const mine = generation;
    const { path, revision } = file;
    const version = pictureKey(file);
    const same = () => {
      const now = mine === generation && current();
      return !!now && now.path === path && pictureKey(now) === version;
    };
    const share = async (picture: HTMLCanvasElement) => {
      if (!same()) return;
      remember(path, version, picture, false);
      try {
        const blob = await new Promise<Blob | null>((done) => picture.toBlob(done, "image/webp", 0.82));
        if (blob?.type !== "image/webp" || !same()) return;
        await putTile(path, revision, tileSources(file), blob);
        if (same()) remember(path, version, picture, true);
      } catch {
        // The gallery can still make its own tile if encoding or caching fails.
      }
    };
    const held = previews.get(path);
    if (held?.version === version) {
      if (!held.shared && held.picture instanceof HTMLCanvasElement) await share(held.picture);
      return;
    }
    if ((await settled(arrivals, arrivals(), same)) && same()) cancelCapture = capture(share);
  }

  // The file can be unchanged while a linked image, mask, font or LUT was
  // replaced or became inaccessible. Only reuse after a fresh file read.
  function tileFor(side: HTMLElement, file: CanvasFileResponse, url: string): LoadingTile {
    const { path } = file;
    const version = pictureKey(file);
    const held = previews.get(path);
    previews.delete(path);
    if (held?.version === version) {
      previews.set(path, held);
      return { side, image: held.picture };
    }
    // Start ahead of the layers, before large images fill every connection.
    const image = el("img");
    image.alt = "";
    image.fetchPriority = "high";
    image.src = url;
    return {
      side,
      image,
      remember: (picture) => remember(path, version, picture, picture === image),
    };
  }

  function dropTile(): void {
    cancelCapture?.();
    cancelCapture = undefined;
    if (!tile) return;
    const { image } = tile;
    image.onload = null;
    image.remove();
    preview?.remove();
    tile = undefined;
    preview = undefined;
  }

  function showTile(next: LoadingTile) {
    const { image, side } = next;
    const soft = softenPicture();
    soft.stage("thumbnail");
    tile = next;
    const show = () => {
      if (tile !== next) return;
      image.onload = null;
      image.className = "canvas-loading-tile";
      preview = el("div", "canvas-loading-preview");
      preview.append(el("div", "canvas-checker"), image, soft.element);
      side.after(preview);
      next.remember?.(image);
    };
    if (!next.remember) show();
    else image.onload = () => requestAnimationFrame(show);
    return soft;
  }

  function fadeTile(fading: HTMLElement): void {
    const run = fading.animate({ opacity: [1, 0] }, { duration: 200, easing: "ease-out" });
    const remove = () => {
      if (preview === fading) dropTile();
    };
    void run.finished.then(remove, remove);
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

  function end(fade = false): void {
    cancelTile();
    if (fade && preview && canAnimate(preview)) fadeTile(preview);
    else dropTile();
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
    tile: tileFor,
    saved,
    clearPreviews() {
      cancelTile();
      dropTile();
      previews.clear();
    },
    begin(arrivals, cached) {
      end();
      const waits = arrivals();
      if (!waits.length) {
        saved(arrivals, cached);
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
      let painted = false;
      const soft = cached && showTile(cached);
      if (soft) {
        requestAnimationFrame(() => {
          painted = true;
        });
      }
      void settled(arrivals, waits, () => hold === mine, soft).then((complete) => {
        if (hold !== mine) return;
        const lookup = tile;
        const remember = complete && !preview && lookup?.remember;
        soft?.stage("ready");
        end(painted);
        if (remember) cancelCapture = capture(remember);
        if (complete) saved(arrivals, lookup);
      });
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
