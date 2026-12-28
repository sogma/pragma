// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createScaler } from "../../../web/lib/pictureDrawer.ts";

// jsdom has nothing to draw with.
beforeEach(() => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
  } as never);
});
afterEach(() => vi.restoreAllMocks());

describe("the canvases pictures are scaled on", () => {
  // A browser can draw nothing while a clip seeks, and what is there shows.
  it("are a clip's own from frame to frame, however many play", () => {
    const scaled = createScaler();
    const [one, other] = [document.createElement("video"), document.createElement("video")];
    const canvasOf = (clip: HTMLVideoElement, side = 320) => scaled(clip, side, 180).canvas;
    const [first, second] = [canvasOf(one), canvasOf(other)];
    expect(second).not.toBe(first);
    expect([canvasOf(one), canvasOf(other)]).toEqual([first, second]);
    expect(canvasOf(one, 640)).not.toBe(first);
  });

  it("are kept for the last four clips, and for no picture", () => {
    const scaled = createScaler();
    const [first, ...others] = Array.from({ length: 5 }, () => document.createElement("video"));
    const { canvas } = scaled(first, 320, 180);
    for (const clip of others) scaled(clip, 320, 180);
    expect(scaled(first, 320, 180).canvas).not.toBe(canvas);
    const photo = new Image();
    expect(scaled(photo, 320, 180).canvas).not.toBe(scaled(photo, 320, 180).canvas);
  });
});
