import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import {
  fileMedia,
  inlineMedia,
  MAX_MEDIA_PARTS,
  type Media,
  type MediaGraph,
  madeFrom,
  mediaAfter,
  ownBytes,
  readMedia,
} from "../../src/protocol/mediaValue.ts";

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const base64 = (text: string) => Buffer.from(text).toString("base64");
const photo = fileMedia("space:photo.png", digest("photo"), "image/png", { width: 40, height: 30 });
const sent = (media: MediaGraph): unknown => JSON.parse(JSON.stringify(media));

test("bytes are one part, named by their digest", () => {
  const picked = inlineMedia("image/png", base64("picked"), { width: 4, height: 3 });
  expect(picked).toEqual({
    id: digest("picked"),
    parts: { [digest("picked")]: { mediaType: "image/png", data: base64("picked") } },
    files: [],
    width: 4,
    height: 3,
  });
  expect(ownBytes(picked)).toEqual({ mediaType: "image/png", data: base64("picked") });
});

test("a file is one part with no bytes, and where it was read", () => {
  expect(photo).toEqual({
    id: digest("photo"),
    parts: { [digest("photo")]: { mediaType: "image/png" } },
    files: [{ path: "space:photo.png", id: digest("photo") }],
    width: 40,
    height: 30,
  });
  expect(ownBytes(photo)).toBeUndefined();
});

test("a step's id covers its name, its settings and what it takes, in order", () => {
  const other = fileMedia("space:other.png", digest("other"), "image/png");
  const ids = [
    mediaAfter("levels", "10 0.8 210", [photo]),
    mediaAfter("curves", "10 0.8 210", [photo]),
    mediaAfter("levels", "10 0.8 211", [photo]),
    mediaAfter("levels", "10 0.8 210", [other]),
    mediaAfter("levels", "10 0.8 210", [photo, other]),
    mediaAfter("levels", "10 0.8 210", [other, photo]),
  ].map((media) => media.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(mediaAfter("levels", "10 0.8 210", [photo]).id).toBe(ids[0]);
});

test("a step keeps the picture's size and holds no bytes", () => {
  const graded = mediaAfter("levels", "10 0.8 210", [photo]);
  expect(graded).toMatchObject({ width: 40, height: 30, files: photo.files });
  expect(ownBytes(graded)).toBeUndefined();
});

test("a picture merged with itself ten times is held once", () => {
  let merged = photo;
  for (let i = 0; i < 10; i++) merged = mediaAfter("merge", "normal", [merged, merged]);
  expect(Object.keys(merged.parts)).toHaveLength(11);
  expect(merged.files).toEqual(photo.files);
  expect(readMedia(sent(merged))).toMatchObject({ id: merged.id });
});

test("two files with the same bytes are one part and two reads", () => {
  const copy = fileMedia("space:copy.png", digest("photo"), "image/png");
  const merged = mediaAfter("merge", "normal", [photo, copy]);
  expect(Object.keys(merged.parts)).toEqual([digest("photo"), merged.id]);
  expect(merged.files.map((file) => file.path)).toEqual(["space:photo.png", "space:copy.png"]);
  expect(readMedia(sent(merged))?.files).toHaveLength(2);
});

test("a picture was made from the files it reads and those its maker names, however far on", () => {
  const generated = inlineMedia("image/png", base64("made"), { from: ["space:photo.png", "space:out/made.png"] });
  expect(madeFrom(generated)).toEqual(["space:photo.png", "space:out/made.png"]);
  const lit = mediaAfter("merge", "normal", [photo, mediaAfter("sepia", "sepia(100%)", [generated])]);
  expect(madeFrom(lit)).toEqual(["space:photo.png", "space:out/made.png"]);
  // Nothing is read for it: only `files` asks for a permission.
  expect(lit.files.map((file) => file.path)).toEqual(["space:photo.png"]);
  expect(inlineMedia("image/png", base64("made"), { from: [] })).not.toHaveProperty("from");
  expect(madeFrom(inlineMedia("image/png", base64("made")))).toEqual([]);
});

test("a value reads back as it was sent, without what a request can't vouch for", () => {
  const { width: _width, height: _height, ...graph } = mediaAfter("levels", "10 0.8 210", [photo]);
  expect(readMedia(sent({ ...graph, width: 9000, from: ["space:x.png"], note: "x" } as Media))).toEqual(graph);
});

const graded = mediaAfter("levels", "10 0.8 210", [photo]);
const picked = inlineMedia("image/png", base64("picked"));
const swap = (media: MediaGraph, id: string, part: unknown): unknown => ({
  ...media,
  parts: { ...media.parts, [id]: part },
});
const loop = { id: digest("a"), parts: { [digest("a")]: { step: "x", settings: "", of: [digest("a")] } }, files: [] };
const long = () => {
  let media: Media = photo;
  for (let i = 0; i < MAX_MEDIA_PARTS; i++) media = mediaAfter("invert", String(i), [media]);
  return media;
};

test.each<[string, unknown]>([
  ["nothing", undefined],
  ["a list", []],
  ["a value with no files listed", { id: photo.id, parts: photo.parts }],
  ["other settings under a step's id", swap(graded, graded.id, { step: "levels", settings: "0", of: [photo.id] })],
  ["other bytes under a source's id", swap(picked, picked.id, { mediaType: "image/png", data: base64("other") })],
  ["bytes that aren't base64", swap(picked, picked.id, { mediaType: "image/png", data: "https://example.com" })],
  ["a step with nothing to take", swap(graded, graded.id, { step: "levels", settings: "10 0.8 210", of: [] })],
  ["a source with no file named", { ...photo, files: [] }],
  [
    "a file for a part that isn't there",
    { ...photo, files: [...photo.files, { path: "space:b.png", id: digest("b") }] },
  ],
  ["a file for a step", { ...graded, files: [...graded.files, { path: "space:b.png", id: graded.id }] }],
  ["a part nothing uses", swap(photo, picked.id, picked.parts[picked.id])],
  ["a missing part", { ...graded, parts: { [graded.id]: graded.parts[graded.id] } }],
  ["an id that is no digest", { id: "__proto__", parts: { ["__proto__"]: { mediaType: "image/png" } }, files: [] }],
  ["a step that takes itself", loop],
  ["more parts than any Flow makes", long()],
])("%s is refused", (_name, raw) => {
  expect(readMedia(raw === undefined ? undefined : sent(raw as MediaGraph))).toBeUndefined();
});
