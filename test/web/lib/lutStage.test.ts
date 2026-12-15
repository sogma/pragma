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
