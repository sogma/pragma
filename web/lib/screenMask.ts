// A layer's mask as the screen shows it while a stroke paints it: drawn from
// its pixels on a <canvas>, which no picture has to load for.
import { type LayerMask, maskBlur } from "../../src/protocol/canvasMask.ts";
import { type LiveFrame, redraw, sheet } from "./liveDrawing.ts";
import type { PlacedMask } from "./maskPixels.ts";
import {
  boxHeight,
  boxWidth,
  clipBox,
  isEmpty,
  MAX_HALVINGS,
  meanPixels,
  type PaintBox,
  type PaintedImage,
  wholeCells,
} from "./paint.ts";

export interface ScreenMask {
  /** What shows of each screen pixel, as its alpha. */
  readonly context: CanvasRenderingContext2D;
  /** Says which part of the frame changed. */
  write(image: PaintedImage, changed: PaintBox): PaintBox;
}

/** The mask on a context `frame`'s size; undefined where this browser can't
 * soften it. Its pixels go in as they are, halved until about one shows as
 * one, and are scaled, softened and faded from there. */
export function screenMask(frame: LiveFrame, mask: LayerMask, { image, box }: PlacedMask): ScreenMask | undefined {
  const pitch = (box.width / boxWidth(image.frame)) * frame.scale;
  const origin = { x: frame.x + box.x * frame.scale, y: frame.y + box.y * frame.scale };
  const deviation = maskBlur(mask) * frame.scale;
  const spread = Math.ceil(deviation * 3);
  const halvings = Math.min(MAX_HALVINGS, Math.max(0, Math.floor(-Math.log2(pitch))));
  const side = 1 << halvings;
  const { opacity = 1 } = mask;
  const whole: PaintBox = { left: 0, top: 0, right: frame.width, bottom: frame.height };
  const grown = (area: PaintBox, by: number): PaintBox => ({
    left: area.left - by,
    top: area.top - by,
    right: area.right + by,
    bottom: area.bottom + by,
  });
  const toMask = (area: PaintBox): PaintBox => ({
    left: Math.floor((area.left - origin.x) / pitch) + image.frame.left,
    top: Math.floor((area.top - origin.y) / pitch) + image.frame.top,
    right: Math.ceil((area.right - origin.x) / pitch) + image.frame.left,
    bottom: Math.ceil((area.bottom - origin.y) / pitch) + image.frame.top,
  });
  // One cell more on each side, which scaling reads.
  const held = wholeCells(grown(toMask(grown(whole, spread * 2)), side), side);
  const inside = wholeCells(clipBox(held, image.frame), side);
  const cells = sheet({ width: boxWidth(held) / side, height: boxHeight(held) / side });
  const context = sheet(frame);
  if (!cells || !context || (deviation && !("filter" in context))) return undefined;

  function fillCells(from: PaintedImage, part: PaintBox): void {
    if (isEmpty(part)) return;
    const pixels = meanPixels(from, part, halvings);
    for (let i = 0; i < pixels.length; i++) pixels[i] = (pixels[i] & 255) << 24;
    const drawn = new ImageData(new Uint8ClampedArray(pixels.buffer), boxWidth(part) / side, boxHeight(part) / side);
    cells?.putImageData(drawn, (part.left - held.left) / side, (part.top - held.top) / side);
  }

  // A mask runs on past its picture as its outermost pixels.
  function runOn(): void {
    if (!cells || isEmpty(inside)) return;
    const [left, top] = [(inside.left - held.left) / side, (inside.top - held.top) / side];
    const [right, bottom] = [(inside.right - held.left) / side, (inside.bottom - held.top) / side];
    const { width, height } = cells.canvas;
    const { canvas } = cells;
    cells.save();
    cells.imageSmoothingEnabled = false;
    cells.globalCompositeOperation = "copy";
    const stretch = (from: [number, number, number, number], to: [number, number, number, number]) => {
      if (to[2] <= 0 || to[3] <= 0) return;
      cells.save();
      cells.beginPath();
      cells.rect(...to);
      cells.clip();
      cells.drawImage(canvas, ...from, ...to);
      cells.restore();
    };
    const down = bottom - top;
    stretch([left, top, 1, down], [0, top, left, down]);
    stretch([right - 1, top, 1, down], [right, top, width - right, down]);
    stretch([0, top, width, 1], [0, 0, width, top]);
    stretch([0, bottom - 1, width, 1], [0, bottom, width, height - bottom]);
    cells.restore();
  }

  // Scaled from its own grid, so a part drawn again lands on the same pixels
  // as the whole did.
  function drawCells(part: PaintBox): void {
    if (!context || !cells) return;
    const read = clipBox(wholeCells(grown(toMask(grown(part, spread)), side), side), held);
    if (isEmpty(read)) return;
    const [left, top] = [(read.left - held.left) / side, (read.top - held.top) / side];
    const [across, down] = [boxWidth(read) / side, boxHeight(read) / side];
    context.imageSmoothingEnabled = true;
    context.drawImage(
      cells.canvas,
      left,
      top,
      across,
      down,
      origin.x + (read.left - image.frame.left) * pitch,
      origin.y + (read.top - image.frame.top) * pitch,
      across * side * pitch,
      down * side * pitch,
    );
  }

  return {
    context,
    write(from, changed) {
      const part = clipBox(wholeCells(changed, side), inside);
      fillCells(from, part);
      const edge = {
        left: part.left <= inside.left,
        top: part.top <= inside.top,
        right: part.right >= inside.right,
        bottom: part.bottom >= inside.bottom,
      };
      if (!isEmpty(part) && Object.values(edge).some(Boolean)) runOn();
      const across = (n: number) => origin.x + (n - image.frame.left) * pitch;
      const down = (n: number) => origin.y + (n - image.frame.top) * pitch;
      const reached = grown(
        {
          left: edge.left ? 0 : Math.floor(across(changed.left)),
          top: edge.top ? 0 : Math.floor(down(changed.top)),
          right: edge.right ? frame.width : Math.ceil(across(changed.right)),
          bottom: edge.bottom ? frame.height : Math.ceil(down(changed.bottom)),
        },
        spread + Math.ceil(side * pitch) + 1,
      );
      const drawn = clipBox(reached, whole);
      if (isEmpty(drawn)) return drawn;
      redraw(context, drawn, () => {
        context.globalAlpha = opacity;
        if (deviation) context.filter = `blur(${deviation}px)`;
        drawCells(drawn);
        if (deviation) context.filter = "none";
        if (opacity === 1) return;
        context.globalAlpha = 1 - opacity;
        context.globalCompositeOperation = "lighter";
        context.fillStyle = "#ffffff";
        context.fillRect(drawn.left, drawn.top, boxWidth(drawn), boxHeight(drawn));
      });
      return drawn;
    },
  };
}
