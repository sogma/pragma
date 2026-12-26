// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CanvasSample, createCanvasReader } from "../../../web/lib/canvasReader.ts";
import type { LutStage } from "../../../web/lib/lutStage.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// A 100 × 50 canvas at the corner of a 200 × 100 stage, at 100%. Its sampler
// paints when a test says so, as a browser does a frame later.
function setup({ reads = true } = {}) {
  const host = document.createElement("div");
  const stage = document.createElement("div");
  const box = document.createElement("ol");
  stage.append(box);
  host.append(stage);
  document.body.append(host);
  stage.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
  const view = { x: 0, y: 0, zoom: 1 };
  const element = Object.assign(document.createElement("canvas"), { width: 100, height: 50 });
  let paint = (_image?: HTMLCanvasElement) => {};
  const draw = vi.fn();
  // The pixel's place as its color, so a test sees which one was read.
  const pixel = vi.fn((x: number, y: number): Uint8ClampedArray | undefined => new Uint8ClampedArray([x, y, 0, 255]));
  const sampler = ((onSample) => {
    paint = (image) => onSample(image);
    return reads ? { element, draw, pixel } : undefined;
  }) as LutStage["sampler"];
  const area = { x: 0, y: 0, width: 100, height: 50 };
  const copy = vi.fn(() => ({ root: document.createElement("ol"), area: { ...area } }));
  const panTo = vi.fn();
  const made = createCanvasReader({
    host,
    stage,
    box,
    sampler,
    copy,
    size: () => ({ width: 100, height: 50 }),
    zoom: () => view.zoom,
    toCanvas: (x, y) => ({ x: (x - view.x) / view.zoom, y: (y - view.y) / view.zoom }),
    toStage: ({ x, y }) => ({ x: view.x + x * view.zoom, y: view.y + y * view.zoom }),
    panTo,
  });
  const point = (type: string, x: number, y: number) =>
    stage.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y }));
  // A mutation is told in a microtask, which fake timers leave alone.
  const change = async () => {
    box.append(document.createElement("li"));
    await Promise.resolve();
  };
  const ring = () => stage.querySelector<HTMLElement>(".canvas-probe");
  return { ...made, stage, element, paint, draw, pixel, area, copy, panTo, view, point, change, ring };
}

describe("a canvas's pixels", () => {
  it("captures the next complete copy, ignoring an earlier paint still in flight", async () => {
    const { reader, capture, element, change, paint } = setup();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    const stop = reader.onSample(vi.fn());
    vi.advanceTimersByTime(0);
    paint(element);
    await change();
    vi.advanceTimersByTime(100);
    const keep = vi.fn();
    capture(keep);
    stop();
    paint(element);
    expect(keep).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    paint(element);
    expect(keep).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLCanvasElement));
    expect(keep.mock.calls[0][0]).not.toBe(element);
    expect(element.isConnected).toBe(false);
  });

  it("releases the sampler on cancellation or if the browser never paints", () => {
    const { capture, element, paint } = setup();
    const keep = vi.fn();
    const cancel = capture(keep);
    vi.advanceTimersByTime(0);
    expect(element.isConnected).toBe(true);
    cancel();
    expect(element.isConnected).toBe(false);
    capture(keep);
    vi.runAllTimers();
    paint(element);
    expect(keep).not.toHaveBeenCalled();
    expect(element.isConnected).toBe(false);
  });

  it("keeps a snapshot for Navigator and reads it only once when a scope needs it", () => {
    const { reader, element, paint } = setup();
    const data = new Uint8ClampedArray([20, 40, 60, 255]);
    const getImageData = vi.fn(() => ({ data }));
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage,
      getImageData,
    } as unknown as CanvasRenderingContext2D);
    const heard = vi.fn<(sample: CanvasSample) => void>();
    reader.onSample(heard);
    vi.runAllTimers();
    paint(element);
    const sample = heard.mock.calls[0][0];
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(element, 0, 0);
    expect(sample.bitmap).not.toBe(element);
    expect(getImageData).not.toHaveBeenCalled();
    expect(sample.pixels).toBe(data);
    expect(sample.pixels).toBe(data);
    expect(getImageData).toHaveBeenCalledTimes(1);
  });

  it("are read only while something listens", async () => {
    const { reader, copy, change, element, paint } = setup();
    await change();
    vi.runAllTimers();
    expect(copy).not.toHaveBeenCalled();
    const heard = vi.fn();
    const stop = reader.onSample(heard);
    vi.runAllTimers();
    expect(element.isConnected).toBe(true);
    paint();
    expect(heard).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ width: 100, height: 50, area: { x: 0, y: 0, width: 100, height: 50 } }),
    );
    stop();
    expect(element.isConnected).toBe(false);
    await change();
    vi.runAllTimers();
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("are read once more after a run of changes, never while a copy is still painting", async () => {
    const { reader, copy, change, paint } = setup();
    reader.onSample(vi.fn());
    vi.advanceTimersByTime(0);
    expect(copy).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) await change();
    vi.advanceTimersByTime(200);
    expect(copy).toHaveBeenCalledTimes(1);
    paint();
    vi.advanceTimersByTime(80);
    expect(copy).toHaveBeenCalledTimes(2);
    paint();
    vi.advanceTimersByTime(500);
    expect(copy).toHaveBeenCalledTimes(2);
  });

  it("are read again after a copy the browser never painted", async () => {
    const { reader, copy, change } = setup();
    reader.onSample(vi.fn());
    vi.advanceTimersByTime(0);
    vi.advanceTimersByTime(1500);
    await change();
    vi.advanceTimersByTime(100);
    expect(copy).toHaveBeenCalledTimes(2);
  });

  it("are handed at once to a second listener", () => {
    const { reader, paint } = setup();
    reader.onSample(vi.fn());
    vi.runAllTimers();
    paint();
    const second = vi.fn();
    reader.onSample(second);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("are said to be out of reach where the browser can't draw HTML in a canvas", () => {
    const { reader, copy } = setup({ reads: false });
    expect(reader.readsPixels).toBe(false);
    reader.onSample(vi.fn());
    vi.runAllTimers();
    expect(copy).not.toHaveBeenCalled();
  });
});

