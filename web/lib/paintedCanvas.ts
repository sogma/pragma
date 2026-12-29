// A painted image on screen and as a file: the <canvas> a stroke draws into,
// its thumbnail, its PNG, and the image it starts from.
import { type AreaCoverage, type AreaShape, coveredRows, outlinesOf } from "../../src/protocol/canvasArea.ts";
import { el } from "./dom.ts";
import {
  boxHeight,
  boxWidth,
  changedBox,
  clipBox,
  joinBoxes,
  MAX_HALVINGS,
  meanPixels,
  type PaintBox,
  type PaintedImage,
  paintedImage,
  shrunkPixels,
  TILE,
  wholeCells,
} from "./paint.ts";
import type { Matrix } from "./paintPlace.ts";

// The room left where a frame grew, so a stroke that goes on growing it
// doesn't redraw the image at every step.
const ROOM = 256;
const MAX_SIDE = 16_384;
// The rows written at once: a large image's bytes aren't all held twice.
const BAND = 1024;

export interface PaintView {
  /** As large as the image's frame at `place`'s size. */
  readonly element: HTMLElement;
  readonly shown: PaintedImage | undefined;
  /** Draws `image`; `changed` names the pixels that differ from the last
   * time this same image was shown. */
  show(image: PaintedImage, changed?: PaintBox): void;
  /** The size the frame is drawn at, in canvas pixels. */
  size(size: { width: number; height: number }): void;
  /** Keeps as many pixels as show at `zoom`, screen pixels to a canvas one. */
  fit(zoom: number): void;
}

/** Draws the part of the image in `box` on a canvas that starts at `area`'s
 * corner, both of whole cells, one pixel to a cell. */
function write(canvas: HTMLCanvasElement, image: PaintedImage, box: PaintBox, area: PaintBox, halvings = 0): void {
  const context = canvas.getContext("2d");
  if (!context) return;
  const side = 1 << halvings;
  for (let top = box.top; top < box.bottom; top += BAND) {
    const band = { ...box, top, bottom: Math.min(box.bottom, top + BAND) };
    const pixels = new Uint8ClampedArray(meanPixels(image, band, halvings).buffer);
    const drawn = new ImageData(pixels, boxWidth(band) / side, boxHeight(band) / side);
    context.putImageData(drawn, (band.left - area.left) / side, (band.top - area.top) / side);
  }
}

// `area` stretched to hold `frame`, with room past each edge it moved.
function roomier(area: PaintBox, frame: PaintBox): PaintBox {
  const across = Math.max(ROOM, boxWidth(frame) >> 2);
  const down = Math.max(ROOM, boxHeight(frame) >> 2);
  const roomy = {
    left: frame.left < area.left ? frame.left - across : area.left,
    top: frame.top < area.top ? frame.top - down : area.top,
    right: frame.right > area.right ? frame.right + across : area.right,
    bottom: frame.bottom > area.bottom ? frame.bottom + down : area.bottom,
  };
  return Math.max(boxWidth(roomy), boxHeight(roomy)) > MAX_SIDE ? joinBoxes(area, frame) : roomy;
}

const holds = (outer: PaintBox, inner: PaintBox) =>
  outer.left <= inner.left && outer.top <= inner.top && outer.right >= inner.right && outer.bottom >= inner.bottom;

