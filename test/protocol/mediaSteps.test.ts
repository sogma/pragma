import { describe, expect, it } from "vitest";
import type { AdjustmentLayerLook } from "../../src/protocol/canvasFile.ts";
import { adjustmentChange } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_FILM } from "../../src/protocol/canvasFilm.ts";
import { DEFAULT_GRADING } from "../../src/protocol/colorGrading.ts";
import { DEFAULT_LEVELS } from "../../src/protocol/levels.ts";
import { lookLut } from "../../src/protocol/looks.ts";
import { adjustMedia, lutFilesOf, stepChange, stepsOf, throughLutFile } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, inlineMedia, isMediaStep, type MediaStep, mediaAfter } from "../../src/protocol/mediaValue.ts";

const photo = inlineMedia("image/png", "AAAA", { width: 40, height: 30 });
const LOOKS: Record<AdjustmentLayerLook["filter"], AdjustmentLayerLook> = {
  "brightness-contrast": { filter: "brightness-contrast", brightness: 130, contrast: 87.5 },
  "hue-saturation": { filter: "hue-saturation", hue: 40, saturation: 30, lightness: -10 },
  grayscale: { filter: "grayscale", amount: 80 },
  sepia: { filter: "sepia", amount: 60 },
  invert: { filter: "invert", amount: 100 },
  levels: { filter: "levels", levels: { rgb: { ...DEFAULT_LEVELS, black: 20, gamma: 1.4, white: 230 } } },
  curves: {
    filter: "curves",
    curves: {
      rgb: [
        [0, 0],
        [64, 40],
        [255, 255],
      ],
    },
  },
  "channel-mixer": { filter: "channel-mixer", mixer: { r: [80, 20, 0, 0], b: [0, 30, 70, -5] } },
  "color-grading": {
    filter: "color-grading",
    grading: { ...DEFAULT_GRADING, shadows: { hue: 200, strength: 25, saturation: 100, luminance: 0 }, detail: 50 },
  },
  lut: { filter: "lut", lut: "panchromatic" },
  vignette: { filter: "vignette", vignette: { color: "#205e91", amount: 80, size: 60, softness: 40 } },
  film: { filter: "film", film: { ...DEFAULT_FILM, seed: 7 } },
};

const noLut = () => {
  throw new Error("No LUT file was asked for");
};
const stepOf = (look: AdjustmentLayerLook): MediaStep => {
  const { id, parts } = adjustMedia(photo, look);
  const part = parts[id];
  if (!isMediaStep(part)) throw new Error("The look added no step");
  return part;
};

describe("an adjustment as a step", () => {
  it.each(Object.entries(LOOKS))("draws %s as a canvas does", (name, look) => {
    const step = stepOf(look);
    expect(step.step).toBe(name);
    expect(stepChange(step, noLut)).toEqual(adjustmentChange(look));
  });

  // What a paid result made from an edited picture is named by.
  it("keeps the text and the id each has", () => {
    const kept = Object.values(LOOKS).map((look) => {
      const { settings } = stepOf(look);
      return `${settings} ${adjustMedia(photo, look).id.slice(0, 12)}`;
    });
    expect(kept).toMatchInlineSnapshot(`
      [
        "brightness(130%) contrast(87.5%) 8287dac91219",
        "hue-saturation(40 30 -10) 547bfc9c3ded",
        "grayscale(80%) ddc16ba44064",
        "sepia(60%) e48d8ff2348c",
        "invert(100%) d937fcd52e6e",
        "levels(rgb(20 1.4 230 0 255)) 92c6be43fc66",
        "curves(rgb(0 0, 64 40, 255 255)) c7c36d776297",
        "channel-mixer(r(80 20 0 0) b(0 30 70 -5)) 8a58c9634963",
        "color-grading(shadows(200 25 100 0) tone(1 0 50 0)) bb12f8299901",
        "lut(panchromatic) 54e0e62a784c",
        "vignette(#205e91 80 60 40) 4f562d5a1b14",
        "film(unbacked 35 softness(22) grain(42 1.1 38 22 7) halation(68 18 65 #ff4821) bloom(23 40 73)) 2d67f97ec12c",
      ]
    `);
  });

  it("leaves a picture as it came where a look changes nothing", () => {
    const still: AdjustmentLayerLook[] = [
      { filter: "brightness-contrast", brightness: 100, contrast: 100 },
      { filter: "hue-saturation", hue: 0, saturation: 0, lightness: 0 },
      { filter: "grayscale", amount: 0 },
      { filter: "sepia", amount: 0 },
      { filter: "invert", amount: 0 },
      { filter: "levels", levels: {} },
      { filter: "curves", curves: {} },
      { filter: "channel-mixer", mixer: {} },
      { filter: "color-grading", grading: DEFAULT_GRADING },
      { filter: "lut", lut: "" },
      { filter: "vignette", vignette: { color: "#205e91", amount: 0, size: 60, softness: 40 } },
      { filter: "film", film: { ...DEFAULT_FILM, grain: 0, softness: 0, halation: 0, bloom: 0 } },
    ];
    for (const look of still) expect(adjustMedia(photo, look), look.filter).toBe(photo);
  });

  it("keeps the picture's size and lists its steps in order", () => {
    const edited = adjustMedia(adjustMedia(photo, LOOKS.levels), LOOKS.film);
    expect(edited).toMatchObject({ width: 40, height: 30 });
    const { source, steps } = stepsOf(edited);
    expect(source).toBe(photo.id);
    expect(steps.map(({ step }) => step)).toEqual(["levels", "film"]);
    expect(stepsOf(photo)).toEqual({ source: photo.id, steps: [] });
  });

  it("takes a LUT file as a source of its own", () => {
    const file = fileMedia("space:looks/warm.cube", "a".repeat(64), "text/plain");
    const edited = throughLutFile(photo, file);
    const { steps } = stepsOf(edited);
    expect(edited.files).toEqual([{ path: "space:looks/warm.cube", id: file.id }]);
    expect(lutFilesOf(steps)).toEqual([file.id]);
    const lut = lookLut("panchromatic");
    const asked: string[] = [];
    const change = stepChange(steps[0], (id) => {
      asked.push(id);
      return lut;
    });
    expect(change).toEqual({ lut });
    expect(asked).toEqual([file.id]);
    expect(lutFilesOf(stepsOf(adjustMedia(photo, LOOKS.lut)).steps)).toEqual([]);
  });

  it.each([
    ["a step it doesn't know", mediaAfter("merge", "", [photo, photo])],
    ["a color, which no node lays on", mediaAfter("solid-color", "solid-color(#ff0000)", [photo])],
    ["settings of another step", mediaAfter("levels", "invert(100%)", [photo])],
    ["settings it can't read", mediaAfter("levels", "levels(sideways)", [photo])],
    ["a vignette without a color", mediaAfter("vignette", "vignette(-80 60 40)", [photo])],
    ["two looks at once", mediaAfter("invert", "invert(100%); sepia(60%)", [photo])],
    ["a second source for a look of its own", mediaAfter("invert", "invert(100%)", [photo, photo])],
    ["a LUT file beside a look by name", mediaAfter("lut", "lut(panchromatic)", [photo, photo])],
  ])("refuses %s", (_what, media) => {
    expect(() => stepChange(stepsOf(media).steps[0], noLut)).toThrow("This version of Pragma can't draw the step");
  });
});
