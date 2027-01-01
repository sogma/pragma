// What draws a chain's steps for the cards that show them (mediaRenderer.ts):
// the GPU (gpuPictures.ts), or the processor where a page gets no GPU.
import { applyFilm, type FilmFrame } from "../../src/protocol/filmPixels.ts";
import { applyGrading } from "../../src/protocol/gradingDetail.ts";
import type { ColorChange } from "../../src/protocol/pictureStack.ts";
import { recolorFor } from "../../src/protocol/recolor.ts";
import { DRAFT_PIXELS } from "./previewScale.ts";

/** Draws pictures of one kind and keeps each until it is freed, unrounded, so
 * a long chain shows no banding. */
export interface PictureDrawer<Picture = unknown> {
  /** The most pixels it can draw a picture at while someone waits. */
  readonly most: number;
  /** False while it can't draw: a GPU was reset and has yet to come back. */
  ready(): boolean;
  load(image: CanvasImageSource, width: number, height: number): Picture;
  /** The picture after one change. `frame` is the full picture, and this one's
   * scale. */
  change(picture: Picture, change: ColorChange, frame: FilmFrame): Picture;
  /** Shows the picture on a card, shrunk to `width` by `height` pixels. */
  show(picture: Picture, card: HTMLCanvasElement, width: number, height: number): boolean;
  free(picture: Picture): void;
  /** Resolves once everything asked for is drawn. */
  finished(): Promise<void>;
  /** Lets go of the memory it keeps for the next draw. */
  rest(): void;
}

export function canvas2d(width: number, height: number, read = false): CanvasRenderingContext2D {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: read });
  if (!context) throw new Error("This browser can't draw pictures");
  context.imageSmoothingQuality = "high";
  return context;
}

// How many clips' canvases a scaler keeps.
const CLIPS_KEPT = 4;

/** Draws pictures at a size of their own, each on a new canvas but a clip's,
 * whose every frame goes on the one it has. A browser may draw nothing while a
 * clip seeks: its last frame then stays, and never another clip's. */
export function createScaler(read = false) {
  const kept: { clip: HTMLVideoElement; context: CanvasRenderingContext2D }[] = [];
  function contextFor(clip: HTMLVideoElement, width: number, height: number): CanvasRenderingContext2D {
    const at = kept.findIndex(
      ({ clip: held, context: { canvas } }) => held === clip && canvas.width === width && canvas.height === height,
    );
    const held = at < 0 ? { clip, context: canvas2d(width, height, read) } : kept.splice(at, 1)[0];
    kept.unshift(held);
    kept.length = Math.min(kept.length, CLIPS_KEPT);
    return held.context;
  }
  return (image: CanvasImageSource, width: number, height: number): CanvasRenderingContext2D => {
    const context =
      image instanceof HTMLVideoElement ? contextFor(image, width, height) : canvas2d(width, height, read);
    context.globalCompositeOperation = "copy";
    context.drawImage(image, 0, 0, width, height);
    return context;
  };
}

/** Puts `image` on a card, over nothing: what shows through a clear part would
 * otherwise be the picture before. */
export function putOnCard(
  card: HTMLCanvasElement,
  width: number,
  height: number,
  put: (context: CanvasRenderingContext2D) => void,
): boolean {
  if (card.width !== width) card.width = width;
  if (card.height !== height) card.height = height;
  const context = card.getContext("2d");
  if (!context) return false;
  context.imageSmoothingQuality = "high";
  context.globalCompositeOperation = "copy";
  put(context);
  return true;
}

/** Straight colors from 0 to 255, as the server works in. */
interface Pixels {
  data: Float32Array;
  width: number;
  height: number;
}

/** Draws on the page's own thread, small enough to keep up. */
export function createCpuDrawer(): PictureDrawer<Pixels> {
  const scaled = createScaler(true);
  return {
    most: DRAFT_PIXELS,
    ready: () => true,
    load(image, width, height) {
      const { data } = scaled(image, width, height).getImageData(0, 0, width, height);
      return { data: Float32Array.from(data), width, height };
    },
    change({ data, width, height }, change, frame) {
      const changed = data.slice();
      if ("film" in change) applyFilm(changed, width, height, change.film, frame);
      else if ("grading" in change) applyGrading(changed, width, height, change.grading);
      else {
        const box = { left: 0, top: 0, right: width, bottom: height };
        const recolor = recolorFor(change, box, box);
        for (let y = 0; y < height; y++) recolor(changed, y * width * 4, y);
      }
      return { data: changed, width, height };
    },
    show(picture, card, width, height) {
      const whole = canvas2d(picture.width, picture.height);
      whole.putImageData(new ImageData(new Uint8ClampedArray(picture.data), picture.width, picture.height), 0, 0);
      return putOnCard(card, width, height, (context) => context.drawImage(whole.canvas, 0, 0, width, height));
    },
    free() {},
    finished: () => Promise.resolve(),
    rest() {},
  };
}
