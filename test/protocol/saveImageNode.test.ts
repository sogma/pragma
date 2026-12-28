import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { FlowReadResult, FlowSaveImageResponse } from "../../src/protocol/api.ts";
import { analyzeFlow, prepareRun } from "../../src/protocol/flowCompile.ts";
import type { FlowAccess, NodeExecutionContext, PortValue } from "../../src/protocol/flowExecutors.ts";
import { nodeCapabilities } from "../../src/protocol/flowNodes.ts";
import { type RunResult, runFlow, runPrepared } from "../../src/protocol/flowRuntime.ts";
import type { MediaGraph } from "../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

const node = (id: string, type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
  id,
  type,
  position: { x: 0, y: 0 },
  config,
});
const wire = (source: string, sourcePort: string, target: string, targetPort: string): FlowEdgeInstance => ({
  id: `${source}.${sourcePort}>${target}.${targetPort}`,
  source,
  sourcePort,
  target,
  targetPort,
});

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
const png = (name: string) => ({ mediaType: "image/png", data: Buffer.from(name).toString("base64") });

// A host with every image a test names, keeping what each call was given.
function host(overrides: Partial<Record<keyof FlowAccess, unknown>> = {}) {
  const saved: { targetPath: string; image: MediaGraph }[] = [];
  const access = {
    read: vi.fn(async (_kind: string, _flow: string, path: string): Promise<FlowReadResult> => {
      const [mediaType, size] = ["image/png", 9];
      return { kind: "image", mediaType, digest: digest(path), size, width: 4, height: 3 };
    }),
    generateImage: vi.fn(async (_kind: string, _flow: string, { prompt }: { prompt: string }) => ({
      image: png(prompt),
      path: `../renders/${prompt}.png`,
      model: "m",
      take: 1,
      reused: false,
      warnings: [],
    })),
    saveImage: vi.fn(async (_kind: string, _flow: string, request: { targetPath: string; image: MediaGraph }) => {
      saved.push(request);
      return { path: request.targetPath.replace("space:", ""), kept: false } satisfies FlowSaveImageResponse;
    }),
  };
  const reports: Record<string, readonly string[]> = {};
  const context: NodeExecutionContext = {
    flowPath: "flows/t.flow.html",
    access: { ...access, ...overrides } as unknown as FlowAccess,
    decodeImageDimensions: async () => ({ width: 4, height: 3 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 12, day: 28, hour: 9, minute: 5, second: 0, offset: 0 },
    report: (nodeId, lines) => {
      reports[nodeId] = lines;
    },
    wrote: vi.fn(),
  };
  return { access, context, reports, saved };
}

const photo = node("photo", "loadImage", { imagePath: "../photo.png" });
const saving = (config: Record<string, unknown> = {}) =>
  node("save", "saveImage", { folderPath: "../out", name: "image", ...config });
const saveOf = (config: Record<string, unknown> = {}): FlowGraph => ({
  nodes: [photo, saving(config)],
  edges: [wire("photo", "image", "save", "image")],
});

describe("Save Image", () => {
  it("asks to write in its folder, saves under its name there and gives the file's path", async () => {
    const { access, context, reports } = host();
    const run = await runFlow(saveOf({ name: "Shot {{$date}}", format: "jpeg", quality: "80" }), context);
    expect(run.errors.size).toBe(0);
    expect(context.ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "../out" });
    expect(access.saveImage).toHaveBeenCalledExactlyOnceWith("flow", "flows/t.flow.html", {
      targetPath: "space:out/Shot 2026-12-28.jpg",
      image: { id: digest("../photo.png"), parts: expect.any(Object), files: [expect.any(Object)] },
      type: "jpeg",
      quality: 80,
      ifNameTaken: "increment",
    });
    expect(run.outputs.get("save")).toEqual({ path: { type: "text", value: "/out/Shot 2026-12-28.jpg" } });
    expect(reports.save).toEqual(["Saved as Shot 2026-12-28.jpg."]);
    expect(context.wrote).toHaveBeenCalledWith("out/Shot 2026-12-28.jpg");
  });

  it("declares a write of its folder and nothing else", () => {
    expect(nodeCapabilities(saving())).toEqual([{ type: "writeDocument", path: "../out" }]);
  });

  it("gives and names the file the host kept or numbered", async () => {
    const kept = host({ saveImage: async () => ({ path: "out/image.png", kept: true }) });
    const first = await runFlow(saveOf({ ifNameTaken: "skip" }), kept.context);
    expect(first.outputs.get("save")).toEqual({ path: { type: "text", value: "/out/image.png" } });
    expect(kept.reports.save).toEqual(["Kept image.png, which was already there."]);
    expect(kept.context.wrote).not.toHaveBeenCalled();

    const numbered = host({ saveImage: async () => ({ path: "out/image_004.png", kept: false }) });
    await runFlow(saveOf(), numbered.context);
    expect(numbered.reports.save).toEqual(["Saved as image_004.png."]);
  });

  it("takes its folder and name from wires over its own", async () => {
    const { access, context } = host();
    const graph = saveOf();
    graph.nodes.push(node("where", "text", { text: "/renders" }), node("called", "text", { text: "cat.png" }));
    graph.edges.push(wire("where", "text", "save", "folder"), wire("called", "text", "save", "name"));
    await runFlow(graph, context);
    expect(access.saveImage.mock.calls[0][2]).toMatchObject({ targetPath: "space:renders/cat.png" });
    expect(context.ensureCapability).toHaveBeenLastCalledWith({
      type: "writeDocument",
      path: "space:renders",
      wired: true,
    });
  });

  it.each([
    ["no folder", { folderPath: "" }, "Drag the folder to save into onto this node"],
    ["no name", { name: " " }, "Save Image has no name for the image"],
    ["a name with nothing to keep", { name: "..." }, `"..." can't name an image`],
    ["a setting it can't read", { format: "tiff" }, `"format" holds "tiff"; it holds png, jpeg or webp.`],
  ])("fails with %s", async (_what, config, message) => {
    const { access, context } = host();
    const { errors } = await runFlow(saveOf(config), context);
    expect(errors.get("save")).toBe(message);
    expect(access.saveImage).not.toHaveBeenCalled();
  });

  it("fails with nothing wired, and saves nothing for a wire that brought nothing", async () => {
    const { access, context, reports } = host();
    const { errors } = await runFlow({ nodes: [saving()], edges: [] }, context);
    expect(errors.get("save")).toBe("Save Image has no image connected");

    const graph: FlowGraph = {
      nodes: [node("photo", "loadImage", { optional: "true" }), saving()],
      edges: [wire("photo", "image", "save", "image")],
    };
    const run = await runFlow(graph, context);
    expect(run.errors.size).toBe(0);
    expect(run.outputs.get("save")).toEqual({});
    expect(reports.save).toEqual(["Nothing to save: its image input brought no image."]);
    expect(access.saveImage).not.toHaveBeenCalled();
  });

  it("stops at a permission that is refused", async () => {
    const { access, context } = host();
    vi.mocked(context.ensureCapability).mockImplementation(async ({ type }) => type !== "writeDocument");
    const { errors } = await runFlow(saveOf(), context);
    expect(errors.get("save")).toBe('Permission denied to write in "../out"');
    expect(access.saveImage).not.toHaveBeenCalled();
  });
});

