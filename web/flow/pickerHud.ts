// A Load Image picker's picture, on the graph card and in App mode alike,
// with the gallery's hover bars: the picture's dimensions with their aspect
// ratio and the scale it is shown at along its top edge, or the ratio alone
// in a narrow App mode tile, and the file's name and size along its bottom.

import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { treePath } from "../core/paths.ts";
import { formatDimensions, formatFileSize } from "../lib/dom.ts";
import { containedScale, hudCells, hudRoot, mediaFrame } from "../lib/mediaHud.ts";

/** What the bars say about the file behind a picture. */
export interface PickedFile {
  name: string;
  size: number;
}

/** A stored path's file. A picture drawn rather than read, a canvas's, is
 * sized from its base64. */
export function storedFile(storedPath: string, read: { size: number } | { data: string }): PickedFile {
  const name = basenameOf(treePath(storedPath));
  if ("size" in read) return { name, size: read.size };
  const { data } = read;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  return { name, size: Math.floor((data.length * 3) / 4) - padding };
}

// The bars share the picture's frame (mediaHud.ts), a box of the picture's
// own shape. It takes that shape once the picture decodes; CSS fits it to
// the drop zone (web/styles/flow/widgets.css).
export function createPickedPicture(
  src: string,
  file: PickedFile,
  original?: { width: number; height: number },
): { el: HTMLElement; img: HTMLImageElement } {
  const img = document.createElement("img");
  const [facts, dimensions, scale, ratio, name, size] = hudCells(6);
  // The dimensions and the scale share one box beside the ratio, so the top
  // bar never holds three facts: the overlay would centre the middle one
  // (media-panes.css), counting a ratio that CSS hides.
  facts.className = "flow-picture-facts";
  facts.append(dimensions, scale);
  ratio.className = "flow-picture-ratio";
  name.className = "media-hud-name";
  name.textContent = file.name;
  size.textContent = original ? "Preview" : formatFileSize(file.size);
  const bars = hudRoot([facts, ratio], [name, size]);
  bars.hidden = false;
  const el = mediaFrame(img, bars, "flow-picture");
  // The picture's own box counts, as the bars' size rules read it, so the
  // graph's zoom leaves the scale as it is. Measured again as the bars are
  // about to show, since a card or a tile is resized with the pointer
  // elsewhere.
  const measure = () => {
    scale.textContent = containedScale(img, original?.width ?? img.naturalWidth, original?.height ?? img.naturalHeight);
  };
  img.addEventListener("load", () => {
    const { width, height } = original ?? { width: img.naturalWidth, height: img.naturalHeight };
    if (!width || !height) return;
    el.style.aspectRatio = `${width} / ${height}`;
    el.style.setProperty("--picture-ratio", String(width / height));
    dimensions.textContent = formatDimensions(width, height, "");
    ratio.textContent = formatAspectRatio(width, height);
    measure();
  });
  img.addEventListener("pointerenter", measure);
  img.src = src;
  return { el, img };
}
