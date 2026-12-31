import type { ContentFillInput, ContentFillUpdate } from "./contentFill.ts";
import { contentSample, filledImage } from "./contentFillPixels.ts";
import { inpaint } from "./inpaint.ts";

async function repair({ area, picture, width, height, seed, method }: ContentFillInput) {
  const sample = contentSample(area, width, height);
  const { x, y, width: across, height: down, mask } = sample;
  const context = new OffscreenCanvas(across, down).getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Couldn't read the layer's pixels.");
  const bitmap = await createImageBitmap(picture, x, y, across, down);
  try {
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  const rgba = context.getImageData(0, 0, across, down).data;
  const pixels = inpaint({ width: across, height: down, rgba, mask, seed, method }, (progress) => post({ progress }));
  return filledImage(sample, pixels);
}

function post(message: ContentFillUpdate) {
  const transfer = "image" in message ? Array.from(message.image.tiles.values(), (tile) => tile.buffer) : [];
  postMessage(message, { transfer });
}

addEventListener("message", ({ data }: MessageEvent<ContentFillInput>) => {
  repair(data).then(
    (image) => post({ image }),
    (error) => post({ error: error instanceof Error ? error.message : "Couldn't fill the selection." }),
  );
});
