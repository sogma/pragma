import { expect, it } from "vitest";
import type {
  CanvasAdjustmentLayer,
  CanvasGroup,
  CanvasImageLayer,
  CanvasLayer,
  CanvasSolidLayer,
} from "../../../src/protocol/canvasFile.ts";
import * as format from "../../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../../src/protocol/canvasFilm.ts";
import { filmCover } from "../../../web/lib/filmStage.ts";

const photo: CanvasImageLayer = { name: "Photo", src: "photo.png", x: 0, y: 0, opacity: 1 };
const solid: CanvasSolidLayer = { kind: "solid", name: "Color", color: "#ff0000", opacity: 1 };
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

it.each<[string, ReturnType<typeof filmCover>, CanvasLayer[]]>([
  ["no Film", "none", [warm, photo]],
  ["a hidden Film", "none", [{ ...film, hidden: true }, photo]],
  ["a Film in a hidden group", "none", [{ ...group("pass-through", film), hidden: true }, photo]],
  ["a Film on top", "all", [film, solid, photo]],
  ["a Film under a hidden layer", "all", [{ ...solid, hidden: true }, film, photo]],
  ["a Film under another adjustment", "all", [warm, film, photo]],
  ["a Film in a group passed through", "all", [group("pass-through", film, solid), photo]],
  ["images with a Film of their own", "all", [filmed, warm, filmed]],
  ["a layer above the Film", "part", [solid, film, photo]],
  ["a masked adjustment above the Film", "part", [{ ...warm, mask }, film, photo]],
  ["a Film with an opacity", "part", [{ ...film, opacity: 0.5 }, photo]],
  ["a Film with a blend", "part", [{ ...film, blend: "screen" }, photo]],
  ["a Film with a mask", "part", [{ ...film, mask }, photo]],
  ["a Film in a group of its own", "part", [group("isolate", film, photo), photo]],
  ["an image beside one with a Film", "part", [filmed, photo]],
  ["an effect around an image with a Film", "part", [{ ...filmed, shadow }]],
  ["a Film over a layer faded Film covers", "all", [film, { ...film, opacity: 0.5 }, photo]],
])("tells how much of a canvas is drawn by %s: %s", (_, cover, layers) => {
  expect(filmCover(layers, format)).toBe(cover);
});
