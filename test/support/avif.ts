// A real AVIF from an encoder, for the tests of each place one goes: a
// browser shows it, and a model, a Flow or the publisher is sent a WebP.
import sharp from "sharp";

export interface AvifOptions {
  width?: number;
  height?: number;
  /** Half clear all over. */
  alpha?: boolean;
  bitdepth?: 8 | 10;
  /** An EXIF orientation, written as the `irot` a browser applies. */
  orientation?: number;
}

export function avif({ width = 40, height = 30, alpha, bitdepth = 8, orientation }: AvifOptions = {}): Promise<Buffer> {
  const background = { r: 227, g: 255, b: 57, alpha: alpha ? 0.5 : 1 };
  let image = sharp({ create: { width, height, channels: alpha ? 4 : 3, background } });
  if (orientation) image = image.withMetadata({ orientation });
  return image.avif({ bitdepth }).toBuffer();
}

/** What a picture's bytes decode as. */
export async function decoded(data: Uint8Array): Promise<{ format?: string; width?: number; height?: number }> {
  const { format, width, height } = await sharp(data).metadata();
  return { format, width, height };
}
