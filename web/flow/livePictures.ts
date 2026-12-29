// What a Flow shows its pictures with. One renderer draws them all: a page is
// given only so many GPU contexts.
import { type Lut, readLutFile } from "../../src/protocol/lutFile.ts";
import { kindOf } from "../../src/protocol/mediaSteps.ts";
import type { Media, MediaGraph } from "../../src/protocol/mediaValue.ts";
import { isPragmaLut } from "../../src/protocol/presets.ts";
import { formatRootPath } from "../../src/protocol/relativeReference.ts";
import { basenameOf, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { fetchLutRaw } from "../core/apiClient.ts";
import { treePath } from "../core/paths.ts";
import { createMediaRenderer, type LoadedPicture, type MediaRenderer } from "../lib/mediaRenderer.ts";
import { canvasOriginal } from "./canvasPreviews.ts";
import { imageUrl, sourceUrl } from "./imageUrl.ts";
import { clipPicture } from "./playback.ts";

let renderer: MediaRenderer | undefined;

/** A canvas that draws a picture's steps while it is on screen. */
export const livePicture: MediaRenderer["livePicture"] = (settled, options) => {
  renderer ??= createMediaRenderer({ picture: loadPicture, lut: loadLut });
  return renderer.livePicture(settled, options);
};

/** An element that shows a picture: an image for one an address gives, else a
 * canvas. `failed` hears when there is nothing to show. */
export function pictureElement(picture: string | Media, failed: () => void): HTMLImageElement | HTMLCanvasElement {
  const url = typeof picture === "string" ? picture : imageUrl(picture);
  if (url === undefined && typeof picture !== "string") {
    const live = livePicture((problem) => {
      if (problem !== undefined) failed();
    });
    live.show(picture);
    return live.el;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.addEventListener("error", failed);
  img.src = url ?? "";
  return img;
}

async function loadPicture(media: MediaGraph, id: string, moved: () => void): Promise<LoadedPicture> {
  try {
    if (kindOf(media) === "video") return await clipPicture(media, moved);
    const image = new Image();
    image.src = sourceUrl(media, id) ?? "";
    await image.decode();
    const original = canvasOriginal(media, id);
    if (original) {
      const { width, height } = original;
      const scale = Math.max(image.naturalWidth, image.naturalHeight) / Math.max(width, height);
      return { image, width, height, scale };
    }
    return { image, width: image.naturalWidth, height: image.naturalHeight };
  } catch {
    throw new Error(`Couldn't load ${mediaName(media, id)}`);
  }
}

async function loadLut(media: MediaGraph, id: string): Promise<Lut> {
  const file = media.files.find((each) => each.id === id);
  const response = file && (await fetchLutRaw(treePath(file.path)));
  if (!response?.ok) throw new Error(`Couldn't load ${mediaName(media, id)}`);
  const read = readLutFile(await response.text());
  if ("problem" in read) throw new Error(`${mediaName(media, id)}: ${read.problem}`);
  return read.lut;
}

/** One of the files media is made from, as an error names it. */
export function mediaName({ files }: MediaGraph, id: string): string {
  const file = files.find((each) => each.id === id);
  if (!file) return "the image";
  return `"${isPragmaLut(file.path) ? basenameOf(file.path) : formatRootPath(parseRootedPath(file.path))}"`;
}
