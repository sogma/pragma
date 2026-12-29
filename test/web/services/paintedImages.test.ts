// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { SaveConflictError } from "../../../web/core/apiClient.ts";
import { type PaintedImage, paintedImage } from "../../../web/lib/paint.ts";
import { createPaintedImages, type PaintedImagesDeps } from "../../../web/services/paintedImages.ts";
import { drawnPicture } from "../../support/objectDrawings.ts";

const PATH = "poster.canvas.html";
const dot = (): PaintedImage => paintedImage(new Uint32Array(64 * 64).fill(0xff0000ff), 64, 64);
const TILE_BYTES = 64 * 64 * 4;

function setup(maxBytes?: number) {
  const send = vi.fn<PaintedImagesDeps["send"]>(async () => undefined);
  const write = vi.fn(async () => ({ revision: "r2" }));
  const painted = createPaintedImages({ encode: async () => new Blob(["png"]), send, maxBytes });
  return { painted, send, write, save: painted.withImages(write) };
}

const text = (...names: string[]) => names.map((name) => `<img src="poster.canvas/${name}">`).join("");

describe("the images painted in a window", () => {
  it("sends the ones a save names that the disk doesn't hold, ahead of it", async () => {
    const { painted, send, write, save } = setup();
    const [one, two] = [painted.add(dot()), painted.add(dot())];
    await save(PATH, text(one), "r1");
    expect(send.mock.calls.map(([path, name]) => [path, name])).toEqual([[PATH, one]]);
    expect(write).toHaveBeenLastCalledWith(PATH, text(one), "r1", { canvasPixels: [one] });
    await save(PATH, `${text(one)} `, "r2");
    expect(send).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenLastCalledWith(PATH, `${text(one)} `, "r2", undefined);
    // The save after it took `one` off the disk, so an Undo sends it anew.
    await save(PATH, text(two), "r2");
    await save(PATH, text(one), "r2");
    expect(send.mock.calls.map(([, name]) => name)).toEqual([one, two, one]);
  });

  it("sends them all again after a save is refused", async () => {
    const { painted, send, write, save } = setup();
    const name = painted.add(dot());
    write.mockRejectedValueOnce(new SaveConflictError("changed", 409));
    await expect(save(PATH, text(name), "r1")).rejects.toThrow("changed");
    await save(PATH, text(name), "r2");
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("leaves other files, and a change the host handed over, as they are", async () => {
    const { painted, send, write, save } = setup();
    const name = painted.add(dot());
    await save("note.md", text(name));
    await save(PATH, text(name), "r1", { source: "assistant", operation: "op" });
    expect(send).not.toHaveBeenCalled();
    expect(write).toHaveBeenLastCalledWith(PATH, text(name), "r1", { source: "assistant", operation: "op" });
  });

  it("lets the host bring back the images of a restored version, and sends its own again after it", async () => {
    const { painted, send, write, save } = setup();
    const [one, two] = [painted.add(dot()), painted.add(dot())];
    await save(PATH, text(two), "r1");
    await save(PATH, text(one), "r2", { source: "restored", canvasVersion: "v1" });
    expect(write).toHaveBeenLastCalledWith(PATH, text(one), "r2", { source: "restored", canvasVersion: "v1" });
    await save(PATH, text(two), "r3", { source: "assistant" });
    expect(send.mock.calls.map(([, name]) => name)).toEqual([two, two]);
    expect(write).toHaveBeenLastCalledWith(PATH, text(two), "r3", { source: "assistant", canvasPixels: [two] });
  });

  it("goes by what the file held when it was read, whoever wrote it", async () => {
    const { painted, send, save } = setup();
    const [one, two] = [painted.add(dot()), painted.add(dot())];
    await save(PATH, text(two), "r1");
    painted.loaded(PATH, text(one));
    await save(PATH, text(one), "r2");
    await save(PATH, text(two), "r3");
    expect(send.mock.calls.map(([, name]) => name)).toEqual([two, two]);
  });

  it("lets the oldest versions go once they take too much, never one a canvas shows", () => {
    const { painted } = setup(TILE_BYTES * 2);
    const gone = vi.fn();
    painted.onGone(gone);
    const first = painted.add(dot());
    painted.use(PATH, text(first));
    painted.use("other.canvas.html", text(first));
    const second = painted.add(dot());
    painted.use(PATH, text(second));
    const third = painted.add(dot());
    painted.use(PATH, text(third));
    expect(gone.mock.calls).toEqual([[second]]);
    expect(painted.of(`poster.canvas/${first}`)).toBeDefined();
    expect(painted.of(`poster.canvas/${second}`)).toBeUndefined();
  });

  it("shows the file on disk once something else wrote it", () => {
    const { painted } = setup();
    const src = `poster.canvas/${painted.add(dot())}`;
    painted.outdate(src);
    expect(painted.of(src)).toBeUndefined();
  });

  it("sends a drawn picture as the PNG it is, and lets go of its address with it", async () => {
    const { painted, send, save } = setup(25);
    URL.revokeObjectURL = vi.fn();
    const [first, second] = [drawnPicture(300), drawnPicture(300)];
    const [one, two] = [painted.addPicture(first), painted.addPicture(second)];
    await save(PATH, text(one), "r1");
    expect(send).toHaveBeenCalledExactlyOnceWith(PATH, one, first.blob);
    expect(painted.picture(`poster.canvas/${one}`)).toBe(first);
    expect(painted.of(`poster.canvas/${one}`)).toBeUndefined();
    painted.addPicture(drawnPicture(300));
    painted.use(PATH, text(two));
    expect(painted.picture(one)).toBeUndefined();
    expect(URL.revokeObjectURL).toHaveBeenCalledExactlyOnceWith(first.url);
    painted.outdate(two);
    expect(painted.picture(two)).toBeUndefined();
  });
});
