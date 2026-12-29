// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CanvasExportSettings } from "../../../src/protocol/canvasExports.ts";
import { createQualityField, keepLastPicture } from "../../../web/services/canvasExportQuality.ts";

const jpeg = (quality: number): CanvasExportSettings => ({ type: "jpeg", quality });
const file = (bytes: number) => new Blob([new Uint8Array(bytes)]);

describe("keepLastPicture", () => {
  const unchanged = () => undefined;

  it("makes equal settings' file once, so the one measured is the one written", async () => {
    const make = vi.fn(async ({ quality = 0 }: CanvasExportSettings) => file(quality));
    const kept = keepLastPicture(make, unchanged);
    expect(await kept(jpeg(40))).toBe(await kept(jpeg(40)));
    expect(make).toHaveBeenCalledTimes(1);
    expect((await kept(jpeg(50))).size).toBe(50);
  });

  it("asks again for one that couldn't be made", async () => {
    const make = vi.fn(async () => file(1)).mockRejectedValueOnce(new Error("No"));
    const kept = keepLastPicture(make, unchanged);
    await expect(kept(jpeg(40))).rejects.toThrow("No");
    expect((await kept(jpeg(40))).size).toBe(1);
  });

  it("makes it again once what it is drawn from changed", async () => {
    let canvas = {};
    const make = vi.fn(async () => file(1));
    const kept = keepLastPicture(make, () => canvas);
    await kept(jpeg(40));
    canvas = {};
    expect(await kept(jpeg(40))).toBe(await kept(jpeg(40)));
    expect(make).toHaveBeenCalledTimes(2);
  });
});

describe("the quality field", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const asked: { quality?: number; answer: (made: Blob | Error) => void }[] = [];
    const make = vi.fn(
      ({ quality }: CanvasExportSettings) =>
        new Promise<Blob>((resolve, reject) =>
          asked.push({ quality, answer: (made) => (made instanceof Error ? reject(made) : resolve(made)) }),
        ),
    );
    const field = createQualityField(make);
    const size = field.element.querySelector(".export-size") as HTMLElement;
    const slider = field.element.querySelector('input[type="range"]') as HTMLInputElement;
    const state = () => [size.textContent, size.getAttribute("aria-busy")];
    const settle = () => vi.advanceTimersByTimeAsync(200);
    return { field, slider, asked, state, settle };
  }

  it("starts at 90 and tells the form as the slider moves and a number is typed", () => {
    const { field, slider } = setup();
    const told: string[] = [];
    field.element.addEventListener("input", () => told.push(field.value()));
    expect(field.value()).toBe("90");
    slider.value = "60";
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
    expect(told).toEqual(["60", "60"]);
    const box = field.element.querySelector('input[type="text"]') as HTMLInputElement;
    box.value = "35";
    box.dispatchEvent(new Event("input", { bubbles: true }));
    expect(field.value()).toBe("60");
    box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(told.at(-1)).toBe("35");
  });

  it("measures once a value stands, keeping the size before it dimmed meanwhile", async () => {
    const { field, asked, state, settle } = setup();
    field.showSize(jpeg(90));
    expect(state()).toEqual(["File size: …", "true"]);
    expect(asked).toHaveLength(0);
    await settle();
    asked[0].answer(file(2048));
    await settle();
    expect(state()).toEqual(["File size: 2.0 KB", "false"]);

    for (const quality of [80, 70, 60]) field.showSize(jpeg(quality));
    expect(state()).toEqual(["File size: 2.0 KB", "true"]);
    await settle();
    expect(asked.map(({ quality }) => quality)).toEqual([90, 60]);
    asked[1].answer(file(1024));
    await settle();
    expect(state()).toEqual(["File size: 1.0 KB", "false"]);
  });

  it("makes one file at a time, then only the last asked for, and never shows a stale size", async () => {
    const { field, asked, state, settle } = setup();
    field.showSize(jpeg(90));
    await settle();
    field.showSize(jpeg(50));
    await settle();
    field.showSize(jpeg(20));
    await settle();
    expect(asked.map(({ quality }) => quality)).toEqual([90]);
    asked[0].answer(file(2048));
    await settle();
    expect(state()).toEqual(["File size: …", "true"]);
    expect(asked.map(({ quality }) => quality)).toEqual([90, 20]);
    asked[1].answer(file(512));
    await settle();
    expect(state()).toEqual(["File size: 512 B", "false"]);
  });

  it("says why a file couldn't be made, and measures the next", async () => {
    const { field, asked, state, settle } = setup();
    field.showSize(jpeg(90));
    await settle();
    asked[0].answer(new Error("This canvas can't be drawn."));
    await settle();
    expect(state()).toEqual(["This canvas can't be drawn.", "false"]);
    field.showSize(jpeg(80));
    await settle();
    asked[1].answer(file(100));
    await settle();
    expect(state()).toEqual(["File size: 100 B", "false"]);
  });

  it("makes nothing for a type without a quality, nor once disposed", async () => {
    const { field, asked, settle } = setup();
    field.showSize(undefined);
    field.showSize(jpeg(90));
    field.showSize(undefined);
    await settle();
    field.showSize(jpeg(90));
    field.dispose();
    await settle();
    expect(asked).toHaveLength(0);
  });
});
