import { type AreaBox, type AreaShape, areaBox, coveredRows } from "../../src/protocol/canvasArea.ts";
import { boxHeight, boxWidth, clipBox, isEmpty, type PaintBox, type PaintedImage, TILE, tileKey } from "./paint.ts";

// The search holds several grids per pixel. Shrink the margin before giving
// up on a large selection, keeping each sampled pixel at canvas resolution.
const MOST_PIXELS = 4_000_000;

interface Sample extends AreaBox {
  frame: PaintBox;
  mask: Uint8Array;
}

/** The surrounding pixels to sample and the selection's coverage within them. */
export function contentSample(area: AreaShape, width: number, height: number): Sample {
  const canvas = { left: 0, top: 0, right: width, bottom: height };
  const box = areaBox(area);
  const frame = clipBox(canvas, {
    left: Math.floor(box.x),
    top: Math.floor(box.y),
    right: Math.ceil(box.x + box.width),
    bottom: Math.ceil(box.y + box.height),
  });
  if (isEmpty(frame)) throw new Error("Select an area inside the canvas.");
  if (boxWidth(frame) * boxHeight(frame) > MOST_PIXELS) {
    throw new Error("Select a smaller area or fill it in parts.");
  }
  const around = (margin: number) =>
    clipBox(canvas, {
      left: frame.left - margin,
      top: frame.top - margin,
      right: frame.right + margin,
      bottom: frame.bottom + margin,
    });
  let low = 0;
  let high = Math.max(112, Math.round(Math.max(boxWidth(frame), boxHeight(frame)) * 0.84));
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const sample = around(mid);
    if (boxWidth(sample) * boxHeight(sample) > MOST_PIXELS) high = mid - 1;
    else low = mid;
  }
  const sample = around(low);
  const crop = { x: sample.left, y: sample.top, width: boxWidth(sample), height: boxHeight(sample) };
  const mask = new Uint8Array(crop.width * crop.height);
  coveredRows(area, crop, crop, (row, shares) => {
    const start = row * crop.width;
    for (let x = 0; x < shares.length; x++) mask[start + x] = Math.round(shares[x] * 255);
  });
  if (!mask.some(Boolean)) throw new Error("Select an area inside the canvas.");
  if (mask.every(Boolean)) throw new Error("Leave some pixels around the selection to sample.");
  return { ...crop, frame, mask };
}

/** Only the selected pixels go into the repair layer. Its tiles and its
 * frame share canvas coordinates, even when the repair starts mid-tile. */
export function filledImage(sample: Sample, rgba: Uint8ClampedArray): PaintedImage {
  const { frame, mask } = sample;
  const pixels = new Uint32Array(rgba.buffer, rgba.byteOffset, rgba.length / 4);
  const tiles = new Map<number, Uint32Array>();
  for (let y = frame.top; y < frame.bottom; y++) {
    let i = (y - sample.y) * sample.width + frame.left - sample.x;
    const row = Math.floor(y / TILE);
    const start = (y % TILE) * TILE;
    for (let x = frame.left; x < frame.right; x++, i++) {
      if (!mask[i]) continue;
      const key = tileKey(Math.floor(x / TILE), row);
      let tile = tiles.get(key);
      if (!tile) {
        tile = new Uint32Array(TILE * TILE);
        tiles.set(key, tile);
      }
      tile[start + (x % TILE)] = (pixels[i] & 0x00ffffff) | (mask[i] << 24);
    }
  }
  return { frame, tiles };
}
