// File LUTs and Film need the pixels under their adjustment layer.
// Give each a drawable copy of that part of the stage, including any
// lower adjustments, bounded by the nearest isolated group. One lying right
// on another reads that one's pixels instead.

import type { Lut } from "../../src/protocol/lutFile.ts";
import { createLutRenderer, type LutRenderer } from "./videoLut.ts";

// Each paint reads the bitmap back to the GPU, so one past this many pixels
// is drawn coarser instead.
const MAX_PIXELS = 3840 * 2160;

interface ElementDrawing extends CanvasRenderingContext2D {
  drawElementImage(element: Element, x: number, y: number, width: number, height: number): void;
}

interface PaintedCanvas extends HTMLCanvasElement {
  requestPaint(): void;
}

let gpu: boolean | undefined;

export function drawsHtml(): boolean {
  return (
    typeof CanvasRenderingContext2D === "function" &&
    "drawElementImage" in CanvasRenderingContext2D.prototype &&
    "requestPaint" in HTMLCanvasElement.prototype
  );
}

/** Whether this browser draws HTML in a canvas and a LUT on the GPU, which
 * a LUT file's look on the stage needs. */
export function drawsLutFiles(): boolean {
  if (!drawsHtml()) return false;
  gpu ??= drawsWebGl2();
  return gpu;
}

// Asked once, the context given back at once: a page holds only so many.
function drawsWebGl2(): boolean {
  if (typeof OffscreenCanvas !== "function") return false;
  const gl = new OffscreenCanvas(1, 1).getContext("webgl2");
  gl?.getExtension("WEBGL_lose_context")?.loseContext();
  return gl !== null;
}

export type BackdropDraw = {
  /** Keeps its canvas across the stage's rebuilds. */
  key: string;
  /** Its element on the stage, which the canvas fills. */
  item: HTMLElement;
  width: number;
  height: number;
  /** A fresh copy of what lies beneath it, as a layer list holding the
   * SVG filters its layers name. A lower draw's canvas in it is an empty one
   * naming that draw in `data-copy-of`, which the stage fills. */
  beneath(): HTMLElement;
  /** The draw it lies right on. What that one read and its result over it
   * are all this one reads, so nothing is copied. */
  under?: string;
} & ({ lut: Lut } | { scale(): number; paint(canvas: HTMLCanvasElement, input: HTMLCanvasElement): void });

export interface StageSampler {
  element: HTMLCanvasElement;
  draw(root: HTMLElement, width: number, height: number): void;
  /** One pixel of the copy at its full size, not the sample's: undefined
   * until the copy has painted, or if the browser refused the read. */
  pixel(x: number, y: number): Uint8ClampedArray | undefined;
}

/** Only histogram and scope measurements need a CPU read of the sample. */
export function samplePixels(image: HTMLCanvasElement | undefined): Uint8ClampedArray {
  try {
    const context = image?.getContext("2d");
    if (image && context) return context.getImageData(0, 0, image.width, image.height).data;
  } catch {
    // The browser can display an image but refuse access to its pixels.
  }
  return new Uint8ClampedArray();
}

type OnSample = (image: HTMLCanvasElement | undefined) => void;

export interface LutStage {
  /** Draws these, lowest first, once the stage is built. */
  draw(draws: readonly BackdropDraw[]): void;
  /** Draws what reads this one again, its pixels having changed. */
  redrawAbove(key: string): void;
  /** Draws them again at the screen pixels a canvas pixel spans now. */
  rescale(): void;
  /** The image is reused by the next paint or color probe. */
  sampler(onSample: OnSample): StageSampler | undefined;
  dispose(): void;
}

let serial = 0;