describe("Save Image, told to overwrite", () => {
  const over = (name: string) => saving({ folderPath: "/", name, ifNameTaken: "overwrite" });
  const refusal = (path: string) => `Can't overwrite "${path}": the picture was made from it`;
  const outcome = async (graph: FlowGraph) => {
    const { access, context } = host();
    const { errors } = await runFlow(graph, context);
    return { message: errors.get("save"), saves: access.saveImage.mock.calls.length };
  };

  it("never lands on the picture it was made from, however the name spells it", async () => {
    const sepia = node("sepia", "sepia");
    const through = (name: string): FlowGraph => ({
      nodes: [photo, sepia, over(name)],
      edges: [wire("photo", "image", "sepia", "media"), wire("sepia", "media", "save", "image")],
    });
    expect(await outcome(through("photo"))).toEqual({ message: refusal("/photo.png"), saves: 0 });
    expect(await outcome(through("PHOTO.png"))).toEqual({ message: refusal("/PHOTO.png"), saves: 0 });
    expect(await outcome(through("other"))).toEqual({ message: undefined, saves: 1 });
  });

  it("nor on one a model had: its references, its prompt's images, or its own file", async () => {
    const generated = (folderPath: string, name: string): FlowGraph => ({
      nodes: [
        photo,
        node("ask", "prompt", { text: "cat", imagePaths: ["/face.png"] }),
        node("make", "generateImage", { outputFolderPath: "../renders" }),
        node("sepia", "sepia"),
        saving({ folderPath, name, ifNameTaken: "overwrite" }),
      ],
      edges: [
        wire("ask", "prompt", "make", "prompt"),
        wire("photo", "image", "make", "image_1"),
        wire("make", "image", "sepia", "media"),
        wire("sepia", "media", "save", "image"),
      ],
    });
    expect((await outcome(generated("/", "photo"))).message).toBe(refusal("/photo.png"));
    expect((await outcome(generated("/", "face"))).message).toBe(refusal("/face.png"));
    expect((await outcome(generated("/renders", "cat"))).message).toBe(refusal("/renders/cat.png"));
    expect(await outcome(generated("/renders", "dog"))).toEqual({ message: undefined, saves: 1 });
  });

  it("nor on a canvas's own images or one a pin put on it", async () => {
    const drawn: FlowReadResult = {
      kind: "image",
      ...{ mediaType: "image/png", data: png("drawn").data, digest: digest("drawn"), size: 5, width: 4, height: 3 },
      from: ["space:layer.png"],
      metadata: [],
    } as FlowReadResult;
    const graph = (name: string): FlowGraph => ({
      nodes: [
        photo,
        node("canvas", "loadCanvas", {
          canvasPath: "/poster.canvas.html",
          layers: [{ id: "l_00000001", name: "Photo", kind: "image" }],
        }),
        over(name),
      ],
      edges: [wire("photo", "image", "canvas", "l_00000001.image"), wire("canvas", "image", "save", "image")],
    });
    const read = host().access.read;
    const draw = async (name: string) => {
      const { context } = host({
        read: async (kind: string, flow: string, path: string) =>
          path.endsWith(".canvas.html") ? drawn : read(kind, flow, path),
        canvasPicture: async () => drawn,
      });
      return (await runFlow(graph(name), context)).errors.get("save");
    };
    expect(await draw("layer")).toBe(refusal("/layer.png"));
    expect(await draw("photo")).toBe(refusal("/photo.png"));
    expect(await draw("poster")).toBeUndefined();
  });
});

