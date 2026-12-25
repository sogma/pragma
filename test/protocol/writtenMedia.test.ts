import { expect, it } from "vitest";
import { createMediaList } from "../../src/protocol/resolveReferencesNode.ts";
import { labelWrittenMedia } from "../../src/protocol/writtenMedia.ts";

function label(text: string) {
  const media = createMediaList();
  return { text: labelWrittenMedia(text, media), files: media.references().map(({ path }) => path) };
}

it("labels bare paths as a Table row hands them on, spaces and all, wherever on a line they sit", () => {
  expect(
    label("Shot 1: lib:film/01 PREPRO/160A_first.jpg Rory waits.\nShot 2: /My Movie (2)/take #2.PNG, then"),
  ).toEqual({
    text: "Shot 1: @image_1 Rory waits.\nShot 2: @image_2, then",
    files: ["lib:film/01 PREPRO/160A_first.jpg", "/My Movie (2)/take #2.PNG"],
  });
  expect(label('/a.png,/b.png Frame:/c.png `/d.mp4` "/e.mp3" (/f.png). /g.png.')).toEqual({
    text: '@image_1,@image_2 Frame:@image_3 `@video_1` "@audio_1" (@image_4). @image_5.',
    files: ["/a.png", "/b.png", "/c.png", "/d.mp4", "/e.mp3", "/f.png", "/g.png"],
  });
});

it("replaces a whole embed, link or wikilink, encoded or not, and keeps its caption", () => {
  const media = createMediaList();
  const text =
    "![160A, first frame](/a b/x #1.png) [Turn](</b/turn%201.mp4>) [[/v.mp3|Voice]] [![Tile](/t.png)](https://e.org)";
  expect(labelWrittenMedia(text, media)).toBe("@image_1 @video_1 @audio_1 [@image_2](https://e.org)");
  expect(media.references().map(({ path, caption }) => [path, caption])).toEqual([
    ["/a b/x #1.png", "160A, first frame"],
    ["/b/turn 1.mp4", "Turn"],
    ["/v.mp3", "Voice"],
    ["/t.png", "Tile"],
  ]);
});

it("reads a wikilink whose pipe a table row escapes, and drops one around no path", () => {
  const media = createMediaList();
  expect(labelWrittenMedia("| [[/v.mp3\\|Voice \\| 2]] | [[\\|Voice]] | /a.png\\|", media)).toBe(
    "| @audio_1 |  | @image_1\\|",
  );
  expect(media.references().map(({ path, caption }) => [path, caption])).toEqual([
    ["/v.mp3", "Voice | 2"],
    ["/a.png", ""],
  ]);
  expect(label("/a.png\\b").files).toEqual([]);
});

it("drops a link, embed or wikilink around no path, as an empty cell leaves one", () => {
  expect(
    label("1: ![160A, first frame]() Go.\n2: [Turn]( <> ) Go.\n3: [[]] Go.\n4: [[|Voice]] Go.\n5: ![](/a.png) Go."),
  ).toEqual({
    text: "1:  Go.\n2:  Go.\n3:  Go.\n4:  Go.\n5: @image_1 Go.",
    files: ["/a.png"],
  });
});

it("gives a file one label however often and however it is written", () => {
  expect(label("/w/a 1.png ![Again](/w/a%201.png) space:w/a 1.png")).toEqual({
    text: "@image_1 @image_1 @image_1",
    files: ["/w/a 1.png"],
  });
});

it.each([
  "https://example.org/a.png https://example.org/?file=/a.png ![Web](https://example.org/a.png)",
  "coat.png ./coat.png ../coat.png art/coat.png ~/coat.png C:/coat.png //host/coat.png ![Coat](coat.png)",
  "/a.png.bak /a.pdf /a.svg /notes/a.md [[/notes/a]]",
  "/.hidden/a.png /../a.png",
  "/frames/{{shot}}.png",
  "Rory and/or Lina, 9:16 / 24mm",
  "[ ] A task, [a note], (), [[Lina]] and [Lina](Lina.md)",
])("leaves %j as written", (text) => {
  expect(label(text)).toEqual({ text, files: [] });
});

it("doesn't let a stray slash word swallow the path after it", () => {
  expect(label("/wide shot, see /a.png and [notes](/foo) ![B](/b.png)").files).toEqual(["/a.png", "/b.png"]);
});
