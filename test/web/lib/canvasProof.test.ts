// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCanvasProof } from "../../../web/lib/canvasProof.ts";

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("URL", { createObjectURL: () => "blob:picture", revokeObjectURL: vi.fn() });
  HTMLImageElement.prototype.decode = vi.fn(async () => {});
});

afterEach(() => {
  Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function setup() {
  const parent = document.createElement("div");
  const box = document.createElement("ol");
  parent.append(box);
  const source = {
    settledRevision: vi.fn((): string | undefined => "saved"),
    fetchPicture: vi.fn(async () => new Blob()),
  };
  const failed = vi.fn();
  const proof = createCanvasProof(box, source, failed);
  return { ...source, failed, proof, image: () => parent.querySelector(".canvas-proof") };
}

describe("preview of the canvas's saved pixels", () => {
  it("leaves the live drawing visible during a save and drops a stale decode", async () => {
    const { proof, image, settledRevision, fetchPicture } = setup();
    settledRevision.mockReturnValueOnce(undefined);
    proof.schedule("a");
    await vi.runAllTimersAsync();
    expect(fetchPicture).not.toHaveBeenCalled();
    settledRevision.mockReturnValueOnce("a1");
    proof.schedule("a");
    await vi.runAllTimersAsync();
    expect(fetchPicture).toHaveBeenCalledWith("a", "a1");
    expect(image()).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:picture");
  });

  it("renders only the latest edit after a slow request, then clears it on a new drag", async () => {
    const { proof, image, fetchPicture } = setup();
    const pending = Promise.withResolvers<Blob>();
    fetchPicture.mockReturnValueOnce(pending.promise);
    for (const path of ["a", "b", "c"]) {
      proof.schedule(path);
      await vi.runAllTimersAsync();
    }
    expect(fetchPicture).toHaveBeenCalledTimes(1);
    pending.resolve(new Blob());
    await vi.runAllTimersAsync();
    expect(fetchPicture).toHaveBeenCalledTimes(2);
    expect(fetchPicture).toHaveBeenLastCalledWith("c", "saved");
    expect(image()).not.toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
    proof.clear();
    expect(image()).toBeNull();
  });

  it("doesn't replace the live drawing if rendering fails or the pane closes", async () => {
    const { proof, image, fetchPicture, failed } = setup();
    fetchPicture.mockRejectedValueOnce(new Error("Can't render"));
    proof.schedule("a");
    await vi.runAllTimersAsync();
    expect(image()).toBeNull();
    expect(failed).toHaveBeenCalledTimes(1);
    proof.schedule("a");
    proof.clear();
    await vi.runAllTimersAsync();
    expect(fetchPicture).toHaveBeenCalledTimes(1);
  });

  it("ignores a late failure from an earlier canvas while the new preview is loading", async () => {
    const { proof, image, fetchPicture, failed } = setup();
    const first = Promise.withResolvers<Blob>();
    fetchPicture.mockReturnValueOnce(first.promise);
    proof.schedule("a");
    await vi.runAllTimersAsync();
    proof.schedule("b");
    await vi.runAllTimersAsync();
    first.reject(new Error("Can't render a"));
    await vi.runAllTimersAsync();
    expect(failed).not.toHaveBeenCalled();
    expect(fetchPicture).toHaveBeenLastCalledWith("b", "saved");
    expect(image()).not.toBeNull();
  });
});
