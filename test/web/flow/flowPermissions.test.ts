// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { analyzeFlow, prepareRun } from "../../../src/protocol/flowCompile.ts";
import type { FlowGraph } from "../../../src/protocol/types.ts";
import { fetchCanvasLayers } from "../../../web/core/apiClient.ts";
import {
  findsFilesAsItRuns,
  flowCapabilityAsks,
  flowPromptCapabilities,
  promptCapability,
  withCanvasLayers,
} from "../../../web/flow/flowPermissions.ts";
import { capabilityPrompt, type Permissions } from "../../../web/services/permissions.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/apiClient.ts")>()),
  fetchCanvasLayers: vi.fn(),
}));

// The prompt's sentence, its line break as a newline, and the path its label
// names in full.
function asked(capability: Parameters<typeof capabilityPrompt>[1]) {
  const [message] = capabilityPrompt({ name: "Lyrics", path: "tools/lyrics.flow.html" }, capability).message;
  const lines = message.cloneNode(true) as HTMLElement;
  for (const br of lines.querySelectorAll("br")) br.replaceWith("\n");
  return { text: lines.textContent, path: message.querySelector<HTMLElement>(".path-label")?.dataset.tooltip };
}

// What a user is asked, and what Permissions lists: a path a wire chose is
// asked for by the one file it names, and says it came from a wire.
describe("a Flow's capabilities as its permissions show them", () => {
  const FLOW = "tools/lyrics.flow.html";

  it("asks for a wired path by its file, naming where the path came from", () => {
    const wired = promptCapability({ type: "writeDocument", path: "space:projects/out/scene.md", wired: true }, FLOW);
    expect(wired).toEqual({
      key: "writeDocument:space:projects/out/scene.md",
      type: "writeDocument",
      path: "space:projects/out/scene.md",
      description: "a path from a connected node",
    });
    expect(asked(wired)).toEqual({
      text: "Grant Lyrics permission to write:\nprojects/out/scene.md (a path from a connected node)",
      path: "projects/out/scene.md",
    });
  });

  it("asks for a dragged path by its address, its root left out of the prompt", () => {
    const dragged = promptCapability({ type: "readFile", path: "space:tags.table.html" }, FLOW);
    expect(dragged).toEqual({
      key: "readFile:space:tags.table.html",
      type: "readFile",
      path: "space:tags.table.html",
    });
    expect(asked(dragged).path).toBe("tags.table.html");
    expect(asked(promptCapability({ type: "readFile", path: "lib:footage/a.png" }, FLOW))).toEqual({
      text: "Grant Lyrics permission to read from a library:\nfootage/a.png",
      path: "lib:footage/a.png",
    });
  });

  it("asks for a path its node writes from the Flow's folder by the file it names", () => {
    const relative = promptCapability({ type: "readFile", path: "../notes/my%20log.md" }, FLOW);
    expect(relative).toEqual({
      key: "readFile:space:notes/my log.md",
      type: "readFile",
      path: "space:notes/my log.md",
    });
    expect(asked(relative).path).toBe("notes/my log.md");
    expect(() => promptCapability({ type: "readFile", path: "../../x.md" }, FLOW)).toThrow("climbs above its root");
  });

  it("keeps each reference picture's literal grant key for revocation while the node is active", () => {
    const graph: FlowGraph = {
      nodes: [{ id: "refs", type: "resolveReferences", position: { x: 0, y: 0 }, config: { folderPath: "../world/" } }],
      edges: [],
    };
    const granted = new Set(["readFile:space:world/face #1.png", "readFile:space:private.md"]);
    expect(flowPromptCapabilities(graph, granted, FLOW)).toEqual([
      { key: "readDocuments:space:world", type: "readDocuments", path: "space:world" },
      { key: "readFile:space:world/face #1.png", type: "readFile", path: "space:world/face #1.png" },
    ]);
    graph.nodes[0].config = {};
    expect(flowPromptCapabilities(graph, granted, FLOW).map(({ key }) => key)).toEqual([
      "readFile:space:world/face #1.png",
    ]);
    graph.nodes[0].mode = "disabled";
    expect(flowPromptCapabilities(graph, granted, FLOW)).toEqual([]);
  });

  it("lists the granted wired paths after what the graph derives", () => {
    const graph: FlowGraph = {
      nodes: [
        { id: "where", type: "prompt", position: { x: 0, y: 0 }, config: { text: "a.md" } },
        { id: "load", type: "loadNote", position: { x: 0, y: 0 }, config: {} },
        { id: "gen", type: "generateText", position: { x: 0, y: 0 }, config: {} },
      ],
      edges: [{ id: "e1", source: "where", sourcePort: "text", target: "load", targetPort: "path" }],
    };
    const granted = new Set(["generateText", "readFile:space:tools/a.md", "writeDocument:space:tools/a.md"]);
    expect(flowPromptCapabilities(graph, granted, FLOW)).toEqual([
      { key: "generateText", type: "generateText" },
      {
        key: "readFile:space:tools/a.md",
        type: "readFile",
        path: "space:tools/a.md",
        description: "a path from a connected node",
      },
    ]);
  });
});

