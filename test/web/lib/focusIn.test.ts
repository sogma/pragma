// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { focusIn } from "../../../web/lib/focusIn.ts";

// jsdom decodes and animates nothing: the large copy's decode is settled by
// hand, and each run of the blur is recorded and ended by hand.
let decoded: { resolve(): void; reject(): void };
let runs: { keyframes: Keyframe[]; finish(): void }[];

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  runs = [];
  HTMLImageElement.prototype.decode = () =>
    new Promise<void>((resolve, reject) => {
      decoded = { resolve, reject: () => reject(new DOMException("", "EncodingError")) };
    });
  HTMLElement.prototype.animate = (keyframes) => {
    let finish = () => {};
    const finished = new Promise<void>((resolve) => {
      finish = resolve;
    });
    runs.push({ keyframes: keyframes as Keyframe[], finish });
    return { finished } as unknown as Animation;
  };
});

afterEach(() => {
  Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  Reflect.deleteProperty(HTMLElement.prototype, "animate");
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function open() {
  const img = document.createElement("img");
  const on = { ready: vi.fn(), failed: vi.fn() };
  const focus = focusIn(img, { standIn: "/small", picture: "/large" }, on);
  document.body.append(img, focus.element);
  return { img, on, focus, soft: () => focus.element.isConnected };
}

describe("a still coming into focus", () => {
  it("stays soft for as long as the large copy takes, and sharpens once it shows", async () => {
    const { img, on, soft } = open();
    expect(img.getAttribute("src")).toBe("/small");
    img.dispatchEvent(new Event("load"));
    await settle();
    expect(soft()).toBe(true);
    expect(runs).toHaveLength(0);
    expect(on.ready).not.toHaveBeenCalled();

    decoded.resolve();
    await settle();
    expect(img.getAttribute("src")).toBe("/large");
    expect(on.ready).toHaveBeenCalledTimes(1);
    expect(runs).toHaveLength(0);
    img.dispatchEvent(new Event("load"));
    expect(runs).toHaveLength(1);
    expect(runs[0].keyframes.at(-1)).toEqual({ backdropFilter: "blur(0px)" });
    expect(soft()).toBe(true);
    runs[0].finish();
    await settle();
    expect(soft()).toBe(false);
  });

  it("sharpens at once when the system asks for less motion", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { img, soft } = open();
    decoded.resolve();
    await settle();
    img.dispatchEvent(new Event("load"));
    expect(soft()).toBe(false);
    expect(runs).toHaveLength(0);
  });

  it("keeps the small copy, unsoftened, when the large one can't be shown", async () => {
    const { img, on, soft } = open();
    decoded.reject();
    await settle();
    expect(img.getAttribute("src")).toBe("/small");
    expect(soft()).toBe(false);
    expect(on.failed).toHaveBeenCalledTimes(1);
    expect(on.ready).not.toHaveBeenCalled();
  });

  it("does nothing with a large copy that arrives, or fails, once it is let go", async () => {
    for (const end of ["resolve", "reject"] as const) {
      const { img, on, focus } = open();
      focus.dispose();
      decoded[end]();
      await settle();
      expect(img.getAttribute("src"), end).toBe("/small");
      expect(on.ready, end).not.toHaveBeenCalled();
      expect(on.failed, end).not.toHaveBeenCalled();
    }
  });
});
