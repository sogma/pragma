import { describe, expect, it } from "vitest";
import { NODE_EXECUTORS, type PortValue, previewPrompt } from "../../src/protocol/flowExecutors.ts";
import { fileMedia, inlineMedia, mediaAfter, ownBytes } from "../../src/protocol/mediaValue.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";

// What a Generate card shows of its prompt between runs: the files at the
// numbers a run counts them to, and the words a run would fail with.

const image = (data: string): PortValue => ({ type: "image", ...inlineMedia("image/png", data) });
const clip = (path: string) => ({ path, mediaType: "video/mp4", digest: "d" });
const footage = (path: string) => fileMedia(`space:${path}`, "d".repeat(64), "video/mp4");
const video = (path: string): PortValue => ({ type: "video", ...footage(path) });
const prompt = (text: string, rest: object = {}) => ({ type: "prompt", text, images: [], ...rest }) as PortValue;
const carried = { images: [{ ...inlineMedia("image/png", "AAAA"), path: "/a.png" }] };

describe("previewPrompt", () => {
  it("counts the pins on after the prompt's own files, and keeps a gap's number", () => {
    const { prompt: shown, problem } = previewPrompt("generateVideo", {
      prompt: prompt("@image_1 then @image_3, as @video_2", { ...carried, videos: [clip("/one.mp4")] }),
      image_2: image("CCCC"),
      video_1: video("two.mp4"),
    });
    expect(problem).toBeUndefined();
    expect(shown.images.map((each) => each && ownBytes(each)?.data)).toEqual(["AAAA", undefined, "CCCC"]);
    expect(shown.images[2]?.pin).toBe(2);
    expect(shown.videos?.map((each) => [each?.path, each?.pin])).toEqual([
      ["/one.mp4", undefined],
      ["/two.mp4", 1],
    ]);
  });

  it("shows a clip that nodes changed as its file has it, under why it can't be sent", () => {
    const darker: PortValue = { type: "video", ...mediaAfter("sepia", "sepia(100%)", [footage("two.mp4")]) };
    const { prompt: shown, problem } = previewPrompt("generateVideo", { prompt: prompt("go"), video_1: darker });
    expect(shown.videos).toMatchObject([{ path: "/two.mp4", mediaType: "video/mp4", pin: 1 }]);
    expect(problem).toContain("The clip on video_1 was changed by nodes");
  });

  it("says nothing against a blank prompt, which the box shows for itself", () => {
    expect(previewPrompt("generateImage", { prompt: prompt("  ") }).problem).toBeUndefined();
  });

  const MISTAKES: [string, string, Record<string, PortValue>][] = [
    ["a mention with no image", "generateImage", { prompt: prompt("@image_3 walks"), image_1: image("AAAA") }],
    ["a mention past the prompt's own", "generateText", { prompt: prompt("@image_2 walks", carried) }],
    ["a video for an image model", "generateImage", { prompt: prompt("go", { videos: [clip("/a.mp4")] }) }],
    ["frames beside references", "generateVideo", { prompt: prompt("go", carried), start_frame: image("AAAA") }],
    ["a mention with no clip", "generateVideo", { prompt: prompt("as @video_1") }],
    [
      "a clip that nodes changed",
      "generateVideo",
      {
        prompt: prompt("as @video_1"),
        video_1: { type: "video", ...mediaAfter("sepia", "sepia(100%)", [footage("two.mp4")]) },
      },
    ],
  ];
  // The run is refused every grant, so one that got past the check would say
  // so instead.
  it.each(MISTAKES)("refuses %s as the run does", async (_what, type, inputs) => {
    const node: FlowNodeInstance = { id: "g", type, position: { x: 0, y: 0 }, config: { outputFolderPath: "out" } };
    const context = { flowPath: "a.flow.html", ensureCapability: async () => false } as never;
    const run = NODE_EXECUTORS[type](node, inputs, context, new Set());
    const { problem } = previewPrompt(type, inputs);
    expect(problem).toBeTruthy();
    const refused = await Promise.resolve(run).then(
      () => undefined,
      (error: Error) => error.message,
    );
    expect(refused?.replace("Generate Image accepts", "Generate Image (AI) accepts")).toBe(problem);
  });
});
