import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { ADJUSTMENT_NODES, type AdjustmentNodeType, adjustmentLook } from "../../src/protocol/adjustmentNodes.ts";
import type { FlowReadResult } from "../../src/protocol/api.ts";
import { type AdjustmentLayerLook, adjustValue, parseAdjustments } from "../../src/protocol/canvasFile.ts";
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import type { NodeExecutionContext } from "../../src/protocol/flowExecutors.ts";
import { FLOW_NODE_REGISTRY, nodeCapabilities } from "../../src/protocol/flowNodes.ts";
import { runFlow } from "../../src/protocol/flowRuntime.ts";
import { adjustMedia, stepsOf, throughLutFile } from "../../src/protocol/mediaSteps.ts";
import { fileMedia, type Media } from "../../src/protocol/mediaValue.ts";
import { newLook } from "../../src/protocol/newLook.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

// One node per adjustment, all on one executor: an image in, and the same
// image with one more step out.

const TYPES = Object.keys(ADJUSTMENT_NODES) as AdjustmentNodeType[];
const PHOTO = "a".repeat(64);
const CUBE = "c".repeat(64);
const photo: Media = fileMedia("space:photo.png", PHOTO, "image/png", { width: 30, height: 20 });
const cube: Media = fileMedia("space:looks/teal.cube", CUBE, "text/plain");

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
const load = node("load", "loadImage", { imagePath: "photo.png" });
// Load Image, then each of `nodes` in turn.
const chain = (...nodes: FlowNodeInstance[]): FlowGraph => ({
  nodes: [load, ...nodes],
  edges: nodes.map((each, at) =>
    at === 0 ? wire("load", "image", each.id) : wire(nodes[at - 1].id, "media", each.id),
  ),
});

