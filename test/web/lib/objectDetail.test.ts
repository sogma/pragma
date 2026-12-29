// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createObjectDetail, type DetailLayer, type ObjectDetail } from "../../../web/lib/objectDetail.ts";

const view = { x: 0, y: 0, width: 100, height: 100 };
function picture(key: string, box = view, reach = 0) {
  const image = new Image();
  Object.defineProperties(image, {
    naturalWidth: { value: box.width },
    naturalHeight: { value: box.height },
  });
  const item = document.createElement("li");
  item.append(image);
  document.body.append(item);
  const drawing = {
    mark: "saved",
    open: vi.fn(async () => {}),
    drawRegion: vi.fn<ObjectDetail["drawRegion"]>(({ across, down }) => {
      const canvas = document.createElement("canvas");
      canvas.width = across;
      canvas.height = down;
      return canvas;
    }),
  };
  return { key, image, box, drawing, reach } satisfies DetailLayer;
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  document.body.replaceChildren();
  vi.useRealTimers();
});

it("uses the saved picture up to native scale, keeps one frame while zooming and requests nothing at rest", async () => {
  const detail = createObjectDetail(vi.fn());
  const layer = picture("layer");
  const { drawing } = layer;
  detail.show([layer], view, 1);
  await vi.runAllTimersAsync();
  expect(drawing.open).not.toHaveBeenCalled();
  detail.show([layer], view, 1.25);
  await vi.runAllTimersAsync();
  const first = layer.image.nextElementSibling;
  expect(first).toMatchObject({ width: 125, height: 125 });
  detail.show([layer], view, 1.5, true);
  await vi.runAllTimersAsync();
  expect(layer.image.nextElementSibling).toBe(first);
  detail.show([layer], view, 1.5);
  await vi.runAllTimersAsync();
  expect(layer.image.nextElementSibling).toMatchObject({ width: 150, height: 150 });
  detail.show([layer], view, 1.5);
  expect(drawing.drawRegion).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("draws the part within reach of the screen and replaces it only when panning past it", async () => {
  const detail = createObjectDetail(vi.fn());
  const box = { x: 0, y: 0, width: 10000, height: 10000 };
  const layer = picture("layer", box, 10);
  const { drawRegion } = layer.drawing;
  const seen = { ...view, x: 200, y: 300 };
  detail.show([layer], seen, 4);
  await vi.runAllTimersAsync();
  expect(drawRegion).toHaveBeenCalledWith({
    box,
    x: 158,
    y: 258,
    width: 184,
    height: 184,
    across: 736,
    down: 736,
  });
  detail.show([layer], { ...seen, x: 220 }, 4);
  await vi.runAllTimersAsync();
  expect(drawRegion).toHaveBeenCalledTimes(1);
  detail.show([layer], { ...seen, x: 250 }, 4, true);
  expect(layer.image.nextElementSibling).toBeNull();
  detail.show([layer], { ...seen, x: 250 }, 4);
  await vi.runAllTimersAsync();
  expect(drawRegion).toHaveBeenCalledTimes(2);
  detail.show([{ ...layer, box: { ...box, rotation: 90 } }], seen, 4);
  await vi.runAllTimersAsync();
  expect(drawRegion.mock.lastCall?.[0]).toMatchObject({ x: 258, y: 9658, width: 184, height: 184 });
});

it("hides frames during a drag and reattaches only those still right for their layers", async () => {
  const detail = createObjectDetail(vi.fn());
  const first = picture("first");
  const second = picture("second");
  detail.show([first, second], view, 2);
  await vi.runAllTimersAsync();
  const kept = first.image.nextElementSibling;
  const stale = second.image.nextElementSibling;
  detail.hide();
  expect(document.querySelectorAll("canvas")).toHaveLength(0);
  const replacement = picture("first");
  second.drawing.mark = "changed";
  detail.show([replacement, second], view, 2);
  expect(replacement.image.nextElementSibling).toBe(kept);
  expect(stale).toMatchObject({ width: 0, height: 0 });
  await vi.runAllTimersAsync();
  expect(replacement.drawing.drawRegion).not.toHaveBeenCalled();
  expect(second.drawing.drawRegion).toHaveBeenCalledTimes(2);
});

it("bounds bytes across both sides and releases offscreen frames before drawing another layer", async () => {
  const detail = createObjectDetail(vi.fn(), 2 * 4 * 200 * 200);
  const first = picture("stage/first");
  const second = picture("original/first");
  const third = picture("stage/third");
  const all = [first, second, third];
  detail.show(all, view, 2);
  await vi.runAllTimersAsync();
  const [a, b, c] = all.map(({ image }) => image.nextElementSibling);
  expect(a).not.toBe(b);
  expect(a).toMatchObject({ width: 200 });
  expect(b).toMatchObject({ width: 200 });
  expect(c).toBeNull();
  expect(third.drawing.open).not.toHaveBeenCalled();
  detail.show([{ ...first, box: { ...view, x: 500 } }, second, third], view, 2);
  await vi.runAllTimersAsync();
  expect(a).toMatchObject({ width: 0, height: 0 });
  expect(second.image.nextElementSibling).toBe(b);
  expect(third.image.nextElementSibling).toMatchObject({ width: 200 });
  detail.clear();
  expect(document.querySelectorAll("canvas")).toHaveLength(0);
});

it("leaves pictures in place on failure, when a request is obsolete or when the context goes away", async () => {
  const detail = createObjectDetail(vi.fn());
  const first = picture("first");
  const second = picture("second");
  const opened = Promise.withResolvers<void>();
  first.drawing.open.mockRejectedValueOnce(new Error("no context"));
  second.drawing.open.mockReturnValueOnce(opened.promise);
  detail.show([first, second], view, 2);
  await vi.runAllTimersAsync();
  expect(second.drawing.open).toHaveBeenCalledOnce();
  detail.clear();
  opened.resolve();
  await vi.runAllTimersAsync();
  expect(second.drawing.drawRegion).not.toHaveBeenCalled();
  second.drawing.drawRegion.mockImplementationOnce(() => {
    detail.clear();
    return document.createElement("canvas");
  });
  detail.show([first, second], view, 2);
  await vi.runAllTimersAsync();
  expect(document.querySelectorAll("canvas")).toHaveLength(0);
});
