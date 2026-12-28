import { describe, expect, it, vi } from "vitest";
import { ADJUSTMENT_NODES } from "../../src/protocol/adjustmentNodes.ts";
import type { FlowReadResult } from "../../src/protocol/api.ts";
import { analyzeFlow } from "../../src/protocol/flowCompile.ts";
import type { NodeExecutionContext, PortValue } from "../../src/protocol/flowExecutors.ts";
import { FLOW_NODE_REGISTRY, nodeCapabilities, nodePorts } from "../../src/protocol/flowNodes.ts";
import { flowAuthoringProblems } from "../../src/protocol/flowProblems.ts";
import { runFlow } from "../../src/protocol/flowRuntime.ts";
import { adjustMedia, pictureSteps, soundSteps, stepsOf } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../src/protocol/types.ts";
import { changeVolume } from "../../src/protocol/volume.ts";
import { wholeValue } from "../../src/protocol/wholeValue.ts";

// A clip and a sound go from node to node as an image does: a file, and the
// steps nodes add to it.

const CLIP = "b".repeat(64);
const VOICE = "a".repeat(64);
const clip: Media = fileMedia("space:shots/take.mp4", CLIP, "video/mp4", {
  width: 1920,
  height: 1080,
  duration: 6,
  frameRate: 23.976,
  variableFrameRate: true,
});
const voice: Media = fileMedia("space:voice.wav", VOICE, "audio/wav", { duration: 12 });

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});
const wire = (source: string, sourcePort: string, target: string, targetPort = "media"): FlowEdgeInstance => ({
  id: `${source}>${target}`,
  source,
  sourcePort,
  target,
  targetPort,
});
const sound = node("load", "loadAudio", { audioPath: "voice.wav" });
const footage = node("load", "loadVideo", { videoPath: "shots/take.mp4" });

const READS: Record<string, FlowReadResult> = {
  "shots/take.mp4": {
    kind: "video",
    mediaType: "video/mp4",
    digest: CLIP,
    width: 1920,
    height: 1080,
    duration: 6,
    frameRate: 23.976,
    variableFrameRate: true,
  },
  "voice.wav": { kind: "audio", mediaType: "audio/wav", digest: VOICE, duration: 12 },
  "odd.ogg": { kind: "audio", mediaType: "audio/ogg", digest: VOICE, duration: null },
};