// A canvas's picture holds the pixels of every image its layers draw, so a
// run asks in its one prompt for each scope they sit in, by the node reading
// the canvas.
describe("a canvas a run reads", () => {
  const FLOW = "tools/lyrics.flow.html";
  const layersOf = vi.mocked(fetchCanvasLayers);

  beforeEach(() => {
    layersOf.mockReset();
    layersOf.mockImplementation(async (path) =>
      path === "art/poster.canvas.html"
        ? [
            { name: "Sun", path: "space:art/sun.png", scope: "space:art" },
            { name: "Moon", path: "space:art/moon.png", scope: "space:art" },
            { name: "Sky", path: "space:sky.png", scope: "space:" },
          ]
        : path === "art/cover.canvas.html"
          ? [{ name: "Sun", path: "space:art/sun.png", scope: "space:art" }]
          : [],
    );
  });

  it("asks for each scope its layers sit in after the canvas, once, by the node reading it", async () => {
    const needs = await withCanvasLayers(
      [
        { nodeId: "load", capability: { type: "readFile", path: "space:art/poster.canvas.html" } },
        { nodeId: "cover", capability: { type: "readFile", path: "space:art/cover.canvas.html" } },
        { nodeId: "wired", capability: { type: "readFile", path: "space:art/poster.canvas.html", wired: true } },
      ],
      FLOW,
    );
    const poster = "space:art/poster.canvas.html";
    expect(needs).toEqual([
      { nodeId: "load", capability: { type: "readFile", path: "space:art/poster.canvas.html" } },
      { nodeId: "load", capability: { type: "readLayers", path: "space:art", layerOf: poster } },
      { nodeId: "load", capability: { type: "readLayers", path: "space:", layerOf: poster } },
      { nodeId: "cover", capability: { type: "readFile", path: "space:art/cover.canvas.html" } },
      { nodeId: "wired", capability: { type: "readFile", path: poster, wired: true } },
    ]);
    expect(layersOf).toHaveBeenCalledTimes(2);
  });

  it("leaves out the scope of a layer only a Load Canvas's wired image pin replaces, whose image it never reads", async () => {
    layersOf.mockResolvedValue([
      { name: "Sun", path: "space:art/sun.png", scope: "space:art", id: "l_00000001", when: "saved" },
      { name: "Title", path: "space:art/face.woff2", scope: "space:art", id: "l_00000002" },
      { name: "Sky", path: "space:sky.png", scope: "space:", id: "l_00000003", when: "saved" },
    ]);
    const poster = "space:art/poster.canvas.html";
    const read = { type: "readFile" as const, path: poster };
    const at = { x: 0, y: 0 };
    const graph = {
      nodes: [
        { id: "load", type: "loadCanvas", position: at, config: { canvasPath: poster } },
        { id: "image", type: "loadImage", position: at, config: { imagePath: poster } },
      ],
      edges: [
        { id: "e1", source: "gen", sourcePort: "image", target: "load", targetPort: "l_00000003.image" },
        { id: "e2", source: "words", sourcePort: "text", target: "load", targetPort: "l_00000002.text" },
        { id: "e3", source: "gen", sourcePort: "image", target: "image", targetPort: "l_00000001.image" },
      ],
    };
    const needs = await withCanvasLayers(
      [
        { nodeId: "load", capability: read },
        { nodeId: "image", capability: read },
      ],
      FLOW,
      graph,
    );
    expect(needs).toEqual([
      { nodeId: "load", capability: read },
      { nodeId: "load", capability: { type: "readLayers", path: "space:art", layerOf: poster } },
      { nodeId: "image", capability: read },
      { nodeId: "image", capability: { type: "readLayers", path: "space:", layerOf: poster } },
    ]);
  });

  // A run's needs come resolved, and the prompt resolves each once more.
  it("asks for the file itself where its name holds a #", async () => {
    layersOf.mockResolvedValue([{ name: "Sun", path: "space:art #2/sun.png", scope: "space:art #2" }]);
    const needs = await withCanvasLayers(
      [{ nodeId: "load", capability: { type: "readFile", path: "space:posters/take #3.canvas.html" } }],
      FLOW,
    );
    expect(layersOf).toHaveBeenCalledWith("posters/take #3.canvas.html");
    expect(needs.map(({ capability }) => promptCapability(capability, FLOW))).toEqual([
      {
        key: "readFile:space:posters/take #3.canvas.html",
        type: "readFile",
        path: "space:posters/take #3.canvas.html",
      },
      {
        key: "readLayers:space:art #2",
        type: "readLayers",
        path: "space:art #2",
        description: "layers of the take #3 canvas",
      },
    ]);
  });

  it("asks for nothing more for a canvas it can't read", async () => {
    layersOf.mockRejectedValue(new Error("gone"));
    const need = { nodeId: "load", capability: { type: "readFile" as const, path: "space:art/poster.canvas.html" } };
    expect(await withCanvasLayers([need], FLOW)).toEqual([need]);
  });

  it("names the scope, the space's own as Space, and the canvas that draws from it", () => {
    const scope = promptCapability(
      { type: "readLayers", path: "space:", layerOf: "space:art/poster.canvas.html" },
      FLOW,
    );
    expect(scope).toEqual({
      key: "readLayers:space:",
      type: "readLayers",
      path: "space:",
      description: "layers of the poster canvas",
    });
    expect(asked(scope).text).toBe("Grant Lyrics permission to read:\nSpace (layers of the poster canvas)");
    expect(
      asked(promptCapability({ type: "readLayers", path: "space:art", layerOf: "../art/poster.canvas.html" }, FLOW)),
    ).toEqual({ text: "Grant Lyrics permission to read:\nart (layers of the poster canvas)", path: "art" });
  });

  it("lists the scopes a Flow's canvases may draw from", () => {
    const graph: FlowGraph = {
      nodes: [
        { id: "load", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: "space:a.canvas.html" } },
      ],
      edges: [],
    };
    expect(flowPromptCapabilities(graph, new Set(["readLayers:space:art"]), FLOW).at(-1)).toEqual({
      key: "readLayers:space:art",
      type: "readLayers",
      path: "space:art",
    });
  });
});

