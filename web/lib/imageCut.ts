// An image as a solid is made from it: the outline of what it shows, at half
// its opacity, and the image with its colors carried past that outline, so the
// solid's edge never reads a pixel that has none.
import { traceCover } from "./areaOutline.ts";
import { el } from "./dom.ts";
import type { Loop } from "./outlineLoops.ts";

/** `loops` lie in the pixels of `cover`, about its middle, y pointing up. */
export interface ImageCut {
  loops: Loop[];
  cover: HTMLCanvasElement;
}

// The longest side of a cover, which any graphics card takes.
const MAX_SIDE = 4096;
// The side of the small copy that tells whether an image has clear parts.
const LOOK_SIDE = 256;
// An outline around less than this much of a side of 1000 pixels is noise.
const SPECK = 4;
const HALF = 128;
// The least opacity of a pixel no background shows through.
const SURE = 250;
// How far colors run: over the soft edge of what is shown, whose pixels may
// keep some of a background it was cut from, and out over the clear pixels.
const OVER_EDGE = 3;
const OUTWARD = 16;
const OPAQUE = 0xff000000;

/** Cuts out what `source`, of this size, shows. No loops for one that is clear
 * all over. */
export function cutImage(source: HTMLImageElement | HTMLCanvasElement, width: number, height: number): ImageCut {
  const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
  const cover = drawn(source, Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
  const small = LOOK_SIDE / Math.max(LOOK_SIDE, width, height);
  const look = drawn(source, Math.max(1, Math.round(width * small)), Math.max(1, Math.round(height * small)));
  if (pixelsOf(look).pixels.every((pixel) => pixel >>> 24 === 255)) return { loops: [wholeOf(cover)], cover };
  const { context, image, pixels } = pixelsOf(cover);
  const loops = outlinesOf(pixels, cover.width, cover.height);
  carryColors(pixels, cover.width);
  context.putImageData(image, 0, 0);
  return { loops, cover };
}

function drawn(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = el("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This image couldn't be read.");
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

function pixelsOf(canvas: HTMLCanvasElement) {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This image couldn't be read.");
  const image = context.getImageData(0, 0, canvas.width, canvas.height);
  return { context, image, pixels: new Uint32Array(image.data.buffer) };
}

const wholeOf = ({ width, height }: { width: number; height: number }): Loop =>
  [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([x, y]) => ({ x: (x * width) / 2, y: (y * height) / 2 }));

/** The outlines of what the pixels, alpha in their highest byte, show. */
export function outlinesOf(pixels: Uint32Array, width: number, height: number): Loop[] {
  const cover = new Uint8Array(pixels.length);
  for (let at = 0; at < pixels.length; at++) cover[at] = pixels[at] >>> 24;
  const speck = SPECK * (Math.max(width, height) / 1000) ** 2;
  return traceCover(cover, width, height, speck).map((outline) =>
    outline.flatMap((x, i) => (i % 2 ? [] : [{ x: x - width / 2, y: height / 2 - outline[i + 1] }])),
  );
}

/** Makes every pixel opaque, each clear one in a color shown beside it. */
export function carryColors(pixels: Uint32Array, width: number): void {
  const done = new Uint8Array(pixels.length);
  const sums = [0, 0, 0];
  let count = 0;
  const settle = (at: number, color: number) => {
    done[at] = 1;
    pixels[at] = color | OPAQUE;
  };
  const open = (at: number) => {
    const x = at % width;
    const found: number[] = [];
    if (x > 0 && !done[at - 1]) found.push(at - 1);
    if (x < width - 1 && !done[at + 1]) found.push(at + 1);
    if (at >= width && !done[at - width]) found.push(at - width);
    if (at + width < pixels.length && !done[at + width]) found.push(at + width);
    return found;
  };
  // Settles the pixels at least this opaque, and answers those of them with an
  // open one beside.
  const shown = (least: number) => {
    for (let at = 0; at < pixels.length; at++) {
      if (done[at] || pixels[at] >>> 24 < least) continue;
      settle(at, pixels[at]);
      count++;
      for (let byte = 0; byte < 3; byte++) sums[byte] += (pixels[at] >>> (8 * byte)) & 255;
    }
    const edge: number[] = [];
    for (let at = 0; at < pixels.length; at++) {
      const beside = done[at] && !(done[at - 1] && done[at + 1] && done[at - width] && done[at + width]);
      if (beside && open(at).length) edge.push(at);
    }
    return edge;
  };
  let edge = shown(SURE);
  for (let step = 0; step < OUTWARD; step++) {
    if (step === OVER_EDGE) edge = shown(HALF);
    const next: number[] = [];
    for (const at of edge) {
      for (const beside of open(at)) {
        settle(beside, pixels[at]);
        next.push(beside);
      }
    }
    edge = next;
  }
  const mean = sums.reduce((color, sum, byte) => color | (Math.round(sum / Math.max(1, count)) << (8 * byte)), 0);
  for (let at = 0; at < pixels.length; at++) if (!done[at]) settle(at, mean);
}