// A copy draws only the SVG masks and gradients and, behind a backdrop filter,
// the filters inside it, and an id the page holds twice names the first: each
// copy's take ids of their own, and what names them follows. A style set
// through the DOM is written back by the browser in double quotes, so either
// quote, or none, names one.
function ownIds(root: Element): void {
  const renamed = new Map<string, string>();
  for (const each of root.querySelectorAll("filter[id], mask[id], linearGradient[id], radialGradient[id]")) {
    const id = `${each.id}-${++serial}`;
    renamed.set(each.id, id);
    each.id = id;
  }
  if (!renamed.size) return;
  for (const name of ["style", "filter", "fill", "mask"]) {
    for (const element of root.querySelectorAll(`[${name}*='url(']`)) {
      const value = element.getAttribute(name) ?? "";
      element.setAttribute(
        name,
        value.replace(/url\((['"]?)#([^'")]+)\1\)/g, (whole, _quote: string, id: string) => {
          const next = renamed.get(id);
          return next ? `url('#${next}')` : whole;
        }),
      );
    }
  }
}

/** LUT looks on the stage `box`, drawn at `scale()` bitmap pixels to a
 * canvas pixel. */
export function createLutStage(box: HTMLElement, scale: () => number): LutStage {
  let canvases = new Map<string, PaintedCanvas>();
  // Lowest first.
  let draws: readonly BackdropDraw[] = [];
  let renderer: LutRenderer | undefined;
  let frame = 0;
  // Those the next paint draws, and when each was drawn last.
  const due = new Set<string>();
  const drawnAt = new Map<string, CSSNumberish | null>();
  // The draws each one reads, what it read last, and which drawing it holds.
  const reads = new Map<string, Set<string | undefined>>();
  const inputs = new Map<string, HTMLCanvasElement>();
  const versions = new Map<string, number>();
  const filled = new WeakMap<HTMLCanvasElement, number>();
  const samplers = new Set<HTMLCanvasElement>();

  // The browser asks for the canvases in an order of its own, and only for
  // those whose copy changed. The first it asks for draws every one that is
  // due, or a layer would show what lay beneath it before.
  function asked(key: string): void {
    if (drawnAt.get(key) === document.timeline.currentTime) return;
    due.add(key);
    drawDue();
  }

  // Lowest first, each with all that reads it, so a change reaches the top
  // layer in the frame it is made.
  function drawDue(): void {
    const changed = new Set<string>();
    for (const draw of draws) {
      const { key } = draw;
      if (!due.delete(key) && ![...changed].some((lower) => reads.get(key)?.has(lower))) continue;
      changed.add(key);
      paint(draw);
    }
    if (!changed.size) return;
    for (const each of samplers) {
      if (each.isConnected) fillCopies(each);
      else samplers.delete(each);
    }
  }

  function paint(draw: BackdropDraw): void {
    const { key } = draw;
    const canvas = canvases.get(key);
    const context = canvas?.getContext("2d") as ElementDrawing | null | undefined;
    if (!canvas || !context) return;
    context.reset();
    const root = canvas.firstElementChild;
    try {
      if (draw.under !== undefined) {
        for (const each of [inputs.get(draw.under), canvases.get(draw.under)]) if (each) context.drawImage(each, 0, 0);
      } else if (root) {
        // The browser asks for it again after a write, maybe ahead of those
        // under it: due, it is drawn after them.
        if (fillCopies(root)) due.add(key);
        context.drawElementImage(root, 0, 0, canvas.width, canvas.height);
      }
    } catch {
      context.reset();
      return;
    }
    drawnAt.set(key, document.timeline.currentTime);
    versions.set(key, ++serial);
    if ("paint" in draw || draws.some(({ under }) => under === key)) {
      const input = document.createElement("canvas");
      input.width = canvas.width;
      input.height = canvas.height;
      input.getContext("2d")?.drawImage(canvas, 0, 0);
      inputs.set(key, input);
      if ("paint" in draw) {
        draw.paint(canvas, input);
        return;
      }
    }
    renderer ??= createLutRenderer();
    const looked = renderer.draw(canvas, canvas.width, canvas.height, draw.lut);
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (looked) context.drawImage(looked, 0, 0);
    canvas.dataset.drawn = String(serial);
  }

  // The browser asks for a copy's paint again after a write to a canvas in
  // it. One that holds the latest drawing is left alone, or that never ends.
  function fillCopies(root: Element): boolean {
    let wrote = false;
    for (const copy of root.querySelectorAll<HTMLCanvasElement>("canvas[data-copy-of]")) {
      const key = copy.dataset.copyOf ?? "";
      const from = canvases.get(key);
      const version = versions.get(key);
      if (!from || version === undefined || filled.get(copy) === version) continue;
      filled.set(copy, version);
      copy.width = from.width;
      copy.height = from.height;
      copy.getContext("2d")?.drawImage(from, 0, 0);
      wrote = true;
    }
    return wrote;
  }

  function mount(canvas: PaintedCanvas, root: HTMLElement): void {
    root.setAttribute("drawable", "");
    root.inert = true;
    // The browser moves and sizes images to whole screen pixels, which at a
    // display scale such as 150% are parts of a canvas pixel: layers would sit
    // beside where the flattened image has them. At one screen pixel to a
    // canvas pixel there is nothing to round.
    root.style.setProperty("zoom", String(1 / (window.devicePixelRatio || 1)));
    ownIds(root);
    canvas.replaceChildren(root);
    canvas.requestPaint();
  }

  function fill(canvas: PaintedCanvas, draw: BackdropDraw): void {
    if ("scale" in draw) sized(canvas, draw.width, draw.height, draw.scale());
    due.add(draw.key);
    if (draw.under !== undefined) {
      reads.set(draw.key, new Set([draw.under]));
      canvas.replaceChildren();
      canvas.requestPaint();
      return;
    }
    const root = draw.beneath();
    const copies = root.querySelectorAll<HTMLElement>("canvas[data-copy-of]");
    reads.set(draw.key, new Set(Array.from(copies, (copy) => copy.dataset.copyOf)));
    mount(canvas, root);
  }

  function drawable(): PaintedCanvas {
    const canvas = document.createElement("canvas") as PaintedCanvas;
    canvas.setAttribute("aria-hidden", "true");
    // The attribute that lets a canvas draw its HTML has had each name.
    canvas.setAttribute("content", "drawable");
    canvas.setAttribute("layoutsubtree", "");
    return canvas;
  }

  function made(draw: BackdropDraw): PaintedCanvas {
    const canvas = drawable();
    canvas.className = "lut" in draw ? "canvas-lut" : "canvas-film-layer";
    canvas.dataset.backdrop = draw.key;
    canvas.addEventListener("paint", () => asked(draw.key));
    return canvas;
  }

  function sized(
    canvas: HTMLCanvasElement,
    width: number,
    height: number,
    by = Math.min(scale(), Math.sqrt(MAX_PIXELS / (width * height))),
  ): boolean {
    const across = Math.max(1, Math.round(width * by));
    const down = Math.max(1, Math.round(height * by));
    if (canvas.width === across && canvas.height === down) return false;
    if (canvas.width !== across) canvas.width = across;
    if (canvas.height !== down) canvas.height = down;
    return true;
  }

  function sampler(onSample: OnSample): StageSampler | undefined {
    if (!drawsHtml()) return;
    const element = drawable();
    const contextOf = () => element.getContext("2d") as ElementDrawing | null;
    let full = { width: 0, height: 0 };
    element.addEventListener("paint", () => {
      const context = contextOf();
      const root = element.firstElementChild;
      if (!context || !root) return;
      const { width, height } = element;
      drawDue();
      fillCopies(root);
      try {
        context.reset();
        context.drawElementImage(root, 0, 0, width, height);
      } catch {
        onSample(undefined);
        return;
      }
      onSample(element);
    });
    return {
      element,
      draw(root, width, height) {
        full = { width, height };
        sized(element, width, height, Math.min(1, 512 / Math.max(width, height)));
        mount(element, root);
        samplers.add(element);
      },
      pixel(x, y) {
        const context = contextOf();
        const root = element.firstElementChild;
        if (!context || !root) return;
        try {
          context.reset();
          // Clipped, or the whole copy is drawn at full size for its one pixel.
          context.beginPath();
          context.rect(0, 0, 1, 1);
          context.clip();
          context.drawElementImage(root, -Math.floor(x), -Math.floor(y), full.width, full.height);
          return context.getImageData(0, 0, 1, 1).data;
        } catch {
          return;
        }
      },
    };
  }

  function cancelFrame(): void {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  }

  // Film keeps its pixel size through zoom. Start at the first resized LUT
  // unless a change to the artwork, including a painted mask, is pending.
  function fillAll(resize: boolean): void {
    let redraw = !resize || !!frame || changed(observer.takeRecords());
    cancelFrame();
    for (const draw of draws) {
      const canvas = canvases.get(draw.key);
      if (!canvas) continue;
      if (resize && "lut" in draw && sized(canvas, draw.width, draw.height)) redraw = true;
      if (redraw) fill(canvas, draw);
    }
    observer.takeRecords();
  }

  // A layer dragged, scaled or typed in changes its element in place, so
  // every copy is made again on the next frame. Changes to the copies
  // themselves are this stage's own.
  const observer = new MutationObserver((records) => {
    if (frame || !changed(records)) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      fillAll(false);
    });
  });
  const changed = (records: MutationRecord[]) => records.some((record) => !insideCopy(record.target));
  const insideCopy = (node: Node) =>
    (node instanceof Element ? node : node.parentElement)?.closest("canvas[data-backdrop]") !== null;

  return {
    draw(next) {
      cancelFrame();
      draws = next;
      for (const held of [due, drawnAt, reads, inputs, versions]) held.clear();
      const kept = new Map<string, PaintedCanvas>();
      for (const draw of next) {
        const held = canvases.get(draw.key);
        const canvas = held && held.classList.contains("canvas-lut") === "lut" in draw ? held : made(draw);
        if ("lut" in draw) sized(canvas, draw.width, draw.height);
        draw.item.append(canvas);
        fill(canvas, draw);
        kept.set(draw.key, canvas);
      }
      canvases = kept;
      if (next.length) observer.observe(box, { subtree: true, childList: true, attributes: true, characterData: true });
      else observer.disconnect();
      observer.takeRecords();
    },
    redrawAbove(key) {
      versions.set(key, ++serial);
      for (const draw of draws) {
        if (!reads.get(draw.key)?.has(key)) continue;
        due.add(draw.key);
        canvases.get(draw.key)?.requestPaint();
      }
    },
    rescale: () => fillAll(true),
    sampler,
    dispose() {
      observer.disconnect();
      cancelFrame();
      renderer?.dispose();
      canvases.clear();
    },
  };
}
