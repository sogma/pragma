// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

// jsdom draws no HTML in a canvas: these stand in for a browser that does,
// with a GPU or without one.
function drawingBrowser(webgl2: boolean): () => void {
  const prototype = HTMLCanvasElement.prototype as HTMLCanvasElement & { requestPaint?: () => void };
  const context = globalThis as { CanvasRenderingContext2D?: unknown };
  const hadContext = "CanvasRenderingContext2D" in context;
  context.CanvasRenderingContext2D ??= class {};
  const drawing = (context.CanvasRenderingContext2D as { prototype: Record<string, unknown> }).prototype;
  drawing.drawElementImage = () => undefined;
  prototype.requestPaint = () => undefined;
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return webgl2 ? { getExtension: () => null } : null;
      }
    },
  );
  return () => {
    delete drawing.drawElementImage;
    delete prototype.requestPaint;
    if (!hadContext) delete context.CanvasRenderingContext2D;
  };
}

let undo: (() => void) | undefined;

afterEach(() => {
  undo?.();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("whether the stage draws a LUT file's look", () => {
  it("needs HTML in a canvas and WebGL2 both", async () => {
    undo = drawingBrowser(true);
    expect((await import("../../../web/lib/lutStage.ts")).drawsLutFiles()).toBe(true);
  });

  it("says no where WebGL2 isn't there, so the pane says the look shows only in Export", async () => {
    undo = drawingBrowser(false);
    expect((await import("../../../web/lib/lutStage.ts")).drawsLutFiles()).toBe(false);
  });
});

describe("sampling the input to an adjustment", () => {
  it("offers no sampler where a canvas cannot draw HTML", async () => {
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    expect(stage.sampler(vi.fn())).toBeUndefined();
    stage.dispose();
  });

  it("reads a bounded copy without WebGL, and clears the sample on a refused read", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 4);
    const sample = vi.fn();
    const sampler = stage.sampler(sample);
    if (!sampler) throw new Error("No sampler");
    const { element } = sampler;
    const pixels = new Uint8ClampedArray([12, 34, 56, 255]);
    const context = { reset: vi.fn(), drawElementImage: vi.fn(), getImageData: vi.fn(() => ({ data: pixels })) };
    Object.defineProperty(element, "getContext", { value: () => context });
    const root = document.createElement("ol");
    root.innerHTML = `<li style="filter: url('#ink')"></li><svg><filter id="ink"></filter></svg>`;
    sampler.draw(root, 1200, 2400);
    expect([element.width, element.height]).toEqual([256, 512]);
    const id = root.querySelector("filter")?.id;
    expect(id).not.toBe("ink");
    expect(root.querySelector("li")?.getAttribute("style")).toBe(`filter: url('#${id}')`);
    element.dispatchEvent(new Event("paint"));
    expect(context.drawElementImage).toHaveBeenCalledWith(root, 0, 0, 256, 512);
    expect(sample).toHaveBeenCalledExactlyOnceWith(pixels);
    sampler.draw(document.createElement("ol"), 4, 1);
    expect([element.width, element.height]).toEqual([4, 1]);
    context.getImageData.mockImplementationOnce(() => {
      throw new DOMException("Tainted canvas", "SecurityError");
    });
    element.dispatchEvent(new Event("paint"));
    expect(sample).toHaveBeenLastCalledWith(new Uint8ClampedArray());
    stage.dispose();
  });

  it("gives a copy's masks ids of their own, what softens them too", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const root = document.createElement("ol");
    root.innerHTML = `<li style="mask: url(&quot;#m&quot;)"></li><svg><filter id="m-soft"></filter><mask id="m"><g filter="url(#m-soft)"></g></mask></svg>`;
    stage.sampler(vi.fn())?.draw(root, 10, 10);
    const [mask, soft] = ["mask", "filter"].map((name) => root.querySelector(name)?.id);
    expect([mask, soft]).not.toEqual(["m", "m-soft"]);
    expect(root.querySelector("li")?.getAttribute("style")).toBe(`mask: url('#${mask}')`);
    expect(root.querySelector("g")?.getAttribute("filter")).toBe(`url('#${soft}')`);
    stage.dispose();
  });

  it("reads one pixel at the copy's full size, and none before the copy has painted", async () => {
    undo = drawingBrowser(false);
    const { createLutStage } = await import("../../../web/lib/lutStage.ts");
    const stage = createLutStage(document.createElement("ol"), () => 1);
    const sampler = stage.sampler(vi.fn());
    if (!sampler) throw new Error("No sampler");
    const pixel = new Uint8ClampedArray([1, 2, 3, 255]);
    const context = {
      reset: vi.fn(),
      beginPath: vi.fn(),
      rect: vi.fn(),
      clip: vi.fn(),
      drawElementImage: vi.fn(),
      getImageData: vi.fn(() => ({ data: pixel })),
    };
    Object.defineProperty(sampler.element, "getContext", { value: () => context });
    expect(sampler.pixel(0, 0)).toBeUndefined();
    const root = document.createElement("ol");
    sampler.draw(root, 4000, 3000);
    context.drawElementImage.mockImplementationOnce(() => {
      throw new DOMException("No cached paint record for element.", "InvalidStateError");
    });
    expect(sampler.pixel(10, 20)).toBeUndefined();
    expect(sampler.pixel(1200.7, 800.2)).toBe(pixel);
    expect(context.rect).toHaveBeenLastCalledWith(0, 0, 1, 1);
    expect(context.drawElementImage).toHaveBeenLastCalledWith(root, -1200, -800, 4000, 3000);
    stage.dispose();
  });
});
