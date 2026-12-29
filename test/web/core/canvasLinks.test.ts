import { describe, expect, it } from "vitest";
import { type CanvasLayer, TEXT_DEFAULTS } from "../../../src/protocol/canvasFile.ts";
import { layerNodes } from "../../../web/core/canvasLayerTree.ts";
import { type CanvasFiles, canvasLinks, layerUsing } from "../../../web/core/canvasLinks.ts";

const placed = { x: 0, y: 0, opacity: 1 };
const image = (src: string, more: object = {}) => ({ ...placed, name: src, src, ...more }) as CanvasLayer;
const text = (font?: string) =>
  ({ ...placed, ...TEXT_DEFAULTS, kind: "text", name: "Text", text: "Hi", font }) as CanvasLayer;
const lut = (path: string) =>
  ({ kind: "adjustment", name: "LUT", opacity: 1, filter: "lut", lut: path }) as CanvasLayer;
const group = (...layers: CanvasLayer[]) => ({ kind: "group", name: "Group", opacity: 1, layers }) as CanvasLayer;

const at = (path: string) => ({ path, version: "1" });
const FILES: CanvasFiles = {
  images: {
    "../art/sky.png": at("art/sky.png"),
    "/art/sky.png": at("art/sky.png"),
    "lib:stock/sea.png": at("lib:stock/sea.png"),
    "poster.canvas/own.png": { ...at("posters/poster.canvas/own.png"), owned: true },
    "other.canvas/theirs.png": at("posters/other.canvas/theirs.png"),
  },
  fonts: { "/fonts/Title.woff2": at("fonts/Title.woff2") },
  luts: {
    "/luts/warm.cube": at("luts/warm.cube"),
    "poster.canvas/own.cube": { ...at("posters/poster.canvas/own.cube"), owned: true },
  },
  models: {
    "models/chair.glb": { ...at("posters/models/chair.glb"), bytes: 1 },
    "poster.canvas/own.glb": { ...at("posters/poster.canvas/own.glb"), bytes: 1, owned: true },
  },
};
const linksOf = (...layers: CanvasLayer[]) => canvasLinks(layerNodes(layers), FILES);

describe("the files a canvas links", () => {
  it("lists images, fonts and LUT files, in groups and in a layer's own adjustments too", () => {
    const own = [{ filter: "lut", lut: "/luts/warm.cube", opacity: 1 }];
    expect(
      linksOf(text("/fonts/Title.woff2"), group(image("lib:stock/sea.png", { adjustments: own })), text()).found,
    ).toEqual([{ path: "fonts/Title.woff2" }, { path: "lib:stock/sea.png" }, { path: "luts/warm.cube" }]);
  });

  it("leaves out the canvas's own images, never another canvas's", () => {
    expect(linksOf(image("poster.canvas/own.png"), image("other.canvas/theirs.png"))).toEqual({
      found: [{ path: "posters/other.canvas/theirs.png" }],
      missing: [],
    });
  });

  it("leaves out a LUT file and a 3D model of the canvas's own", () => {
    const chair = { ...placed, kind: "object", name: "Chair", model: "poster.canvas/own.glb" } as CanvasLayer;
    const graded = image("poster.canvas/own.png", { adjustments: [{ filter: "lut", lut: "poster.canvas/own.cube" }] });
    expect(linksOf(lut("poster.canvas/own.cube"), chair, graded)).toEqual({ found: [], missing: [] });
  });

  it("lists a mask's picture on a layer of any kind, unless it is the canvas's own", () => {
    const masked = (src: string) => ({ mask: { src, x: 0, y: 0, width: 10, height: 10 } });
    const look = { ...lut("noir"), ...masked("../art/sky.png") } as CanvasLayer;
    expect(linksOf(look, image("lib:stock/sea.png", masked("poster.canvas/own.png")))).toEqual({
      found: [{ path: "art/sky.png" }, { path: "lib:stock/sea.png" }],
      missing: [],
    });
    expect(linksOf({ ...text(), ...masked("gone.png") } as CanvasLayer).missing).toEqual(["gone.png"]);
  });

  it("lists an object's model, and never its picture", () => {
    const object = (model: string) =>
      ({ ...placed, kind: "object", name: "Chair", model, snapshot: "poster.canvas/own.png" }) as CanvasLayer;
    expect(linksOf(object("models/chair.glb"), object("gone.glb"))).toEqual({
      found: [{ path: "posters/models/chair.glb" }],
      missing: ["gone.glb"],
    });
  });

  it("lists a file once however its path is written, counting the layers that use it", () => {
    const twice = [lut("/luts/warm.cube"), lut("/luts/warm.cube")].map((look) => ({ ...look, name: undefined }));
    expect(linksOf(image("../art/sky.png"), image("/art/sky.png")).found).toEqual([{ path: "art/sky.png", count: 2 }]);
    expect(linksOf(image("../art/sky.png", { adjustments: twice })).found).toEqual([
      { path: "art/sky.png" },
      { path: "luts/warm.cube" },
    ]);
  });

  it("names a missing file as written, once, and no look that is Pragma's own", () => {
    expect(
      linksOf(image("gone.png"), image("gone.png"), text("/no.ttf"), lut("/no.cube"), lut("noir"), lut("")),
    ).toEqual({ found: [], missing: ["gone.png", "/no.ttf", "/no.cube"] });
  });

  it("finds the topmost layer using a file, and the adjustment that names it", () => {
    const own = [
      { filter: "sepia", amount: 1, opacity: 1 },
      { filter: "lut", lut: "/luts/warm.cube", opacity: 1 },
    ];
    const nodes = layerNodes([text(), group(image("/art/sky.png", { adjustments: own })), image("../art/sky.png")]);
    expect(layerUsing(nodes, FILES, "art/sky.png")).toMatchObject({ at: [1, 0] });
    expect(layerUsing(nodes, FILES, "luts/warm.cube")).toMatchObject({ at: [1, 0], adjust: 1 });
    expect(layerUsing(nodes, FILES, "art/none.png")).toBeUndefined();
  });
});