describe("a node's own Save", () => {
  const picture = (name: string): PortValue => {
    const { mediaType, data } = png(name);
    const id = createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
    return { type: "image", id, parts: { [id]: { mediaType, data } }, files: [] };
  };
  // A prompt into an image, graded, saved.
  const graph: FlowGraph = {
    nodes: [
      node("ask", "prompt", { text: "cat" }),
      node("make", "generateImage", { outputFolderPath: "../renders", model: "m" }),
      node("sepia", "sepia"),
      saving(),
    ],
    edges: [
      wire("ask", "prompt", "make", "prompt"),
      wire("make", "image", "sepia", "media"),
      wire("sepia", "media", "save", "image"),
    ],
  };
  const press = async (
    { context }: ReturnType<typeof host>,
    last: Record<string, Record<string, PortValue>> = {},
    from = graph,
  ): Promise<RunResult> => {
    const target = { kind: "save" as const, nodeId: "save", last: (id: string) => last[id] };
    const run = prepareRun(analyzeFlow(from), { flowPath: context.flowPath, target });
    if (!run) throw new Error("Nothing to run");
    return runPrepared(run, context);
  };

  it("saves the last image generated, and calls no model", async () => {
    const findImage = vi.fn();
    const machine = host({ findImage });
    const { errors } = await press(machine, { make: { image: picture("shown") } });
    expect(errors.size).toBe(0);
    expect(machine.saved[0].image.files).toEqual([]);
    expect(Object.keys(machine.saved[0].image.parts)).toContain(digest("shown"));
    expect(machine.access.generateImage).not.toHaveBeenCalled();
    expect(findImage).not.toHaveBeenCalled();
  });

  it("finds the image it has no last result of, with the request that would make it", async () => {
    const answer = { image: png("found"), path: "renders/found.png", model: "m", take: 3, reused: true, warnings: [] };
    const findImage = vi.fn(async () => answer);
    const machine = host({ findImage });
    const { errors } = await press(machine);
    expect(errors.size).toBe(0);
    expect(findImage).toHaveBeenCalledExactlyOnceWith(
      "flow",
      "flows/t.flow.html",
      expect.objectContaining({ folder: "../renders", prompt: "cat", model: "m" }),
    );
    expect(Object.keys(machine.saved[0].image.parts)).toContain(digest("found"));
    expect(machine.access.generateImage).not.toHaveBeenCalled();
    // Only the write is asked for, and nothing is said to have been spent.
    expect(vi.mocked(machine.context.ensureCapability).mock.calls).toEqual([
      [{ type: "writeDocument", path: "../out" }],
    ]);
    expect(machine.reports.make).toBeUndefined();
  });

  it.each([
    ["the folder holds none", vi.fn(async () => null)],
    ["the host can't look", undefined],
  ])("saves nothing where %s, and says to generate first", async (_what, findImage) => {
    const machine = host({ findImage });
    const { errors, reasons } = await press(machine);
    expect(errors.get("make")).toBe('Nothing to save yet. Press Generate on "Generate Image (AI)" first.');
    expect(reasons.get("make")).not.toBe("upstream");
    expect(errors.has("save")).toBe(true);
    expect(machine.saved).toEqual([]);
    expect(machine.access.generateImage).not.toHaveBeenCalled();
  });

  it("looks for every image missing behind a canvas before it draws it", async () => {
    const behind: FlowGraph = {
      nodes: [
        ...["one", "two"].map((id) => node(id, "generateImage", { outputFolderPath: "../renders", prompt: id })),
        node("canvas", "loadCanvas", {
          canvasPath: "/poster.canvas.html",
          layers: ["l_00000001", "l_00000002"].map((id) => ({ id, name: id, kind: "image" })),
        }),
        saving(),
      ],
      edges: [
        ...["one", "two"].map((id) => wire(`ask-${id}`, "prompt", id, "prompt")),
        wire("one", "image", "canvas", "l_00000001.image"),
        wire("two", "image", "canvas", "l_00000002.image"),
        wire("canvas", "image", "save", "image"),
      ],
    };
    behind.nodes.push(...["one", "two"].map((id) => node(`ask-${id}`, "prompt", { text: id })));
    const canvasPicture = vi.fn();
    const findImage = vi.fn(async (_kind: string, _flow: string, { prompt }: { prompt: string }) =>
      prompt === "one" ? { image: png("one"), path: "renders/one.png", model: "m", take: 1, warnings: [] } : null,
    );
    const machine = host({ findImage, canvasPicture });
    const { errors } = await press(machine, {}, behind);
    expect(findImage).toHaveBeenCalledTimes(2);
    expect(errors.get("two")).toBe('Nothing to save yet. Press Generate on "Generate Image (AI)" first.');
    expect(canvasPicture).not.toHaveBeenCalled();
    expect(machine.saved).toEqual([]);
  });
});