const READS: Record<string, FlowReadResult> = {
  "photo.png": { kind: "image", mediaType: "image/png", digest: PHOTO, size: 9, width: 30, height: 20 },
  "looks/teal.cube": { kind: "lut", digest: CUBE },
  "looks/teal.md": { kind: "text", content: "" },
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

describe("an adjustment node's settings", () => {
  it.each(TYPES)("start %s as a new canvas layer does, and read back as a canvas writes them", (type) => {
    const fresh = newLook(ADJUSTMENT_NODES[type]);
    expect(adjustmentLook(type, {})).toEqual(fresh);
    expect(adjustmentLook(type, { adjust: "" })).toEqual(fresh);
    const written = adjustValue([fresh]);
    expect(adjustmentLook(type, { adjust: written })).toEqual(parseAdjustments(written)?.[0]);
  });

  it.each([
    ["another adjustment's", "sepia", "grayscale(50%)"],
    ["more than one", "sepia", "sepia(50%); sepia(20%)"],
    ["one switched off, since a node has its own way to be left out", "sepia", "sepia(50%) hidden"],
    ["a word this version doesn't know", "curves", "curves(cmyk(0 0, 255 255))"],
    ["a LUT file, whose read nothing would ask for", "lut", "lut(looks/teal.cube)"],
    ["anything but text", "sepia", 50],
  ] as const)("aren't guessed at from %s", (_what, type, adjust) => {
    expect(adjustmentLook(type, { adjust })).toBeUndefined();
  });
});

describe("an adjustment node", () => {
  it.each(TYPES)("takes and gives one image as %s, and is redrawn on an edit", (type) => {
    const { inputs, outputs, live, category } = FLOW_NODE_REGISTRY[type];
    expect([...inputs, ...outputs]).toMatchObject([
      { id: "media", type: "image" },
      { id: "media", type: "image" },
    ]);
    expect({ live, category }).toEqual({ live: true, category: "Adjustments" });
  });

  // Checked by the types alone: a new adjustment with no node fails to compile.
  it("is there for each adjustment a canvas layer can be", () => {
    type WithNode = (typeof ADJUSTMENT_NODES)[AdjustmentNodeType];
    expectTypeOf<Exclude<AdjustmentLayerLook["filter"], WithNode>>().toBeNever();
  });

  it("adds its step to the image it is given, in the order of the wires", async () => {
    const { outputs, errors } = await runFlow(
      chain(
        node("gray", "grayscale"),
        node("dark", "brightnessContrast", { adjust: "brightness(50%) contrast(100%)" }),
      ),
      contextFor(),
    );
    expect([...errors]).toEqual([]);
    const gray = adjustMedia(photo, { filter: "grayscale", amount: 100 });
    const dark = adjustMedia(gray, { filter: "brightness-contrast", brightness: 50, contrast: 100 });
    expect(outputs.get("gray")).toEqual({ media: { type: "image", ...gray } });
    expect(outputs.get("dark")).toEqual({ media: { type: "image", ...dark } });
    expect(dark).toMatchObject({ width: 30, height: 20 });
    expect(stepsOf(dark).steps.map(({ settings }) => settings)).toEqual([
      "grayscale(100%)",
      "brightness(50%) contrast(100%)",
    ]);
  });

  it("hands on the image as it came where its settings change nothing", async () => {
    const { outputs } = await runFlow(
      chain(node("same", "levels"), node("grade", "colorGrading"), node("none", "lut")),
      contextFor(),
    );
    expect(outputs.get("none")).toEqual({ media: outputs.get("load")?.image });
  });

  it.each([
    ["sepia", "sepia(teal)", "sepia(100%)"],
    ["colorGrading", "color-grading(shadows(200 300 100 0))", "color-grading(neutral)"],
    ["vignette", "vignette(-50 75 50)", "vignette(#000000 50 75 50)"],
  ])("fails on %s settings this version can't read, naming them", async (type, adjust, sample) => {
    const { errors } = await runFlow(chain(node("odd", type, { adjust })), contextFor());
    const problem = `This version of Pragma can't read the settings "${adjust}". It reads ones like "${sample}".`;
    expect(errors.get("odd")).toBe(problem);
  });

  it("fails with nothing wired in, so nothing is generated without its picture", async () => {
    const lone = { nodes: [node("gray", "grayscale")], edges: [] };
    expect((await runFlow(lone, contextFor())).errors.get("gray")).toBe("Nothing is connected to its media input");
  });

  it("gives nothing where an optional image wasn't picked, which every node after it takes as such", async () => {
    const graph = chain(node("gray", "grayscale"), node("sepia", "sepia"));
    const optional = { ...graph, nodes: [node("load", "loadImage", { optional: "true" }), ...graph.nodes.slice(1)] };
    const { outputs, errors } = await runFlow(optional, contextFor());
    expect([...errors]).toEqual([]);
    expect(outputs.get("sepia")).toEqual({});
  });
});

describe("the LUT node", () => {
  const LOOK = "lut(panchromatic)";

  it("looks the image up in a file by its digest, whatever look its settings name", async () => {
    const graph = chain(node("lut", "lut", { lutPath: "looks/teal.cube", adjust: LOOK }));
    const { outputs, errors } = await runFlow(graph, contextFor());
    expect([...errors]).toEqual([]);
    expect(outputs.get("lut")).toEqual({ media: { type: "image", ...throughLutFile(photo, cube) } });
  });

  it("uses one of Pragma's looks with no file", async () => {
    const { outputs } = await runFlow(chain(node("lut", "lut", { adjust: LOOK })), contextFor());
    expect(outputs.get("lut")).toEqual({
      media: { type: "image", ...adjustMedia(photo, { filter: "lut", lut: "panchromatic" }) },
    });
  });

  it("asks to read its file, and nothing without one", () => {
    expect(nodeCapabilities({ type: "lut", config: { lutPath: "looks/teal.cube" } })).toEqual([
      { type: "readFile", path: "looks/teal.cube" },
    ]);
    expect(nodeCapabilities({ type: "lut", config: { adjust: LOOK } })).toEqual([]);
  });

  it("fails without the permission, and on a file that isn't a LUT", async () => {
    const run = (lutPath: string, overrides?: Partial<NodeExecutionContext>) =>
      runFlow(chain(node("lut", "lut", { lutPath })), contextFor(overrides)).then(({ errors }) => errors.get("lut"));
    const refused = async (capability: { path?: string }) => capability.path !== "looks/teal.cube";
    expect(await run("looks/teal.cube", { ensureCapability: refused as never })).toBe(
      'Permission denied to read "looks/teal.cube"',
    );
    expect(await run("looks/teal.md")).toBe('"looks/teal.md" is not a LUT file: a .cube file');
  });

  it("has its file checked before anything runs", () => {
    const checksOf = (lutPath: string) => {
      const graph = chain(node("lut", "lut", { lutPath }));
      const run = prepareRun(analyzeFlow(graph), { flowPath: "t.flow.html", target: { kind: "all" } });
      const { checks, problems } = run.dependencies;
      return { files: checks.filter((check) => check.node.id === "lut").map(({ file }) => file), problems };
    };
    expect(checksOf("looks/teal.cube")).toEqual({
      files: [{ kind: "lut", target: { root: "space", path: "looks/teal.cube" } }],
      problems: [],
    });
    expect(checksOf("lib:film/teal.cube").files).toMatchObject([{ kind: "lut", target: { path: "teal.cube" } }]);
    expect(checksOf("looks/teal.md").problems).toEqual([
      { nodeId: "lut", message: '"looks/teal.md" is not a LUT file: a .cube file' },
    ]);
  });
});
