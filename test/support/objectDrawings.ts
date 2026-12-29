import { vi } from "vitest";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import type { ObjectLook } from "../../web/lib/objectStage.ts";
import type { ObjectDrawings } from "../../web/services/objectDrawings.ts";
import type { DrawnPicture } from "../../web/services/paintedImages.ts";

let made = 0;

/** A picture of 3D no graphics card drew. */
export function drawnPicture(side: number, bytes = 10): DrawnPicture {
  const url = `blob:picture-${++made}`;
  const image = document.createElement("img");
  image.src = url;
  return { blob: new Blob([new Uint8Array(bytes)]), url, side, image };
}

/** Stands in for the window's 3D drawing: every model opens at once, and each
 * picture asked for waits in `pending` while `held` is on. */
export function fakeObjectDrawings() {
  const open = new Set<string>();
  const pending: { look: ObjectLook; side: number; model: CanvasLayerModel; done(): void; fail(error: Error): void }[] =
    [];
  const fake = {
    held: false,
    pending,
    opened: open,
    open: vi.fn<ObjectDrawings["open"]>(async (model) => {
      await Promise.resolve();
      open.add(`${model.path}@${model.version}`);
    }),
    draw: vi.fn<ObjectDrawings["draw"]>((target, model, _look, side) => {
      if (!open.has(`${model.path}@${model.version}`)) return false;
      target.width = target.height = side;
      return true;
    }),
    picture: vi.fn<ObjectDrawings["picture"]>((model, look, side) => {
      if (!fake.held) return Promise.resolve(drawnPicture(side));
      return new Promise((resolve, reject) => {
        pending.push({ model, look, side, done: () => resolve(drawnPicture(side)), fail: reject });
      });
    }),
    rest: vi.fn(),
    unavailable: vi.fn(() => false),
  };
  return fake satisfies ObjectDrawings;
}
