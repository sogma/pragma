// @vitest-environment jsdom
// The faces a canvas's text is drawn in on the page, each added once and given
// the weights it draws.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

interface Face {
  family: string;
  source: string;
  weight?: string;
}
const added: Face[] = [];

beforeEach(() => {
  added.length = 0;
  vi.resetModules();
  vi.stubGlobal(
    "FontFace",
    class {
      constructor(family: string, source: string, { weight }: FontFaceDescriptors = {}) {
        Object.assign(this, { family, source, weight });
      }
    },
  );
  Object.defineProperty(document, "fonts", { configurable: true, value: { add: (face: Face) => added.push(face) } });
});

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "fonts");
});

it("draws the default font in a file for each weight", async () => {
  const { stageFontFamily } = await import("../../../web/core/canvasFonts.ts");
  expect(stageFontFamily(undefined, undefined)).toBe('"pragma-canvas-default"');
  expect(stageFontFamily(undefined, "Golf Sans")).toBe('"Golf Sans", "pragma-canvas-default"');
  expect(added.map(({ family, weight, source }) => [family, weight, source])).toEqual(
    [
      ["300", "Light"],
      ["400", "Regular"],
      ["500", "Medium"],
      ["600", "SemiBold"],
      ["700", "Bold"],
      ["800", "Heavy"],
      ["900", "Black"],
    ].map(([weight, name]) => ["pragma-canvas-default", weight, `url("/fonts/dinish/DINish-${name}.woff2")`]),
  );
});

it("lets a linked file draw every weight, as a variable one can", async () => {
  const { stageFontFamily } = await import("../../../web/core/canvasFonts.ts");
  const first = stageFontFamily("/raw?path=a.ttf", undefined);
  expect(first).toMatch(/^"pragma-canvas-font-\d+", "pragma-canvas-default"$/);
  expect(stageFontFamily("/raw?path=a.ttf", undefined)).toBe(first);
  expect(stageFontFamily("/raw?path=b.ttf", undefined)).not.toBe(first);
  const linked = added.filter(({ family }) => family !== "pragma-canvas-default");
  expect(linked.map(({ weight, source }) => [weight, source])).toEqual([
    ["1 1000", 'url("/raw?path=a.ttf")'],
    ["1 1000", 'url("/raw?path=b.ttf")'],
  ]);
});