function contextFor(overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  const access = {
    read: async (_kind: string, _flow: string, path: string) => {
      if (!READS[path]) throw new Error(`No file at "${path}"`);
      return READS[path];
    },
  };
  return {
    flowPath: "t.flow.html",
    access: access as unknown as NodeExecutionContext["access"],
    decodeImageDimensions: async () => ({ width: 1, height: 1 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 12, day: 28, hour: 9, minute: 0, second: 0, offset: 0 },
    ...overrides,
  };
}

const run = (nodes: FlowNodeInstance[], edges: FlowEdgeInstance[] = [], context = contextFor()) =>
  runFlow({ nodes, edges }, context);

describe("Load Audio", () => {
  it("hands the sound on by reference, with its length, from the root", async () => {
    const { outputs, errors } = await run([sound]);
    expect([...errors]).toEqual([]);
    expect(outputs.get("load")).toEqual({
      audio: { type: "audio", ...voice },
      name: { type: "text", value: "voice" },
      duration: { type: "number", value: 12 },
      path: { type: "text", value: "/voice.wav" },
    });
  });

  it("leaves out a length the header doesn't give", async () => {
    const { outputs } = await run([node("load", "loadAudio", { audioPath: "odd.ogg" })]);
    expect(Object.keys(outputs.get("load") ?? {}).sort()).toEqual(["audio", "name", "path"]);
  });

  it("asks to read its file alone, a library's included", () => {
    expect(nodeCapabilities(sound)).toEqual([{ type: "readFile", path: "voice.wav" }]);
    expect(FLOW_NODE_REGISTRY.loadAudio.pathInput).toEqual({
      portId: "path",
      configKey: "audioPath",
      access: "read",
      library: true,
    });
  });

  it("fails a path that isn't a sound before anything is asked", async () => {
    const context = contextFor();
    const { errors } = await run([node("load", "loadAudio", { audioPath: "shots/take.mp4" })], [], context);
    expect(errors.get("load")).toBe(
      '"shots/take.mp4" is not an audio file: an MP3, WAV, M4A, AAC, FLAC, OGG or Opus file',
    );
    expect(context.ensureCapability).not.toHaveBeenCalled();
  });

  it("fails with nothing picked, unless it's optional, when it gives nothing at all", async () => {
    expect((await run([node("load", "loadAudio")])).errors.get("load")).toBe(
      "Drag an audio file from the tree onto this node",
    );
    const { outputs, errors } = await run([node("load", "loadAudio", { optional: "true" })]);
    expect([errors.size, outputs.get("load")]).toEqual([0, {}]);
  });
});

describe("a node that changes media", () => {
  it("carries what its setting says on both pins, a new node's kind for any other", () => {
    const kinds = (type: string, config = {}) => {
      const { inputs, outputs } = nodePorts(node("n", type, config));
      return [...inputs, ...outputs].map((port) => `${port.id}: ${port.type}`);
    };
    expect(kinds("volume")).toEqual(["media: audio", "media: audio"]);
    expect(kinds("volume", { mediaKind: "video" })).toEqual(["media: video", "media: video"]);
    expect(kinds("volume", { mediaKind: "image" })).toEqual(["media: audio", "media: audio"]);
    for (const type of Object.keys(ADJUSTMENT_NODES)) {
      expect(kinds(type)).toEqual(["media: image", "media: image"]);
      expect(kinds(type, { mediaKind: "video" })).toEqual(["media: video", "media: video"]);
    }
  });

  it("adds its step to a clip, whose size, length and rate go on with it", async () => {
    const nodes = [
      footage,
      node("quiet", "volume", { mediaKind: "video", gain: "-6" }),
      node("old", "sepia", { mediaKind: "video" }),
    ];
    const { outputs, errors } = await run(nodes, [wire("load", "video", "quiet"), wire("quiet", "media", "old")]);
    expect([...errors]).toEqual([]);
    const quiet = changeVolume(clip, { gain: -6, fadeIn: 0, fadeOut: 0 });
    const old = adjustMedia(quiet, { filter: "sepia", amount: 100 });
    expect(outputs.get("old")).toEqual({ media: { type: "video", ...old } });
    expect(old).toMatchObject({ width: 1920, height: 1080, duration: 6, frameRate: 23.976, variableFrameRate: true });
    const { source, steps } = stepsOf(old);
    expect(source).toBe(CLIP);
    expect(pictureSteps(steps).map(({ step }) => step)).toEqual(["sepia"]);
    expect(soundSteps(steps).map(({ settings }) => settings)).toEqual(["gain(-6dB)"]);
  });

  it("plays a sound quieter, and refuses the wires of another kind", async () => {
    const quiet = node("quiet", "volume", { gain: "-6", fadeOut: "2" });
    const { outputs } = await run([sound, quiet], [wire("load", "audio", "quiet")]);
    const changed = changeVolume(voice, { gain: -6, fadeIn: 0, fadeOut: 2 });
    expect(outputs.get("quiet")).toEqual({ media: { type: "audio", ...changed } });
    const crossed = analyzeFlow({ nodes: [footage, quiet], edges: [wire("load", "video", "quiet")] });
    expect(crossed.problems).toMatchObject([{ code: "typeMismatch", node: "quiet" }]);
  });

  it("fails on a volume this version can't read, which shows before any run", async () => {
    const loud = node("loud", "volume", { gain: "11 more" });
    const edges = [wire("load", "audio", "loud")];
    const message = `"gain" holds "11 more"; it holds a number from -60 to 24 written as text.`;
    expect((await run([sound, loud], edges)).errors.get("loud")).toBe(message);
    expect(analyzeFlow({ nodes: [sound, loud], edges }).problems).toMatchObject([
      { code: "setting", node: "loud", field: "gain", message },
    ]);
  });

  it("knows the setting that makes its pins carry a clip", () => {
    const graph = {
      nodes: [footage, node("old", "sepia", { mediaKind: "video" })],
      edges: [wire("load", "video", "old")],
    };
    expect(flowAuthoringProblems(graph)).toEqual([]);
  });
});

describe("a clip or a sound that leaves a run", () => {
  const host = { access: {} as NodeExecutionContext["access"], flowPath: "t.flow.html" };

  it("names its file, with every fact its header gives", async () => {
    expect(await wholeValue(host, { type: "video", ...clip })).toEqual({
      type: "video",
      path: "/shots/take.mp4",
      mediaType: "video/mp4",
      digest: CLIP,
      width: 1920,
      height: 1080,
      duration: 6,
      frameRate: 23.976,
      variableFrameRate: true,
    });
    const bare: PortValue = { type: "video", ...fileMedia("lib:footage/a b.webm", CLIP, "video/webm") };
    expect(await wholeValue(host, bare)).toEqual({
      type: "video",
      path: "lib:footage/a b.webm",
      mediaType: "video/webm",
      digest: CLIP,
      width: null,
      height: null,
      duration: null,
      frameRate: null,
      variableFrameRate: false,
    });
    expect(await wholeValue(host, { type: "audio", ...voice })).toEqual({
      type: "audio",
      path: "/voice.wav",
      mediaType: "audio/wav",
      digest: VOICE,
      duration: 12,
    });
  });

  it("can't once nodes have changed it, since no file holds that", async () => {
    const quiet = changeVolume(voice, { gain: -6, fadeIn: 0, fadeOut: 0 });
    await expect(wholeValue(host, { type: "audio", ...quiet })).rejects.toThrow("can't leave the run");
    const old = adjustMedia(clip, { filter: "sepia", amount: 100 });
    await expect(wholeValue(host, { type: "video", ...old })).rejects.toThrow("can't leave the run");
  });
});
