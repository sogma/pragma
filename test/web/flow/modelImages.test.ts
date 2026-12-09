// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitForModel, fitImagesForModel, inlineImageFile, MODEL_IMAGE_EDGE } from "../../../web/flow/modelImages.ts";

// jsdom decodes and encodes nothing: the bitmap stands in at the size a test
// gives it, and the canvas records what it was asked to draw and encode.
describe("images for a text model", () => {
  let decoded: { width: number; height: number } | undefined;
  let resized: ImageBitmapOptions[];
  let drawn: string[];
  let encodes: [string | undefined, unknown][];

  beforeEach(() => {
    decoded = { width: 2752, height: 1536 };
    resized = [];
    drawn = [];
    encodes = [];
    globalThis.createImageBitmap = vi.fn(async (_source: unknown, options?: ImageBitmapOptions) => {
      if (!decoded) throw new DOMException("The source image could not be decoded.", "InvalidStateError");
      if (options) resized.push(options);
      return {
        width: options?.resizeWidth ?? decoded.width,
        height: options?.resizeHeight ?? decoded.height,
        close() {},
      };
    }) as unknown as typeof createImageBitmap;
    const context = {
      fillStyle: "",
      fillRect: () => drawn.push(`fill ${context.fillStyle}`),
      drawImage: () => drawn.push("image"),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback, type, quality) => {
      encodes.push([type, quality]);
      callback(new Blob(["jpeg"], { type }));
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const png = { mediaType: "image/png", data: btoa("png bytes") };

  it("scales an image past the edge to it, as JPEG over white", async () => {
    expect(await fitForModel(png)).toEqual({ mediaType: "image/jpeg", data: btoa("jpeg") });
    expect(resized).toEqual([{ resizeWidth: MODEL_IMAGE_EDGE, resizeHeight: 875, resizeQuality: "high" }]);
    expect(drawn).toEqual(["fill #fff", "image"]);
    expect(encodes).toEqual([["image/jpeg", 0.9]]);
  });

  it("sends an image within the edge as it is", async () => {
    decoded = { width: MODEL_IMAGE_EDGE, height: 1000 };
    expect(await fitForModel(png)).toBe(png);
    expect(encodes).toEqual([]);
  });

  it("sends an image within the edge as JPEG at its own size once its data passes 5 MB", async () => {
    decoded = { width: 1500, height: 1000 };
    const heavy = { mediaType: "image/png", data: "AAAA".repeat(1_250_001) };
    expect(await fitForModel(heavy)).toEqual({ mediaType: "image/jpeg", data: btoa("jpeg") });
    expect(resized).toEqual([{ resizeWidth: 1500, resizeHeight: 1000, resizeQuality: "high" }]);
  });

  it("sends an image that won't decode as it is, for the provider to say why", async () => {
    decoded = undefined;
    expect(await fitForModel(png)).toBe(png);
  });

  it("fits each image a request sends and keeps the rest of it", async () => {
    const small = { mediaType: "image/webp", data: btoa("webp bytes") };
    const body = { instruction: "Describe @image_1", values: { a: "1" }, model: "m", images: { image_1: png } };
    expect(await fitImagesForModel(body)).toEqual({
      ...body,
      images: { image_1: { mediaType: "image/jpeg", data: btoa("jpeg") } },
    });
    const none = { instruction: "Say hi" };
    expect(await fitImagesForModel(none)).toBe(none);
    decoded = { width: 800, height: 600 };
    expect((await fitImagesForModel({ ...body, images: { image_2: small } })).images).toEqual({ image_2: small });
  });

  // A browser shows an AVIF, but no model takes one.
  it("passes a picked image a model takes as it is, and draws an AVIF out as WebP", async () => {
    const webp = new Blob(["webp bytes"], { type: "image/webp" });
    expect(await inlineImageFile(webp)).toBe(webp);
    expect(encodes).toEqual([]);

    decoded = { width: 800, height: 600 };
    const converted = await inlineImageFile(new Blob(["avif bytes"], { type: "image/avif" }));
    expect(converted.type).toBe("image/webp");
    expect(drawn).toEqual(["image"]);
    expect(encodes).toEqual([["image/webp", 0.9]]);
  });

  it("rejects an AVIF that won't decode", async () => {
    decoded = undefined;
    await expect(inlineImageFile(new Blob(["avif bytes"], { type: "image/avif" }))).rejects.toThrow();
  });
});
