import { describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../src/protocol/agentSetup.ts";
import type { GenerateOptionsRequestBody, GenerateRequestBody } from "../../src/protocol/api.ts";
import { NODE_EXECUTORS, type NodeExecutionContext, type PortValue } from "../../src/protocol/flowExecutors.ts";
import {
  FLOW_NODE_REGISTRY,
  flowPermissionRows,
  IMAGE_REFERENCES_MAX,
  nodePorts,
  wiredCapability,
  wiredCapabilityOfKey,
  wiredPathAccess,
} from "../../src/protocol/flowNodes.ts";
import { inlineMedia } from "../../src/protocol/mediaValue.ts";
import type { FlowCapabilityDeclaration, FlowGraph, FlowNodeInstance } from "../../src/protocol/types.ts";

// A path on a wire is read as written, from the Flow's folder, and asked for
// as the file it names: the executors resolve it, the host grants it.

const requestFlowRead = vi.fn();
const requestFlowWrite = vi.fn();
const requestFlowAddRow = vi.fn();
const requestFlowUpdateRow = vi.fn();
const requestFlowAddToNote = vi.fn();

function context(overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  return {
    flowPath: "tools/lyrics.flow.html",
    access: {
      read: requestFlowRead,
      write: requestFlowWrite,
      addRow: requestFlowAddRow,
      updateRow: requestFlowUpdateRow,
      addToNote: requestFlowAddToNote,
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    },
    decodeImageDimensions: async () => ({ width: 2, height: 2 }),
    pickedImages: new Map(),
    ensureCapability: vi.fn(async () => true),
    beginLlmActivity: vi.fn(),
    endLlmActivity: vi.fn(),
    scopes: async () => new Set<string>(),
    clock: { year: 2026, month: 11, day: 9, hour: 14, minute: 30, second: 5, offset: 60 },
    ...overrides,
  };
}

function node(type: string, config: Record<string, unknown> = {}): FlowNodeInstance {
  return { id: `${type}-1`, type, position: { x: 0, y: 0 }, config };
}

const text = (value: string): PortValue => ({ type: "text", value });

function asked(ensureCapability: ReturnType<typeof vi.fn>): FlowCapabilityDeclaration[] {
  return ensureCapability.mock.calls.map((call) => call[0]);
}

describe("a path wired into a loader", () => {
  it("reads from the Flow's folder, and asks for the file by its address, marked as wired", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "Hello" });
    const ensureCapability = vi.fn(async () => true);

    await NODE_EXECUTORS.loadNote(
      node("loadNote"),
      { path: text("../world/places.md") },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: "space:world/places.md", wired: true }]);
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "tools/lyrics.flow.html", "space:world/places.md");
  });

  // The host and the grant read the address as a link, so it is spelled as one.
  it("is the file's name as written, a # or a %25 in it included", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "Hello" });
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.loadNote(
      node("loadNote"),
      { path: text("/50%25 off #3.md") },
      context({ ensureCapability }),
    );

    const address = "space:50%2525 off %233.md";
    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: address, wired: true }]);
    expect(requestFlowRead).toHaveBeenLastCalledWith("flow", "tools/lyrics.flow.html", address);
    expect([outputs.path, outputs.title]).toEqual([text("/50%25 off #3.md"), text("50%25 off #3")]);
  });

  it("wins over the path the node holds from a drag", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "Hello" });
    const ensureCapability = vi.fn(async () => true);

    await NODE_EXECUTORS.loadNote(
      node("loadNote", { notePath: "space:notes/dragged.md" }),
      { path: text("beside.md") },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: "space:tools/beside.md", wired: true }]);
  });

  it("asks exactly as before when nothing is wired", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "Hello" });
    const ensureCapability = vi.fn(async () => true);

    await NODE_EXECUTORS.loadNote(
      node("loadNote", { notePath: "space:notes/dragged.md" }),
      {},
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: "space:notes/dragged.md" }]);
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "tools/lyrics.flow.html", "space:notes/dragged.md");
  });

  it("takes a connected empty path for no path, not for the dragged one", async () => {
    const ensureCapability = vi.fn(async () => true);

    const outputs = await NODE_EXECUTORS.loadNote(
      node("loadNote", { notePath: "space:notes/dragged.md" }),
      { path: text("  ") },
      context({ ensureCapability }),
    );

    expect(outputs.raw).toEqual(text(""));
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("does not read when the grant is refused", async () => {
    requestFlowRead.mockClear();
    const refuse = context({ ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.loadNote(node("loadNote"), { path: text("a.md") }, refuse)).rejects.toThrow(
      /Permission denied to read "space:tools\/a\.md"/,
    );
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("refuses a path that leads nowhere, before asking for anything", async () => {
    const ensureCapability = vi.fn(async () => true);
    const run = (path: string) =>
      NODE_EXECUTORS.loadNote(node("loadNote"), { path: text(path) }, context({ ensureCapability }));

    await expect(run("foo:bar.md")).rejects.toThrow(/isn.t a path Pragma can read/);
    await expect(run("space:.env")).rejects.toThrow(/hidden/);
    await expect(run("../.git/config")).rejects.toThrow(/hidden/);
    await expect(run("lib:footage/notes.md")).rejects.toThrow(/library/);
    await expect(run("readme.txt")).rejects.toThrow(/no longer a markdown note/);
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("lets Load Image name a library's file, asking to read that address", async () => {
    requestFlowRead.mockResolvedValue({ kind: "image", mediaType: "image/png", data: "AAAA" });
    const ensureCapability = vi.fn(async () => true);

    const outputs = await NODE_EXECUTORS.loadImage(
      node("loadImage", { imagePath: "space:art/dragged.png" }),
      { path: text("lib:footage/stills/sunset.png") },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: "lib:footage/stills/sunset.png", wired: true }]);
    expect(outputs.name).toEqual(text("sunset"));
  });

  it("gives Load Image nothing at all, when optional and its wire is empty, whatever the computer picked", async () => {
    const pickedImages = new Map([["loadImage-1", { mediaType: "image/png", data: "AAAA", name: "x.png" }]]);

    const outputs = await NODE_EXECUTORS.loadImage(
      node("loadImage", { optional: "true" }),
      { path: text("") },
      context({ pickedImages }),
    );

    expect(outputs).toEqual({});
  });

  it("reads a Table by the same rule, a path or an address", async () => {
    requestFlowRead.mockResolvedValueOnce({
      kind: "table",
      columns: [{ id: "name", label: "Name", type: "text" }],
      rows: [{ values: { name: "Ada" } }],
    });
    const ensureCapability = vi.fn(async () => true);

    const outputs = await NODE_EXECUTORS.loadTableRows(
      node("loadTableRows"),
      { path: text("cast.table.html") },
      context({ ensureCapability }),
    );

    expect(outputs.rows).toEqual({ type: "object", value: [{ name: "Ada" }] });
    expect(asked(ensureCapability)).toEqual([{ type: "readFile", path: "space:tools/cast.table.html", wired: true }]);

    requestFlowRead.mockResolvedValueOnce({ kind: "table", columns: [], rows: [] });
    await NODE_EXECUTORS.loadTableRows(
      node("loadTableRows"),
      { path: text("space:cast.table.html") },
      context({ ensureCapability }),
    );
    expect(asked(ensureCapability).at(-1)).toEqual({
      type: "readFile",
      path: "space:cast.table.html",
      wired: true,
    });
  });
});

describe("a path wired into a writer", () => {
  it("writes to the file it names, asking for writeDocument on that one address", async () => {
    requestFlowWrite.mockClear();
    const ensureCapability = vi.fn(async () => true);

    await NODE_EXECUTORS.writeNote(
      node("writeNote"),
      { path: text("./out/scene.md"), text: text("INT. HOUSE") },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "writeDocument", path: "space:tools/out/scene.md", wired: true }]);
    expect(requestFlowWrite).toHaveBeenCalledWith(
      "flow",
      "tools/lyrics.flow.html",
      "space:tools/out/scene.md",
      "INT. HOUSE",
    );
  });

  it("says what is missing when the wire is empty", async () => {
    await expect(
      NODE_EXECUTORS.writeNote(node("writeNote"), { path: text(""), text: text("x") }, context()),
    ).rejects.toThrow(/Nothing reached its path input/);
  });

  it("adds to the note it names, asking for writeDocument on that one address", async () => {
    requestFlowAddToNote.mockClear();
    const ensureCapability = vi.fn(async () => true);

    await NODE_EXECUTORS.addToNote(
      node("addToNote", { notePath: "space:tools/elsewhere.md", affixMode: "prepend" }),
      { path: text("./out/log.md"), text: text("- shipped") },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([{ type: "writeDocument", path: "space:tools/out/log.md", wired: true }]);
    expect(requestFlowAddToNote).toHaveBeenCalledWith(
      "flow",
      "tools/lyrics.flow.html",
      "space:tools/out/log.md",
      "- shipped",
      "prepend",
    );
  });

  it("adds its row to the Table it names, in place of the dragged one", async () => {
    requestFlowAddRow.mockResolvedValue({ path: "projects/log.table.html" });
    const ensureCapability = vi.fn(async () => true);
    const addRow = node("addRow", { tablePath: "space:projects/other.table.html" });

    await NODE_EXECUTORS.addRow(
      addRow,
      { path: text("../projects/log.table.html"), row: { type: "object", value: { note: "hello" } } },
      context({ ensureCapability }),
    );

    expect(asked(ensureCapability)).toEqual([
      { type: "writeDocument", path: "space:projects/log.table.html", wired: true },
    ]);
    expect(requestFlowAddRow).toHaveBeenCalledWith("flow", "tools/lyrics.flow.html", "space:projects/log.table.html", {
      note: "hello",
    });
  });
});

describe("a folder wired into a generation", () => {
  const imageAnswer = {
    image: { mediaType: "image/png", data: "iVBORw0KGgo=" },
    path: "space:characters/lina/_0123456789ab_0001.png",
    model: "test/m",
    take: 1,
    reused: false,
    warnings: [],
  };
  const videoAnswer = {
    path: "space:characters/lina/_0123456789ab_0001.mp4",
    model: "test/v",
    take: 1,
    reused: false,
    resumed: false,
    warnings: [],
  };
  const prompt = { prompt: text("a headshot") };

  function generating(ensureCapability: NodeExecutionContext["ensureCapability"]) {
    const generateImage = vi.fn(async (..._args: unknown[]) => imageAnswer);
    const generateVideo = vi.fn(async (..._args: unknown[]) => videoAnswer);
    const base = context();
    return {
      generateImage,
      generateVideo,
      run: context({ ensureCapability, access: { ...base.access, generateImage, generateVideo } }),
    };
  }

  it("generates an image into the folder the wire names, in place of the dragged one, asking for that folder", async () => {
    const ensureCapability = vi.fn(async () => true);
    const { generateImage, run } = generating(ensureCapability);

    const outputs = await NODE_EXECUTORS.generateImage(
      node("generateImage", { outputFolderPath: "space:art" }),
      { ...prompt, folder: text("/characters/lina/") },
      run,
    );

    expect(asked(ensureCapability)).toEqual([{ type: "generateImage", path: "space:characters/lina", wired: true }]);
    expect(generateImage.mock.calls[0][2]).toMatchObject({ folder: "space:characters/lina" });
    expect(outputs.path).toEqual(text("/characters/lina/_0123456789ab_0001.png"));
    expect(outputs.folder).toEqual(text("/characters/lina/"));
  });

  it("generates a clip into the folder the wire names, asking for a video generation there", async () => {
    const ensureCapability = vi.fn(async () => true);
    const { generateVideo, run } = generating(ensureCapability);

    const outputs = await NODE_EXECUTORS.generateVideo(
      node("generateVideo"),
      { ...prompt, folder: text("../characters/lina") },
      run,
    );

    expect(asked(ensureCapability)).toEqual([{ type: "generateVideo", path: "space:characters/lina", wired: true }]);
    expect(generateVideo.mock.calls[0][2]).toMatchObject({ folder: "space:characters/lina" });
    expect(outputs.folder).toEqual(text("/characters/lina/"));
  });

  it("asks as before, with no wired mark, when nothing is wired, and hands on the dragged folder", async () => {
    const ensureCapability = vi.fn(async () => true);
    const { run } = generating(ensureCapability);

    const outputs = await NODE_EXECUTORS.generateImage(
      node("generateImage", { outputFolderPath: "../art" }),
      prompt,
      run,
    );

    expect(asked(ensureCapability)).toEqual([{ type: "generateImage", path: "../art" }]);
    expect(outputs.folder).toEqual(text("/art/"));
  });

  it("names a library's folder, as its drag may", async () => {
    const ensureCapability = vi.fn(async () => true);
    const { run } = generating(ensureCapability);

    const outputs = await NODE_EXECUTORS.generateImage(
      node("generateImage"),
      { ...prompt, folder: text("lib:footage/renders/") },
      run,
    );

    expect(asked(ensureCapability)).toEqual([{ type: "generateImage", path: "lib:footage/renders", wired: true }]);
    expect(outputs.folder).toEqual(text("lib:footage/renders/"));
  });

  it("fails before asking or spending when the wire brings no folder, never falling back to the dragged one", async () => {
    const ensureCapability = vi.fn(async () => true);
    const { generateImage, run } = generating(ensureCapability);

    await expect(
      NODE_EXECUTORS.generateImage(
        node("generateImage", { outputFolderPath: "space:art" }),
        { ...prompt, folder: text("") },
        run,
      ),
    ).rejects.toThrow(/Nothing reached its path input/);
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("generates nothing when the folder's grant is refused", async () => {
    const ensureCapability = vi.fn(async () => false);
    const { generateImage, run } = generating(ensureCapability);

    await expect(
      NODE_EXECUTORS.generateImage(node("generateImage"), { ...prompt, folder: text("/characters/lina") }, run),
    ).rejects.toThrow(/Permission denied to generate images into "space:characters\/lina"/);
    expect(generateImage).not.toHaveBeenCalled();
  });
});

describe("Resolve Path", () => {
  const resolve = (inputs: Record<string, PortValue>, config: Record<string, unknown> = {}, scopes: string[] = []) =>
    NODE_EXECUTORS.resolvePath(node("resolvePath", config), inputs, context({ scopes: async () => new Set(scopes) }));
  const asLink = { type: "boolean" as const, value: true };

  it("reads a path from the folder of the document `base` names, and gives it from the root", async () => {
    const outputs = await resolve({ base: text("/projects/test/lyric.md"), path: text("renders/") });
    expect(outputs.path).toEqual(text("/projects/test/renders/"));
    expect(
      (await resolve({ base: text("space:projects/movie/scene.md"), path: text("cast.table.html") })).path,
    ).toEqual(text("/projects/movie/cast.table.html"));
  });

  it("reads `base` itself as any wired path is read, from this Flow's folder", async () => {
    expect((await resolve({ base: text("drafts/a.md"), path: text("b.md") })).path).toEqual(text("/tools/drafts/b.md"));
  });

  it("reads `path` as a link, and `base` as written", async () => {
    const outputs = await resolve({ base: text("/takes #1/50%25.md"), path: text("Shot%20%233.md#notes") });
    expect(outputs.path).toEqual(text("/takes #1/Shot #3.md"));
  });

  it("takes a `base` ending in `/` as that folder itself", async () => {
    expect((await resolve({ base: text("/projects/test/"), path: text("x.md") })).path).toEqual(
      text("/projects/test/x.md"),
    );
  });

  it("climbs with `..`, and names nothing past the root", async () => {
    const base = text("/projects/movie/scene.md");
    expect((await resolve({ base, path: text("../world/places.md") })).path).toEqual(text("/projects/world/places.md"));
    await expect(resolve({ base, path: text("../../../x.md") })).rejects.toThrow(/climbs above its root/);
  });

  it("is relative to this Flow with `base` blank, and names a library file outright", async () => {
    expect((await resolve({ path: text("notes.md") })).path).toEqual(text("/tools/notes.md"));
    expect((await resolve({ base: text("lib:footage/shots/a.png"), path: text("b.png") })).path).toEqual(
      text("lib:footage/shots/b.png"),
    );
  });

  // The note a Write Note will make reads the image from its own folder.
  it("writes the path as a link inside `base` would, with `as_link`", async () => {
    const inputs = {
      base: text("/projects/test/shots/shot-1.md"),
      path: text("/projects/test/renders/my shot.png"),
      as_link: asLink,
    };
    expect((await resolve(inputs)).path).toEqual(text("../renders/my%20shot.png"));
    expect((await resolve(inputs, {}, ["projects/test/shots"])).path).toEqual(
      text("/projects/test/renders/my%20shot.png"),
    );
  });

  it("reads `path` as written with `as_link`, so the link names the file a node handed on", async () => {
    const inputs = { base: text("/notes/a.md"), path: text("/art/50%25 off #3.png"), as_link: asLink };
    const { path } = await resolve(inputs);
    expect(path).toEqual(text("../art/50%2525%20off%20%233.png"));
    expect((await resolve({ base: inputs.base, path })).path).toEqual(inputs.path);
  });

  it("writes a link to a library file outright, and refuses one out of a library", async () => {
    expect(
      (await resolve({ base: text("/notes/a.md"), path: text("lib:footage/a.png"), as_link: asLink })).path,
    ).toEqual(text("lib:footage/a.png"));
    await expect(
      resolve({ base: text("lib:footage/a.md"), path: text("space:notes/b.md"), as_link: asLink }),
    ).rejects.toThrow(/library/);
  });

  it("takes its inputs from the node's fallbacks when nothing is wired", async () => {
    const outputs = await resolve({}, { base: "/projects/movie/scene.md", path: "cast.table.html" });
    expect(outputs.path).toEqual(text("/projects/movie/cast.table.html"));
    const linked = await resolve(
      {},
      { base: "/projects/movie/scene.md", path: "/projects/movie/cast.table.html", as_link: "true" },
    );
    expect(linked.path).toEqual(text("cast.table.html"));
  });

  it("fails on a missing path or one that leads nowhere", async () => {
    await expect(resolve({ path: text(" ") })).rejects.toThrow(/no path to resolve/);
    await expect(resolve({ path: text("foo:bar") })).rejects.toThrow(/isn.t a path Pragma can read/);
    await expect(resolve({ base: text("foo:bar"), path: text("a.md") })).rejects.toThrow();
  });

  it("declares no capability", () => {
    expect(FLOW_NODE_REGISTRY.resolvePath.capabilityFor).toBeUndefined();
  });
});

describe("Parent Folder", () => {
  const parent = async (path: PortValue | undefined) =>
    (await NODE_EXECUTORS.parentFolder(node("parentFolder"), path ? { path } : {}, context())).folder;

  it("gives the folder holding a file, from the root and ending in `/`", async () => {
    expect(await parent(text("/characters/lina/lina.png"))).toEqual(text("/characters/lina/"));
    expect(await parent(text("/a.png"))).toEqual(text("/"));
  });

  it("gives the folder above a folder, with or without its `/`", async () => {
    expect(await parent(text("/characters/lina/"))).toEqual(text("/characters/"));
    expect(await parent(text("/characters/lina"))).toEqual(text("/characters/"));
  });

  it("reads a path as any wired path is, from this Flow's folder", async () => {
    expect(await parent(text("shots/a.md"))).toEqual(text("/tools/shots/"));
    expect(await parent(text("../world/places.md"))).toEqual(text("/world/"));
    expect(await parent(text("/takes #1/50%25.png"))).toEqual(text("/takes #1/"));
  });

  it("gives a library's folder, its top one ending in `/` too", async () => {
    expect(await parent(text("lib:footage/renders/a.png"))).toEqual(text("lib:footage/renders/"));
    expect(await parent(text("lib:footage/renders"))).toEqual(text("lib:footage/"));
  });

  it("fails on no path, one leading nowhere, or a top folder", async () => {
    await expect(parent(undefined)).rejects.toThrow(/Parent Folder has no path connected/);
    await expect(parent(text(" "))).rejects.toThrow(/Parent Folder has no path connected/);
    await expect(parent(text("../../x.md"))).rejects.toThrow();
    await expect(parent(text("/"))).rejects.toThrow(/top folder/);
    await expect(parent(text("lib:footage/"))).rejects.toThrow(/top folder/);
  });

  it("feeds a Generate node's `folder` and a Resolve Path's `base` as that folder", async () => {
    const folder = await parent(text("/characters/lina/lina.png"));
    const beside = await NODE_EXECUTORS.resolvePath(
      node("resolvePath"),
      { base: folder, path: text("sheet.md") },
      context(),
    );
    expect(beside.path).toEqual(text("/characters/lina/sheet.md"));
    expect(FLOW_NODE_REGISTRY.generateImage.pathInput?.portId).toBe(FLOW_NODE_REGISTRY.parentFolder.outputs[0].id);
  });

  it("declares no capability", () => {
    expect(FLOW_NODE_REGISTRY.parentFolder.capabilityFor).toBeUndefined();
  });
});

describe("Current Document's path", () => {
  it("is the bound document's path from the root", async () => {
    const document = {
      path: "projects/movie/scene.md",
      hasSelection: false,
      read: () => ({ content: "# Scene", selection: "" }),
      replaceSelection: vi.fn(),
      showResult: vi.fn(),
    };
    const outputs = await NODE_EXECUTORS.currentDocument(node("currentDocument"), {}, context({ document }));
    expect(outputs.path).toEqual(text("/projects/movie/scene.md"));
  });
});

describe("the pins", () => {
  it("are one optional text input on every path-taking node, named path but where the node takes a folder in", () => {
    const pins = Object.values(FLOW_NODE_REGISTRY)
      .filter((definition) => definition.pathInput)
      .map((definition) => [definition.type, definition.pathInput?.portId, definition.pathInput?.configKey]);
    expect(pins).toEqual([
      ["loadRandomRow", "path", "tablePath"],
      ["loadTableRows", "path", "tablePath"],
      ["loadClass", "path", "classPath"],
      ["matchDocuments", "folder", "folderPath"],
      ["addRow", "path", "tablePath"],
      ["updateRow", "path", "tablePath"],
      ["writeTable", "path", "folderPath"],
      ["loadNote", "path", "notePath"],
      ["loadImage", "path", "imagePath"],
      ["saveImage", "folder", "folderPath"],
      ["loadVideo", "path", "videoPath"],
      ["loadAudio", "path", "audioPath"],
      ["writeNote", "path", "notePath"],
      ["addToNote", "path", "notePath"],
      ["writeFolderNote", "path", "folderPath"],
      ["openToSide", "path", "documentPath"],
      ["generateImage", "folder", "outputFolderPath"],
      ["generateVideo", "folder", "outputFolderPath"],
    ]);
    for (const definition of Object.values(FLOW_NODE_REGISTRY)) {
      if (!definition.pathInput) continue;
      const port = nodePorts(node(definition.type)).inputs.find((p) => p.id === definition.pathInput?.portId);
      expect(port, definition.type).toMatchObject({
        id: definition.pathInput.portId,
        label: definition.pathInput.portId,
        type: "text",
        required: false,
      });
    }
  });
});

describe("wired path access", () => {
  const edge = (target: string, targetPort: string) => ({
    id: `${target}-${targetPort}`,
    source: "src",
    sourcePort: "path",
    target,
    targetPort,
  });
  function graph(...edges: FlowGraph["edges"]): FlowGraph {
    return {
      nodes: [node("loadNote"), node("writeNote"), node("loadImage")].map((n) => ({ ...n, id: n.type })),
      edges,
    };
  }

  it("is what a graph's wired pins can ask for, and nothing while no wire reaches one", () => {
    expect([...wiredPathAccess(graph())]).toEqual([]);
    expect([...wiredPathAccess(graph(edge("loadNote", "path")))]).toEqual(["read"]);
    expect([...wiredPathAccess(graph(edge("writeNote", "path")))]).toEqual(["write"]);
    expect([...wiredPathAccess(graph(edge("loadNote", "path"), edge("writeNote", "path")))].sort()).toEqual([
      "read",
      "write",
    ]);
    expect([...wiredPathAccess(graph(edge("loadNote", "text")))]).toEqual([]);
  });

  it("allows an address in its one spelling, as the capability its access picks", () => {
    const read = new Set(["read" as const]);
    const both = new Set(["read" as const, "write" as const]);
    expect(wiredCapability(read, "read", "space:a/x.md")).toEqual({ type: "readFile", path: "space:a/x.md" });
    expect(wiredCapability(read, "read", "lib:footage/x.png")).toEqual({
      type: "readFile",
      path: "lib:footage/x.png",
    });
    expect(wiredCapability(both, "write", "space:a/x.md")).toEqual({ type: "writeDocument", path: "space:a/x.md" });
  });

  it("refuses what no wire may ask for", () => {
    const read = new Set(["read" as const]);
    expect(wiredCapability(read, "write", "space:a/x.md")).toBeUndefined();
    expect(wiredCapability(new Set(), "read", "space:a/x.md")).toBeUndefined();
    expect(wiredCapability(read, "read", "a/x.md")).toBeUndefined();
    expect(wiredCapability(read, "read", "space:a/../x.md")).toBeUndefined();
    expect(wiredCapability(read, "read", "space:.git/config")).toBeUndefined();
  });

  it("recognizes a granted key only where a wire could use it now", () => {
    const read = new Set(["read" as const]);
    expect(wiredCapabilityOfKey(read, "readFile:space:a/x.md")).toEqual({
      type: "readFile",
      path: "space:a/x.md",
    });
    expect(wiredCapabilityOfKey(read, "readFile:lib:footage/x.png")).toEqual({
      type: "readFile",
      path: "lib:footage/x.png",
    });
    expect(wiredCapabilityOfKey(read, "writeDocument:space:a/x.md")).toBeUndefined();
    expect(wiredCapabilityOfKey(read, "generateText")).toBeUndefined();
    expect(wiredCapabilityOfKey(read, "readFile:a/x.md")).toBeUndefined();
  });

  it("lists the granted wired paths after the declared capabilities, once each", () => {
    const g: FlowGraph = {
      nodes: [
        { ...node("loadNote", { notePath: "space:a/x.md" }), id: "load" },
        { ...node("loadNote"), id: "wired" },
        { ...node("writeNote"), id: "write" },
      ],
      edges: [edge("wired", "path")],
    };
    const rows = flowPermissionRows(
      g,
      ["readFile:space:a/x.md", "readFile:space:b/y.md", "writeDocument:space:b/y.md"],
      "flows/f.flow.html",
    );
    expect(rows).toEqual([
      { type: "readFile", path: "space:a/x.md" },
      { type: "readFile", path: "space:b/y.md", wired: true },
    ]);
  });

  it("lists each scope its canvases were allowed to draw layers from", () => {
    const granted = ["readFile:space:art/poster.canvas.html", "readLayers:space:art", "readLayers:space:"];
    const g: FlowGraph = { nodes: [node("loadImage", { imagePath: "space:art/poster.canvas.html" })], edges: [] };
    expect(flowPermissionRows(g, granted, "flows/f.flow.html")).toEqual([
      { type: "readFile", path: "space:art/poster.canvas.html" },
      { type: "readLayers", path: "space:art" },
      { type: "readLayers", path: "space:" },
    ]);
  });

  it("lists a folder grant in place of the reads it covers, and still with nothing left to read", () => {
    const g: FlowGraph = {
      nodes: [node("loadImage", { imagePath: "lib:film/a/x.png" }), node("loadNote", { notePath: "space:b/y.md" })],
      edges: [],
    };
    const granted = ["readFile:lib:film/a/x.png", "readFolder:lib:film/a"];
    expect(flowPermissionRows(g, granted, "flows/f.flow.html")).toEqual([
      { type: "readFile", path: "space:b/y.md" },
      { type: "readFolder", path: "lib:film/a" },
    ]);
    expect(flowPermissionRows({ nodes: [], edges: [] }, granted, "flows/f.flow.html")).toEqual([
      { type: "readFolder", path: "lib:film/a" },
    ]);
  });

  it("asks a wired Class for the rows of that Class alone, which no read grant covers", () => {
    const g: FlowGraph = {
      nodes: [
        { ...node("loadClass", { classPath: "world.class.html" }), id: "stored" },
        { ...node("loadClass"), id: "wired" },
      ],
      edges: [edge("wired", "path")],
    };
    const access = wiredPathAccess(g);
    expect([...access]).toEqual(["class"]);
    expect(wiredCapability(access, "class", "space:tools/world.class.html")).toEqual({
      type: "readClass",
      path: "space:tools/world.class.html",
    });
    expect(wiredCapability(access, "read", "space:tools/world.class.html")).toBeUndefined();
    expect(wiredCapabilityOfKey(access, "readFile:space:tools/world.class.html")).toBeUndefined();
    expect(
      flowPermissionRows(
        g,
        ["readClass:space:tools/world.class.html", "readClass:space:x.class.html"],
        "tools/f.flow.html",
      ),
    ).toEqual([
      { type: "readClass", path: "space:tools/world.class.html" },
      { type: "readClass", path: "space:x.class.html", wired: true },
    ]);
  });

  it("asks a wired folder for the documents under it, which no read of the folder covers", () => {
    const g: FlowGraph = {
      nodes: [
        { ...node("matchDocuments", { folderPath: "story/world" }), id: "stored" },
        { ...node("matchDocuments"), id: "wired" },
      ],
      edges: [edge("wired", "folder")],
    };
    const access = wiredPathAccess(g);
    expect([...access]).toEqual(["documents"]);
    expect(wiredCapability(access, "documents", "space:story/world")).toEqual({
      type: "readDocuments",
      path: "space:story/world",
    });
    expect(wiredCapabilityOfKey(access, "readFile:space:story/world")).toBeUndefined();
    expect(
      flowPermissionRows(g, ["readDocuments:space:tools/story/world", "readDocuments:space:cast"], "tools/f.flow.html"),
    ).toEqual([
      { type: "readDocuments", path: "space:tools/story/world" },
      { type: "readDocuments", path: "space:cast", wired: true },
    ]);
  });

  it("asks a wired results folder for its own medium's generation, which no write grant covers", () => {
    const g: FlowGraph = { nodes: [{ ...node("generateImage"), id: "gen" }], edges: [edge("gen", "folder")] };
    const access = wiredPathAccess(g);
    expect([...access]).toEqual(["generateImage"]);
    expect(wiredCapability(access, "generateImage", "space:characters/lina")).toEqual({
      type: "generateImage",
      path: "space:characters/lina",
    });
    expect(wiredCapability(access, "generateImage", "lib:footage/renders")).toEqual({
      type: "generateImage",
      path: "lib:footage/renders",
    });
    expect(wiredCapabilityOfKey(access, "generateImage:space:characters/lina")).toBeDefined();
    expect(wiredCapabilityOfKey(access, "generateVideo:space:characters/lina")).toBeUndefined();
    expect(wiredCapabilityOfKey(access, "writeDocument:space:characters/lina")).toBeUndefined();
    expect(wiredCapabilityOfKey(access, "generateImage:space:.git")).toBeUndefined();
    expect(
      flowPermissionRows(g, ["generateImage:space:characters/lina", "generateImage:art"], "flows/f.flow.html"),
    ).toEqual([{ type: "generateImage", path: "space:characters/lina", wired: true }]);
  });

  it("lists a stored path a wire replaces as the wired grant it has become", () => {
    const g: FlowGraph = {
      nodes: [{ ...node("updateRow", { tablePath: "shot-list.table.html" }), id: "update" }],
      edges: [edge("update", "path")],
    };
    expect(flowPermissionRows(g, [], "tools/f.flow.html")).toEqual([]);
    expect(flowPermissionRows(g, ["writeDocument:space:tools/shot-list.table.html"], "tools/f.flow.html")).toEqual([
      { type: "writeDocument", path: "space:tools/shot-list.table.html", wired: true },
    ]);
  });

  it("lists a declared path once however its node spells it, its grant on the declared row", () => {
    const g: FlowGraph = {
      nodes: [
        { ...node("loadNote", { notePath: "../a/x.md" }), id: "load" },
        { ...node("loadNote"), id: "wired" },
        { ...node("writeNote"), id: "write" },
      ],
      edges: [edge("wired", "path")],
    };
    expect(flowPermissionRows(g, ["readFile:space:a/x.md"], "flows/f.flow.html")).toEqual([
      { type: "readFile", path: "space:a/x.md" },
    ]);
  });
});

describe("agents in Generate Text", () => {
  const model = agentModelRef("claude-subscription", "opus");
  const prompt: PortValue = { type: "prompt", text: "One line", images: [] };
  const path = "tools/claude.flow.html";
  const both = [{ type: "generateText" }, { type: "useClaudeCode" }];

  it("keeps grants revocable for a blank model and limits fixed choices to their own provider", () => {
    const gen = node("generateText");
    const graph = { nodes: [gen], edges: [] };
    const grants = ["useClaudeCode", "useCodex", "useAntigravity"];
    expect(flowPermissionRows(graph, [], path)).toEqual([{ type: "generateText" }]);
    expect(flowPermissionRows(graph, grants, path)).toEqual([
      ...both,
      { type: "useCodex" },
      { type: "useAntigravity" },
    ]);
    gen.config.model = agentModelRef("codex", "gpt");
    expect(flowPermissionRows(graph, grants, path)).toEqual([{ type: "generateText" }, { type: "useCodex" }]);
    gen.config.model = agentModelRef("antigravity", "gemini-pro");
    expect(flowPermissionRows(graph, grants, path)).toEqual([{ type: "generateText" }, { type: "useAntigravity" }]);
    gen.config.model = "api/text";
    expect(flowPermissionRows(graph, grants, path)).toEqual([{ type: "generateText" }]);
    expect(wiredPathAccess(graph).has("textModel")).toBe(false);
  });

  it.each([
    ["codex", "useCodex"],
    ["antigravity", "useAntigravity"],
  ] as const)("resolves a blank wire to %s and honors a direct model overriding the default", async (agent, grant) => {
    const defaultTextModel = agentModelRef(agent, "account/model");
    const ensureCapability = vi.fn(async () => true);
    const ctx = context({ defaultTextModel, ensureCapability });
    const gen = node("generateText", { model });
    const generate = vi.fn(async (_kind: string, _path: string, body: GenerateRequestBody) => ({
      reply: "ok",
      model: body.model ?? "",
    }));
    ctx.access.generate = generate;
    await NODE_EXECUTORS.generateText(gen, { prompt, model: text("") }, ctx);
    expect(asked(ensureCapability)).toEqual([{ type: "generateText" }, { type: grant }]);
    expect(generate.mock.calls[0][2].model).toBeUndefined();
    expect(generate.mock.calls[0][2].expectedDefault).toBe(defaultTextModel);
    ensureCapability.mockClear();
    await NODE_EXECUTORS.generateText(gen, { prompt, model: text("api/text") }, ctx);
    expect(asked(ensureCapability)).toEqual([{ type: "generateText" }]);
    expect(generate.mock.calls[1][2].model).toBe("api/text");
    expect(generate.mock.calls[1][2].expectedDefault).toBeUndefined();
  });

  it.each(["codex", "antigravity"] as const)(
    "rejects unsupported settings and structured calls when the default is %s",
    async (agent) => {
      const ctx = context({ defaultTextModel: agentModelRef(agent, "model"), ensureContext: vi.fn() });
      for (const type of ["generateObjects", "generateOptions"] as const) {
        await expect(NODE_EXECUTORS[type](node(type), { prompt }, ctx)).rejects.toThrow("only in Generate Text");
      }
      await expect(
        NODE_EXECUTORS.generateText(node("generateText", { effort: "high" }), { prompt }, ctx),
      ).rejects.toThrow("context or effort");
      await expect(
        NODE_EXECUTORS.generateText(node("generateText"), { prompt, context: text("secret.md") }, ctx),
      ).rejects.toThrow("context or effort");
      expect(ctx.ensureContext).not.toHaveBeenCalled();
      expect(ctx.ensureCapability).not.toHaveBeenCalled();
      expect(ctx.access.generate).not.toHaveBeenCalled();
    },
  );

  it("asks for the stored choice upfront and a wired choice only at runtime, keeping granted rows revocable", () => {
    const gen = node("generateText", { model });
    const graph: FlowGraph = { nodes: [node("text"), gen], edges: [] };
    expect(flowPermissionRows(graph, [], path)).toEqual(both);
    graph.edges.push({ id: "m", source: "text-1", sourcePort: "text", target: gen.id, targetPort: "model" });
    expect(flowPermissionRows(graph, [], path)).toEqual([{ type: "generateText" }]);
    expect(flowPermissionRows(graph, ["useClaudeCode"], path)).toEqual(both);
    gen.mode = "disabled";
    expect(flowPermissionRows(graph, ["useClaudeCode"], path)).toEqual([]);
  });

  it("requires both grants for a wired agent and stops before generation on denial", async () => {
    const ensureCapability = vi.fn(async (cap: FlowCapabilityDeclaration) => cap.type === "generateText");
    const ctx = context({ ensureCapability });
    const inputs = { prompt, model: text(model) };
    await expect(NODE_EXECUTORS.generateText(node("generateText"), inputs, ctx)).rejects.toThrow(
      "Permission denied to use Claude Code",
    );
    expect(asked(ensureCapability)).toEqual(both);
    expect(ctx.access.generate).not.toHaveBeenCalled();
  });

  it("does not request the agent grant for a wire that overrides the stored choice with a blank", async () => {
    const ensureCapability = vi.fn(async () => true);
    const ctx = context({ ensureCapability });
    ctx.access.generate = vi.fn(async () => ({ reply: "ok", model: "m" }));
    await NODE_EXECUTORS.generateText(node("generateText", { model }), { prompt, model: text("") }, ctx);
    expect(asked(ensureCapability)).toEqual([{ type: "generateText" }]);
  });

  it("sends carried images and sparse image pins in order without paths, then renumbers the reply", async () => {
    const ensureCapability = vi.fn(async () => true);
    const ctx = context({ ensureCapability });
    ctx.access.generate = vi.fn(async () => ({ reply: "Pick @image_4", model }));
    const first = { mediaType: "image/png", data: "AA==" };
    const second = { mediaType: "image/jpeg", data: "AQ==" };
    const instruction = "Compare @image_1 and @image_4";
    const carried = { ...inlineMedia(first.mediaType, first.data), path: "private/name.png" };
    const wired = inlineMedia(second.mediaType, second.data);
    const result = await NODE_EXECUTORS.generateText(
      node("generateText", { model }),
      {
        prompt: { type: "prompt", text: instruction, images: [carried] },
        image_3: { type: "image", ...wired },
      },
      ctx,
    );
    expect(asked(ensureCapability)).toEqual(both);
    expect(ctx.access.generate).toHaveBeenCalledWith(
      "flow",
      ctx.flowPath,
      {
        instruction,
        values: {},
        model,
        node: "generateText-1",
        images: { image_1: first, image_4: second },
      },
      undefined,
    );
    expect(result.text).toEqual(text("Pick @image_4"));
    expect(result.prompt).toEqual({
      type: "prompt",
      text: "Pick @image_2",
      images: [carried, { ...wired, pin: 3 }],
    });
  });

  it("refuses missing mentions and shifted image pins beyond the limit before asking for permission", async () => {
    const ctx = context();
    const gen = node("generateText", { model });
    const image = inlineMedia("image/png", "AA==");
    await expect(NODE_EXECUTORS.generateText(gen, { prompt: text("Describe @image_2") }, ctx)).rejects.toThrow(
      "@image_2",
    );
    await expect(
      NODE_EXECUTORS.generateText(
        gen,
        {
          prompt: { type: "prompt", text: "Compare", images: [image] },
          [`image_${IMAGE_REFERENCES_MAX}`]: { type: "image", ...image },
        },
        ctx,
      ),
    ).rejects.toThrow("earlier pins");
    expect(ctx.ensureCapability).not.toHaveBeenCalled();
    expect(ctx.access.generate).not.toHaveBeenCalled();
  });

  it("rejects context and effort before requesting any file access", async () => {
    const ctx = context({ ensureContext: vi.fn() });
    const run = (extra: Record<string, PortValue>, effort?: string) =>
      NODE_EXECUTORS.generateText(node("generateText", { model, effort }), { prompt, ...extra }, ctx);
    await expect(run({ context: text("secret.md") })).rejects.toThrow("context or effort");
    await expect(run({}, "high")).rejects.toThrow("context or effort");
    expect(ctx.ensureContext).not.toHaveBeenCalled();
    expect(ctx.access.generate).not.toHaveBeenCalled();
  });

  it.each(["generateOptions", "generateObjects"] as const)("cannot launch an agent from %s", async (type) => {
    const gen = node(type, { model });
    const edge = { id: "m", source: "text-1", sourcePort: "text", target: gen.id, targetPort: "model" };
    expect(flowPermissionRows({ nodes: [node("text"), gen], edges: [edge] }, ["useClaudeCode"], path)).toEqual([
      { type: "generateText" },
    ]);
    const ctx = context();
    await expect(NODE_EXECUTORS[type](gen, { prompt, model: text(model) }, ctx)).rejects.toThrow(
      "only in Generate Text",
    );
    expect(ctx.access[type]).not.toHaveBeenCalled();
  });
});

describe("a path wired into a generation's context", () => {
  const contextEdge = { id: "src-context", source: "src", sourcePort: "path", target: "gen", targetPort: "context" };
  function generations(...edges: FlowGraph["edges"]): FlowGraph {
    return {
      nodes: [
        { ...node("generateText"), id: "gen" },
        { ...node("generateOptions"), id: "options" },
      ],
      edges,
    };
  }
  const scene = "/projects/forbidden/story/screenplay/scene.fountain";
  const scopes = async () => new Set(["projects/forbidden", "projects/forbidden/story"]);
  const sent = { path: scene, files: ["/projects/forbidden/story/README.md"], searches: [], messages: [] };

  it("lets a graph ask for a context only while a wire reaches the pin", () => {
    expect([...wiredPathAccess(generations())]).toEqual(["textModel"]);
    expect([...wiredPathAccess(generations(contextEdge))]).toEqual(["context", "textModel"]);
    expect([...wiredPathAccess(generations({ ...contextEdge, target: "options" }))]).toEqual(["textModel", "context"]);
  });

  it("asks for a scope's folder, the space's or a library's, by its address in its one spelling", () => {
    const access = new Set(["context" as const]);
    expect(wiredCapability(access, "context", "space:projects/story")).toEqual({
      type: "sendContext",
      path: "space:projects/story",
    });
    expect(wiredCapability(access, "context", "space:")).toEqual({ type: "sendContext", path: "space:" });
    expect(wiredCapability(access, "context", "lib:footage/takes")).toEqual({
      type: "sendContext",
      path: "lib:footage/takes",
    });
    expect(wiredCapability(access, "context", "lib:footage")).toEqual({ type: "sendContext", path: "lib:footage" });
    expect(wiredCapability(access, "context", "lib:footage/")).toBeUndefined();
    expect(wiredCapability(new Set(["read" as const]), "context", "space:projects/story")).toBeUndefined();
    expect(wiredCapabilityOfKey(access, "sendContext:space:projects/story")).toEqual({
      type: "sendContext",
      path: "space:projects/story",
    });
    expect(wiredCapabilityOfKey(access, "sendContext:projects/story")).toBeUndefined();
  });

  it("lists a granted scope as the scope, not as a path from a connected node", () => {
    const rows = flowPermissionRows(
      generations(contextEdge),
      ["generateText", "sendContext:space:projects/story"],
      "tools/f.flow.html",
    );
    expect(rows).toEqual([{ type: "generateText" }, { type: "sendContext", path: "space:projects/story" }]);
  });

  it("asks for the scope the path sits in, sends the path's address and hands on what went", async () => {
    const ensureCapability = vi.fn(async () => true);
    const generated = vi.fn();
    const generate = vi.fn(async (_kind: string, _path: string, _body: GenerateRequestBody) => ({
      reply: "Shot 1",
      model: "m",
      context: sent,
    }));
    const run = context({ ensureCapability, generated, scopes });
    run.access.generate = generate;

    const outputs = await NODE_EXECUTORS.generateText(
      node("generateText"),
      { prompt: text("List the shots."), context: text(scene) },
      run,
    );

    expect(asked(ensureCapability)).toEqual([
      { type: "generateText" },
      { type: "sendContext", path: "space:projects/forbidden/story" },
    ]);
    expect(generate.mock.calls[0][2]).toEqual({
      instruction: "List the shots.",
      values: {},
      images: {},
      context: "space:projects/forbidden/story/screenplay/scene.fountain",
      node: "generateText-1",
    });
    expect(generated).toHaveBeenCalledWith("generateText-1", {
      failed: false,
      result: { reply: "Shot 1", model: "m", context: sent },
    });
    expect(outputs.text).toEqual(text("Shot 1"));
  });

  it("reads the path from the Flow's folder, and one in no inner scope asks for the space's own", async () => {
    const ensureCapability = vi.fn(async () => true);
    const run = context({ ensureCapability, scopes });
    const generateOptions = vi.fn(async (_kind: string, _path: string, _body: GenerateOptionsRequestBody) => ({
      options: ["a"],
      model: "m",
    }));
    run.access.generateOptions = generateOptions;

    await NODE_EXECUTORS.generateOptions(
      node("generateOptions"),
      { prompt: text("Two titles."), context: text("notes/a.md") },
      run,
    );

    expect(asked(ensureCapability).at(-1)).toEqual({ type: "sendContext", path: "space:" });
    expect(generateOptions.mock.calls[0][2].context).toBe("space:tools/notes/a.md");

    const inputs = { prompt: text("Two titles."), context: text("/Shot #3.md") };
    await NODE_EXECUTORS.generateOptions(node("generateOptions"), inputs, run);
    expect(generateOptions.mock.calls[1][2].context).toBe("space:Shot %233.md");
  });

  it("fails before asking for a scope when the wire brings no path or a library's", async () => {
    for (const [path, message] of [
      ["  ", /carries no path/],
      ["lib:footage/x.md", /in a library/],
    ] as const) {
      const ensureCapability = vi.fn(async () => true);
      await expect(
        NODE_EXECUTORS.generateText(
          node("generateText"),
          { prompt: text("Go."), context: text(path) },
          context({ ensureCapability, scopes }),
        ),
      ).rejects.toThrow(message);
      expect(asked(ensureCapability)).toEqual([{ type: "generateText" }]);
    }
  });

  it("fails, naming the folder, when the scope isn't allowed", async () => {
    const ensureCapability = vi.fn(async (capability: FlowCapabilityDeclaration) => capability.type !== "sendContext");
    const run = context({ ensureCapability, scopes });
    await expect(
      NODE_EXECUTORS.generateText(node("generateText"), { prompt: text("Go."), context: text(scene) }, run),
    ).rejects.toThrow('Permission denied to send files from "/projects/forbidden/story/"');
    expect(run.access.generate).not.toHaveBeenCalled();
  });

  it("asks once for every scope the context sends from where someone can answer, in place of its own scope", async () => {
    const ensureCapability = vi.fn(async () => true);
    const ensureContext = vi.fn(async () => true);
    const run = context({ ensureCapability, ensureContext, scopes });
    run.access.generate = vi.fn(async () => ({ reply: "Shot 1", model: "m" }));

    await NODE_EXECUTORS.generateText(node("generateText"), { prompt: text("Go."), context: text(scene) }, run);

    expect(ensureContext.mock.calls).toEqual([["space:projects/forbidden/story/screenplay/scene.fountain"]]);
    expect(asked(ensureCapability)).toEqual([{ type: "generateText" }]);
    expect(run.access.generate).toHaveBeenCalled();
  });

  it("stops the run, naming the path, when that one ask is denied", async () => {
    const run = context({ ensureContext: vi.fn(async () => false), scopes });
    await expect(
      NODE_EXECUTORS.generateText(node("generateText"), { prompt: text("Go."), context: text(scene) }, run),
    ).rejects.toThrow(`Permission denied to send the context of "${scene}"`);
    expect(run.access.generate).not.toHaveBeenCalled();
  });
});