// What decides whether a run's opening prompt offers a folder.
describe("whether a run finds files as it goes", () => {
  const node = (id: string, type: string, config: Record<string, unknown> = {}) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    config,
  });
  const wire = (source: string, sourcePort: string, target: string, targetPort: string) => ({
    id: `${source}-${target}`,
    source,
    sourcePort,
    target,
    targetPort,
  });
  const finds = (nodes: FlowGraph["nodes"], edges: FlowGraph["edges"] = [], given = new Map()) => {
    const target = { kind: "all", given } as const;
    return findsFilesAsItRuns(prepareRun(analyzeFlow({ nodes, edges }), { flowPath: "tools/a.flow.html", target }));
  };
  const named = node("named", "loadNote", { notePath: "a.md" });
  const wiredPath = wire("named", "raw", "use", "path");

  it("is so where a wire brings a node the path it reads, or a text names files", () => {
    expect(finds([named, node("use", "loadImage")], [wiredPath])).toBe(true);
    expect(finds([node("references", "resolveReferences")])).toBe(true);
  });

  it("isn't for a run that reads only what its nodes name", () => {
    expect(finds([named, node("image", "loadImage", { imagePath: "a.png" })])).toBe(false);
    expect(finds([named, node("use", "writeNote")], [wiredPath])).toBe(false);
    expect(finds([named, node("use", "loadImage")], [wiredPath], new Map([["use", {}]]))).toBe(false);
  });

  it("isn't where a grant asked for up front covers what the wire brings", () => {
    const column = [
      node("rows", "loadTableRows", { tablePath: "shots.table.html" }),
      node("each", "forEach"),
      node("field", "getField", { field1Key: "image" }),
      node("use", "loadImage"),
    ];
    const wires = [
      wire("rows", "rows", "each", "list"),
      wire("each", "item", "field", "object"),
      wire("field", "field_1", "use", "path"),
    ];
    expect(finds(column, wires)).toBe(false);
    const ofClass = [node("class", "loadClass", { classPath: "cast.class.html" }), node("use", "loadNote")];
    expect(finds(ofClass, [wire("class", "path", "use", "path")])).toBe(false);
  });
});

// The asks a Flow view makes: each resolved from the Flow open when it asks,
// and none made with no Flow open.
describe("a Flow view's asks", () => {
  function permissions() {
    return {
      ensure: vi.fn(async () => true),
      ensureAll: vi.fn(async () => ({ allowed: true, asked: [] })),
    } as unknown as Permissions & { ensure: ReturnType<typeof vi.fn>; ensureAll: ReturnType<typeof vi.fn> };
  }

  it("asks for each capability by the address it names from the open Flow", async () => {
    const fake = permissions();
    const asks = flowCapabilityAsks(fake, () => "tools/lyrics.flow.html");
    await asks.ensure({ type: "readFile", path: "poster.canvas.html" }, true);
    await asks.ensureAll([{ type: "readLayers", path: "/art" }], { folders: false });
    expect(fake.ensure).toHaveBeenCalledWith(
      expect.objectContaining({ key: "readFile:space:tools/poster.canvas.html" }),
      undefined,
      true,
    );
    expect(fake.ensureAll).toHaveBeenCalledWith([expect.objectContaining({ key: "readLayers:space:art" })], undefined, {
      folders: false,
    });
  });

  it("asks nothing, and allows nothing, with no Flow open", async () => {
    const fake = permissions();
    const asks = flowCapabilityAsks(fake, () => undefined);
    expect(await asks.ensure({ type: "readFile", path: "poster.canvas.html" })).toBe(false);
    expect(await asks.ensureAll([{ type: "readFile", path: "poster.canvas.html" }])).toEqual({
      allowed: false,
      asked: [],
    });
    expect(fake.ensure).not.toHaveBeenCalled();
    expect(fake.ensureAll).not.toHaveBeenCalled();
  });
});
