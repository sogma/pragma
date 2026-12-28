// What a layer draws before its mask is cut out of it, for the drawing of it
// while a stroke paints the mask (web/lib/liveMask.ts).
import { el } from "./dom.ts";
import { type ElementDrawing, elementCanvas, holdElement } from "./elementCanvas.ts";
import { boxHeight, boxWidth, type PaintBox } from "./paint.ts";
import type { CanvasRect } from "./paintPlace.ts";

/** A bitmap over part of the canvas. */
export interface LiveFrame {
  width: number;
  height: number;
  /** Its pixels to a canvas pixel. */
  scale: number;
  /** Where the canvas's corner is on it. */
  x: number;
  y: number;
}

export interface LayerDrawing {
  /** Draws the layer without its mask, what its mask filters included and
   * what comes after left out, on a clear context the frame's size. */
  draw(context: CanvasRenderingContext2D, frame: LiveFrame): void;
  /** Whether it can be drawn at once. `ready` hears when one that can't can,
   * and each time either has changed. */
  begin?(ready: () => void): boolean;
  end?(): void;
}

interface Size {
  width: number;
  height: number;
}

export interface Corner {
  x: number;
  y: number;
}

export const screenScale = () => window.devicePixelRatio || 1;

// Browsers move an image's edges to whole screen pixels. Most do as it lies at
// 100% zoom, whatever the zoom. Those with this property do as it lies on
// screen, and shrink an image more finely than a <canvas> does.
const roundsOnScreen = () => "mozInnerScreenX" in window;

/** Where a browser moves an edge at `n` before any zoom: a display scale such
 * as 125% puts whole canvas pixels between the screen's. */
export function whole(n: number): number {
  if (roundsOnScreen()) return n;
  const sharp = screenScale();
  return Math.round(n * sharp) / sharp;
}

export function sheet({ width, height }: Size, name?: string): CanvasRenderingContext2D | null {
  const canvas = el("canvas", name);
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d");
}

/** Draws in `part` alone, on a clear ground. */
export function redraw(context: CanvasRenderingContext2D, part: PaintBox, draw: () => void): void {
  const { left, top } = part;
  context.save();
  context.beginPath();
  context.rect(left, top, boxWidth(part), boxHeight(part));
  context.clip();
  context.clearRect(left, top, boxWidth(part), boxHeight(part));
  draw();
  context.restore();
}

export interface PictureBox extends CanvasRect {
  rotation: number;
  /** How far a quarter turn moves it, to end on whole pixels. */
  offset: Corner;
}

/** An image layer's picture in `box`, as the stage draws it; undefined for one
 * whose own adjustments or blur only its element draws. */
export function pictureDrawing(content: HTMLElement, box: PictureBox): LayerDrawing | undefined {
  const picture = content.querySelector<HTMLImageElement | HTMLCanvasElement>(":scope > img, canvas");
  if (!picture || content.style.filter) return undefined;
  if (picture instanceof HTMLImageElement && !(picture.complete && picture.naturalWidth)) return undefined;
  const { rotation, offset } = box;
  const padding = Number.parseFloat(content.parentElement?.style.padding ?? "") || 0;
  const styles = getComputedStyle(picture);
  const [width, height] = [styles.width, styles.height].map(Number.parseFloat);
  const [left, top] = [picture.style.left, picture.style.top].map((side) => Number.parseFloat(side) || 0);
  const shrunk = roundsOnScreen() && picture instanceof HTMLImageElement ? shrinking(picture) : undefined;
  return {
    begin(ready) {
      shrunk?.begin(ready);
      return true;
    },
    end: () => shrunk?.end(),
    draw(context, { scale, x, y }) {
      // A turned layer's three boxes each start on a whole pixel instead, the
      // mask's padding before its own box and after it.
      const from = rotation ? { x: 0, y: 0 } : box;
      const [start, end] = [whole(from.x + left), whole(from.x + left + width)];
      const [upper, lower] = [whole(from.y + top), whole(from.y + top + height)];
      context.translate(x, y);
      if (rotation) {
        const [across, down] = [box.width / 2, box.height / 2];
        const [before, after] = [whole(-padding) + padding, whole(padding) - padding];
        const middle = { x: whole(box.x) + offset.x + across + after, y: whole(box.y) + offset.y + down + after };
        context.translate(middle.x * scale, middle.y * scale);
        context.rotate((rotation * Math.PI) / 180);
        context.translate((before - across) * scale, (before - down) * scale);
      }
      const edge = (n: number, corner: number) =>
        roundsOnScreen() && !rotation ? Math.round(corner + n * scale) - corner : n * scale;
      const [first, last] = [edge(start, x), edge(end, x)];
      const [high, low] = [edge(upper, y), edge(lower, y)];
      context.imageSmoothingEnabled = styles.imageRendering !== "pixelated" || scale < 1;
      context.imageSmoothingQuality = "medium";
      const drawn = shrunk?.at(Math.round(last - first), Math.round(low - high)) ?? picture;
      context.drawImage(drawn, first, high, last - first, low - high);
    },
  };
}

