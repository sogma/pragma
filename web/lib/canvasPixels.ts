import { rotatedBox } from "../../src/protocol/canvasTransform.ts";
import { el } from "./dom.ts";

type Bitmap = HTMLImageElement | HTMLCanvasElement;
const samples = new WeakMap<Bitmap, { key: string; canvas: HTMLCanvasElement }>();

// A full layer can extend far past the document. Leave oversized layers
// to the browser instead of allocating an unbounded second bitmap.
const MAX_PIXELS = 4096 * 4096;

/** Resample a bitmap in document pixels before the viewport magnifies it.
 * Keep its source in place for hit testing, editing and backdrop samples. */
export function magnifyBitmap(content: HTMLElement, width: number, height: number, rotation = 0): void {
  const source = content.querySelector<Bitmap>(":scope > img, :scope > .canvas-film-render, .canvas-painting > canvas");
  if (!source) return;
  if (source instanceof HTMLImageElement ? !source.complete || !source.naturalWidth : !source.width || !source.height)
    return;
  // Quarter turns already land on the document grid and can stay in CSS.
  const angle = rotation % 90 ? rotation : 0;
  if (!angle && source.classList.contains("canvas-film-render")) return;
  const bounds = rotatedBox({ width, height, x: 0, y: 0 }, angle);
  if (bounds.width * bounds.height > MAX_PIXELS || Math.max(bounds.width, bounds.height) > 16384) return;
  const key = [width, height, angle, source.dataset.drawn, source.style.cssText].join();
  let held = samples.get(source);
  if (held?.key !== key) {
    const canvas = held?.canvas ?? el("canvas", "canvas-resampled");
    canvas.setAttribute("aria-hidden", "true");
    canvas.width = bounds.width;
    canvas.height = bounds.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    context.imageSmoothingQuality = "high";
    context.translate(bounds.width / 2, bounds.height / 2);
    context.rotate((angle * Math.PI) / 180);
    context.translate(-width / 2, -height / 2);
    if (source.parentElement?.classList.contains("canvas-painting")) {
      // The painted sheet can keep clear room around a growing stroke.
      const { left, top, width, height } = source.style;
      context.drawImage(
        source,
        Number.parseFloat(left),
        Number.parseFloat(top),
        Number.parseFloat(width),
        Number.parseFloat(height),
      );
    } else context.drawImage(source, 0, 0, width, height);
    canvas.style.transform = `translate(-50%, -50%) rotate(${-angle}deg)`;
    held = { key, canvas };
    samples.set(source, held);
  }
  if (held.canvas.parentElement !== content) content.append(held.canvas);
}
