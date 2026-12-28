// @vitest-environment jsdom
// Where a mask drawn live lies and when it does. What it draws is
// test/e2e/canvas.spec.ts's: jsdom has no 2D context.
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { LayerDrawing } from "../../../web/lib/liveDrawing.ts";
import { type LiveMaskOptions, startLiveMask } from "../../../web/lib/liveMask.ts";
import { flatMask } from "../../../web/lib/maskPixels.ts";

const SIZE = { width: 100, height: 80 };
const DIRTY = { left: 0, top: 0, right: 10, bottom: 10 };

beforeEach(() => {
  vi.stubGlobal(
    "ImageData",
    class {
      constructor(
        readonly data: Uint8ClampedArray,
        readonly width: number,
        readonly height: number,
      ) {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
    const context = { canvas: this } as Record<string, unknown>;
    return new Proxy(context, {
      get: (held, name) => (name in held ? held[name as string] : () => undefined),
    }) as unknown as RenderingContext;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function started(drawing: LayerDrawing, over: Partial<LiveMaskOptions> = {}) {
  const box = document.createElement("ol");
  const rect = { ...{ x: 0, y: 0, left: 0, top: 0, right: 100, bottom: 80 }, ...SIZE, toJSON: () => ({}) };
  box.getBoundingClientRect = () => rect;
  Object.defineProperties(box, { offsetWidth: { value: SIZE.width }, offsetHeight: { value: SIZE.height } });
  // An image's mask is on a box in its element.
  const layer = () => {
    const item = document.createElement("li");
    const masked = item.appendChild(document.createElement("div"));
    masked.dataset.role = "mask";
    masked.setAttribute("style", "padding: 40px; margin: -40px; mask: url('#mask')");
    return item;
  };
  const item = box.appendChild(layer());
  document.body.append(box);
  onTestFinished(() => box.remove());
  const failed = vi.fn();
  const placed = flatMask(SIZE, true);
  const mask = { src: "mask.png", x: 0, y: 0, ...SIZE };
  const options = { item, box, stage: box, mask, placed, drawing, reach: 0, failed, ...over };
  const live = startLiveMask(options);
  const shown = (within: Element = box) => ({
    live: within.querySelectorAll(".canvas-live-mask-box").length,
    own: [...within.querySelectorAll<HTMLElement>("[data-role='mask']:not(.canvas-live-mask-box)")].map(
      ({ style }) => style.visibility,
    ),
  });
  return { live, box, item, layer, shown, failed, image: placed.image };
}

describe("a mask drawn live", () => {
  it("lies beside its layer's own drawing, which is hidden till it goes", () => {
    const { live, item, shown } = started({ draw: vi.fn() });
    expect(shown()).toEqual({ live: 1, own: ["hidden"] });
    const holder = item.querySelector<HTMLElement>(".canvas-live-mask-box");
    expect([holder?.style.padding, holder?.style.margin]).toEqual(["0px", "0px"]);
    live?.remove();
    expect(shown()).toEqual({ live: 0, own: [""] });
  });

  it("goes over to the layer's new element once the stage is drawn anew", () => {
    const { live, item, layer, shown } = started({ draw: vi.fn() });
    const next = layer();
    item.replaceWith(next);
    live?.follow(next);
    expect(shown(item)).toEqual({ live: 0, own: [""] });
    expect(shown(next)).toEqual({ live: 1, own: ["hidden"] });
  });

  it("draws its layer once, and only its mask at each step", () => {
    const draw = vi.fn();
    const { live, image, box } = started({ draw });
    const told = () => box.querySelector<HTMLElement>(".canvas-live-mask")?.dataset.drawn;
    const before = told();
    live?.paint(image, DIRTY);
    expect(told()).not.toBe(before);
    expect(draw).toHaveBeenCalledOnce();
  });

  it("waits for a drawing that isn't there yet, the layer's own in its place", () => {
    let ready: (() => void) | undefined;
    const drawing: LayerDrawing = {
      begin(heard) {
        ready = heard;
        return false;
      },
      draw: vi.fn(),
    };
    const { live, shown } = started(drawing);
    expect(live).toBeDefined();
    expect(shown()).toEqual({ live: 0, own: [""] });
    ready?.();
    expect(shown()).toEqual({ live: 1, own: ["hidden"] });
  });

  it("says so when the browser won't draw what it waited for", () => {
    let ready: (() => void) | undefined;
    const { shown, failed } = started({
      begin(heard) {
        ready = heard;
        return false;
      },
      draw() {
        throw new DOMException("No cached paint record for element.", "InvalidStateError");
      },
    });
    ready?.();
    expect(failed).toHaveBeenCalledOnce();
    expect(shown()).toEqual({ live: 0, own: [""] });
  });

  it("isn't there without a 2D context, and lets go of what it was to draw", () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const end = vi.fn();
    const { live, shown } = started({ draw: vi.fn(), end });
    expect(live).toBeUndefined();
    expect(end).toHaveBeenCalledOnce();
    expect(shown()).toEqual({ live: 0, own: [""] });
  });
});
