// The canvases among an app's recent files (recentFiles.ts), each with the
// picture the host draws of it.
import type { RecentCanvas, RecentCanvasesResponse } from "../../src/protocol/api.ts";
import { canvasCopyUrl, heldCanvasTileUrl } from "../core/apiClient.ts";
import { el } from "../lib/dom.ts";
import { showCanvasTile } from "./canvasTiles.ts";
import { createRecentFiles, type RecentFiles, type RecentFilesDeps, type RecentPicture } from "./recentFiles.ts";

export interface RecentCanvasesDeps extends Pick<RecentFilesDeps<RecentCanvas>, "open" | "isShowing" | "onState"> {
  fetch(): Promise<RecentCanvasesResponse>;
  /** Whether a canvas shows in either group, where its picture is live. */
  isOnScreen(path: string): boolean;
  /** A drag over a row, accepted by preventing its default; then `drop` takes
   * it into the row's canvas. */
  dragOver(event: DragEvent): void;
  drop(event: DragEvent, path: string): void;
}

function canvasPicture(
  isOnScreen: RecentCanvasesDeps["isOnScreen"],
  drawn: (there: boolean) => void,
): RecentPicture<RecentCanvas> {
  const img = el("img");
  img.alt = "";
  img.draggable = false;
  img.hidden = true;
  // A folded section's, or one scrolled out of view, is never asked for,
  // so the host draws no picture nobody sees.
  img.loading = "lazy";
  img.addEventListener("load", () => drawn(true));
  // The version it was asked for at, and what stops the asking.
  let asked: string | undefined;
  let stop: (() => void) | undefined;
  const undrawn = () => {
    drawn(false);
    img.hidden = true;
  };
  return {
    element: img,
    // A canvas on screen keeps the picture its row has: every save would
    // otherwise have the host draw it again, which can take seconds.
    show(canvas) {
      const { path, canvasPicture: version, width = 0, height = 0 } = canvas;
      if (version === asked || (asked !== undefined && isOnScreen(path))) return;
      asked = version;
      stop?.();
      stop = undefined;
      if (version === undefined || width <= 0 || height <= 0) {
        img.removeAttribute("src");
        undrawn();
        return;
      }
      img.hidden = false;
      img.style.setProperty("--canvas-ratio", String(width / height));
      stop = showCanvasTile(img, { ...canvas }, { canvasCopyUrl, heldCanvasTileUrl }, undrawn).dispose;
    },
    dispose: () => stop?.(),
  };
}

export function createRecentCanvases({ fetch, isOnScreen, dragOver, drop, ...deps }: RecentCanvasesDeps): RecentFiles {
  return createRecentFiles<RecentCanvas>({
    ...deps,
    fetch: async () => (await fetch()).canvases,
    glyph: "canvas",
    picture: (drawn) => canvasPicture(isOnScreen, drawn),
    drops: { over: dragOver, land: drop },
  });
}