// The picture as the browser shrinks one in a page, which it does for a
// <canvas> only when asked, and then not at once.
function shrinking(picture: HTMLImageElement) {
  const made = new Map<string, ImageBitmap | undefined>();
  let arrived: (() => void) | undefined;
  return {
    begin(ready: () => void) {
      arrived = ready;
    },
    end() {
      arrived = undefined;
      for (const bitmap of made.values()) bitmap?.close();
      made.clear();
    },
    /** Undefined at its own size or larger, and until it is there. */
    at(width: number, height: number): ImageBitmap | undefined {
      if (width >= picture.naturalWidth || width < 1 || height < 1) return undefined;
      const key = `${width} ${height}`;
      if (made.has(key)) return made.get(key);
      made.set(key, undefined);
      createImageBitmap(picture, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" })
        .then((bitmap) => {
          if (!arrived) return bitmap.close();
          made.set(key, bitmap);
          arrived();
        })
        // It goes on as the <canvas> shrinks it.
        .catch(() => undefined);
    },
  };
}

/** What an adjustment made of all it lies on, which `canvas` has already. */
export function adjustedDrawing(canvas: HTMLCanvasElement, { width, height }: Size): LayerDrawing | undefined {
  if (!canvas.width || !canvas.dataset.drawn) return undefined;
  const held = sheet(canvas);
  if (!held) return undefined;
  held.drawImage(canvas, 0, 0);
  let watch: MutationObserver | undefined;
  return {
    begin(ready) {
      // Once a zoom settles it is drawn at the pixels that shows. A Film is
      // drawn smaller while its canvas is edited, which would show here.
      watch = new MutationObserver(() => {
        if (canvas.width <= held.canvas.width) return;
        held.canvas.width = canvas.width;
        held.canvas.height = canvas.height;
        held.drawImage(canvas, 0, 0);
        ready();
      });
      watch.observe(canvas, { attributeFilter: ["data-drawn"] });
      return true;
    },
    end: () => watch?.disconnect(),
    draw(context, { scale, x, y }) {
      context.imageSmoothingEnabled = getComputedStyle(canvas).imageRendering !== "pixelated" || scale < 1;
      context.imageSmoothingQuality = "medium";
      context.drawImage(held.canvas, x, y, width * scale, height * scale);
    },
  };
}

// Its pictures load anew in a copy, and would show in it one after another.
function loaded(root: HTMLElement): Promise<unknown> {
  const images = Array.from(root.querySelectorAll("img"), (image) => image.decode().catch(() => undefined));
  const drawn = Array.from(root.querySelectorAll("image[href]"), (image) => {
    return new Promise<unknown>((done) => {
      image.addEventListener("load", done, { once: true });
      image.addEventListener("error", done, { once: true });
    });
  });
  return Promise.all([...images, ...drawn]);
}

/** `root`, a copy of a part of the stage as large as the canvas, drawn by the
 * browser. It is held in `holder`, unseen. */
export function elementDrawing(root: HTMLElement, { width, height }: Size, holder: HTMLElement): LayerDrawing {
  const canvas = elementCanvas();
  canvas.className = "canvas-live-element";
  const drawn = canvas.getContext("2d") as ElementDrawing | null;
  return {
    begin(ready) {
      let arrived = false;
      canvas.addEventListener("paint", () => {
        if (arrived && canvas.isConnected) ready();
      });
      const pictures = loaded(root);
      holdElement(canvas, root);
      holder.append(canvas);
      void pictures.then(() => {
        arrived = true;
        canvas.requestPaint();
      });
      return false;
    },
    draw(context, { width: across, height: down, scale, x, y }) {
      if (!drawn) return;
      // Never made smaller: another size asks for it again.
      if (canvas.width < across) canvas.width = across;
      if (canvas.height < down) canvas.height = down;
      drawn.reset();
      drawn.drawElementImage(root, x, y, width * scale, height * scale);
      context.drawImage(canvas, 0, 0, across, down, 0, 0, across, down);
    },
    end: () => canvas.remove(),
  };
}
