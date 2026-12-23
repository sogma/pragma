// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CanvasCopyUrls,
  canvasPreviewCopies,
  type ListedCanvas,
  showCanvasTile,
} from "../../../web/services/canvasTiles.ts";

const urls: CanvasCopyUrls = {
  canvasCopyUrl: (path, copy, version) => `/${copy}?path=${path}&v=${version}`,
  heldCanvasTileUrl: (path, version) => `/tile?path=${path}&held=${version}`,
};
const NOW = "/tile?path=a.canvas.html&v=new";
const HELD = "/tile?path=a.canvas.html&held=old";

const canvas = (held?: Partial<ListedCanvas["canvasTile"]>): ListedCanvas => ({
  path: "a.canvas.html",
  canvasPicture: "new",
  width: 1080,
  height: 1350,
  ...(held ? { canvasTile: { version: "old", width: 1080, height: 1350, ...held } } : {}),
});

// The picture loaded apart from the tile's own, which jsdom never loads.
let apart: HTMLImageElement[];

beforeEach(() => {
  apart = [];
  vi.stubGlobal(
    "Image",
    class extends Image {
      constructor() {
        super();
        apart.push(this);
      }
    },
  );
});

afterEach(() => vi.unstubAllGlobals());

function show(entry: ListedCanvas) {
  const img = document.createElement("img");
  const failed = vi.fn();
  const shown = showCanvasTile(img, entry, urls, failed);
  const src = () => img.getAttribute("src");
  return { img, src, failed, shown, next: () => apart[0] };
}

const fire = (img: HTMLImageElement, type: "load" | "error") => img.dispatchEvent(new Event(type));

describe("a canvas's tile", () => {
  it("asks for the copy as it is now where the host holds none, or holds that one", () => {
    for (const entry of [canvas(), canvas({ version: "new" })]) {
      const { img, src, failed } = show(entry);
      expect(src()).toBe(NOW);
      fire(img, "load");
      expect(entry.canvasTile).toEqual({ version: "new", width: 1080, height: 1350 });
      expect(failed).not.toHaveBeenCalled();
    }
  });

  it("shows an outdated copy until the new one is drawn, asked for once the old one shows", () => {
    const entry = canvas({ height: 1080 });
    const { img, src, next } = show(entry);
    expect(src()).toBe(HELD);
    expect(next().getAttribute("src")).toBeNull();
    fire(img, "load");
    expect(next().getAttribute("src")).toBe(NOW);
    expect(src()).toBe(HELD);
    expect(entry.canvasTile?.version).toBe("old");
    fire(next(), "load");
    expect(src()).toBe(NOW);
    expect(entry.canvasTile).toEqual({ version: "new", width: 1080, height: 1350 });
  });

  it("goes on to the new copy where the old one has gone since", () => {
    const { img, src, failed, next } = show(canvas({}));
    fire(img, "error");
    expect(failed).not.toHaveBeenCalled();
    expect(next().getAttribute("src")).toBe(NOW);
    fire(next(), "load");
    expect(src()).toBe(NOW);
  });

  it("drops the outdated copy of a canvas that can't be drawn any more", () => {
    const entry = canvas({});
    const { img, src, failed, next } = show(entry);
    fire(img, "load");
    fire(next(), "error");
    expect(src()).toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(entry.canvasTile).toBeUndefined();
  });

  it("asks for nothing more once its tile has gone", () => {
    const { img, src, failed, shown, next } = show(canvas({}));
    shown.dispose();
    fire(img, "load");
    expect(next().getAttribute("src")).toBeNull();
    fire(next(), "error");
    expect(src()).toBe(HELD);
    expect(failed).not.toHaveBeenCalled();
  });
});

describe("what a canvas's preview shows", () => {
  const picture = "/preview?path=a.canvas.html&v=new";

  it("opens with the tile's copy the host holds, as it is now or outdated", () => {
    expect(canvasPreviewCopies(canvas({ version: "new" }), urls)).toEqual({ picture, standIn: NOW });
    expect(canvasPreviewCopies(canvas({}), urls)).toEqual({ picture, standIn: HELD });
  });

  it("opens with none where the host holds none, or one of another shape", () => {
    expect(canvasPreviewCopies(canvas(), urls)).toEqual({ picture });
    expect(canvasPreviewCopies(canvas({ height: 1080 }), urls)).toEqual({ picture });
  });

  it("is no copy for a canvas the listing couldn't read, or a file that isn't one", () => {
    expect(canvasPreviewCopies({ path: "a.canvas.html" }, urls)).toBeUndefined();
    expect(canvasPreviewCopies({ path: "a.png", width: 4, height: 4 }, urls)).toBeUndefined();
  });
});
