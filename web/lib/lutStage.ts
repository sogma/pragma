// File LUTs and Film need the pixels under their adjustment layer.
// Give each a drawable copy of that part of the stage, including any
// lower adjustments, bounded by the nearest isolated group.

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
   * SVG filters its layers name. */
  beneath(): HTMLElement;
} & ({ lut: Lut } | { scale(): number; paint(canvas: HTMLCanvasElement, primary: boolean): void });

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
  /** An edit underneath another copied backdrop needs a new copy. */
  needsCopy(key: string): boolean;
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
    if (each.closest("[drawable]") !== root) continue;
    const id = `${each.id}-${++serial}`;
    renamed.set(each.id, id);
    each.id = id;
  }
  if (!renamed.size) return;
  for (const name of ["style", "filter", "fill", "mask"]) {
    for (const element of root.querySelectorAll(`[${name}*='url(']`)) {
      if (element.closest("[drawable]") !== root) continue;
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
  let draws: readonly BackdropDraw[] = [];
  let byKey = new Map<string, BackdropDraw>();
  let renderer: LutRenderer | undefined;
  let frame = 0;
  const watched = new WeakSet<HTMLCanvasElement>();

  function paint(canvas: HTMLCanvasElement): void {
    const context = canvas.getContext("2d") as ElementDrawing | null;
    if (!context) return;
    context.reset();
    const draw = byKey.get(canvas.dataset.backdrop ?? "");
    const root = canvas.firstElementChild;
    if (!draw || !root) return;
    try {
      context.drawElementImage(root, 0, 0, canvas.width, canvas.height);
    } catch {
      context.reset();
      return;
    }
    if ("paint" in draw) {
      draw.paint(canvas, canvas.parentElement === draw.item);
      return;
    }
    renderer ??= createLutRenderer();
    const looked = renderer.draw(canvas, canvas.width, canvas.height, draw.lut);
    context.clearRect(0, 0, canvas.width, canvas.height);
    if (looked) context.drawImage(looked, 0, 0);
    if (canvas.parentElement === draw.item) canvas.dataset.drawn = String(++serial);
  }

  function watch(canvas: PaintedCanvas): void {
    if (!watched.has(canvas)) {
      watched.add(canvas);
      canvas.addEventListener("paint", () => paint(canvas));
    }
    canvas.requestPaint();
  }

  // A copy of a lower LUT layer's element holds a copy of its canvas, which
  // draws nothing until it is painted too.
  function mount(canvas: PaintedCanvas, root: HTMLElement): void {
    root.setAttribute("drawable", "");
    root.inert = true;
    for (const drawn of [root, ...root.querySelectorAll("[drawable]")]) ownIds(drawn);
    canvas.replaceChildren(root);
    for (const copy of root.querySelectorAll<PaintedCanvas>("canvas[data-backdrop]")) watch(copy);
  }

  function fill(canvas: PaintedCanvas, draw: BackdropDraw): void {
    if ("scale" in draw) sized(canvas, draw.width, draw.height, draw.scale());
    mount(canvas, draw.beneath());
    watch(canvas);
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
        element.requestPaint();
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
      byKey = new Map(next.map((draw) => [draw.key, draw]));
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
    needsCopy: (key) => draws.at(-1)?.key !== key && byKey.has(key),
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
