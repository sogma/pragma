// The images a text model is sent: each as it is while it is small, else
// scaled to 1568 px on its long side and sent as JPEG. A model looks at no
// more than about that many pixels, and some providers refuse an image over
// 5 MB once in base64, which a generated still's PNG passes. Only the copy
// sent shrinks: what a node hands on keeps the original.
import type { GenerateRequestBody, PickedImagePayload } from "../../src/protocol/api.ts";
import { base64ToBytes, bytesToBase64 } from "../../src/protocol/base64.ts";
import { isInlineImageMediaType } from "../../src/protocol/types.ts";
import { fitWithin } from "../services/thumbnails.ts";

/** The longest side, in pixels, of an image a text model is sent. */
export const MODEL_IMAGE_EDGE = 1568;

// Measured in base64, as a provider measures it and as the image's data
// already is.
const MODEL_IMAGE_DATA = 5_000_000;

// JPEG keeps no transparency, so a clear pixel would otherwise turn black.
async function jpegOf(image: ImageBitmap, width: number, height: number): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas to scale an image on");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  if (blob?.type !== "image/jpeg") throw new Error("This browser can't encode a JPEG");
  return blob;
}

/** `image` as a text model is sent it. One that won't decode goes as it is,
 * for the provider to say what is wrong with it. */
export async function fitForModel(image: PickedImagePayload): Promise<PickedImagePayload> {
  let full: ImageBitmap | undefined;
  try {
    full = await createImageBitmap(new Blob([base64ToBytes(image.data)], { type: image.mediaType }));
    const small = Math.max(full.width, full.height) <= MODEL_IMAGE_EDGE && image.data.length <= MODEL_IMAGE_DATA;
    if (small) return image;
    const size = fitWithin(full.width, full.height, MODEL_IMAGE_EDGE);
    const scaled = await createImageBitmap(full, {
      resizeWidth: size.width,
      resizeHeight: size.height,
      resizeQuality: "high",
    });
    try {
      const jpeg = await jpegOf(scaled, size.width, size.height);
      return { mediaType: "image/jpeg", data: bytesToBase64(new Uint8Array(await jpeg.arrayBuffer())) };
    } finally {
      scaled.close();
    }
  } catch {
    return image;
  } finally {
    full?.close();
  }
}

/** `body` with each of its images fitted, one at a time: each holds a full
 * decode while it is scaled. */
export async function fitImagesForModel<Body extends GenerateRequestBody>(body: Body): Promise<Body> {
  if (!body.images) return body;
  const images: Record<string, PickedImagePayload> = {};
  for (const [key, image] of Object.entries(body.images)) images[key] = await fitForModel(image);
  return { ...body, images };
}

/** A raster image picked from the computer, as a run carries it: in a type
 * a model takes, as it is, or, for an AVIF, drawn and encoded as WebP, which
 * keeps clear parts clear. A browser that can't encode WebP hands back PNG,
 * which does too. */
export async function inlineImageFile(file: Blob): Promise<Blob> {
  if (isInlineImageMediaType(file.type)) return file;
  const image = await createImageBitmap(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("No 2D canvas to convert an image on");
    context.drawImage(image, 0, 0);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.9));
    if (!blob) throw new Error("This browser can't encode the image");
    return blob;
  } finally {
    image.close();
  }
}
