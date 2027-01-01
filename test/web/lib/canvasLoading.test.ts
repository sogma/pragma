// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasFileResponse } from "../../../src/protocol/api.ts";
import { createCanvasLoading, LET_GO_AFTER_MS } from "../../../web/lib/canvasLoading.ts";

const file: CanvasFileResponse = {
  kind: "canvas",
  path: "poster.canvas.html",
  content: "",
  revision: "one",
  images: {},
  fonts: {},
  luts: {},
  models: {},
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function setup() {
  const stage = document.createElement("div");
  const tools = document.createElement("div");
  const ended = vi.fn();
  const cancel = vi.fn();
  const capture = vi.fn((_keep: (image: HTMLCanvasElement) => void) => cancel);
  const current = vi.fn((): CanvasFileResponse | undefined => file);
  const putTile = vi.fn(async () => {});
  const loading = createCanvasLoading({ stage, tools, ended, capture, current, putTile });
  const side = document.createElement("div");
  stage.append(side, loading.cover);
  const looks = () => ({
    held: stage.classList.contains("is-loading") && tools.inert,
    muted: loading.cover.classList.contains("is-muted") && tools.classList.contains("is-muted"),
    busy: stage.hasAttribute("aria-busy"),
    spinner: loading.cover.querySelector(".spinner") !== null,
  });
  function showTile(picture: Promise<void>, opened = file) {
    const tile = loading.tile(side, opened, "/tile");
    loading.begin(() => [picture], tile);
    tile.image.dispatchEvent(new Event("load"));
    vi.advanceTimersToNextFrame();
    const preview = side.nextElementSibling as HTMLElement;
    expect(preview.contains(tile.image)).toBe(true);
    expect(tile.image.nextElementSibling?.className).toBe("picture-soft");
    return preview;
  }
  return { loading, ended, looks, stage, side, showTile, capture, cancel, current, putTile };
}

const FREE = { held: false, muted: false, busy: false, spinner: false };
const never = new Promise<void>(() => undefined);

describe("a canvas's shared gallery tile", () => {
  const webp = new Blob(["picture"], { type: "image/webp" });
  function snapshot() {
    const image = document.createElement("canvas");
    image.toBlob = vi.fn((done: BlobCallback) => done(webp));
    return image;
  }

  it("shares the opening sample after five seconds and skips a second upload on return", async () => {
    const { loading, side, capture, putTile } = setup();
    const ready = Promise.resolve();
    loading.begin(() => [ready], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(0);
    const image = snapshot();
    capture.mock.calls[0][0](image);
    await vi.advanceTimersByTimeAsync(4999);
    expect(image.toBlob).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(putTile).toHaveBeenCalledExactlyOnceWith(file.path, file.revision, {}, webp);
    loading.end();
    loading.begin(() => [ready], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(5000);
    expect(putTile).toHaveBeenCalledTimes(1);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("waits from the last save and names the files behind the picture", async () => {
    const { loading, capture, putTile, current } = setup();
    loading.begin(() => []);
    await vi.advanceTimersByTimeAsync(4500);
    const linked = { path: "images/blue.png", version: "v1" };
    const font = { path: "fonts/face.otf", version: "v2" };
    const look = { path: "looks/fade.cube", version: "v3" };
    current.mockReturnValue({
      ...file,
      revision: "two",
      images: { blue: { ...linked, owned: true } },
      fonts: { face: font },
      luts: { fade: look },
    });
    loading.saved(() => []);
    await vi.advanceTimersByTimeAsync(4999);
    expect(capture).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    capture.mock.calls[0][0](snapshot());
    await vi.advanceTimersByTimeAsync(0);
    expect(putTile).toHaveBeenCalledExactlyOnceWith(file.path, "two", { blue: linked, face: font, fade: look }, webp);
    await vi.advanceTimersByTimeAsync(20000);
    expect(capture).toHaveBeenCalledTimes(1);
  });

  it("also captures a canvas with nothing to load, unless the gallery already has its tile", async () => {
    const { loading, side, capture, putTile } = setup();
    const hit = loading.tile(side, file, "/tile");
    loading.begin(() => [], hit);
    Object.defineProperty(hit.image, "naturalWidth", { value: 512 });
    await vi.advanceTimersByTimeAsync(5000);
    expect(capture).not.toHaveBeenCalled();
    loading.clearPreviews();
    loading.begin(() => [], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(5000);
    capture.mock.calls[0][0](snapshot());
    await vi.advanceTimersByTimeAsync(0);
    expect(putTile).toHaveBeenCalledOnce();
  });

  it("drops an idle capture on close, a failed decode or an edit during encoding", async () => {
    const { loading, capture, putTile, current } = setup();
    loading.saved(() => []);
    loading.end();
    await vi.advanceTimersByTimeAsync(5000);
    expect(capture).not.toHaveBeenCalled();
    const pending = Promise.withResolvers<void>();
    loading.saved(() => [pending.promise]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(capture).not.toHaveBeenCalled();
    pending.reject(new Error("broken"));
    await vi.advanceTimersByTimeAsync(0);
    expect(capture).not.toHaveBeenCalled();
    loading.saved(() => []);
    await vi.advanceTimersByTimeAsync(5000);
    capture.mock.calls[0][0](snapshot());
    current.mockReturnValue(undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(putTile).not.toHaveBeenCalled();
  });
});

describe("a canvas held while it loads", () => {
  it("skips a tile when the layers are ready before the first paint", async () => {
    const { loading, side, stage } = setup();
    const tile = loading.tile(side, file, "/tile");
    const ready = Promise.resolve();
    loading.begin(() => [ready], tile);
    tile.image.dispatchEvent(new Event("load"));
    await vi.advanceTimersByTimeAsync(0);
    expect(loading.active()).toBe(false);
    tile.image.dispatchEvent(new Event("load"));
    vi.advanceTimersToNextFrame();
    expect(stage.querySelector(".canvas-loading-preview")).toBeNull();
  });

  it("reuses the tile synchronously only for the same file and linked assets", () => {
    const { loading, side, showTile } = setup();
    const image = showTile(never).querySelector("img");
    loading.end();
    loading.begin(() => [never], loading.tile(side, file, "/tile"));
    expect(side.nextElementSibling?.querySelector("img")).toBe(image);
    loading.end();
    const linked = { path: "linked", version: "two" };
    for (const change of [
      { path: "other.canvas.html" },
      { revision: "two" },
      { images: { mask: linked } },
      { fonts: { face: linked } },
      { luts: { look: linked } },
    ]) {
      showTile(never);
      loading.end();
      const next = loading.tile(side, { ...file, ...change }, "/tile");
      loading.begin(() => [never], next);
      expect(side.nextElementSibling).toBe(loading.cover);
      loading.end();
    }
  });

  it("keeps a finished stage sample on a cache miss and drops it when libraries change", async () => {
    const { loading, side, capture } = setup();
    const ready = Promise.resolve();
    loading.begin(() => [ready], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(0);
    const bitmap = document.createElement("canvas");
    capture.mock.calls[0][0](bitmap);
    loading.begin(() => [never], loading.tile(side, file, "/tile"));
    expect(side.nextElementSibling?.contains(bitmap)).toBe(true);
    loading.clearPreviews();
    expect(loading.tile(side, file, "/tile").image).not.toBe(bitmap);
  });

  it("never keeps an incomplete stage or a sample from another canvas", async () => {
    const { loading, side, capture, cancel } = setup();
    const broken = Promise.reject(new Error("image failed"));
    loading.begin(() => [broken], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(0);
    expect(capture).not.toHaveBeenCalled();
    const ready = Promise.resolve();
    loading.begin(() => [ready], loading.tile(side, file, "/tile"));
    await vi.advanceTimersByTimeAsync(0);
    loading.begin(() => [never]);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("lets the stage take edits during the fade and leaves the next preview alone", async () => {
    const { loading, side, showTile } = setup();
    const picture = Promise.withResolvers<void>();
    const preview = showTile(picture.promise);
    const fade = Promise.withResolvers<Animation>();
    const animation = { finished: fade.promise } as Animation;
    preview.animate = () => animation;
    picture.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loading.active()).toBe(false);
    expect(side.nextElementSibling).toBe(preview);

    const second = showTile(never);
    expect(preview.parentElement).toBeNull();
    fade.resolve(animation);
    await vi.advanceTimersByTimeAsync(0);
    expect(side.nextElementSibling).toBe(second);
  });

  it("reveals the layers immediately with reduced motion", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const { showTile } = setup();
    const picture = Promise.withResolvers<void>();
    const preview = showTile(picture.promise);
    preview.animate = vi.fn();
    picture.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(preview.animate).not.toHaveBeenCalled();
    expect(preview.parentElement).toBeNull();
  });

  it("drops the tile and its blur on a switch, a change under review or a timeout", async () => {
    const { loading, stage, showTile } = setup();
    const cleared = () => expect(stage.querySelector(".canvas-loading-preview")).toBeNull();
    showTile(never);
    loading.begin(() => [never]);
    cleared();
    showTile(never);
    loading.dropTile();
    cleared();
    expect(loading.active()).toBe(true);
    showTile(never);
    await vi.advanceTimersByTimeAsync(LET_GO_AFTER_MS);
    cleared();
    expect(loading.active()).toBe(false);
  });

  it("is held at once, muted once the wait shows and spins once it is long", async () => {
    const { loading, looks } = setup();
    const picture = Promise.withResolvers<void>();
    loading.begin(() => [picture.promise]);
    expect(looks()).toEqual({ ...FREE, held: true });
    await vi.advanceTimersByTimeAsync(150);
    expect(looks()).toEqual({ held: true, muted: true, busy: true, spinner: false });
    await vi.advanceTimersByTimeAsync(850);
    expect(looks().spinner).toBe(true);
    picture.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(looks()).toEqual(FREE);
  });

  it("doesn't hold one with nothing to wait for, and never mutes one that is in at once", async () => {
    const { loading, ended, looks } = setup();
    loading.begin(() => []);
    expect(looks()).toEqual(FREE);
    const ready = Promise.resolve();
    loading.begin(() => [ready]);
    await vi.advanceTimersByTimeAsync(LET_GO_AFTER_MS);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(looks()).toEqual(FREE);
  });

  it("waits for what joins meanwhile, a failed one counting as in", async () => {
    const { loading } = setup();
    const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
    const waits = [first.promise];
    loading.begin(() => waits);
    waits.push(second.promise);
    first.reject(new Error("broken"));
    await vi.advanceTimersByTimeAsync(0);
    expect(loading.active()).toBe(true);
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(loading.active()).toBe(false);
  });

  it("counts shared assets once and leaves room for files discovered after the first batch", async () => {
    const { loading, side } = setup();
    const [first, second, third] = Array.from({ length: 3 }, () => Promise.withResolvers<void>());
    const waits = [first.promise, first.promise, second.promise];
    const tile = loading.tile(side, file, "/tile");
    loading.begin(() => waits, tile);
    tile.image.dispatchEvent(new Event("load"));
    vi.advanceTimersToNextFrame();
    const line = side.nextElementSibling?.querySelector('[role="progressbar"]');
    const value = () => Number(line?.getAttribute("aria-valuenow"));
    expect(value()).toBe(25);
    first.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(line?.getAttribute("aria-valuetext")).toBe("1 of 2 assets processed");
    expect(value()).toBe(50);
    waits.push(third.promise, never);
    second.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(line?.getAttribute("aria-valuetext")).toBe("2 of 4 assets processed");
    const before = value();
    expect(before).toBeGreaterThan(50);
    third.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(value()).toBeGreaterThan(before);
    expect(value()).toBeLessThan(100);
    loading.end();
    expect(side.nextElementSibling?.querySelector('[role="progressbar"]')).toBeNull();
  });

  it("lets go of one whose file never answers", async () => {
    const { loading, looks } = setup();
    loading.begin(() => [never]);
    await vi.advanceTimersByTimeAsync(LET_GO_AFTER_MS - 1);
    expect(loading.active()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(looks()).toEqual(FREE);
  });

  it("holds the next canvas for its own files, whatever the one before still waits for", async () => {
    const { loading, looks } = setup();
    const before = Promise.withResolvers<void>();
    loading.begin(() => [before.promise]);
    await vi.advanceTimersByTimeAsync(900);
    loading.begin(() => [never]);
    before.resolve();
    await vi.advanceTimersByTimeAsync(149);
    expect(looks()).toEqual({ ...FREE, held: true });
  });
});
