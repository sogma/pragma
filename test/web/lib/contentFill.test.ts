import { afterEach, describe, expect, it, vi } from "vitest";
import { type ContentFillInput, type ContentFillUpdate, contentFill } from "../../../web/lib/contentFill.ts";
import { contentSample, filledImage } from "../../../web/lib/contentFillPixels.ts";
import { EMPTY_IMAGE, type PaintedImage, readPixels } from "../../../web/lib/paint.ts";

const rectangle = (x: number, y: number, width: number, height: number) =>
  ({ kind: "rectangle", x, y, width, height }) as const;

const pixel = (image: PaintedImage, x: number, y: number) =>
  readPixels(image, { left: x, top: y, right: x + 1, bottom: y + 1 })[0];

describe("Content-Aware Fill pixels", () => {
  it("keeps a small selection at full size on a large canvas and places its repair across tile boundaries", () => {
    const sample = contentSample(rectangle(319.5, 191, 1.75, 2), 16_000, 16_000);
    expect(sample.frame).toEqual({ left: 319, top: 191, right: 322, bottom: 193 });
    expect(sample.x).toBeGreaterThan(0);
    expect(sample.y).toBeGreaterThan(0);
    expect(sample.width * sample.height).toBeLessThan(100_000);
    const rgba = new Uint8ClampedArray(sample.mask.length * 4);
    const first = (191 - sample.y) * sample.width + 319 - sample.x;
    rgba.set([1, 2, 3, 255, 4, 5, 6, 255, 7, 8, 9, 255], first * 4);
    rgba.set([10, 11, 12, 255], (first + sample.width) * 4);
    const image = filledImage(sample, rgba);
    expect(image.tiles.size).toBe(4);
    expect([...readPixels(image, image.frame)]).toEqual([
      0x80030201, 0xff060504, 0x40090807, 0x800c0b0a, 0xff000000, 0x40000000,
    ]);
    expect(pixel(image, 318, 191)).toBe(0);
    expect(rgba[4 * first + 3]).toBe(255);
  });

  it("preserves the hole between two outlines and the space between islands", () => {
    const sample = contentSample(
      {
        kind: "outlines",
        outlines: [
          [3, 4, 12, 4, 12, 14, 3, 14],
          [6, 7, 6, 9, 9, 9, 9, 7],
          [17, 4, 20, 4, 20, 7, 17, 7],
        ],
      },
      25,
      30,
    );
    const image = filledImage(sample, new Uint8ClampedArray(sample.mask.length * 4).fill(255));
    expect(pixel(image, 3, 4)).toBe(0xffffffff);
    expect(pixel(image, 7, 8)).toBe(0);
    expect(pixel(image, 14, 4)).toBe(0);
    expect(pixel(image, 18, 5)).toBe(0xffffffff);
  });

  it("clips an infinite canvas selection to its picture and leaves space for samples", () => {
    const sample = contentSample(rectangle(-25, 12, 30, 7), 16, 16);
    expect(sample.frame).toEqual({ left: 0, top: 12, right: 5, bottom: 16 });
    expect(sample.mask.filter(Boolean)).toHaveLength(20);
    const large = contentSample(rectangle(2000, 4000, 1000, 1700), 8000, 8000);
    expect(large.mask.length).toBeLessThanOrEqual(4_000_000);
    expect(large.width).toBeGreaterThan(1000);
    expect(large.height).toBeGreaterThan(1700);
  });

  it("declines an empty or oversized repair and one without any source pixels", () => {
    expect(() => contentSample(rectangle(-50, -40, 20, 10), 200, 200)).toThrow(/inside the canvas/);
    expect(() => contentSample(rectangle(1, 1, 4000, 4000), 6000, 6000)).toThrow(/smaller/);
    expect(() => contentSample(rectangle(0, 0, 20, 10), 20, 10)).toThrow(/sample/);
  });
});

describe("a Content-Aware Fill worker", () => {
  afterEach(() => vi.unstubAllGlobals());

  const input: ContentFillInput = {
    area: rectangle(1, 2, 3, 4),
    width: 32,
    height: 32,
    picture: new Blob(),
    seed: 7,
    method: "texture",
  };
  function start() {
    const abort = new AbortController();
    const progress = vi.fn();
    const worker = {
      postMessage: vi.fn(),
      terminate: vi.fn(),
      onmessage: vi.fn<(event: { data: ContentFillUpdate }) => void>(),
    };
    vi.stubGlobal("Worker", function Worker() {
      return worker;
    });
    const result = contentFill(input, abort.signal, progress);
    return { worker, result, abort, progress };
  }

  it("forwards progress and releases the worker with the result", async () => {
    const { worker, result, progress } = start();
    expect(worker.postMessage).toHaveBeenCalledExactlyOnceWith(input);
    worker.onmessage({ data: { progress: 0.75 } });
    expect(progress).toHaveBeenCalledExactlyOnceWith(0.75);
    worker.onmessage({ data: { image: EMPTY_IMAGE } });
    await expect(result).resolves.toBe(EMPTY_IMAGE);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("releases the worker on cancellation and on sampling errors", async () => {
    const first = start();
    first.abort.abort();
    await expect(first.result).rejects.toMatchObject({ name: "AbortError" });
    expect(first.worker.terminate).toHaveBeenCalledTimes(1);
    const second = start();
    second.worker.onmessage({ data: { error: "No opaque pixels" } });
    await expect(second.result).rejects.toThrow("No opaque pixels");
    expect(second.worker.terminate).toHaveBeenCalledTimes(1);
  });
});
