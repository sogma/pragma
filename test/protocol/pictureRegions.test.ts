import { describe, expect, it } from "vitest";
import {
  isPictureRegions,
  isRegionBox,
  PICTURE_REGIONS_MAX,
  REGION_LABEL_MAX,
  regionMentions,
} from "../../src/protocol/pictureRegions.ts";

describe("picture regions", () => {
  it("names a region by its label folded to letters, digits and underscores, or by its place", () => {
    expect(regionMentions([[{ label: "Red car", box: [0, 0, 1, 1] }, { box: [0, 0, 1, 1] }]])).toEqual([
      ["red_car", "region_2"],
    ]);
    expect(regionMentions([[{ label: "  Café crème!  ", box: [0, 0, 1, 1] }]])).toEqual([["cafe_creme"]]);
    expect(regionMentions([[{ label: "日本", box: [0, 0, 1, 1] }]])).toEqual([["region_1"]]);
  });

  it("counts places and steps around a taken mention across every picture of the turn", () => {
    const box = [0, 0, 1, 1] as const;
    expect(
      regionMentions([
        [{ label: "Face", box }, { box }],
        undefined,
        [{ box }, { label: "face", box }, { label: "FACE!", box }],
      ]),
    ).toEqual([["face", "region_2"], [], ["region_3", "face_2", "face_3"]]);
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
    const box = [0, 0, 0.5, 0.5];
    expect(isPictureRegions([{ box }, { label: "a", box }])).toBe(true);
    expect(isPictureRegions(Array.from({ length: PICTURE_REGIONS_MAX + 1 }, () => ({ box })))).toBe(false);
    expect(isPictureRegions([{ label: "x".repeat(REGION_LABEL_MAX + 1), box }])).toBe(false);
    expect(isPictureRegions([{ box, mention: "a" }])).toBe(false);
    expect(isPictureRegions([{ label: 3, box }])).toBe(false);
  });
});