describe("the part on screen", () => {
  it("is told in canvas pixels as the stage moves, once for each place", () => {
    const { reader, moved, view } = setup();
    const heard = vi.fn();
    reader.onView(heard);
    expect(heard).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 200, height: 100 });
    Object.assign(view, { x: -40, y: 10, zoom: 2 });
    moved();
    moved();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(heard).toHaveBeenLastCalledWith({ x: 20, y: -5, width: 100, height: 50 });
  });

  it("takes a turn of the wheel at a point, one off the stage too, as a wheel over it", () => {
    const { reader, view, stage } = setup();
    Object.assign(view, { x: -40, y: 10, zoom: 2 });
    stage.getBoundingClientRect = () => new DOMRect(300, 50, 200, 100);
    const heard: WheelEvent[] = [];
    stage.addEventListener("wheel", (event) => heard.push(event));
    reader.wheelAt({ x: 30, y: 10 }, new WheelEvent("wheel", { deltaY: -120, ctrlKey: true, clientX: 5, clientY: 5 }));
    reader.wheelAt({ x: 90, y: 10 }, new WheelEvent("wheel", { deltaY: 3, deltaMode: WheelEvent.DOM_DELTA_LINE }));
    expect(heard.map((each) => [each.clientX, each.clientY, each.deltaY, each.deltaMode, each.ctrlKey])).toEqual([
      [320, 80, -120, WheelEvent.DOM_DELTA_PIXEL, true],
      [440, 80, 3, WheelEvent.DOM_DELTA_LINE, false],
    ]);
  });

  it("is centered on a point at the zoom it has", () => {
    const { reader, view, panTo } = setup();
    view.zoom = 2;
    reader.centerOn({ x: 30, y: 10 });
    expect(panTo).toHaveBeenCalledExactlyOnceWith({ x: 40, y: 30, zoom: 2 });
  });
});

describe("the color at a point", () => {
  function pointing() {
    const made = setup();
    const heard = vi.fn();
    const stop = made.reader.onColor(heard);
    vi.runAllTimers();
    made.paint();
    return { ...made, heard, stop, last: () => heard.mock.lastCall?.[0] };
  }

  it("follows the pointer over the canvas, pixel by pixel", () => {
    const { point, last, ring } = pointing();
    expect(last()).toBeUndefined();
    point("pointermove", 12.6, 7.2);
    expect(last()).toEqual({ x: 12, y: 7, rgba: [12, 7, 0, 255] });
    expect(ring()?.hidden).toBe(true);
  });

  it("goes back to where the pointer rested, not the edge it left by, and rings it", () => {
    const { point, last, ring, view, moved } = pointing();
    point("pointermove", 30, 20);
    vi.advanceTimersByTime(250);
    for (const x of [50, 70, 99]) point("pointermove", x, 20);
    // The stage beside the canvas is off it too.
    point("pointermove", 120, 20);
    expect(last()).toMatchObject({ x: 30, y: 20 });
    expect(ring()?.hidden).toBe(false);
    expect(ring()?.style.translate).toBe("30.5px 20.5px");
    view.x = 10;
    moved();
    expect(ring()?.style.translate).toBe("40.5px 20.5px");
  });

  it("keeps the last pixel for a pointer that never rested", () => {
    const { point, last } = pointing();
    point("pointermove", 30, 20);
    point("pointermove", 80, 20);
    point("pointerleave", 80, 20);
    expect(last()).toMatchObject({ x: 80, y: 20 });
  });

  it("is read again where it was kept once an edit has painted, and never told half way", async () => {
    const { point, last, pixel, change, paint, heard } = pointing();
    point("pointermove", 30, 20);
    point("pointerleave", 30, 20);
    pixel.mockReturnValue(undefined);
    heard.mockClear();
    await change();
    vi.runAllTimers();
    point("pointermove", 31, 20);
    expect(heard).not.toHaveBeenCalled();
    pixel.mockReturnValue(new Uint8ClampedArray([9, 9, 9, 255]));
    paint();
    expect(last()).toEqual({ x: 31, y: 20, rgba: [9, 9, 9, 255] });
  });

  it("is found in a copy that reaches past the canvas's corner", async () => {
    const { point, pixel, area, change, paint } = pointing();
    Object.assign(area, { x: -40, y: -10, width: 140, height: 60 });
    await change();
    vi.runAllTimers();
    paint();
    point("pointermove", 5, 5);
    expect(pixel).toHaveBeenLastCalledWith(45, 15);
  });

  it("is forgotten as another canvas opens, and its ring goes with the last listener", () => {
    const { point, last, opened, stop, ring } = pointing();
    point("pointermove", 30, 20);
    point("pointerleave", 30, 20);
    opened();
    expect(last()).toBeUndefined();
    stop();
    expect(ring()).toBeNull();
  });
});
