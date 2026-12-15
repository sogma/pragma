import { describe, expect, it } from "vitest";
import {
  attachmentMentions,
  isPictureRegions,
  isRegionBox,
  PICTURE_REGIONS_MAX,
  REGION_LABEL_MAX,
} from "../../src/protocol/pictureRegions.ts";

describe("picture regions", () => {
  const box = [0, 0, 1, 1] as const;

  it("names a region by its label folded to letters, digits and underscores, or by its place", () => {
    expect(attachmentMentions([{ path: "a.png", regions: [{ label: "Red car", box }, { box }] }])).toEqual([
      { image: "image_1", regions: ["red_car", "region_2"] },
    ]);
    expect(attachmentMentions([{ file: "a.png", regions: [{ label: "  Café crème!  ", box }] }])).toEqual([
      { image: "image_1", regions: ["cafe_creme"] },
    ]);
    expect(attachmentMentions([{ path: "a.png", regions: [{ label: "日本", box }] }])[0]?.regions).toEqual([
      "region_1",
    ]);
  });

  it("numbers the turn's pictures alone, a folder or a note going by no mention", () => {
    expect(
      attachmentMentions([
        { path: "cast/ada.md" },
        { path: "shots/dawn.png" },
        { path: "renders.png", folder: true },
        { file: "notes.md" },
        { file: "Pasted image.webp" },
      ]),
    ).toEqual([undefined, { image: "image_1", regions: [] }, undefined, undefined, { image: "image_2", regions: [] }]);
  });

  it("counts a canvas in the space as a picture, never a library's canvas", () => {
    expect(
      attachmentMentions([
        { path: "art/poster.canvas.html", regions: [{ label: "Sun", box }] },
        { path: "lib:shelf/poster.canvas.html" },
        { path: "lib:shelf/moon.png" },
      ]),
    ).toEqual([{ image: "image_1", regions: ["sun"] }, undefined, { image: "image_2", regions: [] }]);
  });

  it("counts places and steps around a taken mention across every picture of the turn", () => {
    expect(
      attachmentMentions([
        { path: "a.png", regions: [{ label: "Face", box }, { box }] },
        { path: "b.png" },
        { file: "c.png", regions: [{ box }, { label: "face", box }, { label: "FACE!", box }] },
      ]).map((each) => each?.regions),
    ).toEqual([["face", "region_2"], [], ["region_3", "face_2", "face_3"]]);
  });

  it("keeps a picture's mention from a region named like it", () => {
    expect(attachmentMentions([{ path: "a.png", regions: [{ label: "Image 2", box }] }, { path: "b.png" }])).toEqual([
      { image: "image_1", regions: ["image_2_2"] },
      { image: "image_2", regions: [] },
    ]);
  });

  it("takes a box inside the picture with some area, and nothing else", () => {
    expect(isRegionBox([0.1, 0.2, 0.3, 0.4])).toBe(true);
    expect(isRegionBox([0, 0, 1, 1])).toBe(true);
    for (const wrong of [
      [0, 0, 0, 1],
      [0.5, 0, 0.6, 1],
      [-0.1, 0, 0.5, 0.5],
      [0, 0, 1],
      [0, 0, 1, Number.NaN],
      "0,0,1,1",
    ]) {
      expect(isRegionBox(wrong)).toBe(false);
    }
  });

  it("takes a list of regions up to its limit, each with at most a label and a box", () => {
    const half = [0, 0, 0.5, 0.5];
    expect(isPictureRegions([{ box: half }, { label: "a", box: half }])).toBe(true);
    expect(isPictureRegions(Array.from({ length: PICTURE_REGIONS_MAX + 1 }, () => ({ box: half })))).toBe(false);
    expect(isPictureRegions([{ label: "x".repeat(REGION_LABEL_MAX + 1), box: half }])).toBe(false);
    expect(isPictureRegions([{ box: half, mention: "a" }])).toBe(false);
    expect(isPictureRegions([{ label: 3, box: half }])).toBe(false);
  });
});
