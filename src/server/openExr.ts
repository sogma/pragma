import { promisify } from "node:util";
import { deflate } from "node:zlib";
import type { Pixels } from "./pixels.ts";

const compress = promisify(deflate);
const ZIP_ROWS = 16;

function header(width: number, height: number, depth: 16 | 32, channels: string): Buffer {
  const ints = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    for (const [i, n] of values.entries()) bytes.writeInt32LE(n, i * 4);
    return bytes;
  };
  const floats = (...values: number[]) => {
    const bytes = Buffer.alloc(values.length * 4);
    for (const [i, n] of values.entries()) bytes.writeFloatLE(n, i * 4);
    return bytes;
  };
  const attribute = (name: string, type: string, data: Buffer) =>
    Buffer.concat([Buffer.from(`${name}\0${type}\0`), ints(data.length), data]);
  const end = Buffer.alloc(1);
  const box = ints(0, 0, width - 1, height - 1);
  const channel = (name: string) => Buffer.concat([Buffer.from(`${name}\0`), ints(depth === 16 ? 1 : 2, 0, 1, 1)]);
  return Buffer.concat([
    ints(20000630, 2),
    attribute("channels", "chlist", Buffer.concat([...Array.from(channels, channel), end])),
    attribute("chromaticities", "chromaticities", floats(0.64, 0.33, 0.3, 0.6, 0.15, 0.06, 0.3127, 0.329)),
    attribute("compression", "compression", Buffer.from([3])),
    attribute("dataWindow", "box2i", box),
    attribute("displayWindow", "box2i", box),
    attribute("lineOrder", "lineOrder", end),
    attribute("pixelAspectRatio", "float", floats(1)),
    attribute("screenWindowCenter", "v2f", floats(0, 0)),
    attribute("screenWindowWidth", "float", floats(1)),
    end,
  ]);
}

const linear = (x: number) => (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);

function layout(width: number, height: number, depth: 16 | 32, opaque: boolean) {
  const channels = opaque ? "BGR" : "ABGR";
  const rowBytes = width * channels.length * (depth / 8);
  const blockBytes = rowBytes * Math.min(height, ZIP_ROWS);
  if (blockBytes > 0x7fffffff) throw new Error("This canvas is too wide to export as OpenEXR.");
  const head = header(width, height, depth, channels);
  const blocks = Math.ceil(height / ZIP_ROWS);
  const fileBytes = head.length + blocks * 16 + rowBytes * height;
  return { channels, rowBytes, blockBytes, head, blocks, fileBytes };
}

/** Reserve space for a file that doesn't compress, the predictor, zlib's
 * pieces and their joined result. The caller counts the source pixels. */
export function openExrBytes(width: number, height: number, depth: 16 | 32, opaque: boolean): number {
  const { fileBytes, blockBytes } = layout(width, height, depth, opaque);
  return fileBytes + 4 * blockBytes + 512 * 1024;
}

// EXR's ZIP predictor runs across the whole block, even bytes followed by
// odd ones. Work backwards so each difference uses the original byte.
function predict(raw: Uint8Array, work: Uint8Array): Uint8Array {
  const half = raw.length / 2;
  for (let i = 0; i < half; i++) {
    work[i] = raw[i * 2];
    work[half + i] = raw[i * 2 + 1];
  }
  for (let i = raw.length - 1; i > 0; i--) work[i] = work[i] - work[i - 1] + 128;
  return work.subarray(0, raw.length);
}

/** A canvas in linear sRGB. White goes under the picture in canvas space,
 * but a transparent export needs its colors premultiplied in linear light. */
export async function openExr(
  { width, height, data }: Pixels<Float32Array>,
  depth: 16 | 32,
  opaque: boolean,
): Promise<Uint8Array> {
  const { channels, rowBytes, blockBytes, head, blocks, fileBytes } = layout(width, height, depth, opaque);
  const work = new Uint8Array(blockBytes);
  const file = Buffer.alloc(fileBytes);
  file.set(head);
  let at = head.length + blocks * 8;
  for (let top = 0; top < height; top += ZIP_ROWS) {
    const bottom = Math.min(top + ZIP_ROWS, height);
    file.writeBigUInt64LE(BigInt(at), head.length + (top / ZIP_ROWS) * 8);
    file.writeInt32LE(top, at);
    // A block that doesn't shrink must stay uncompressed. Lay it out in its
    // final place, then overwrite it only if the compressed bytes win.
    const raw = file.subarray(at + 8, at + 8 + (bottom - top) * rowBytes);
    const view = new DataView(raw.buffer, raw.byteOffset, raw.length);
    let offset = 0;
    for (let y = top; y < bottom; y++) {
      for (let c = channels.length - 1; c >= 0; c--) {
        for (let i = y * width * 4; i < (y + 1) * width * 4; i += 4) {
          const alpha = data[i + 3] / 255;
          const color = data[i + c] / 255;
          const value = c === 3 ? alpha : opaque ? linear(1 - (1 - color) * alpha) : linear(color) * alpha;
          if (depth === 16) view.setFloat16(offset, value, true);
          else view.setFloat32(offset, value, true);
          offset += depth / 8;
        }
      }
    }
    const packed = await compress(predict(raw, work));
    if (packed.length < raw.length) raw.set(packed);
    const size = Math.min(packed.length, raw.length);
    file.writeInt32LE(size, at + 4);
    at += 8 + size;
  }
  return file.subarray(0, at);
}