export function createPaintView(): PaintView {
  const element = el("span", "canvas-painting");
  const canvas = el("canvas");
  canvas.setAttribute("aria-hidden", "true");
  element.append(canvas);
  let area: PaintBox | undefined;
  let shown: PaintedImage | undefined;
  let frame: PaintBox | undefined;
  let drawn = { width: 0, height: 0 };
  let draws = 0;
  // A browser scales a <canvas> down roughly, dropping thin lines an <img>
  // keeps: this one holds the image halved until about a pixel shows as one.
  let halvings = 0;
  let zoom = 1;

  function halvingsOf(of: PaintBox): number {
    const scale = Math.max(drawn.width / boxWidth(of), drawn.height / boxHeight(of)) * zoom;
    const wanted = Math.floor(-Math.log2(scale * (window.devicePixelRatio || 1)));
    return Math.min(MAX_HALVINGS, Math.max(0, wanted));
  }

  function place(): void {
    if (!area || !frame) return;
    const across = drawn.width / boxWidth(frame);
    const down = drawn.height / boxHeight(frame);
    element.style.width = `${drawn.width}px`;
    element.style.height = `${drawn.height}px`;
    canvas.style.left = `${(area.left - frame.left) * across}px`;
    canvas.style.top = `${(area.top - frame.top) * down}px`;
    canvas.style.width = `${boxWidth(area) * across}px`;
    canvas.style.height = `${boxHeight(area) * down}px`;
  }

  function show(image: PaintedImage, changed?: PaintBox): void {
    if (!shown) halvings = halvingsOf(image.frame);
    const side = 1 << halvings;
    let redraw = image === shown ? changed : shown && changedBox(shown, image);
    if (!area || !holds(area, image.frame)) {
      area = wholeCells(area && shown ? roomier(area, image.frame) : image.frame, side);
      canvas.width = boxWidth(area) / side;
      canvas.height = boxHeight(area) / side;
      redraw = image.frame;
    }
    shown = image;
    frame = image.frame;
    place();
    const box = redraw && wholeCells(clipBox(redraw, area), side);
    if (!box || boxWidth(box) <= 0 || boxHeight(box) <= 0) return;
    write(canvas, image, box, area, halvings);
    // New pixels are no change to the page: this attribute tells whoever
    // watches the stage, such as a LUT over it, to read it again.
    canvas.dataset.drawn = String(++draws);
  }

  return {
    element,
    get shown() {
      return shown;
    },
    show,
    size(size) {
      drawn = size;
      place();
    },
    fit(next) {
      zoom = next;
      if (!shown || halvingsOf(shown.frame) === halvings) return;
      halvings = halvingsOf(shown.frame);
      area = undefined;
      show(shown);
    },
  };
}

// A copy past this many pixels is drawn coarser: what reads one is no larger.
const MAX_COPY = 3840 * 2160;
const PAINTINGS =
  ".canvas-painting > canvas, canvas.canvas-film-render, canvas.canvas-live-mask, canvas.canvas-object-live";

/** Draws the painted images of `from` into those of its clone, whose
 * canvases come empty. */
export function copyPaintings(from: Element, clone: Element): void {
  const copies = clone.querySelectorAll<HTMLCanvasElement>(PAINTINGS);
  from.querySelectorAll<HTMLCanvasElement>(PAINTINGS).forEach((canvas, index) => {
    const copy = copies[index];
    if (!copy || !canvas.width || !canvas.height) return;
    const scale = Math.min(1, Math.sqrt(MAX_COPY / (canvas.width * canvas.height)));
    copy.width = Math.max(1, Math.round(canvas.width * scale));
    copy.height = Math.max(1, Math.round(canvas.height * scale));
    copy.getContext("2d")?.drawImage(canvas, 0, 0, copy.width, copy.height);
    if (copy.style.transform) return;
    // A canvas drawn inside another one is cropped by its distance from the
    // corner, its layer's place included, unless it has a transform. So one
    // at its layer's own corner takes one too.
    copy.style.transform = `translate(${copy.style.left || 0}, ${copy.style.top || 0})`;
    copy.style.left = copy.style.top = "0";
  });
}

const THUMB_SIDE = 128;
const thumbs = new WeakMap<PaintedImage, ReturnType<typeof shrunkPixels>>();

/** The image small, as a new element. */
export function paintedThumb(image: PaintedImage): HTMLCanvasElement {
  const small = thumbs.get(image) ?? shrunkPixels(image, THUMB_SIDE);
  thumbs.set(image, small);
  const canvas = el("canvas");
  canvas.width = small.width;
  canvas.height = small.height;
  canvas.getContext("2d")?.putImageData(new ImageData(small.data, small.width, small.height), 0, 0);
  return canvas;
}

