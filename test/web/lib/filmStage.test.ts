import { expect, it } from "vitest";
import type {
  CanvasAdjustmentLayer,
  CanvasGroup,
  CanvasImageLayer,
  CanvasLayer,
  CanvasShapeLayer,
} from "../../../src/protocol/canvasFile.ts";
import * as format from "../../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../../src/protocol/canvasFilm.ts";
import { stagePixels } from "../../../web/lib/filmStage.ts";

const photo: CanvasImageLayer = { name: "Photo", src: "photo.png", x: 0, y: 0, opacity: 1 };
const shape: CanvasShapeLayer = {
  kind: "shape",
  shape: "ellipse",
  x: 0,
  y: 0,
  width: 4,
  height: 4,
  name: "Spot",
  color: "#ff0000",
  opacity: 1,
};
const film: CanvasAdjustmentLayer = {
  ...{ kind: "adjustment", name: "Film", opacity: 1 },
  ...{ filter: "film", film: DEFAULT_FILM },
};
const warm: CanvasAdjustmentLayer = { kind: "adjustment", name: "Warm", filter: "sepia", amount: 50, opacity: 1 };
const mask = { src: "mask.png", x: 0, y: 0, width: 4, height: 4 };
const filmed: CanvasImageLayer = { ...photo, adjustments: [{ filter: "film", film: DEFAULT_FILM }] };
const group = (isolation: CanvasGroup["isolation"], ...layers: CanvasLayer[]): CanvasGroup => ({
  ...{ kind: "group", name: "Group", opacity: 1 },
  ...{ isolation, layers },
});
const shadow = { angle: 90, distance: 4, blur: 6, color: "#000000", opacity: 0.5 };

const svg = { ...photo, src: "art.svg" };
it.each<[string, boolean, boolean, CanvasLayer[]]>([
  ["no Film", false, false, [warm, photo]],
  ["a hidden Film", false, true, [{ ...film, hidden: true }, shape]],
  ["a Film in a hidden group", false, false, [{ ...group("pass-through", film), hidden: true }, photo]],
  ["a Film on top", true, false, [film, shape, photo]],
  ["a Film under a hidden layer", true, false, [{ ...shape, hidden: true }, film, photo]],
  ["a Film under a transparent layer", true, false, [{ ...shape, opacity: 0 }, film, photo]],
  ["a Film under another adjustment", true, false, [warm, film, svg]],
  ["a Film in a group passed through", true, false, [group("pass-through", film, shape), svg]],
  ["images with a Film of their own", true, false, [filmed, warm, { ...filmed, src: svg.src }]],
  ["a shape above the Film", true, true, [shape, film, photo]],
  ["a photo above the Film", true, false, [photo, film, shape]],
  ["a masked adjustment above the Film", true, false, [{ ...warm, mask }, film, photo]],
  ["an SVG mask above the Film", true, true, [{ ...warm, mask: { ...mask, src: svg.src } }, film, photo]],
  ["a Film with an opacity", true, true, [{ ...film, opacity: 0.5 }, shape]],
  ["a Film with a blend", true, true, [{ ...film, blend: "screen" }, shape]],
  ["a Film with a mask", true, true, [{ ...film, mask }, shape]],
  ["a Film in a group of its own", true, true, [group("isolate", film, shape), svg]],
  ["a Film covering an isolated group's only shape", true, false, [group("isolate", film, shape), photo]],
  ["an image beside one with a Film", true, false, [filmed, photo]],
  ["an effect around an image with a Film", true, false, [{ ...filmed, shadow }]],
  ["a Film over a layer faded Film covers", true, false, [film, { ...film, opacity: 0.5 }, shape]],
])("identifies Film and visible vector edges with %s", (_, film, vector, layers) => {
  expect(stagePixels(layers, format, () => true)).toMatchObject({ film, vector });
});

it.each<[string, CanvasLayer[]]>([
  ["a mask", [{ ...photo, mask }]],
  ["a shadow", [{ ...photo, shadow }]],
  ["a LUT", [{ kind: "adjustment", name: "Look", opacity: 1, filter: "lut", lut: "look.cube" }, photo]],
  ["a color adjustment", [warm, photo]],
])("recognizes a picture with %s as processed pixels", (_, layers) => {
  expect(stagePixels(layers, format, () => true)).toEqual({ film: false, vector: false, sampled: true });
});
