import sharp from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ImageProcessor,
  type InlinePicture,
  installImageProcessor,
  pictureForModel,
} from "../../src/server/imageProcessor.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";

const MB = 1024 * 1024;

// A plain PNG of this size, a few hundred bytes whatever its size, with
// `padding` zero bytes after its end to weigh what a busy one would.
const png = async (width: number, height: number, padding = 0): Promise<InlinePicture> => {
  const data = await sharp({ create: { width, height, channels: 3, background: "#1b2440" } })
    .png()
    .toBuffer();
  return { mediaType: "image/png", data: Buffer.concat([data, Buffer.alloc(padding)]) };
};

// Records each call, and makes what the test asks of it.
const recording = (made: { fit?: InlinePicture; convert?: InlinePicture }) => {
  const calls: string[] = [];
  const processor: ImageProcessor = {
    crop: () => Promise.reject(new Error("not asked for")),
    markBoxes: () => Promise.reject(new Error("not asked for")),
    flatten: () => Promise.reject(new Error("not asked for")),
    readPixels: () => Promise.reject(new Error("not asked for")),
    writePng: () => Promise.reject(new Error("not asked for")),
    fit: async (_picture, longest) => {
      calls.push(`fit ${longest}`);
      if (!made.fit) throw new Error("no library");
      return made.fit;
    },
    convert: async (_picture, mediaType) => {
      calls.push(`convert ${mediaType}`);
      if (!made.convert) throw new Error("no library");
      return made.convert;
    },
  };
  installImageProcessor(processor);
  return calls;
};

afterEach(() => installImageProcessor(createSharpImageProcessor()));

describe("a picture as the assistant sends it to a model", () => {
  it("goes as it is while its size and bytes are within what a model takes", async () => {
    const calls = recording({});
    const picture = await png(2576, 1400, 4 * MB);
    expect(await pictureForModel(picture)).toBe(picture);
    expect(calls).toEqual([]);
  });

  it("is shrunk to 2576 pixels on its longer side, in its own type", async () => {
    const picture = await pictureForModel(await png(3000, 6000));
    expect(picture.mediaType).toBe("image/png");
    const { width, height } = await sharp(picture.data).metadata();
    expect([width, height]).toEqual([1288, 2576]);
  });

  it("is converted to WebP when it is still over 5 MB once shrunk", async () => {
    const converted: InlinePicture = { mediaType: "image/webp", data: new Uint8Array(10) };
    const calls = recording({ fit: { mediaType: "image/png", data: new Uint8Array(6 * MB) }, convert: converted });
    expect(await pictureForModel(await png(2752, 1536))).toBe(converted);
    expect(calls).toEqual(["fit 2576", "convert image/webp"]);
  });

  it("is converted to WebP, never resized, when only its bytes are over", async () => {
    const converted: InlinePicture = { mediaType: "image/webp", data: new Uint8Array(10) };
    const calls = recording({ convert: converted });
    expect(await pictureForModel(await png(2000, 1000, 6 * MB))).toBe(converted);
    expect(calls).toEqual(["convert image/webp"]);
  });

  it("goes as it is when it can't be worked on", async () => {
    const calls = recording({});
    const picture = await png(4000, 3000);
    expect(await pictureForModel(picture)).toBe(picture);
    expect(calls).toEqual(["fit 2576"]);
  });

  it("goes as it is when its header doesn't read and its bytes are within", async () => {
    const calls = recording({});
    const picture: InlinePicture = { mediaType: "image/png", data: new TextEncoder().encode("not a png") };
    expect(await pictureForModel(picture)).toBe(picture);
    expect(calls).toEqual([]);
  });
});
