// A canvas's pictures in a gallery: the small copy its tile shows, and what
// its preview opens with. The host draws a canvas anew after every edit,
// which can take seconds at print size, so an outdated copy shows until then.
// Only a gallery does this; everywhere else waits for the picture as it is.
import type { CanvasTile } from "../../src/protocol/api.ts";
import { type CanvasCopy, sameCanvasShape } from "../../src/protocol/canvasCopies.ts";

/** What a listing says of a canvas. */
export interface ListedCanvas {
  path: string;
  canvasPicture?: string;
  canvasTile?: CanvasTile;
  width?: number;
  height?: number;
}

export interface CanvasCopyUrls {
  /** The copy of a canvas's picture at `version`, made if there is none. */
  canvasCopyUrl(path: string, copy: CanvasCopy, version: string): string;
  /** The tile copy the host still holds at `version`. */
  heldCanvasTileUrl(path: string, version: string): string;
}

/** Shows the listed canvas in `img`, a tile's, and keeps on the entry which
 * copy the host now holds. `failed` runs when the canvas can't be drawn: an
 * outdated copy goes too, or it would stand for good. */
export function showCanvasTile(
  img: HTMLImageElement,
  entry: ListedCanvas,
  urls: CanvasCopyUrls,
  failed: () => void,
): { dispose(): void } {
  const { path, canvasPicture: version = "", width = 0, height = 0, canvasTile: held } = entry;
  const current = urls.canvasCopyUrl(path, "tile", version);
  const next = new Image();
  let live = true;

  const loaded = () => {
    entry.canvasTile = { version, width, height };
  };
  const gone = () => {
    entry.canvasTile = undefined;
    if (!live) return;
    img.removeAttribute("src");
    failed();
  };
  if (!held || held.version === version) {
    img.addEventListener("load", loaded, { once: true });
    img.addEventListener("error", gone, { once: true });
    img.src = current;
  } else {
    // Asked for one after the other: a browser holds few connections, and
    // the new copies of a folder's tiles would keep the held ones waiting.
    const draw = () => {
      if (live) next.src = current;
    };
    img.addEventListener("load", draw, { once: true });
    img.addEventListener("error", draw, { once: true });
    next.addEventListener("load", () => {
      loaded();
      if (live) img.src = current;
    });
    next.addEventListener("error", gone);
    img.src = urls.heldCanvasTileUrl(path, held.version);
  }
  return {
    dispose() {
      live = false;
      next.removeAttribute("src");
    },
  };
}

/** What the listed canvas's preview shows: the copy made for it, and the
 * tile's to open with, unless that one is of another shape and would look
 * stretched. Undefined for a canvas with no picture to copy. */
export function canvasPreviewCopies(
  { path, canvasPicture: version, canvasTile: held, width = 0, height = 0 }: ListedCanvas,
  urls: CanvasCopyUrls,
): { picture: string; standIn?: string } | undefined {
  if (version === undefined || width <= 0 || height <= 0) return undefined;
  const picture = urls.canvasCopyUrl(path, "preview", version);
  if (!held || !sameCanvasShape(held, { width, height })) return { picture };
  const standIn =
    held.version === version ? urls.canvasCopyUrl(path, "tile", version) : urls.heldCanvasTileUrl(path, held.version);
  return { picture, standIn };
}
