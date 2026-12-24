// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { followStroke } from "../../../web/lib/followStroke.ts";
import { type BrushStroke, beginStroke, EMPTY_IMAGE, type PaintBox, readPixels } from "../../../web/lib/paint.ts";

const PICTURE = { left: 0, top: 0, right: 200, bottom: 100 };

const pointer = (type: string, clientX: number, clientY: number) =>
  Object.assign(new Event(type), { clientX, clientY, pointerId: 1 }) as unknown as PointerEvent;

function press(stroke: BrushStroke | Promise<BrushStroke>) {
  const screen = new Uint32Array(200 * 100);
  const ends: boolean[] = [];
  const drop = followStroke(pointer("pointerdown", 30, 40), {
    stroke,
    point: ({ clientX, clientY }) => ({ x: clientX, y: clientY, radius: 12 }),
    move: (each, point) => each.move(point),
    drawn(each, changed: PaintBox) {
      const width = changed.right - changed.left;
      const pixels = readPixels(each.live, changed);
      for (let i = 0; i < pixels.length; i++)
        screen[(changed.top + Math.floor(i / width)) * 200 + changed.left + (i % width)] = pixels[i];
    },
    end: (_, keep) => ends.push(keep),
  });
  return { screen, ends, drop };
}

const begun = () =>
  beginStroke(EMPTY_IMAGE, {
    erase: false,
    color: [200, 40, 20],
    opacity: 0.7,
    hardness: 0.5,
    pitch: { x: 1, y: 1 },
    bounds: PICTURE,
  });

it("has drawn the whole stroke when the press lets go, its last point included", () => {
  const stroke = begun();
  const { screen, ends } = press(stroke);
  window.dispatchEvent(pointer("pointermove", 90, 70));
  window.dispatchEvent(pointer("pointermove", 150, 30));
  window.dispatchEvent(pointer("pointerup", 150, 30));
  expect(ends).toEqual([true]);
  const made = stroke.end();
  expect(made && readPixels(made, PICTURE)).toEqual(screen);
  expect(screen[30 * 200 + 150] >>> 24).toBeGreaterThan(150);
});

it("waits for the image it paints on, and paints what was drawn meanwhile", async () => {
  const stroke = begun();
  const { screen, ends } = press(Promise.resolve(stroke));
  window.dispatchEvent(pointer("pointermove", 150, 30));
  window.dispatchEvent(pointer("pointerup", 150, 30));
  expect(ends).toEqual([]);
  await vi.waitFor(() => expect(ends).toEqual([true]));
  expect(screen[30 * 200 + 150] >>> 24).toBeGreaterThan(150);
});

it("drops the stroke when asked to, and hears nothing more", () => {
  const { ends, drop } = press(begun());
  drop();
  window.dispatchEvent(pointer("pointerup", 90, 70));
  expect(ends).toEqual([false]);
});