/** The pixels of the image's frame, as a new element. */
export function paintedCanvas(image: PaintedImage): HTMLCanvasElement {
  const { frame } = image;
  const canvas = el("canvas");
  canvas.width = boxWidth(frame);
  canvas.height = boxHeight(frame);
  write(canvas, image, frame, frame);
  return canvas;
}

/** The image as a PNG of its frame. */
export function encodePainted(image: PaintedImage): Promise<Blob> {
  const canvas = paintedCanvas(image);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The painted layer couldn't be saved."))));
  });
}

/** The pixels of the picture at `url`, as the browser draws it. */
export async function readPicture(url: string): Promise<PaintedImage> {
  const picture = new Image();
  picture.src = url;
  await picture.decode();
  const { naturalWidth: width, naturalHeight: height } = picture;
  const canvas = el("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context || !width || !height) throw new Error("This image couldn't be read.");
  context.drawImage(picture, 0, 0);
  return paintedImage(new Uint32Array(context.getImageData(0, 0, width, height).data.buffer), width, height);
}

/** The pixels of an image that is no file of the space. */
export async function readPictureFile(file: Blob): Promise<PaintedImage> {
  const url = URL.createObjectURL(file);
  try {
    return await readPicture(url);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Keep the samples on their own grid. The overlay and a stroke on a
 * rotated or stretched layer each place that grid with their own transform. */
export function coverageCanvas({ width, height, rows }: AreaCoverage, color?: string): HTMLCanvasElement {
  const canvas = el("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return canvas;
  const band = context.createImageData(width, Math.min(height, BAND));
  for (let top = 0; top < height; top += BAND) {
    if (top) band.data.fill(0);
    for (let y = top; y < Math.min(top + BAND, height); y++) {
      const { offset, values } = rows[y];
      const start = (y - top) * width + offset;
      for (let x = 0; x < values.length; x++) band.data[4 * (start + x) + 3] = values[x];
    }
    context.putImageData(band, 0, top);
  }
  if (color) {
    context.globalCompositeOperation = "source-in";
    context.fillStyle = color;
    context.fillRect(0, 0, width, height);
  }
  return canvas;
}

/** What a stroke may change under a selected area, tile by tile. */
export function maskOf(area: AreaShape, matrix: Matrix): ((left: number, top: number) => Uint8Array) | undefined {
  const [a, b, c, d, e, f] = matrix;
  const coverage = area.kind === "outlines" ? area.coverage : undefined;
  // A tiny selection can lie entirely between the samples a browser takes
  // when scaling an image down. Average the cells for unrotated layers.
  if (coverage && b === 0 && c === 0 && a > 0 && d > 0) {
    return (left, top) => {
      const mask = new Uint8Array(TILE * TILE);
      const box = { x: (left - e) / a, y: (top - f) / d, width: TILE / a, height: TILE / d };
      coveredRows(area, box, { width: TILE, height: TILE }, (row, shares) => {
        for (let x = 0; x < TILE; x++) mask[row * TILE + x] = Math.round(shares[x] * 255);
      });
      return mask;
    };
  }
  const canvas = el("canvas");
  canvas.width = canvas.height = TILE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  const bitmap = coverage && coverageCanvas(coverage);
  const shape = new Path2D();
  if (!bitmap) {
    for (const outline of outlinesOf(area)) {
      shape.moveTo(outline[0], outline[1]);
      for (let i = 2; i < outline.length; i += 2) shape.lineTo(outline[i], outline[i + 1]);
      shape.closePath();
    }
  }
  return (left, top) => {
    context.resetTransform();
    context.clearRect(0, 0, TILE, TILE);
    context.setTransform(a, b, c, d, e - left, f - top);
    if (bitmap && coverage) {
      const { x, y, width, height } = coverage.box;
      context.drawImage(bitmap, x, y, width, height);
    } else context.fill(shape);
    const { data } = context.getImageData(0, 0, TILE, TILE);
    return Uint8Array.from({ length: TILE * TILE }, (_, i) => data[i * 4 + 3]);
  };
}
