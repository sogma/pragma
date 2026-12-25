// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvasLoading, LET_GO_AFTER_MS, loadingTile } from "../../../web/lib/canvasLoading.ts";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const stage = document.createElement("div");
  const panel = document.createElement("div");
  const ended = vi.fn();
  const loading = createCanvasLoading({ stage, around: () => [panel], ended });
  const side = document.createElement("div");
  stage.append(side, loading.cover);
  const looks = () => ({
    held: stage.classList.contains("is-loading") && panel.inert,
    muted: loading.cover.classList.contains("is-muted") && panel.classList.contains("is-muted"),
    busy: stage.hasAttribute("aria-busy"),
    spinner: loading.cover.querySelector(".spinner") !== null,
  });
  return { loading, ended, looks, stage, side };
}

const FREE = { held: false, muted: false, busy: false, spinner: false };
const never = new Promise<void>(() => undefined);

describe("a canvas held while it loads", () => {
  it("never waits for its tile or shows one arriving after its layers", async () => {
    const { loading, side, stage } = setup();
    const tile = loadingTile(side, "/tile");
    const ready = Promise.resolve();
    loading.begin(() => [ready], tile);
    await vi.advanceTimersByTimeAsync(0);
    expect(loading.active()).toBe(false);
    tile.image.dispatchEvent(new Event("load"));
    expect(stage.querySelector(".canvas-loading-tile, .picture-soft")).toBeNull();
  });

  it("drops the tile and its blur on a switch, a change under review or a timeout", async () => {
    const { loading, side, stage } = setup();
    const open = () => {
      const tile = loadingTile(side, "/tile");
      loading.begin(() => [never], tile);
      tile.image.dispatchEvent(new Event("load"));
      expect(side.nextElementSibling).toBe(tile.image);
      expect(tile.image.nextElementSibling?.className).toBe("picture-soft");
    };
    const cleared = () => expect(stage.querySelector(".canvas-loading-tile, .picture-soft")).toBeNull();
    open();
    loading.begin(() => [never]);
    cleared();
    open();
    loading.dropTile();
    cleared();
    expect(loading.active()).toBe(true);
    open();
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
