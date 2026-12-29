import { describe, expect, test } from "vitest";
import {
  numberedStem,
  type SaveImageSettings,
  savedImageName,
  saveImageSettings,
  typedNewFile,
} from "../../src/protocol/savedMedia.ts";

describe("the name of a numbered save", () => {
  test.each([
    ["the plain name while the folder has neither it nor a numbered one", [], "image"],
    ["the first number beside the plain name", ["image"], "image_001"],
    ["one past the highest", ["image", "image_001", "image_002"], "image_003"],
    ["a number between them stays free", ["image", "image_001", "image_003"], "image_004"],
    ["a deleted plain name stays free too", ["image_007"], "image_008"],
    ["past three digits", ["image_999"], "image_1000"],
    ["a number written with fewer digits counts", ["image_7"], "image_008"],
    ["whatever the case", ["Image", "IMAGE_004"], "image_005"],
    ["a longer name isn't a number of this one", ["image_final", "image2", "images_004"], "image"],
    ["a date isn't a number", ["image_261228", "image_20261228"], "image"],
    ["nor is a name's own number", ["image_001_002"], "image"],
  ])("%s", (_what, taken, name) => {
    expect(numberedStem("image", taken)).toBe(name);
  });

  test("a name that ends in a number of its own gets a second one", () => {
    expect(numberedStem("shot_010", ["shot_010", "shot_011"])).toBe("shot_010_001");
  });
});

test("a name takes the type's extension, whatever was typed", () => {
  expect(savedImageName("image", "png")).toBe("image.png");
  expect(savedImageName("image.png", "jpeg")).toBe("image.jpg");
  expect(savedImageName("image.JPEG", "jpeg")).toBe("image.jpg");
  expect(savedImageName("take 2.5", "webp")).toBe("take 2.5.webp");
  expect(savedImageName("a/b:c", "png")).toBe("a-b-c.png");
  expect(savedImageName(" . ", "png")).toBe("");
});

describe("a Save Image's settings", () => {
  test("one the node doesn't hold is as a new node has it", () => {
    const fresh: SaveImageSettings = { type: "png", ifNameTaken: "increment" };
    expect(saveImageSettings({})).toEqual(fresh);
    expect(saveImageSettings({ format: "", quality: "", ifNameTaken: "" })).toEqual(fresh);
    expect(saveImageSettings({ format: "jpeg" })).toEqual({ type: "jpeg", quality: 90, ifNameTaken: "increment" });
  });

  test("a quality counts only for a type that takes one", () => {
    expect(saveImageSettings({ format: "webp", quality: "75", ifNameTaken: "skip" })).toEqual({
      type: "webp",
      quality: 75,
      ifNameTaken: "skip",
    });
    expect(saveImageSettings({ format: "png", quality: "far too much" })).toEqual({
      type: "png",
      ifNameTaken: "increment",
    });
  });

  test.each([
    [{ format: "tiff" }, "format", '"format" holds "tiff"; it holds png, jpeg or webp.'],
    [{ format: "exr" }, "format", '"format" holds "exr"; it holds png, jpeg or webp.'],
    [{ ifNameTaken: "ask" }, "ifNameTaken", '"ifNameTaken" holds "ask"; it holds increment, overwrite, skip or error.'],
    ...["0", "101", "7.5", "-1", "good", 80].map((quality): [Record<string, unknown>, string, string] => [
      { format: "jpeg", quality },
      "quality",
      `"quality" holds ${JSON.stringify(quality)}; it holds a whole number from 1 to 100 written as text.`,
    ]),
  ])("%j is refused", (config, field, message) => {
    expect(saveImageSettings(config)).toEqual({ field, message });
  });
});

describe("a typed name that must be new", () => {
  const clock = { year: 2026, month: 12, day: 28, hour: 9, minute: 5, second: 0, offset: 60 };
  const none: ReadonlySet<string> = new Set();
  const node = (config: Record<string, unknown>, type = "saveImage") => ({ type, config });

  test("is known before a run, dates and all", () => {
    const named = { name: "Shot {{$date}}", format: "webp", ifNameTaken: "error" };
    expect(typedNewFile(node(named), none, clock)).toBe("Shot 2026-12-28.webp");
  });

  test("is not known from a wire, nor wanted by any other choice or node", () => {
    const named = { name: "image", ifNameTaken: "error" };
    expect(typedNewFile(node(named), none, clock)).toBe("image.png");
    expect(typedNewFile(node(named), new Set(["name"]), clock)).toBeUndefined();
    expect(typedNewFile(node(named, "writeFolderNote"), none, clock)).toBeUndefined();
    expect(typedNewFile(node({ ...named, name: "" }), none, clock)).toBeUndefined();
    expect(typedNewFile(node({ ...named, format: "tiff" }), none, clock)).toBeUndefined();
    for (const ifNameTaken of ["", "increment", "overwrite", "skip"]) {
      expect(typedNewFile(node({ ...named, ifNameTaken }), none, clock)).toBeUndefined();
    }
  });
});
