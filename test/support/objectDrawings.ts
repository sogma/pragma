import { vi } from "vitest";
import type { CanvasLayerModel } from "../../src/protocol/api.ts";
import { snapshotBox } from "../../src/protocol/canvasExtrusion.ts";
import type { ObjectLook } from "../../web/lib/objectStage.ts";
import type { FormedLook, ObjectDrawings, SolidSource } from "../../web/services/objectDrawings.ts";
import type { DrawnPicture } from "../../web/services/paintedImages.ts";

let made = 0;

/** A picture of 3D no graphics card drew. */
export function drawnPicture(width: number, bytes = 10, height = width): DrawnPicture {
  const url = `blob:picture-${++made}`;
  const image = document.createElement("img");
  image.src = url;
  return { blob: new Blob([new Uint8Array(bytes)]), url, width, height, image };
}

/** How far past its flat layer every solid drawn here goes, on each side. */
export const SOLID_ROOM = 20;

/** The box of a solid whose flat layer has this size, as `flat` says a text's
 * letters or an image's own. */
export function solidBox({ flat }: Pick<SolidSource, "flat">) {
  const { width, height } = "letters" in flat ? { width: flat.letters * 3, height: flat.letters } : flat;
  return snapshotBox({ width, height }, { across: width / 2 + SOLID_ROOM, down: height / 2 + SOLID_ROOM });
}

/** Stands in for the window's 3D drawing: every model and solid opens at once,
 * and each picture asked for waits in `pending` while `held` is on. */
export function fakeObjectDrawings() {
  const open = new Set<string>();
  const solids = new Map<string, SolidSource>();
  const pending: {
    look: ObjectLook;
    side: number;
    model?: CanvasLayerModel;
    source?: SolidSource;
    done(): void;
    fail(error: Error): void;
  }[] = [];
  function given<Drawn>(asked: Omit<(typeof pending)[number], "done" | "fail">, make: () => Drawn): Promise<Drawn> {
    if (!fake.held) return Promise.resolve(make());
    return new Promise((resolve, reject) => {
      pending.push({ ...asked, done: () => resolve(make()), fail: reject });
    });
  }
  const fake = {
    held: false,
    pending,
    opened: open,
    solids,
    open: vi.fn<ObjectDrawings["open"]>(async (model) => {
      await Promise.resolve();
      open.add(`${model.path}@${model.version}`);
    }),
    draw: vi.fn<ObjectDrawings["draw"]>((target, model, _look, side) => {
      if (!open.has(`${model.path}@${model.version}`)) return false;
      target.width = target.height = side;
      return true;
    }),
    picture: vi.fn<ObjectDrawings["picture"]>((model, look, side) =>
      given({ model, look, side }, () => drawnPicture(side)),
    ),
    openSolid: vi.fn<ObjectDrawings["openSolid"]>(async (source) => {
      await Promise.resolve();
      solids.set(source.key, source);
    }),
    drawSolid: vi.fn<ObjectDrawings["drawSolid"]>((target, source, _look, scale) => {
      const exact = solids.has(source.key);
      if (!exact && ![...solids.values()].some(({ like }) => like === source.like)) return undefined;
      const box = solidBox(source);
      [target.width, target.height] = [Math.round(box.width * scale), Math.round(box.height * scale)];
      return { box, exact };
    }),
    pictureSolid: vi.fn<ObjectDrawings["pictureSolid"]>((source, look: FormedLook) => {
      const box = solidBox(source);
      return given({ source, look, side: box.width }, () => ({
        picture: drawnPicture(box.width, 10, box.height),
        box,
      }));
    }),
    rest: vi.fn(),
    detail: vi.fn<ObjectDrawings["detail"]>((_, { across, down }) => {
      const frame = document.createElement("canvas");
      frame.width = across;
      frame.height = down;
      return frame;
    }),
    onLoss: vi.fn(() => () => {}),
    unavailable: vi.fn(() => false),
  };
  return fake satisfies ObjectDrawings;
}
