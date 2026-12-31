import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GenerateVideoRequestBody } from "../../src/protocol/api.ts";
import {
  describeContextSent,
  describeCost,
  describeSpend,
  NODE_EXECUTORS,
  type NodeExecutionContext,
  type PortValue,
  spendEntry,
} from "../../src/protocol/flowExecutors.ts";
import { applyRunInputs } from "../../src/protocol/flowInputs.ts";
import { fileMedia, inlineMedia } from "../../src/protocol/mediaValue.ts";
import { MEDIA_FORMAT, type ReferenceSelection } from "../../src/protocol/resolveReferencesNode.ts";
import { placeRow, rowPlace } from "../../src/protocol/rowPlaces.ts";
import type { FlowCapabilityDeclaration, FlowNodeInstance } from "../../src/protocol/types.ts";

// A 2x2 PNG, so the executor's own dimension decode has real bytes to read.
const PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z4AATAxEgFGFdFAIAB3+AR+WvKZ6AAAAAElFTkSuQmCC";

const requestFlowRead = vi.fn();

// Both environment-specific calls arrive through the context, so there is
// no module to mock and no browser to stand up — the executors themselves are
// isomorphic (src/protocol/flowExecutors.ts).
function context(overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  return {
    flowPath: "picture.flow.html",
    access: {
      read: requestFlowRead,
      write: vi.fn(),
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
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

function loadImageNode(imagePath: string): FlowNodeInstance {
  return { id: "loadImage-1", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath } };
}

beforeEach(() => {
  requestFlowRead.mockReset();
  requestFlowRead.mockResolvedValue({ kind: "image", mediaType: "image/png", data: PNG_BASE64 });
});

// The grant a Run asks for has to be the one the saved graph declares, or
// the prompt's Allow records a key the server never checks and every Run
// asks again. Three call sites derive it; this is the one that had drifted.
describe("the Load Image executor's capability", () => {
  async function grantRequestedFor(imagePath: string): Promise<FlowCapabilityDeclaration> {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    await NODE_EXECUTORS.loadImage(loadImageNode(imagePath), {}, context({ ensureCapability }));
    return ensureCapability.mock.calls[0][0];
  }

  it("asks for readFile against the space", async () => {
    expect(await grantRequestedFor("art/portrait.png")).toEqual({ type: "readFile", path: "art/portrait.png" });
  });

  it("asks to read a library's file on its rooted path", async () => {
    expect(await grantRequestedFor("lib:footage/stills/sunset.png")).toEqual({
      type: "readFile",
      path: "lib:footage/stills/sunset.png",
    });
  });

  it("reads the stored path through the access port unchanged, and names the image from it", async () => {
    const outputs = await NODE_EXECUTORS.loadImage(loadImageNode("lib:footage/stills/sunset.png"), {}, context());
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "picture.flow.html", "lib:footage/stills/sunset.png");
    expect(outputs.name).toEqual({ type: "text", value: "sunset" });
    expect(outputs.width).toEqual({ type: "number", value: 2 });
    expect(outputs.aspect_ratio).toEqual({ type: "text", value: "1:1" });
  });

  it("gives the image's ratio as the gallery writes it", async () => {
    const outputs = await NODE_EXECUTORS.loadImage(
      loadImageNode("lib:footage/stills/sunset.png"),
      {},
      context({ decodeImageDimensions: async () => ({ width: 1998, height: 1080 }) }),
    );
    expect(outputs.aspect_ratio).toEqual({ type: "text", value: "1.85:1" });
  });

  it("refuses to run on a denied grant rather than reading anyway", async () => {
    const denied = context({ ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.loadImage(loadImageNode("lib:footage/x.png"), {}, denied)).rejects.toThrow(
      /Permission denied/,
    );
    expect(requestFlowRead).not.toHaveBeenCalled();
  });
});

// A canvas's picture holds the pixels of every image its layers draw, so its
// read asks for each scope they sit in, after the canvas and before reading.
describe("Load Image on a canvas", () => {
  const layers = [
    { name: "Sun", path: "space:art/sun.png", scope: "space:art" },
    { name: "Moon", path: "space:art/moon.png", scope: "space:art" },
    { name: "Sky", path: "space:sky.png", scope: "space:" },
  ];
  const withLayers = (overrides: Partial<NodeExecutionContext> = {}) => {
    const base = context(overrides);
    return { ...base, access: { ...base.access, canvasLayers: vi.fn(async () => layers) } };
  };

  it("asks for each scope its layers sit in, once, naming the canvas, then reads the picture", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const outputs = await NODE_EXECUTORS.loadImage(
      loadImageNode("art/poster.canvas.html"),
      {},
      withLayers({ ensureCapability }),
    );
    expect(ensureCapability.mock.calls.map(([capability]) => capability)).toEqual([
      { type: "readFile", path: "art/poster.canvas.html" },
      { type: "readLayers", path: "space:art", layerOf: "space:art/poster.canvas.html" },
      { type: "readLayers", path: "space:", layerOf: "space:art/poster.canvas.html" },
    ]);
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "picture.flow.html", "art/poster.canvas.html");
    expect(outputs.name).toEqual({ type: "text", value: "poster" });
  });

  it("stops at a refused scope, naming its layers, before reading", async () => {
    const ensureCapability = vi.fn(async (capability: FlowCapabilityDeclaration) => capability.type !== "readLayers");
    await expect(
      NODE_EXECUTORS.loadImage(loadImageNode("art/poster.canvas.html"), {}, withLayers({ ensureCapability })),
    ).rejects.toThrow(
      'Permission denied to draw the layers "Sun", "Moon" of "art/poster.canvas.html" from "space:art"',
    );
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("asks nothing of a host that can't list layers, leaving the read to refuse", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    await NODE_EXECUTORS.loadImage(loadImageNode("art/poster.canvas.html"), {}, context({ ensureCapability }));
    expect(ensureCapability).toHaveBeenCalledTimes(1);
    expect(requestFlowRead).toHaveBeenCalled();
  });

  it("refuses a library's canvas before anything is asked", async () => {
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.loadImage(loadImageNode("lib:footage/poster.canvas.html"), {}, withLayers({ ensureCapability })),
    ).rejects.toThrow('"lib:footage/poster.canvas.html" is not a raster image');
    expect(ensureCapability).not.toHaveBeenCalled();
  });
});

// A wired pin replaces its layer for the run: the picture with it drawn is
// the host's to make, and a replaced image's scope is never asked.
describe("Load Canvas", () => {
  const SUN = "l_e284c7d9";
  const TITLE = "l_5c0e8a13";
  const config = {
    canvasPath: "art/poster.canvas.html",
    layers: [
      { id: TITLE, name: "Title", kind: "text" },
      { id: SUN, name: "Sun", kind: "image" },
    ],
  };
  const loadCanvasNode = (overrides: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: "loadCanvas-1",
    type: "loadCanvas",
    position: { x: 0, y: 0 },
    config: { ...config, ...overrides },
  });
  const layers = [
    { name: "Sun", path: "space:art/sun.png", scope: "space:art", id: SUN, when: "saved" as const },
    { name: "Sky", path: "space:sky.png", scope: "space:", id: "l_0000000b" },
  ];
  const picture = vi.fn();
  const withHost = (overrides: Partial<NodeExecutionContext> = {}) => {
    const base = context(overrides);
    return {
      ...base,
      access: { ...base.access, canvasLayers: vi.fn(async () => layers), canvasPicture: picture },
    };
  };
  const image = { type: "image" as const, ...inlineMedia("image/png", "R0lG") };

  beforeEach(() => {
    picture.mockReset();
    picture.mockResolvedValue({ kind: "image", mediaType: "image/png", data: PNG_BASE64 });
  });

  it("hands the host each wired value by its layer's id, and asks for no replaced image's scope", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const outputs = await NODE_EXECUTORS.loadCanvas(
      loadCanvasNode(),
      { [`${SUN}.image`]: image, [`${TITLE}.text`]: { type: "number", value: 4 } },
      withHost({ ensureCapability }),
    );
    expect(picture).toHaveBeenCalledWith("flow", "picture.flow.html", "art/poster.canvas.html", [
      { id: SUN, name: "Sun", image: inlineMedia("image/png", "R0lG") },
      { id: TITLE, name: "Title", text: "4" },
    ]);
    expect(ensureCapability.mock.calls.map(([capability]) => capability)).toEqual([
      { type: "readFile", path: "art/poster.canvas.html" },
      { type: "readLayers", path: "space:", layerOf: "space:art/poster.canvas.html" },
    ]);
    expect(requestFlowRead).not.toHaveBeenCalled();
    expect([outputs.name, outputs.width, outputs.path]).toEqual([
      { type: "text", value: "poster" },
      { type: "number", value: 2 },
      { type: "text", value: "/art/poster.canvas.html" },
    ]);
  });

  it("keeps the canvas dimensions on a refresh and never uses a preview for Run or Save", async () => {
    const canvasPreview = vi.fn(async () => ({
      picture: inlineMedia("image/png", "AAAA", { width: 960, height: 540 }),
      metadata: [{ key: "title", values: ["Poster"] }],
    }));
    const inputs = { [`${SUN}.image`]: image };
    const load = (flags: Partial<NodeExecutionContext>) =>
      NODE_EXECUTORS.loadCanvas(loadCanvasNode(), inputs, withHost({ canvasPreview, ...flags }));
    expect(await load({ refreshing: true })).toMatchObject({
      image: { width: 960, height: 540 },
      width: { value: 960 },
      height: { value: 540 },
      aspect_ratio: { value: "16:9" },
      properties: { value: { title: "Poster" } },
    });
    expect(picture).not.toHaveBeenCalled();
    for (const flags of [{}, { saving: true }]) {
      expect((await load(flags)).image).toMatchObject(inlineMedia("image/png", PNG_BASE64));
    }
    expect(canvasPreview).toHaveBeenCalledOnce();
    expect(picture).toHaveBeenCalledTimes(2);
  });

  it("still asks for a replaced image's LUT and stops if its scope is denied", async () => {
    const ensureCapability = vi.fn(async (capability: FlowCapabilityDeclaration) => capability.type !== "readLayers");
    const host = withHost({ ensureCapability });
    host.access.canvasLayers.mockResolvedValue([
      layers[0],
      { name: "Sun", path: "space:looks/warm.cube", scope: "space:looks", id: SUN },
    ]);
    await expect(NODE_EXECUTORS.loadCanvas(loadCanvasNode(), { [`${SUN}.image`]: image }, host)).rejects.toThrow(
      'Permission denied to draw the layers "Sun" of "art/poster.canvas.html" from "space:looks"',
    );
    expect(ensureCapability).toHaveBeenCalledWith({
      type: "readLayers",
      path: "space:looks",
      layerOf: "space:art/poster.canvas.html",
    });
    expect(picture).not.toHaveBeenCalled();
  });

  it("uses the font and mask instead of the snapshot for a 3D text replacement, including empty text", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const title = { name: "Title", id: TITLE };
    const host = withHost({ ensureCapability });
    const reads = [
      { ...title, path: "space:art/title.png", scope: "space:art", when: "saved" as const },
      { ...title, path: "space:masks/title.png", scope: "space:masks" },
      { ...title, path: "space:fonts/title.ttf", scope: "space:fonts", when: "replaced" as const },
    ];
    await NODE_EXECUTORS.loadCanvas(
      loadCanvasNode(),
      { [`${TITLE}.text`]: { type: "text", value: "" } },
      { ...host, access: { ...host.access, canvasLayers: async () => reads } },
    );
    expect(ensureCapability.mock.calls.map(([capability]) => capability)).toEqual([
      { type: "readFile", path: "art/poster.canvas.html" },
      { type: "readLayers", path: "space:masks", layerOf: "space:art/poster.canvas.html" },
      { type: "readLayers", path: "space:fonts", layerOf: "space:art/poster.canvas.html" },
    ]);
    expect(picture).toHaveBeenCalledWith("flow", "picture.flow.html", "art/poster.canvas.html", [
      { ...title, text: "" },
    ]);
  });

  it("reads the saved picture with no pin wired and gives an empty object for a canvas without properties", async () => {
    const outputs = await NODE_EXECUTORS.loadCanvas(loadCanvasNode(), {}, withHost());
    expect(outputs.properties).toEqual({ type: "object", value: {} });
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "picture.flow.html", "art/poster.canvas.html");
    expect(picture).not.toHaveBeenCalled();
  });

  it("fails on a pin it has no setting for, a value of the wrong type, or no canvas, drawing nothing", async () => {
    await expect(
      NODE_EXECUTORS.loadCanvas(loadCanvasNode(), { [`${TITLE}.color`]: { type: "text", value: "#fff" } }, withHost()),
    ).rejects.toThrow(`This version of Pragma has no "${TITLE}.color" pin on a Load Canvas`);
    await expect(
      NODE_EXECUTORS.loadCanvas(loadCanvasNode(), { [`${SUN}.image`]: { type: "text", value: "sun" } }, withHost()),
    ).rejects.toThrow('"Sun" takes an image, not a text');
    await expect(NODE_EXECUTORS.loadCanvas(loadCanvasNode({ canvasPath: "" }), {}, withHost())).rejects.toThrow(
      "Drag a canvas from the tree onto this node",
    );
    expect(picture).not.toHaveBeenCalled();
    expect(requestFlowRead).not.toHaveBeenCalled();
  });
});

// A clip goes on by reference (docs/flow.md's Ports and types): the run holds
// its facts and digest, and the host reads the bytes only where they're sent.
describe("the Load Video node", () => {
  const CLIP = {
    kind: "video",
    mediaType: "video/mp4",
    digest: "ab".repeat(32),
    width: 1920,
    height: 1080,
    duration: 5,
    frameRate: 25,
    variableFrameRate: false,
  };
  const videoNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "loadVideo-1",
    type: "loadVideo",
    position: { x: 0, y: 0 },
    config,
  });

  beforeEach(() => requestFlowRead.mockResolvedValue(CLIP));

  it("hands the clip on by reference, with its facts, from the root", async () => {
    const outputs = await NODE_EXECUTORS.loadVideo(videoNode({ videoPath: "shots/take.mp4" }), {}, context());
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "picture.flow.html", "shots/take.mp4");
    const facts = { width: 1920, height: 1080, duration: 5, frameRate: 25 };
    expect(outputs).toEqual({
      video: { type: "video", ...fileMedia("space:shots/take.mp4", CLIP.digest, "video/mp4", facts) },
      name: { type: "text", value: "take" },
      width: { type: "number", value: 1920 },
      height: { type: "number", value: 1080 },
      aspect_ratio: { type: "text", value: "16:9" },
      duration: { type: "number", value: 5 },
      fps: { type: "number", value: 25 },
      path: { type: "text", value: "/shots/take.mp4" },
    });
  });

  it("asks to read a library's clip on its rooted path, and names it there", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const outputs = await NODE_EXECUTORS.loadVideo(
      videoNode({ videoPath: "lib:footage/take.mov" }),
      {},
      context({ ensureCapability }),
    );
    expect(ensureCapability.mock.calls[0][0]).toEqual({ type: "readFile", path: "lib:footage/take.mov" });
    expect(outputs.video).toMatchObject({ type: "video", files: [{ path: "lib:footage/take.mov", id: CLIP.digest }] });
    expect(outputs.path).toEqual({ type: "text", value: "lib:footage/take.mov" });
  });

  it("takes a wired path in place of the stored one, asking for that file", async () => {
    const ensureCapability = vi.fn(async (_capability: FlowCapabilityDeclaration) => true);
    const wired = { path: { type: "text" as const, value: "shots/other.webm" } };
    const outputs = await NODE_EXECUTORS.loadVideo(
      videoNode({ videoPath: "shots/take.mp4" }),
      wired,
      context({ ensureCapability }),
    );
    expect(ensureCapability.mock.calls[0][0]).toEqual({
      type: "readFile",
      path: "space:shots/other.webm",
      wired: true,
    });
    expect(outputs.path).toEqual({ type: "text", value: "/shots/other.webm" });
  });

  it("leaves out each fact the clip's header doesn't give", async () => {
    requestFlowRead.mockResolvedValue({ ...CLIP, width: null, height: null, duration: null, frameRate: null });
    const outputs = await NODE_EXECUTORS.loadVideo(videoNode({ videoPath: "shots/take.mp4" }), {}, context());
    expect(Object.keys(outputs).sort()).toEqual(["name", "path", "video"]);
    expect(outputs.video).toEqual({
      type: "video",
      ...fileMedia("space:shots/take.mp4", CLIP.digest, "video/mp4"),
    });
  });

  it("fails a path that isn't a clip before anything is asked", async () => {
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.loadVideo(videoNode({ videoPath: "art/still.png" }), {}, context({ ensureCapability })),
    ).rejects.toThrow('"art/still.png" is not a video clip');
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("refuses to read on a denied grant", async () => {
    const denied = context({ ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.loadVideo(videoNode({ videoPath: "shots/take.mp4" }), {}, denied)).rejects.toThrow(
      /Permission denied/,
    );
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("fails with nothing picked, unless it's optional, when it gives nothing at all", async () => {
    await expect(NODE_EXECUTORS.loadVideo(videoNode({}), {}, context())).rejects.toThrow(/Drag a clip/);
    expect(await NODE_EXECUTORS.loadVideo(videoNode({ optional: "true" }), {}, context())).toEqual({});
    const emptyWire = { path: { type: "text" as const, value: "" } };
    expect(await NODE_EXECUTORS.loadVideo(videoNode({ optional: "true" }), emptyWire, context())).toEqual({});
  });
});

// A grant to read what the node then refuses would be a prompt for nothing.
describe("Load Image and Load Folder Image refuse a vector image", () => {
  it("fails a stored or wired SVG before anything is asked", async () => {
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.loadImage(loadImageNode("art/logo.svg"), {}, context({ ensureCapability })),
    ).rejects.toThrow('"art/logo.svg" is a vector image, not a raster image');
    const wired = { path: { type: "text" as const, value: "art/logo.svg" } };
    await expect(NODE_EXECUTORS.loadImage(loadImageNode(""), wired, context({ ensureCapability }))).rejects.toThrow(
      /is a vector image, not a raster image/,
    );
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  it("fails Load Folder Image's selected SVG the same way", async () => {
    const ensureCapability = vi.fn(async () => true);
    const node: FlowNodeInstance = {
      id: "loadFolderImage-1",
      type: "loadFolderImage",
      position: { x: 0, y: 0 },
      config: { folderPath: "art", imagePath: "art/logo.svg" },
    };
    await expect(NODE_EXECUTORS.loadFolderImage(node, {}, context({ ensureCapability }))).rejects.toThrow(
      '"art/logo.svg" is a vector image, not a raster image',
    );
    expect(ensureCapability).not.toHaveBeenCalled();
  });
});

describe("the Load Note executor's outputs", () => {
  function loadNoteNode(notePath: string): FlowNodeInstance {
    return { id: "loadNote-1", type: "loadNote", position: { x: 0, y: 0 }, config: { notePath } };
  }

  async function outputsFor(content: string, notePath = "scenes/opening.md") {
    requestFlowRead.mockResolvedValue({ kind: "text", content });
    return NODE_EXECUTORS.loadNote(loadNoteNode(notePath), {}, context());
  }

  it("splits the note into title, properties and body, alongside the raw file", async () => {
    const content = "---\nstatus: draft\ntags: [a, b]\n---\n# Opening\n\nINT. HOUSE\n";
    expect(await outputsFor(content)).toEqual({
      raw: { type: "text", value: content },
      title: { type: "text", value: "Opening" },
      properties: { type: "object", value: { status: "draft", tags: ["a", "b"] } },
      body: { type: "text", value: "INT. HOUSE\n" },
      path: { type: "text", value: "/scenes/opening.md" },
    });
  });

  it("falls back to the file name for the title, and an empty object for properties", async () => {
    const outputs = await outputsFor("Just prose.");
    expect(outputs.title).toEqual({ type: "text", value: "opening" });
    expect(outputs.properties).toEqual({ type: "object", value: {} });
    expect(outputs.body).toEqual({ type: "text", value: "Just prose." });
  });

  // `space:` is the root the path is written from, not part of the name.
  it("names a note or image at the space root by its file name alone", async () => {
    expect((await outputsFor("Just prose.", "space:ideas.md")).title).toEqual({ type: "text", value: "ideas" });
    requestFlowRead.mockResolvedValue({ kind: "image", mediaType: "image/png", data: PNG_BASE64 });
    const image = await NODE_EXECUTORS.loadImage(
      { id: "loadImage-1", type: "loadImage", position: { x: 0, y: 0 }, config: { imagePath: "space:door.png" } },
      {},
      context(),
    );
    expect(image.name).toEqual({ type: "text", value: "door" });
  });

  it("still reads a note whose frontmatter is not valid YAML", async () => {
    const outputs = await outputsFor("---\nkey: [unclosed\n---\n# Title\n\nbody");
    expect(outputs.properties).toEqual({ type: "object", value: {} });
    expect(outputs.title).toEqual({ type: "text", value: "Title" });
    expect(outputs.body).toEqual({ type: "text", value: "body" });
  });
});

describe("the document nodes", () => {
  const node = (type: string): FlowNodeInstance => ({ id: `${type}-1`, type, position: { x: 0, y: 0 }, config: {} });
  const bound = (selection: string) => ({
    path: "notes/draft.md",
    hasSelection: selection !== "",
    read: vi.fn(() => ({ content: "---\ntags: [a]\n---\n\n# Draft\n\nFirst line.\n", selection })),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
  });

  it("Current Document gives the note outputs plus the selection, behind readCurrentDocument", async () => {
    const document = bound("First");
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.currentDocument(
      node("currentDocument"),
      {},
      context({ document, ensureCapability }),
    );

    expect(ensureCapability).toHaveBeenCalledWith({ type: "readCurrentDocument" });
    expect(outputs.title).toEqual({ type: "text", value: "Draft" });
    expect(outputs.properties).toEqual({ type: "object", value: { tags: ["a"] } });
    expect(outputs.body).toEqual({ type: "text", value: "First line.\n" });
    expect(outputs.selection).toEqual({ type: "text", value: "First" });
    expect(outputs.has_selection).toEqual({ type: "boolean", value: true });
  });

  it("Current Document reads nothing when the grant is refused", async () => {
    const document = bound("");
    await expect(
      NODE_EXECUTORS.currentDocument(
        node("currentDocument"),
        {},
        context({ document, ensureCapability: async () => false }),
      ),
    ).rejects.toThrow("Permission denied");
    expect(document.read).not.toHaveBeenCalled();
  });

  it("both fail, naming why, when no document is bound", async () => {
    await expect(NODE_EXECUTORS.currentDocument(node("currentDocument"), {}, context())).rejects.toThrow(
      "Run this flow from a document's Tools tab",
    );
    await expect(
      NODE_EXECUTORS.replaceSelection(node("replaceSelection"), { text: { type: "text", value: "x" } }, context()),
    ).rejects.toThrow("Run this flow from a document's Tools tab");
  });

  it("Replace Selection hands its text to the document, and refuses an unconnected input", async () => {
    const document = bound("First");
    await NODE_EXECUTORS.replaceSelection(
      node("replaceSelection"),
      { text: { type: "text", value: "Opening" } },
      context({ document }),
    );
    expect(document.replaceSelection).toHaveBeenCalledWith(["Opening"]);

    await expect(NODE_EXECUTORS.replaceSelection(node("replaceSelection"), {}, context({ document }))).rejects.toThrow(
      "Nothing is connected",
    );
    expect(document.replaceSelection).toHaveBeenCalledTimes(1);
  });
});

describe("the Generate Options node", () => {
  const optionsNode = (count?: string): FlowNodeInstance => ({
    id: "opts-1",
    type: "generateOptions",
    position: { x: 0, y: 0 },
    config: count === undefined ? {} : { count },
  });
  const prompt = { prompt: { type: "text" as const, value: "Rhyme it" } };

  it("makes the host's options call and outputs the parsed list", async () => {
    const generateOptions = vi.fn(async () => ({ options: ["a", "b"], model: "m" }));
    const outputs = await NODE_EXECUTORS.generateOptions(
      optionsNode(),
      prompt,
      context({ access: { ...context().access, generateOptions } }),
    );
    expect(generateOptions).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ instruction: "Rhyme it", numOptions: 10 }),
      undefined,
    );
    expect(outputs.options).toEqual({ type: "object", value: ["a", "b"] });
  });

  it("reads its count, capped, and falls back to the default for one it can't read", async () => {
    const counts: number[] = [];
    const generateOptions = vi.fn(async (_kind, _path, body: { numOptions: number }) => {
      counts.push(body.numOptions);
      return { options: [], model: "m" };
    });
    const access = { ...context().access, generateOptions };
    for (const count of ["4", "99", "lots", "0"]) {
      await NODE_EXECUTORS.generateOptions(optionsNode(count), prompt, context({ access }));
    }
    expect(counts).toEqual([4, 20, 10, 10]);
  });
});

describe("the Generate Objects node", () => {
  const objectsNode = (count?: string): FlowNodeInstance => ({
    id: "objects-1",
    type: "generateObjects",
    position: { x: 0, y: 0 },
    config: count === undefined ? {} : { count },
  });
  const prompt = { prompt: { type: "text" as const, value: "List the shots" } };

  it("makes the host's objects call and outputs the parsed records", async () => {
    const objects = [{ name: "111A", duration: 4 }];
    const generateObjects = vi.fn(async () => ({ objects, model: "m" }));
    const outputs = await NODE_EXECUTORS.generateObjects(
      objectsNode(),
      prompt,
      context({ access: { ...context().access, generateObjects } }),
    );
    expect(generateObjects).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ instruction: "List the shots" }),
      undefined,
    );
    expect(outputs.objects).toEqual({ type: "object", value: objects });
  });

  it("asks for no count when blank or unreadable, and caps one it reads", async () => {
    const counts: (number | undefined)[] = [];
    const generateObjects = vi.fn(async (_kind, _path, body: { numObjects?: number }) => {
      counts.push(body.numObjects);
      return { objects: [], model: "m" };
    });
    const access = { ...context().access, generateObjects };
    for (const count of [undefined, "", "4", "500", "lots", "0"]) {
      await NODE_EXECUTORS.generateObjects(objectsNode(count), prompt, context({ access }));
    }
    expect(counts).toEqual([undefined, undefined, 4, 100, undefined, undefined]);
  });

  it("asks for the generateText grant before anything is sent", async () => {
    const generateObjects = vi.fn();
    const ensureCapability = vi.fn(async () => false);
    await expect(
      NODE_EXECUTORS.generateObjects(
        objectsNode(),
        prompt,
        context({ ensureCapability, access: { ...context().access, generateObjects } }),
      ),
    ).rejects.toThrow("Permission denied to run an AI generation");
    expect(ensureCapability).toHaveBeenCalledWith({ type: "generateText" });
    expect(generateObjects).not.toHaveBeenCalled();
  });
});

describe("Replace Selection's options", () => {
  const replaceNode: FlowNodeInstance = {
    id: "replace-1",
    type: "replaceSelection",
    position: { x: 0, y: 0 },
    config: {},
  };
  const document = () => ({
    path: "song.md",
    hasSelection: true,
    read: vi.fn(),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
  });

  it("proposes a list as alternatives, and prefers it over text", async () => {
    const bound = document();
    await NODE_EXECUTORS.replaceSelection(
      replaceNode,
      { options: { type: "object", value: ["a", "b"] }, text: { type: "text", value: "c" } },
      context({ document: bound }),
    );
    expect(bound.replaceSelection).toHaveBeenCalledWith(["a", "b"]);
  });

  it("refuses options that aren't a list of text", async () => {
    for (const value of [[], ["a", 2], { a: "b" }, "a"]) {
      await expect(
        NODE_EXECUTORS.replaceSelection(
          replaceNode,
          { options: { type: "object", value } },
          context({ document: document() }),
        ),
      ).rejects.toThrow("isn't a list of text");
    }
  });
});

describe("Current Document's Require a selection", () => {
  const docNode = (requireSelection: boolean): FlowNodeInstance => ({
    id: "doc-1",
    type: "currentDocument",
    position: { x: 0, y: 0 },
    config: requireSelection ? { requireSelection: "true" } : {},
  });
  const unselected = () => ({
    path: "song.md",
    hasSelection: false,
    read: vi.fn(() => ({ content: "a line\n", selection: "" })),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
  });

  it("refuses a run with nothing selected, before asking for the grant or reading", async () => {
    const bound = unselected();
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.currentDocument(docNode(true), {}, context({ document: bound, ensureCapability })),
    ).rejects.toThrow("Select some text first");
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(bound.read).not.toHaveBeenCalled();
  });

  it("reads as usual without it", async () => {
    const outputs = await NODE_EXECUTORS.currentDocument(docNode(false), {}, context({ document: unselected() }));
    expect(outputs.has_selection).toEqual({ type: "boolean", value: false });
  });
});

describe("the Get Field node", () => {
  const getFieldNode = (config: Record<string, string>): FlowNodeInstance => ({
    id: "getField-1",
    type: "getField",
    position: { x: 0, y: 0 },
    config,
  });
  const record = (value: unknown) => ({ object: { type: "object" as const, value } });
  const run = (key: string, value: unknown) =>
    NODE_EXECUTORS.getField(getFieldNode({ field1Key: key }), record(value), context());

  it("outputs each slot's field as text on that slot's pin, matching keys exactly", async () => {
    const row = { Name: "Clubasic", Voice: "Dry, curious", Rank: 3 };
    const outputs = await NODE_EXECUTORS.getField(
      getFieldNode({ field1Key: "Voice", field3Key: "Rank" }),
      record(row),
      context(),
    );
    expect(outputs).toEqual({
      field_1: { type: "text", value: "Dry, curious" },
      field_3: { type: "text", value: "3" },
    });
    await expect(run("voice", { Voice: "Dry" })).rejects.toThrow('No field "voice" (it has Voice)');
  });

  it("skips a slot with no key, but fails when no slot has one", async () => {
    const outputs = await NODE_EXECUTORS.getField(
      getFieldNode({ field1Key: "", field2Key: "Name" }),
      record({ Name: "A" }),
      context(),
    );
    expect(Object.keys(outputs)).toEqual(["field_2"]);
    await expect(run(" ", { Name: "A" })).rejects.toThrow("Choose a field to read");
  });

  it("fails on a missing field rather than reading it as empty, naming what's there", async () => {
    await expect(run("Tone", { Name: "A", Voice: "B" })).rejects.toThrow('No field "Tone" (it has Name, Voice)');
    await expect(run("Voice", {})).rejects.toThrow('No field "Voice" (its input is empty)');
    // Inherited properties aren't fields.
    await expect(run("toString", { Name: "A" })).rejects.toThrow('No field "toString"');
  });

  it("fails on an input that isn't a record, and on a field that isn't a single value", async () => {
    await expect(run("0", ["a", "b"])).rejects.toThrow("Its object input isn't a record of fields");
    await expect(run("design", { design: { illustrated: "true" } })).rejects.toThrow(
      'Field "design" is a group of fields, not a single value',
    );
    await expect(run("tags", { tags: ["a"] })).rejects.toThrow('Field "tags" is a list, not a single value');
    await expect(NODE_EXECUTORS.getField(getFieldNode({ field1Key: "Voice" }), {}, context())).rejects.toThrow(
      "Nothing is connected to its object input",
    );
  });
});

describe("Load Row's pick", () => {
  const loadRow = (selectedValue: string) =>
    NODE_EXECUTORS.loadRow(
      {
        id: "loadRow-1",
        type: "loadRow",
        position: { x: 0, y: 0 },
        config: { tablePath: "t.table.html", selectedValue },
      },
      {},
      context(),
    );

  beforeEach(() => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [
        { id: "scene", label: "Scene", type: "text" },
        { id: "takes", label: "Takes", type: "integer" },
      ],
      rows: [{ id: "r1", values: { scene: "One", takes: "3" } }],
    });
  });

  it("gives the picked row, keyed by column id, read at its place", async () => {
    const outputs = await loadRow("One");
    expect(outputs.row).toEqual({ type: "object", value: { scene: "One", takes: "3" } });
    expect(outputs.selected).toEqual({ type: "text", value: "One" });
    expect(rowPlace(outputs.row.type === "object" && outputs.row.value)).toEqual({
      table: "space:t.table.html",
      index: 0,
      id: "r1",
    });
  });

  it("gives an empty row when nothing is picked", async () => {
    expect((await loadRow("")).row).toEqual({ type: "object", value: {} });
  });

  // An empty row would run every downstream node on nothing, and say nothing.
  it("fails on a pick the table no longer has", async () => {
    await expect(loadRow("Two")).rejects.toThrow('"t.table.html" no longer has a row "Two"');
  });
});

describe("Load Random Row's pick", () => {
  const pick = (overrides: Partial<NodeExecutionContext> = {}, weightColumn?: string) =>
    NODE_EXECUTORS.loadRandomRow(
      {
        id: "random-1",
        type: "loadRandomRow",
        position: { x: 0, y: 0 },
        config: { tablePath: "t.table.html", ...(weightColumn ? { weightColumn } : {}) },
      },
      {},
      context(overrides),
    );
  const picked = async (overrides: Partial<NodeExecutionContext> = {}, weightColumn?: string) =>
    (await pick(overrides, weightColumn)).selected;

  beforeEach(() => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [
        { id: "scene", label: "Scene", type: "text" },
        { id: "weight", label: "Weight", type: "integer" },
      ],
      rows: [
        { id: "r1", values: { scene: "One", weight: "1" } },
        { id: "r2", values: { scene: "Two", weight: "" } },
      ],
    });
    vi.spyOn(Math, "random").mockReturnValue(0);
  });
  afterEach(() => {
    vi.mocked(Math.random).mockRestore();
  });

  // A new image keeps its prompt: the row is read again, the pick kept.
  it("keeps the row it picked last in a Generate's run and a refresh, read afresh", async () => {
    const lastRow = () => ({ table: "space:t.table.html", index: 1, id: "r2" });
    expect(await picked({ lastRow })).toEqual({ type: "text", value: "One" });
    expect(await picked({ lastRow, regenerating: "image-2" })).toEqual({ type: "text", value: "Two" });
    expect(await picked({ lastRow, refreshing: true })).toEqual({ type: "text", value: "Two" });
    expect(await picked({ lastRow, saving: true })).toEqual({ type: "text", value: "Two" });
  });

  it("keeps a picked row's table index when weighting skips earlier rows", async () => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [
        { id: "scene", label: "Scene", type: "text" },
        { id: "weight", label: "Weight", type: "integer" },
      ],
      rows: [
        { values: { scene: "One", weight: "0" } },
        { values: { scene: "Two", weight: "1" } },
        { values: { scene: "Three", weight: "2" } },
      ],
    });
    const lastRow = () => ({ table: "space:t.table.html", index: 2 });
    const outputs = await pick({ lastRow, regenerating: "image-2" }, "weight");
    expect(outputs.selected).toEqual({ type: "text", value: "Three" });
    expect(rowPlace(outputs.row.type === "object" && outputs.row.value)).toEqual(lastRow());
  });

  it("picks again when the row is gone, out of the pool, or from another Table", async () => {
    const generate = (place: { table: string; index: number; id?: string }) => ({
      lastRow: () => place,
      regenerating: "image-2",
    });
    expect(await picked(generate({ table: "space:t.table.html", index: 2, id: "r9" }))).toEqual({
      type: "text",
      value: "One",
    });
    expect(await picked(generate({ table: "space:t.table.html", index: 1, id: "r2" }), "weight")).toEqual({
      type: "text",
      value: "One",
    });
    expect(await picked(generate({ table: "space:other.table.html", index: 1, id: "r2" }))).toEqual({
      type: "text",
      value: "One",
    });
  });
});

describe("Load Table and Chart", () => {
  const node = (type: string, config: Record<string, string>): FlowNodeInstance => ({
    id: `${type}-1`,
    type,
    position: { x: 0, y: 0 },
    config,
  });
  const rows = (value: unknown) => ({ rows: { type: "object" as const, value } });
  const chart = (config: Record<string, string>, value: unknown) =>
    NODE_EXECUTORS.chart(node("chart", config), rows(value), context());

  it("loads every row keyed by column id, as Load Row keys its one row", async () => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [
        { id: "scene", label: "Scene", type: "text" },
        { id: "takes", label: "Takes", type: "integer" },
      ],
      rows: [
        { id: "r1", values: { scene: "One", takes: "3" } },
        { id: "r2", values: { scene: "Two" } },
      ],
    });
    const outputs = await NODE_EXECUTORS.loadTableRows(
      node("loadTableRows", { tablePath: "takes.table.html" }),
      {},
      context(),
    );
    expect(outputs.rows).toEqual({
      type: "object",
      value: [
        { scene: "One", takes: "3" },
        { scene: "Two", takes: "" },
      ],
    });
    expect(requestFlowRead).toHaveBeenCalledWith("flow", "picture.flow.html", "takes.table.html");
    const handed = outputs.rows.type === "object" ? (outputs.rows.value as object[]) : [];
    expect(handed.map(rowPlace)).toEqual([
      { table: "space:takes.table.html", index: 0, id: "r1" },
      { table: "space:takes.table.html", index: 1, id: "r2" },
    ]);
  });

  it("keeps only unique row ids without scanning the table for every row", async () => {
    let reads = 0;
    const ids = ["copy", undefined, ...Array.from({ length: 64 }, (_, index) => `r${index}`), "copy"];
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [{ id: "scene", label: "Scene", type: "text" }],
      rows: ids.map((id, index) => ({
        get id() {
          reads++;
          return id;
        },
        values: { scene: String(index) },
      })),
    });
    const outputs = await NODE_EXECUTORS.loadTableRows(
      node("loadTableRows", { tablePath: "takes.table.html" }),
      {},
      context(),
    );
    const handed = outputs.rows.type === "object" ? (outputs.rows.value as object[]) : [];
    expect(handed.map(rowPlace)).toEqual(
      ids.map((id, index) => ({ table: "space:takes.table.html", index, ...(id && id !== "copy" ? { id } : {}) })),
    );
    expect(reads).toBeLessThanOrEqual(ids.length * 4);
  });

  // A Table names a file from its own folder; a node hands it on from the
  // root, so it names the same file wherever it is wired.
  it("hands on a media or path value from the root, and one that names nothing as written", async () => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [
        { id: "still", label: "Still", type: "media" },
        { id: "refs", label: "Refs", type: "path" },
        { id: "note", label: "Note", type: "text" },
      ],
      rows: [
        { values: { still: "stills/a%20b.png", refs: "../refs/", note: "stills/a.png" } },
        { values: { still: "lib:footage/x.png", refs: "../../../x.md", note: "" } },
      ],
    });
    const outputs = await NODE_EXECUTORS.loadTableRows(
      node("loadTableRows", { tablePath: "shots/log.table.html" }),
      {},
      context({ flowPath: "film/picture.flow.html" }),
    );
    expect(outputs.rows).toEqual({
      type: "object",
      value: [
        { still: "/film/shots/stills/a b.png", refs: "/film/refs/", note: "stills/a.png" },
        { still: "lib:footage/x.png", refs: "../../../x.md", note: "" },
      ],
    });
  });

  it("hands a picked row's path on from the root", async () => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [{ id: "ref", label: "Ref", type: "path" }],
      rows: [{ values: { ref: "a.md" } }],
    });
    const picked = await NODE_EXECUTORS.loadRow(
      node("loadRow", { tablePath: "shots/log.table.html", selectedValue: "a.md" }),
      {},
      context({ flowPath: "film/picture.flow.html" }),
    );
    expect(picked).toEqual({
      selected: { type: "text", value: "/film/shots/a.md" },
      row: { type: "object", value: { ref: "/film/shots/a.md" } },
      path: { type: "text", value: "/film/shots/log.table.html" },
    });
  });

  it("loads no rows, rather than failing, before a table is chosen", async () => {
    const outputs = await NODE_EXECUTORS.loadTableRows(node("loadTableRows", {}), {}, context());
    expect(outputs.rows).toEqual({ type: "object", value: [] });
    expect(requestFlowRead).not.toHaveBeenCalled();
  });

  describe("loadClass", () => {
    const loadClass = (config: Record<string, unknown>): FlowNodeInstance => ({
      id: "loadClass-1",
      type: "loadClass",
      position: { x: 0, y: 0 },
      config,
    });
    const frostbite = { scene: "145", "file.name": "frostbite", "file.path": "/characters/Lina/frostbite.md" };
    const answer = { rows: [frostbite], matched: 2, fields: [], types: [], keys: [] };

    it("asks for the Class, sends the query with a wired value in place of the typed one, and hands on the first row", async () => {
      const classRows = vi.fn(async () => answer);
      const ensureCapability = vi.fn(async () => true);
      const base = context();
      const outputs = await NODE_EXECUTORS.loadClass(
        loadClass({
          classPath: "tools/world-elements.class.html",
          filters: [
            { id: 1, property: "file.folder", test: "within", values: ["characters/Lina"] },
            { id: 2, property: "scene", test: "at-most", values: ["100"] },
            { id: 3, property: "mood", test: "is", values: [] },
          ],
          sortBy: "scene",
          sortOrder: "desc",
          limit: "1",
        }),
        { filter_2: { type: "text", value: " 160 " }, filter_3: { type: "text", value: "calm, cold ," } },
        context({ ensureCapability, access: { ...base.access, classRows } }),
      );
      expect(ensureCapability).toHaveBeenCalledWith({ type: "readClass", path: "tools/world-elements.class.html" });
      expect(classRows).toHaveBeenCalledWith("flow", "picture.flow.html", "tools/world-elements.class.html", {
        filters: [
          { property: "file.folder", test: "within", values: ["characters/Lina"] },
          { property: "scene", test: "at-most", values: ["160"] },
          { property: "mood", test: "is", values: ["calm", "cold"] },
        ],
        sort: { property: "scene", order: "desc" },
        limit: 1,
      });
      expect(outputs).toEqual({
        rows: { type: "object", value: [frostbite] },
        row: { type: "object", value: frostbite },
        path: { type: "text", value: "/characters/Lina/frostbite.md" },
        count: { type: "number", value: 2 },
      });
    });

    // Left out, the line would let every row pass, and the run hand on the
    // wrong one with nothing said.
    it("fails on a comparison wired to anything but one number or date, before it reads the Class", async () => {
      const classRows = vi.fn(async () => answer);
      const run = (value: string, line: object = {}) =>
        NODE_EXECUTORS.loadClass(
          loadClass({
            classPath: "world.class.html",
            filters: [{ id: 1, property: "scene", test: "at-most", values: ["100"], ...line }],
          }),
          { filter_1: { type: "text", value } },
          context({ access: { ...context().access, classRows } }),
        );
      for (const [value, said] of [
        ["", "blank text"],
        [" \n", "blank text"],
        ["Scene 160", '"Scene 160"'],
        ["1,000", '"1,000"'],
        ["160, 90", '"160, 90"'],
      ]) {
        await expect(run(value)).rejects.toThrow(`The "scene" filter needs one number or date, not ${said}`);
      }
      expect(classRows).not.toHaveBeenCalled();
      await run("", { property: " " });
      await run("2026-12-23", { test: "below" });
      expect(classRows).toHaveBeenLastCalledWith("flow", "picture.flow.html", "world.class.html", {
        filters: [{ property: "scene", test: "below", values: ["2026-12-23"] }],
      });
    });

    it("hands on empties, never a failure, when nothing matches or no Class is chosen", async () => {
      const classRows = vi.fn(async () => ({ ...answer, rows: [], matched: 0 }));
      const base = context();
      const empty = {
        rows: { type: "object", value: [] },
        row: { type: "object", value: {} },
        path: { type: "text", value: "" },
        count: { type: "number", value: 0 },
      };
      expect(
        await NODE_EXECUTORS.loadClass(
          loadClass({ classPath: "c.class.html" }),
          {},
          context({ access: { ...base.access, classRows } }),
        ),
      ).toEqual(empty);
      classRows.mockClear();
      expect(
        await NODE_EXECUTORS.loadClass(loadClass({}), {}, context({ access: { ...base.access, classRows } })),
      ).toEqual(empty);
      expect(classRows).not.toHaveBeenCalled();
    });

    it("asks for a wired Class as wired, and reads nothing when refused", async () => {
      const classRows = vi.fn(async () => answer);
      const ensureCapability = vi.fn(async () => false);
      const base = context();
      await expect(
        NODE_EXECUTORS.loadClass(
          loadClass({ classPath: "stored.class.html" }),
          { path: { type: "text", value: "/tools/wired.class.html" } },
          context({ ensureCapability, access: { ...base.access, classRows } }),
        ),
      ).rejects.toThrow('Permission denied to read "space:tools/wired.class.html"');
      expect(ensureCapability).toHaveBeenCalledWith({
        type: "readClass",
        path: "space:tools/wired.class.html",
        wired: true,
      });
      expect(classRows).not.toHaveBeenCalled();
    });
  });

  describe("matchRows", () => {
    const match = (value: unknown, config: Record<string, string> = {}, inputs: Record<string, PortValue> = {}) =>
      NODE_EXECUTORS.matchRows(
        node("matchRows", { text: "early", column: "source", ...config }),
        { ...rows(value), ...inputs },
        context(),
      );
    const empty = {
      ...rows([]),
      top_row: { type: "object", value: {} },
      top_score: { type: "number", value: 0 },
      count: { type: "number", value: 0 },
    };

    it("ranks exact, inserted, deleted and substituted text, preserving ties and counting beyond the limit", async () => {
      const input = [
        { source: "earl" },
        { source: "later" },
        { source: "nearly" },
        { source: "early", translation: "temprano", score: 2 },
        { source: "Early" },
      ];
      const top = { ...input[3], match_score: 100 };
      const result = await match(input);
      expect(result).toEqual({
        ...rows([top, { source: "nearly", match_score: 83 }, { source: "earl", match_score: 80 }]),
        top_row: { type: "object", value: top },
        top_score: { type: "number", value: 100 },
        count: { type: "number", value: 4 },
      });
      expect(input[3]).not.toHaveProperty("match_score");
      const fields = await NODE_EXECUTORS.getField(
        node("getField", { field1Key: "match_score" }),
        { object: result.top_row },
        context(),
      );
      expect(fields.field_1).toEqual({ type: "text", value: "100" });
    });

    it("uses the wired column id, trimmed text, zero threshold and limit over the stored settings", async () => {
      const result = await match(
        [{ other: 4 }, { other: 5 }],
        { min_score: "100", limit: "8" },
        {
          column: { type: "text", value: "other" },
          text: { type: "text", value: " 5 " },
          min_score: { type: "number", value: 0 },
          limit: { type: "number", value: 1 },
        },
      );
      expect(result.rows).toEqual(rows([{ other: 5, match_score: 100 }]).rows);
      expect(result.count).toEqual({ type: "number", value: 2 });
    });

    it("rounds at the threshold in code points and reserves 100 for an exact match", async () => {
      expect((await match([{ source: "🌿abcdefg" }], { text: "🌷abcdefg", min_score: "88" })).top_score).toEqual({
        type: "number",
        value: 88,
      });
      const text = "a".repeat(300);
      const input = [{ source: `${text}b` }];
      expect((await match(input, { text })).top_score).toEqual({ type: "number", value: 99 });
      expect(await match(input, { text, min_score: "100" })).toEqual(empty);
    });

    it("can rule out long unrelated text without losing a nearby passage", async () => {
      const text = "word ".repeat(2_000).trim();
      const near = `Word ${text.slice(5)}`;
      const result = await match([{ source: "test ".repeat(2_000) }, { source: near }], { text });
      expect(result.rows).toEqual(rows([{ source: near, match_score: 99 }]).rows);
    });

    it("gives empty outputs for no rows, no qualifying matches, or a blank query even over stored text", async () => {
      expect(await match([], { column: "" })).toEqual(empty);
      expect(await match([{ source: "late" }], { min_score: "", limit: "" })).toEqual(empty);
      expect(await match([{ source: "early" }], { min_score: "0" }, { text: { type: "text", value: "" } })).toEqual(
        empty,
      );
    });

    it("refuses malformed rows, missing or nested fields, and a score key already in use anywhere", async () => {
      for (const input of [{}, [null], ["early"], [[]]]) await expect(match(input)).rejects.toThrow("list of rows");
      await expect(match([{ source: "early" }, { name: "late" }])).rejects.toThrow('No column "source"');
      await expect(match([{}], { column: "toString" })).rejects.toThrow('No column "toString"');
      await expect(match([{ source: ["early"] }])).rejects.toThrow("not a single value");
      await expect(match([{ source: "early" }], {}, { column: { type: "text", value: "" } })).rejects.toThrow(
        "Choose the column",
      );
      await expect(match([{ source: "early" }, { source: "late", match_score: 2 }], { limit: "1" })).rejects.toThrow(
        "match_score",
      );
    });

    it("rejects an invalid threshold or limit on the card or wire", async () => {
      for (const [key, values] of [
        ["min_score", [-1, 101, 0.5, Number.NaN]],
        ["limit", [0, 2.1, Number.MAX_SAFE_INTEGER + 1]],
      ] as const) {
        for (const value of values) {
          await expect(match([], { [key]: String(value) })).rejects.toThrow(key);
          await expect(match([], {}, { [key]: { type: "number", value } })).rejects.toThrow(key);
        }
      }
    });
  });

  describe("matchDocuments", () => {
    const matchDocuments = (config: Record<string, unknown>): FlowNodeInstance => ({
      id: "matchDocuments-1",
      type: "matchDocuments",
      position: { x: 0, y: 0 },
      config,
    });
    const answer = {
      documents: [
        { name: "LINA", path: "/story/world/characters/Lina.md" },
        { name: "Vostok Station", path: "/story/world/places/Vostok Station.table.html" },
      ],
    };

    it("asks for the folder, sends the typed text with its dates filled, and hands on each document as a record", async () => {
      const found = vi.fn(async () => answer);
      const ensureCapability = vi.fn(async () => true);
      const base = context();
      const outputs = await NODE_EXECUTORS.matchDocuments(
        matchDocuments({ folderPath: "story/world", text: "LINA at Vostok Station, {{$date}}" }),
        {},
        context({ ensureCapability, access: { ...base.access, matchDocuments: found } }),
      );
      expect(ensureCapability).toHaveBeenCalledWith({ type: "readDocuments", path: "story/world" });
      expect(found).toHaveBeenCalledWith(
        "flow",
        "picture.flow.html",
        "story/world",
        "LINA at Vostok Station, 2026-11-09",
      );
      expect(outputs).toEqual({
        documents: {
          type: "object",
          value: [
            { name: "LINA", "file.name": "Lina", "file.kind": "Note", "file.path": "/story/world/characters/Lina.md" },
            {
              name: "Vostok Station",
              "file.name": "Vostok Station",
              "file.kind": "Table",
              "file.path": "/story/world/places/Vostok Station.table.html",
            },
          ],
        },
        count: { type: "number", value: 2 },
      });
    });

    it("asks for a wired folder as wired, and matches nothing when refused", async () => {
      const found = vi.fn(async () => answer);
      const ensureCapability = vi.fn(async () => false);
      const base = context();
      await expect(
        NODE_EXECUTORS.matchDocuments(
          matchDocuments({ folderPath: "stored" }),
          { folder: { type: "text", value: "/story/world/" }, text: { type: "text", value: "Lina" } },
          context({ ensureCapability, access: { ...base.access, matchDocuments: found } }),
        ),
      ).rejects.toThrow('Permission denied to read the documents under "space:story/world"');
      expect(ensureCapability).toHaveBeenCalledWith({
        type: "readDocuments",
        path: "space:story/world",
        wired: true,
      });
      expect(found).not.toHaveBeenCalled();
    });

    it("fails with no folder, dragged or wired", async () => {
      await expect(NODE_EXECUTORS.matchDocuments(matchDocuments({}), {}, context())).rejects.toThrow(
        "Drag the folder to match in onto this node",
      );
      await expect(
        NODE_EXECUTORS.matchDocuments(matchDocuments({}), { folder: { type: "text", value: " " } }, context()),
      ).rejects.toThrow("Nothing reached its folder input");
    });
  });

  describe("resolveReferences", () => {
    const node = (config: Record<string, unknown> = {}): FlowNodeInstance => ({
      id: "refs",
      type: "resolveReferences",
      position: { x: 0, y: 0 },
      config: { folderPath: "world", text: "Lina", ...config },
    });
    function setup(body: string, allow = true) {
      const referenceNotes = vi.fn(
        async (): Promise<ReferenceSelection> => ({
          fields: [],
          types: [],
          keys: [],
          notes: [{ name: "Lina", path: "/world/Lina.md", body, children: [] }],
        }),
      );
      const ensureCapabilities = vi.fn(async () => allow);
      const ctx = context({ access: { ...context().access, referenceNotes }, ensureCapabilities });
      return { ctx, referenceNotes, ensureCapabilities };
    }

    it("uses wired filters, defaults to one child per entity and fills only the template's own fields", async () => {
      const { ctx, referenceNotes, ensureCapabilities } = setup(
        "![Face](a.png) ![Also face](/world/a.png) ![Outfit](b.png)",
      );
      const text = "Lina {{notes}}";
      const result = await NODE_EXECUTORS.resolveReferences(
        node({
          includeChildren: true,
          filters: [
            { id: 2, property: "scene", test: "at-most", values: ["99"] },
            { id: 5, property: "outfit", test: "is", values: [] },
            { id: 7, property: "status", test: "is", values: ["Approved"] },
          ],
          sortBy: "scene",
          sortOrder: "desc",
        }),
        {
          text: { type: "text", value: text },
          filter_2: { type: "text", value: "160" },
          filter_5: { type: "text", value: "Formal, Suit, " },
          template: { type: "text", value: "{{$date}} · {{at}} · {{text}}\n{{media}}" },
        },
        ctx,
      );
      expect(referenceNotes).toHaveBeenCalledWith("flow", "picture.flow.html", "refs", {
        text,
        children: {
          filters: [
            { property: "scene", test: "at-most", values: ["160"] },
            { property: "outfit", test: "is", values: ["Formal", "Suit"] },
            { property: "status", test: "is", values: ["Approved"] },
          ],
          sort: { property: "scene", order: "desc" },
          limit: 1,
        },
      });
      expect(ensureCapabilities).toHaveBeenCalledTimes(1);
      expect(ensureCapabilities).toHaveBeenCalledWith([
        { type: "readFile", path: "/world/a.png" },
        { type: "readFile", path: "/world/b.png" },
      ]);
      expect(result.prompt).toMatchObject({
        type: "prompt",
        text: "2026-11-09 · {{at}} · Lina {{notes}}\n- Lina: @image_1 Lina, Face\n\n- Lina: @image_2 Lina, Outfit",
      });
      expect(requestFlowRead).toHaveBeenCalledTimes(2);
    });

    it("includes filenames on request without changing the captions or attached pictures", async () => {
      const { ctx } = setup(
        '![Lina, now: face](face.png) ![Costume](a.jpg) ![IMG_4042](IMG_4042.png) <img alt="b.png" src="b.png">',
      );
      const inputs = { template: { type: "text" as const, value: "{{media}}" } };
      const clean = await NODE_EXECUTORS.resolveReferences(node(), inputs, ctx);
      const labeled = await NODE_EXECUTORS.resolveReferences(
        node(),
        {
          ...inputs,
          format: { type: "text", value: "{{label}} = [{{filename}}] {{description}}" },
        },
        ctx,
      );
      expect(clean.prompt).toMatchObject({
        type: "prompt",
        text: "- Lina: @image_1 Lina, now: face\n\n- Lina: @image_2 Lina, Costume\n\n- Lina: @image_3 Lina\n\n- Lina: @image_4 Lina",
      });
      expect(labeled.prompt).toMatchObject({ text: expect.stringContaining("@image_2 = [a.jpg] Lina, Costume") });
      expect(clean.media).toEqual(labeled.media);
      expect(clean.media).toMatchObject({
        value: expect.arrayContaining([expect.objectContaining({ filename: "IMG_4042.png", caption: "IMG_4042" })]),
      });
      if (clean.prompt.type !== "prompt" || labeled.prompt.type !== "prompt") throw new Error("Expected prompts");
      expect(clean.prompt.images).toEqual(labeled.prompt.images);
    });

    it("numbers entries per media type while keeping the note's order in the ledger", async () => {
      const { ctx } = setup("![Voice](a.mp3) ![Turn](b.mp4) ![Song](c.wav) ![Face](d.png)");
      requestFlowRead
        .mockResolvedValueOnce({ kind: "audio", mediaType: "audio/mpeg", digest: "a".repeat(64) })
        .mockResolvedValueOnce({ kind: "video", mediaType: "video/mp4", digest: "b".repeat(64) })
        .mockResolvedValueOnce({ kind: "audio", mediaType: "audio/wav", digest: "c".repeat(64) });
      const { prompt } = await NODE_EXECUTORS.resolveReferences(
        node(),
        {
          template: { type: "text", value: "{{media}}" },
          format: { type: "text", value: "{{label}} {{description}}" },
        },
        ctx,
      );
      expect(prompt).toMatchObject({
        text: ["@audio_1 Lina, Voice", "@video_1 Lina, Turn", "@audio_2 Lina, Song", "@image_1 Lina, Face"].join(
          "\n\n",
        ),
      });
    });

    it("runs the format field as typed, its default once emptied, and a wired format even when empty", async () => {
      const { ctx } = setup("![Face](a.png)");
      const run = (config: Record<string, unknown>, wired?: string) =>
        NODE_EXECUTORS.resolveReferences(
          node(config),
          {
            template: { type: "text", value: "{{media}}" },
            ...(wired === undefined ? {} : { format: { type: "text" as const, value: wired } }),
          },
          ctx,
        );
      expect((await run({ format: "{{label}}: {{filename}}" })).prompt).toMatchObject({
        text: "@image_1: a.png",
      });
      expect((await run({ format: "" })).prompt).toMatchObject({ text: "- Lina: @image_1 Lina, Face" });
      expect((await run({ format: "{{label}}" }, "")).prompt).toMatchObject({ text: "" });
    });

    it("numbers each entity's media then its variants', once per path, keeping the original notes", async () => {
      const { ctx, referenceNotes } = setup("");
      const notes = [
        {
          name: "Lina",
          path: "/Lina.md",
          body: "![Face {{text}}](face.jpg)",
          children: [
            { name: "150", path: "/Lina/150.md", body: "![Coat](look.jpg)", properties: { scene: "150" } },
            { name: "90", path: "/Lina/90.md", body: "![](look.jpg) ![Hat](hat.jpg)", properties: { scene: "90" } },
          ],
        },
        { name: "Rory", path: "/Rory.md", body: "![](sheet.jpg)", children: [] },
      ];
      referenceNotes.mockResolvedValueOnce({ fields: [], types: [], keys: [], notes });
      const {
        prompt,
        media,
        notes: output,
      } = await NODE_EXECUTORS.resolveReferences(
        node({ includeChildren: true, limit: "2", text: "Lina and Rory" }),
        {
          format: {
            type: "text",
            value: "{{label}} {{name}} ({{caption}}) {{filename}} | {{type}} {{index}} {{state}} {{path}} {{note}}",
          },
        },
        ctx,
      );
      expect(output).toEqual({ type: "object", value: notes });
      expect(media).toMatchObject({
        value: [
          { note: "/Lina.md", path: "/face.jpg" },
          { note: "/Lina/150.md", path: "/Lina/look.jpg" },
          { note: "/Lina/90.md", path: "/Lina/hat.jpg" },
          { note: "/Rory.md", path: "/sheet.jpg" },
        ],
      });
      expect(prompt).toMatchObject({
        text: [
          "# Entities",
          "",
          "@image_1 Lina (Face {{text}}) face.jpg | {{type}} {{index}} {{state}} {{path}} {{note}}",
          "@image_2 Lina (Coat) look.jpg | {{type}} {{index}} {{state}} {{path}} {{note}}",
          "@image_3 Lina (Hat) hat.jpg | {{type}} {{index}} {{state}} {{path}} {{note}}",
          "@image_4 Rory () sheet.jpg | {{type}} {{index}} {{state}} {{path}} {{note}}",
          "",
          "# Prompt",
          "",
          "Lina and Rory",
        ].join("\n"),
      });
    });

    it("lists entities above the prompt by default, and lets a template name a heading of their notes", async () => {
      const body = [
        "![Lina, now: face](a.png)",
        "## Look (present day)",
        "- **Hair:** red",
        "---",
        "Later plot details",
        "## Look (future)",
        "Different hair",
        "## Materials",
        "Wool",
        "## Credits",
        "Other details",
      ].join("\n\n");
      const { ctx, referenceNotes } = setup(body);
      const { prompt } = await NODE_EXECUTORS.resolveReferences(node(), {}, ctx);
      expect(referenceNotes).toHaveBeenCalledWith("flow", "picture.flow.html", "refs", { text: "Lina" });
      expect(prompt).toMatchObject({
        type: "prompt",
        text: "# Entities\n\n- Lina: @image_1 Now: face.\n\n# Prompt\n\nLina",
      });
      const look = await NODE_EXECUTORS.resolveReferences(
        node(),
        { template: { type: "text", value: "{{notes:Look}}" } },
        ctx,
      );
      expect(look.prompt).toMatchObject({ type: "prompt", text: "Lina\nLook (present day)\nHair: red" });
      const custom = await NODE_EXECUTORS.resolveReferences(
        node(),
        { template: { type: "text", value: "{{notes:Materials}}" } },
        ctx,
      );
      expect(custom.prompt).toMatchObject({ type: "prompt", text: "Lina\nMaterials\nWool" });
      const full = await NODE_EXECUTORS.resolveReferences(
        node(),
        { template: { type: "text", value: "{{notes}}" } },
        ctx,
      );
      expect(full.prompt).toMatchObject({ type: "prompt", text: `Lina [/world/Lina.md]\n${body}` });
    });

    it("labels each selected child in heading prose and full notes without repeating the sort value", async () => {
      const { ctx, referenceNotes } = setup("");
      const body = "## Look\n\nRed hair\n\n## Plot\n\nHidden";
      referenceNotes.mockResolvedValue({
        fields: [],
        types: [],
        keys: [],
        notes: [
          {
            name: "Lina",
            path: "/Lina.md",
            body,
            children: [
              { name: "150", path: "/Lina/150.md", body: "**Red coat**", properties: { scene: "150" } },
              { name: "Arrival", path: "/Lina/Arrival.md", body: "Blue coat", properties: { scene: "90" } },
            ],
          },
        ],
      });
      const children = { includeChildren: true, limit: "2" };
      const run = (template: string, config: Record<string, unknown>) =>
        NODE_EXECUTORS.resolveReferences(node(config), { template: { type: "text", value: template } }, ctx);
      const sorted = { ...children, sortBy: "scene", sortOrder: "desc" };
      expect((await run("{{notes:Look}}", sorted)).prompt).toMatchObject({
        text: "Lina\nLook\nRed hair\nLina · Scene 150\nRed coat\nLina · Arrival (Scene 90)\nBlue coat",
      });
      expect((await run("{{notes}}", sorted)).prompt).toMatchObject({
        text: [
          "Lina [/Lina.md]",
          body,
          "Lina · Scene 150 [/Lina/150.md]",
          "**Red coat**",
          "Lina · Arrival (Scene 90) [/Lina/Arrival.md]",
          "Blue coat",
        ].join("\n"),
      });
      expect((await run("{{notes:Look}}", children)).prompt).toMatchObject({
        text: "Lina\nLook\nRed hair\nLina · 150\nRed coat\nLina · Arrival\nBlue coat",
      });
    });

    it("passes a wired date, leaves a blank limit open and skips permissions for text-only notes", async () => {
      const { ctx, referenceNotes, ensureCapabilities } = setup("No pictures");
      await NODE_EXECUTORS.resolveReferences(
        node({
          includeChildren: true,
          filters: [{ id: 1, property: "changed", test: "above", values: [] }],
          limit: "",
        }),
        { filter_1: { type: "text", value: "2026-11-01" } },
        ctx,
      );
      expect(referenceNotes).toHaveBeenCalledWith("flow", "picture.flow.html", "refs", {
        text: "Lina",
        children: { filters: [{ property: "changed", test: "above", values: ["2026-11-01"] }] },
      });
      expect(ensureCapabilities).not.toHaveBeenCalled();
    });

    it("numbers paths in the text, then the template, before the media of matched notes", async () => {
      const { ctx, referenceNotes, ensureCapabilities } = setup("![Close-up](face.png) ![Costume](coat.png)");
      const { prompt, media } = await NODE_EXECUTORS.resolveReferences(
        node(),
        {
          text: {
            type: "text",
            value: "Shot 1: /world/Lina/160A.png Lina waits.\nShot 2: lib:film/160B.png She turns.",
          },
          template: { type: "text", value: "Open on ![160C, last frame](/160C.png)\n{{media}}\n{{text}}" },
        },
        ctx,
      );
      const text = "Shot 1: @image_1 Lina waits.\nShot 2: @image_2 She turns.";
      expect(referenceNotes).toHaveBeenCalledWith("flow", "picture.flow.html", "refs", { text });
      expect(ensureCapabilities).toHaveBeenCalledTimes(1);
      expect(prompt).toMatchObject({
        text: [
          "Open on @image_3",
          "- @image_3 160C, last frame\n\n- Lina: @image_4 Lina, Close-up\n\n- Lina: @image_5 Lina, Costume",
          text,
        ].join("\n"),
        images: [
          { path: "/world/Lina/160A.png" },
          { path: "lib:film/160B.png" },
          { path: "/160C.png" },
          { path: "/world/face.png", note: "/world/Lina.md" },
          { path: "/world/coat.png", note: "/world/Lina.md" },
        ],
      });
      expect(media).toMatchObject({
        value: [
          { label: "@image_1", name: "", note: "", caption: "", filename: "160A.png" },
          { label: "@image_2", name: "", note: "", caption: "", filename: "160B.png" },
          { label: "@image_3", name: "", note: "", caption: "160C, last frame" },
          { label: "@image_4", name: "Lina", note: "/world/Lina.md" },
          { label: "@image_5", name: "Lina", note: "/world/Lina.md" },
        ],
      });
    });

    it("attaches a file both written and shown in a note once, under the written number and the note's name", async () => {
      const { ctx } = setup("![Face](face.png) ![Costume](coat.png) ![Red boots](boots.png)");
      const { prompt } = await NODE_EXECUTORS.resolveReferences(
        node(),
        {
          text: { type: "text", value: "Lina: /world/boots.png ![coat](/world/coat.png) ![Close-up](/world/face.png)" },
          template: { type: "text", value: "{{text}}\n{{media}}" },
        },
        ctx,
      );
      expect(prompt).toMatchObject({
        text: [
          "Lina: @image_1 @image_2 @image_3",
          "- Lina: @image_1 Lina, Red boots\n\n- Lina: @image_2 Lina, Costume\n\n- Lina: @image_3 Lina, Close-up",
        ].join("\n"),
        images: [{ path: "/world/boots.png" }, { path: "/world/coat.png" }, { path: "/world/face.png" }],
      });
      expect(requestFlowRead).toHaveBeenCalledTimes(3);
    });

    it("attaches the paths alone without a folder or Class, and runs when there are none", async () => {
      const { ctx, referenceNotes, ensureCapabilities } = setup("![](a.png)");
      const run = (value: string) =>
        NODE_EXECUTORS.resolveReferences(
          node({ folderPath: "" }),
          { text: { type: "text", value }, template: { type: "text", value: "{{text}}{{media}}{{notes}}" } },
          ctx,
        );
      expect(await run("Lina: /a.png")).toMatchObject({
        prompt: { text: "Lina: @image_1", images: [{ path: "/a.png" }] },
        notes: { value: [] },
      });
      ensureCapabilities.mockClear();
      expect(await run("Lina: ")).toMatchObject({ prompt: { text: "Lina:", images: [] }, media: { value: [] } });
      expect(ensureCapabilities).not.toHaveBeenCalled();
      expect(referenceNotes).not.toHaveBeenCalled();
    });

    it("describes a picture by its caption, else by its note's description, else by its variant", async () => {
      const { ctx, referenceNotes } = setup("");
      const properties = {};
      referenceNotes.mockResolvedValue({
        fields: [],
        types: [],
        keys: [],
        notes: [
          {
            name: "Lina",
            path: "/Lina.md",
            description: "A courier,\nlate twenties",
            body: "![Face](lina-1.png) ![](sheet.png)",
            children: [
              { name: "Winter", path: "/Lina/Winter.md", description: "Red parka", body: "![](parka.png)", properties },
              { name: "Summer", path: "/Lina/Summer.md", body: "![](dress.png) ![Shoes](IMG_1.png)", properties },
              { name: "Autumn", path: "/Lina/Autumn.png", body: "", properties },
            ],
          },
        ],
      });
      const run = (template?: string) =>
        NODE_EXECUTORS.resolveReferences(
          node({ includeChildren: true, limit: "" }),
          template === undefined ? {} : { template: { type: "text", value: template } },
          ctx,
        );
      const { prompt, media } = await run();
      expect(prompt).toMatchObject({
        text: [
          "# Entities",
          "",
          [
            "- Lina: @image_1 Face.",
            "@image_2 A courier, late twenties.",
            "@image_3 Red parka.",
            "@image_4 Summer.",
            "@image_5 Shoes.",
            "@image_6 Autumn.",
          ].join(" "),
          "",
          "# Prompt",
          "",
          "Lina",
        ].join("\n"),
      });
      // A file that is a variant by itself has no note to name or write out.
      if (media.type !== "object" || prompt.type !== "prompt") throw new Error("Expected media");
      expect((media.value as unknown[])[5]).toMatchObject({ name: "Lina", note: "/Lina/Autumn.png", caption: "" });
      expect(prompt.images[5]).toEqual({ ...inlineMedia("image/png", PNG_BASE64), path: "/Lina/Autumn.png" });
      expect((await run("{{notes}}")).prompt).toMatchObject({ text: expect.not.stringContaining("Autumn") });
    });

    it("keeps an entity's files together, its variants last, when the text attached one of them", async () => {
      const { ctx, referenceNotes } = setup("");
      const variant = { name: "150", path: "/Lina/150.md", body: "![Red coat](look.png)", properties: {} };
      referenceNotes.mockResolvedValueOnce({
        fields: [],
        types: [],
        keys: [],
        notes: [
          { name: "Rory", path: "/Rory.md", body: "![Beanie](sheet.png)", children: [] },
          { name: "Lina", path: "/Lina.md", body: "![Close-up](face.png)", children: [variant] },
        ],
      });
      const { prompt } = await NODE_EXECUTORS.resolveReferences(
        node({ includeChildren: true }),
        { text: { type: "text", value: "Rory and Lina, /Lina/look.png" } },
        ctx,
      );
      expect(prompt).toMatchObject({
        text: [
          "# Entities",
          "",
          "- Rory: @image_2 Beanie.",
          "- Lina: @image_3 Close-up. @image_1 Red coat.",
          "",
          "# Prompt",
          "",
          "Rory and Lina, @image_1",
        ].join("\n"),
      });
    });

    it("puts an entity's files on one line under a format that opens with its name, else a line each", async () => {
      const { ctx, referenceNotes } = setup("");
      const body = [
        "![Rory, present day: character sheet](a.png)",
        "![rory is a guard.](b.png)",
        "![](c.png)",
        "![Rory - winter coat](d.png)",
        "![Rory’s boots](e.png)",
      ].join(" ");
      const notes = [
        { name: "Rory", path: "/Rory.md", body, children: [] },
        { name: "Kai", path: "/Kai.md", body: "Keeper", children: [] },
      ];
      referenceNotes.mockResolvedValue({ fields: [], types: [], keys: [], notes });
      const run = async (format: string, template = "{{entities}}") => {
        const wired = { format: { type: "text", value: format }, template: { type: "text", value: template } } as const;
        const { prompt } = await NODE_EXECUTORS.resolveReferences(node(), wired, ctx);
        return prompt.type === "prompt" ? prompt.text.split("\n") : [];
      };
      expect(await run(MEDIA_FORMAT)).toEqual([
        "- Rory: @image_1 Present day: character sheet. @image_2 Rory is a guard. @image_3. @image_4 Winter coat. @image_5 Rory’s boots.",
      ]);
      expect((await run("{{name}} ({{filename}} {{label}})"))[0]).toMatch(
        /^Rory \(a\.png @image_1\)\. b\.png @image_2\)\./,
      );
      expect((await run("- {{label}}: {{description}}")).slice(0, 2)).toEqual([
        "- @image_1: Rory, present day: character sheet",
        "- @image_2: rory is a guard.",
      ]);
      // Every file keeps a line of its own in the list of them all.
      expect((await run(MEDIA_FORMAT, "{{media}}")).filter(Boolean)).toHaveLength(5);
    });

    describe("a section in the format", () => {
      type Note = ReferenceSelection["notes"][number];
      const lina = (body: string, children: Note["children"] = []): Note => ({
        name: "Lina",
        path: "/Lina.md",
        body,
        children,
      });
      const variant = (name: string, body: string, path = `/Lina/${name}.md`) => ({ name, path, body, properties: {} });

      async function run(notes: Note[], format?: string, text = "Lina", template = "{{entities}}") {
        const { ctx, referenceNotes } = setup("");
        referenceNotes.mockResolvedValue({ fields: [], types: [], keys: [], notes });
        const { prompt } = await NODE_EXECUTORS.resolveReferences(
          node({ includeChildren: true, limit: "", ...(format ? { format } : {}) }),
          { text: { type: "text", value: text }, template: { type: "text", value: template } },
          ctx,
        );
        if (prompt.type !== "prompt") throw new Error("Expected a prompt");
        return { text: prompt.text, images: prompt.images.map((image) => "path" in image && image.path) };
      }

      it("writes the note's own section by default, its pictures as labels, and attaches no other", async () => {
        const body = [
          "# Lina",
          "![Look](look.png)",
          "## Prompt",
          "![Face](face.png) Lina is an FBI agent\nin her mid-thirties.",
          "## Notes",
          "![Idea](idea.png) Rejected",
        ].join("\n\n");
        expect(await run([lina(body)])).toEqual({
          text: "- Lina: @image_1 Lina is an FBI agent in her mid-thirties.",
          images: ["/face.png"],
        });
      });

      it.each([
        ["an <img> tag", '<img src="face.png" width="200"> Tall', "@image_1 Tall."],
        ["a picture on its own line", "![](face.png)\n\nTall", "@image_1 Tall."],
        ["bullets", '- ![](face.png) Tall\n- a scar\n- says "Go."', '@image_1 Tall. a scar. says "Go."'],
        ["a picture inside another link", "[![](face.png)](https://a.test) Tall", "@image_1 Tall."],
        [
          "a placeholder",
          "![](face.png) {{label}} {{prompt}} {{## Prompt}}",
          "@image_1 {{label}} {{prompt}} {{## Prompt}}.",
        ],
      ])("puts %s on the entity's one line", async (_, section, line) => {
        expect(await run([lina(`## Prompt\n\n${section}`)])).toEqual({
          text: `- Lina: ${line}`,
          images: ["/face.png"],
        });
      });

      it("labels a clip and the poster linking to it once each", async () => {
        requestFlowRead
          .mockResolvedValueOnce({ kind: "image", mediaType: "image/png", data: PNG_BASE64 })
          .mockResolvedValueOnce({ kind: "video", mediaType: "video/mp4", digest: "b".repeat(64) });
        const { text, images } = await run([lina("## Prompt\n\n[![](face.png)](walk.mp4) Her walk")]);
        expect(text).toBe("- Lina: @image_1 @video_1 Her walk.");
        expect(images).toEqual(["/face.png"]);
      });

      it("appends each variant's own section, and lists one without by its files", async () => {
        const children = [
          variant("150", "![](draft.png)\n\n## Prompt\n\nWears ![](coat.png), a red coat"),
          variant("160", "![Muddy boots](boots.png)"),
          variant("Winter", "", "/Lina/Winter.png"),
        ];
        expect(await run([lina("## Prompt\n\n![](face.png) An agent.", children)])).toEqual({
          text: "- Lina: @image_1 An agent. Wears @image_2, a red coat. @image_3 Muddy boots. @image_4 Winter.",
          images: ["/face.png", "/Lina/coat.png", "/Lina/boots.png", "/Lina/Winter.png"],
        });
      });

      it.each([
        ["no section", ""],
        ["an empty one", "\n\n## Prompt\n\n## Notes\n\nLater"],
        ["one of comments", "\n\n## Prompt\n\n<!-- to do -->"],
      ])("lists every file of a note with %s", async (_, rest) => {
        const body = `![Close-up](face.png) ![Costume](coat.png)${rest}`;
        expect(await run([lina(body)])).toEqual({
          text: "- Lina: @image_1 Close-up. @image_2 Costume.",
          images: ["/face.png", "/coat.png"],
        });
      });

      it("lists an entity by a section of words alone, which attaches nothing", async () => {
        expect(await run([lina("![Face](face.png)\n\n## Prompt\n\nAn agent")])).toEqual({
          text: "- Lina: An agent.",
          images: [],
        });
      });

      it("keeps the number the text gave a picture its section shows too", async () => {
        const note = lina("## Prompt\n\n![](coat.png) over ![](face.png)");
        const { text } = await run([note], undefined, "Lina, /face.png", "{{entities}} {{prompt}}");
        expect(text).toBe("- Lina: @image_2 over @image_1. Lina, @image_1");
      });

      it("reads any heading, a parenthesized qualifier after it allowed, and more than one", async () => {
        const body = "### Look (present day)\n\n![](face.png) Tall\n\n## Voice\n\nLow\n\n---\n\n![](no.png)";
        expect(await run([lina(body)], "- {{name}}: {{## look}} Voice: {{## Voice}}")).toEqual({
          text: "- Lina: @image_1 Tall Voice: Low.",
          images: ["/face.png"],
        });
      });

      it("takes a line per note, or per file without the section, under a format that names no entity first", async () => {
        const rory = { name: "Rory", path: "/Rory.md", body: "![Sheet](a.png) ![Coat](b.png)", children: [] };
        const { text } = await run([lina("## Prompt\n\n![](face.png) Tall"), rory], "* {{## Prompt}} ({{name}})");
        expect(text.split("\n")).toEqual([
          "* @image_1 Tall (Lina)",
          "* @image_2 Rory, Sheet (Rory)",
          "* @image_3 Rory, Coat (Rory)",
        ]);
      });

      it("lists by file in {{media}}, where a section has no line of its own", async () => {
        const { text } = await run([lina("## Prompt\n\n![Close-up](face.png) Tall")], undefined, "Lina", "{{media}}");
        expect(text).toBe("- Lina: @image_1 Lina, Close-up");
      });
    });

    it("lists only an entity's media under Entities, and gives the text alone when it names none", async () => {
      const { ctx, referenceNotes } = setup("![Red coat](coat.png)");
      const run = (value: string) => NODE_EXECUTORS.resolveReferences(node(), { text: { type: "text", value } }, ctx);
      expect((await run("Lina in ![the hall](/hall.png) with /world/coat.png")).prompt).toMatchObject({
        text: "# Entities\n\n- Lina: @image_2 Red coat.\n\n# Prompt\n\nLina in @image_1 with @image_2",
        images: [{ path: "/hall.png" }, { path: "/world/coat.png" }],
      });
      referenceNotes.mockResolvedValueOnce({ fields: [], types: [], keys: [], notes: [] });
      expect((await run("Nobody in ![the hall](/hall.png)")).prompt).toMatchObject({
        text: "Nobody in @image_1",
        images: [{ path: "/hall.png" }],
      });
    });

    it("reads no media after a denial or when the prompt can't hold them all", async () => {
      const denied = setup("![](a.png)", false);
      await expect(NODE_EXECUTORS.resolveReferences(node(), {}, denied.ctx)).rejects.toThrow("Permission denied");
      const many = setup(Array.from({ length: 31 }, (_, i) => `![](${i}.png)`).join(" "));
      await expect(NODE_EXECUTORS.resolveReferences(node(), {}, many.ctx)).rejects.toThrow("at most 30");
      expect(many.ensureCapabilities).not.toHaveBeenCalled();
      for (const extension of ["mp3", "mp4"]) {
        const clips = setup(Array.from({ length: 11 }, (_, i) => `![](${i}.${extension})`).join(" "));
        await expect(NODE_EXECUTORS.resolveReferences(node(), {}, clips.ctx)).rejects.toThrow("at most 10");
        expect(clips.ensureCapabilities).not.toHaveBeenCalled();
      }
      expect(requestFlowRead).not.toHaveBeenCalled();
    });
  });

  it("passes its rows through once the columns it charts exist", async () => {
    const value = [{ Scene: "One", Takes: "3" }];
    expect(await chart({ x: "Scene", y: "Takes" }, value)).toEqual(rows(value));
    expect(await chart({ x: "Scene", y: "Takes" }, [])).toEqual(rows([]));
  });

  it("fails without a list of rows, or without both columns chosen", async () => {
    await expect(NODE_EXECUTORS.chart(node("chart", { x: "a", y: "b" }), {}, context())).rejects.toThrow(
      "Chart needs a list of rows",
    );
    await expect(chart({ x: "a", y: "b" }, { a: "1" })).rejects.toThrow("Chart needs a list of rows");
    await expect(chart({ x: "a", y: "b" }, ["1"])).rejects.toThrow("Chart needs a list of rows");
    await expect(chart({ x: "Scene" }, [{ Scene: "One" }])).rejects.toThrow("Choose the columns to chart");
  });

  it("fails on a column the rows lack, naming the ones they have", async () => {
    await expect(chart({ x: "Scene", y: "Take" }, [{ Scene: "One", Takes: "3" }])).rejects.toThrow(
      'No column "Take" (it has Scene, Takes)',
    );
  });
});

describe("Show Result", () => {
  const showNode: FlowNodeInstance = { id: "show-1", type: "showResult", position: { x: 0, y: 0 }, config: {} };
  const port = () => ({
    path: "scene.fountain",
    hasSelection: false,
    read: vi.fn(),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
  });

  it("shows a list a line each under the button, and passes it on as text", async () => {
    const document = port();
    const outputs = await NODE_EXECUTORS.showResult(
      showNode,
      { options: { type: "object", value: ["One summary.", "Another."] } },
      context({ document }),
    );
    expect(document.showResult).toHaveBeenCalledWith(["One summary.", "Another."]);
    expect(outputs).toEqual({ text: { type: "text", value: "One summary.\n\nAnother." } });
  });

  it("passes its text on with no button behind the run, and fails with nothing wired", async () => {
    expect(await NODE_EXECUTORS.showResult(showNode, { text: { type: "text", value: "Done." } }, context())).toEqual({
      text: { type: "text", value: "Done." },
    });
    await expect(NODE_EXECUTORS.showResult(showNode, {}, context())).rejects.toThrow(
      "Nothing is connected to its text or options input",
    );
  });
});

describe("Button", () => {
  const buttonNode = (config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: "button-1",
    type: "button",
    position: { x: 0, y: 0 },
    config,
  });
  const port = (hasSelection = true) => ({
    path: "scenes/scene.fountain",
    hasSelection,
    read: vi.fn(() => ({
      content: "INT. KITCHEN - DAY\n\nLina waits.\n",
      selection: hasSelection ? "Lina waits." : "",
    })),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
  });

  it("hands on the selection, the whole file and its path, as Current Document reads them", async () => {
    const document = port();
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.button(
      buttonNode(),
      {},
      context({ document, ensureCapability }),
      new Set(["selection"]),
    );
    const read = await NODE_EXECUTORS.currentDocument(buttonNode(), {}, context({ document: port() }));
    expect(outputs).toEqual({ path: read.path, selection: read.selection, raw: read.raw });
    expect(ensureCapability).toHaveBeenCalledWith({ type: "readCurrentDocument" });
  });

  const tablePort = (titles: string[]) => ({
    ...port(false),
    path: "shots/shots.table.html",
    rows: {
      columns: [
        { id: "title", type: "text" as const, label: "Title" },
        { id: "image", type: "media" as const, label: "Image" },
      ],
      rows: titles.map((title) => ({ values: { title, image: `${title.toLowerCase()}.png` } })),
    },
  });

  it("hands on a Table's selected rows as Load Table hands on its rows, asking to read the document", async () => {
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.button(
      buttonNode(),
      {},
      context({ document: tablePort(["Kite", "Dune"]), ensureCapability }),
      new Set(["selected_rows"]),
    );
    expect(outputs.selected_rows).toEqual({
      type: "object",
      value: [
        { title: "Kite", image: "/shots/kite.png" },
        { title: "Dune", image: "/shots/dune.png" },
      ],
    });
    expect(outputs.path).toEqual({ type: "text", value: "/shots/shots.table.html" });
    expect(ensureCapability).toHaveBeenCalledWith({ type: "readCurrentDocument" });
  });

  it("stops a click with no row selected, and one outside a Table, before asking anything", async () => {
    const ensureCapability = vi.fn(async () => true);
    const click = (document: ReturnType<typeof port>) =>
      NODE_EXECUTORS.button(buttonNode(), {}, context({ document, ensureCapability }), new Set(["selected_rows"]));
    await expect(click(tablePort([]))).rejects.toThrow("Select some rows first");
    await expect(click(port())).rejects.toThrow(
      "Its selected rows come from a Table: click it in one, with rows selected",
    );
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("asks for nothing and reads nothing while only its path is wired", async () => {
    const document = port();
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.button(
      buttonNode(),
      {},
      context({ document, ensureCapability }),
      new Set(["path"]),
    );
    expect(Object.keys(outputs)).toEqual(["path"]);
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(document.read).not.toHaveBeenCalled();
  });

  it("stops a click with nothing selected under Require a selection, before asking or reading", async () => {
    const document = port(false);
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.button(
        buttonNode({ requireSelection: "true" }),
        {},
        context({ document, ensureCapability }),
        new Set(["selection"]),
      ),
    ).rejects.toThrow("Select some text first");
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(document.read).not.toHaveBeenCalled();
  });

  it("fails with nothing wired from it, and with no document bound", async () => {
    await expect(NODE_EXECUTORS.button(buttonNode(), {}, context({ document: port() }), new Set())).rejects.toThrow(
      "Nothing is wired from it, so a click would run nothing",
    );
    await expect(NODE_EXECUTORS.button(buttonNode(), {}, context(), new Set(["selection"]))).rejects.toThrow(
      "No document to act on",
    );
  });
});

describe("Open to the Side", () => {
  const openNode = (config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: "openToSide-1",
    type: "openToSide",
    position: { x: 0, y: 0 },
    config,
  });
  const wired = (value: string) => ({ path: { type: "text" as const, value } });

  it("opens a wired path, read from the Flow's folder, and asks for nothing", async () => {
    const openToSide = vi.fn(async () => {});
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.openToSide(
      openNode({ documentPath: "space:elsewhere.md" }),
      wired("notes/summary.md"),
      context({ flowPath: "tools/kit.flow.html", openToSide, ensureCapability }),
    );
    expect(openToSide).toHaveBeenCalledWith("tools/notes/summary.md");
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(outputs).toEqual({});
  });

  it("opens the file dragged onto it when nothing is wired", async () => {
    const openToSide = vi.fn(async () => {});
    await NODE_EXECUTORS.openToSide(
      openNode({ documentPath: "space:projects/style-guide.md" }),
      {},
      context({ flowPath: "tools/kit.flow.html", openToSide }),
    );
    expect(openToSide).toHaveBeenCalledWith("projects/style-guide.md");
  });

  it("opens nothing and fails nothing with no one looking", async () => {
    expect(await NODE_EXECUTORS.openToSide(openNode(), {}, context())).toEqual({});
  });

  it("refuses no path, a library's file and a hidden entry, before opening anything", async () => {
    const openToSide = vi.fn(async () => {});
    const run = (inputs: Record<string, { type: "text"; value: string }>) =>
      NODE_EXECUTORS.openToSide(openNode(), inputs, context({ openToSide }));
    await expect(run({})).rejects.toThrow("Nothing to open");
    await expect(run(wired("lib:refs/plate.png"))).rejects.toThrow("is in a library, which this node can't reach");
    await expect(run(wired(".git/config"))).rejects.toThrow("names a hidden entry");
    expect(openToSide).not.toHaveBeenCalled();
  });

  it("fails as the host's open does when nothing is there", async () => {
    const openToSide = vi.fn(async () => {
      throw new Error("Nothing at notes/gone.md to open");
    });
    await expect(
      NODE_EXECUTORS.openToSide(openNode(), wired("notes/gone.md"), context({ openToSide })),
    ).rejects.toThrow("Nothing at notes/gone.md to open");
  });
});

describe("the Choice node", () => {
  const choiceNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "choice-1",
    type: "choice",
    position: { x: 0, y: 0 },
    config,
  });
  const options = "Full body\n  Close-up \n\nClose-up\n";

  it("gives the pick, or the first option when nothing is picked", async () => {
    expect(await NODE_EXECUTORS.choice(choiceNode({ options, text: "Close-up" }), {}, context())).toEqual({
      text: { type: "text", value: "Close-up" },
    });
    expect(await NODE_EXECUTORS.choice(choiceNode({ options }), {}, context())).toEqual({
      text: { type: "text", value: "Full body" },
    });
  });

  it("refuses a pick that isn't one of its options, naming the ones it has", async () => {
    await expect(NODE_EXECUTORS.choice(choiceNode({ options, text: "Wide" }), {}, context())).rejects.toThrow(
      `"Wide" isn't one of this Choice's options: Full body, Close-up`,
    );
  });
});

describe("the Int node", () => {
  const intNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "int-1",
    type: "int",
    position: { x: 0, y: 0 },
    config,
  });

  // The editor moves the value on after the run, never the executor, so a
  // run gives the number the card showed when it began.
  it("gives its value as a number, 0 when blank, and leaves its config as it was", async () => {
    const node = intNode({ value: "-12", control: "increment" });
    expect(await NODE_EXECUTORS.int(node, {}, context())).toEqual({ int: { type: "number", value: -12 } });
    expect(node.config).toEqual({ value: "-12", control: "increment" });
    expect(await NODE_EXECUTORS.int(intNode({}), {}, context())).toEqual({ int: { type: "number", value: 0 } });
  });

  it("fails on a value that isn't a whole number it can hold, naming the range", async () => {
    for (const value of ["2.5", "ten", "9007199254740992"]) {
      await expect(NODE_EXECUTORS.int(intNode({ value }), {}, context())).rejects.toThrow(
        `"${value}" isn't a whole number from -9007199254740991 to 9007199254740991`,
      );
    }
  });
});

describe("Load Image's Optional switch", () => {
  const imageNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "loadImage-1",
    type: "loadImage",
    position: { x: 0, y: 0 },
    config,
  });

  it("gives nothing at all with nothing picked, where an image left unpicked fails", async () => {
    expect(await NODE_EXECUTORS.loadImage(imageNode({ optional: "true" }), {}, context())).toEqual({});
    await expect(NODE_EXECUTORS.loadImage(imageNode({}), {}, context())).rejects.toThrow(
      'No image picked for node "loadImage-1"',
    );
  });

  it("still gives an image that is picked", async () => {
    const pickedImages = new Map([["loadImage-1", { mediaType: "image/png", data: PNG_BASE64, name: "a.png" }]]);
    const outputs = await NODE_EXECUTORS.loadImage(imageNode({ optional: "true" }), {}, context({ pickedImages }));
    expect(outputs.image).toEqual({ type: "image", ...inlineMedia("image/png", PNG_BASE64), width: 2, height: 2 });
  });
});

// An image file travels by its address and digest, and only what takes no
// reference has the host read its bytes.
describe("an image file in a run", () => {
  const digest = "d".repeat(64);
  const flowPath = "film/picture.flow.html";
  const found = { kind: "image", mediaType: "image/png", digest, size: 900, width: 40, height: 30 };
  const door = fileMedia("space:film/art/door.png", digest, "image/png");
  const node = (type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: `${type}-1`,
    type,
    position: { x: 0, y: 0 },
    config,
  });
  const text = (value: string): PortValue => ({ type: "text", value });

  beforeEach(() => requestFlowRead.mockResolvedValue(found));

  it("is its address from the root, its digest, and the size the host read, with nothing decoded", async () => {
    const decodeImageDimensions = vi.fn();
    const host = context({ flowPath, decodeImageDimensions });
    const outputs = await NODE_EXECUTORS.loadImage(node("loadImage", { imagePath: "art/door.png" }), {}, host);
    expect(outputs).toEqual({
      image: { type: "image", ...door, width: 40, height: 30 },
      name: text("door"),
      width: { type: "number", value: 40 },
      height: { type: "number", value: 30 },
      aspect_ratio: text("4:3"),
      path: text("/film/art/door.png"),
    });
    const picked = node("loadFolderImage", { folderPath: "art/", imagePath: "art/door.png" });
    expect((await NODE_EXECUTORS.loadFolderImage(picked, {}, host)).image).toEqual(outputs.image);
    // A stored path escapes a `#`, and an address is the name itself.
    const escaped = node("loadImage", { imagePath: "lib:stills/a%20%231.png" });
    const { image: library } = await NODE_EXECUTORS.loadImage(escaped, {}, host);
    expect(library).toMatchObject({ files: [{ path: "lib:stills/a #1.png", id: digest }] });
    expect(decodeImageDimensions).not.toHaveBeenCalled();
  });

  it("fails where the host couldn't read its size, as an image it can't decode does", async () => {
    requestFlowRead.mockResolvedValue({ ...found, width: null, height: null });
    const outputs = NODE_EXECUTORS.loadImage(node("loadImage", { imagePath: "art/door.png" }), {}, context());
    await expect(outputs).rejects.toThrow("Could not read the image's dimensions");
  });

  it("goes in a Prompt with its path, and on to a generation, read by neither", async () => {
    const generateImage = vi.fn(async (..._args: unknown[]) => {
      throw new Error("sent");
    });
    const image = vi.fn();
    const access = { ...context().access, read: requestFlowRead, image, generateImage };
    const host = context({ flowPath, access });
    const held = node("prompt", { text: "@image_1 at dusk", imagePaths: ["art/door.png"] });
    const { prompt } = await NODE_EXECUTORS.prompt(held, {}, host, new Set(["prompt"]));
    const carried = { ...door, width: 40, height: 30, path: "/film/art/door.png" };
    expect(prompt).toEqual({ type: "prompt", text: "@image_1 at dusk", images: [carried] });
    const still: PortValue = { type: "image", ...door, width: 40, height: 30 };
    await expect(
      NODE_EXECUTORS.generateImage(
        node("generateImage", { outputFolderPath: "out" }),
        { prompt, image_2: still },
        host,
      ),
    ).rejects.toThrow("sent");
    expect(generateImage.mock.calls[0][2]).toMatchObject({
      references: [
        { pin: 1, image: door },
        { pin: 3, image: door },
      ],
    });
    expect(image).not.toHaveBeenCalled();
  });

  it("has the host read its bytes for a text model, which takes no reference", async () => {
    const generate = vi.fn(async (..._args: unknown[]) => ({ reply: "A door.", model: "m" }));
    const image = vi.fn(async () => ({ mediaType: "image/png", data: PNG_BASE64 }));
    const access = { ...context().access, image, generate };
    const inputs = { prompt: text("What is it?"), image_1: { type: "image" as const, ...door, width: 40, height: 30 } };
    const outputs = await NODE_EXECUTORS.generateText(node("generateText"), inputs, context({ flowPath, access }));
    expect(image).toHaveBeenCalledExactlyOnceWith("flow", flowPath, door);
    expect(generate.mock.calls[0][2]).toMatchObject({
      images: { image_1: { mediaType: "image/png", data: PNG_BASE64 } },
    });
    expect(outputs.prompt).toEqual({ type: "prompt", text: "A door.", images: [{ ...door, pin: 1 }] });
    await expect(NODE_EXECUTORS.generateText(node("generateText"), inputs, context({ flowPath }))).rejects.toThrow(
      "This host can't read an image passed by reference",
    );
  });

  it("hashes an image picked from the computer once, however often it is asked for", async () => {
    const pickedImages = new Map([["loadImage-1", { mediaType: "image/png", data: PNG_BASE64, name: "a.png" }]]);
    const load = () =>
      NODE_EXECUTORS.loadImage(node("loadImage"), {}, context({ pickedImages: new Map(pickedImages) }));
    const [first, second] = [(await load()).image, (await load()).image];
    if (first?.type !== "image" || second?.type !== "image") throw new Error("no image");
    expect(second.parts).toBe(first.parts);
  });
});

// The file a Load node read, handed on from the root as a writer's `path`
// is, so a node wired from it names that file wherever the Flow sits.
describe("a Load node's path", () => {
  const loader = (type: string, config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: `${type}-1`,
    type,
    position: { x: 0, y: 0 },
    config,
  });
  const text = (value: string): PortValue => ({ type: "text", value });
  const inFilm = () => context({ flowPath: "film/picture.flow.html" });

  it("names a stored note from the root, a wired one as it resolved, and none as blank", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "# A" });
    const stored = loader("loadNote", { notePath: "scenes/a.md" });
    expect((await NODE_EXECUTORS.loadNote(stored, {}, inFilm())).path).toEqual(text("/film/scenes/a.md"));
    const wired = { path: text("../notes/b.md") };
    expect((await NODE_EXECUTORS.loadNote(stored, wired, inFilm())).path).toEqual(text("/notes/b.md"));
    expect((await NODE_EXECUTORS.loadNote(loader("loadNote"), {}, inFilm())).path).toEqual(text(""));
  });

  it("names a folder loader's pick, not its folder", async () => {
    requestFlowRead.mockResolvedValue({ kind: "text", content: "# A" });
    const note = loader("loadFolderNote", { folderPath: "scenes/", notePath: "scenes/a.md" });
    expect((await NODE_EXECUTORS.loadFolderNote(note, {}, inFilm())).path).toEqual(text("/film/scenes/a.md"));
    requestFlowRead.mockResolvedValue({ kind: "image", mediaType: "image/png", data: PNG_BASE64 });
    const image = loader("loadFolderImage", { folderPath: "art/", imagePath: "art/a.png" });
    expect((await NODE_EXECUTORS.loadFolderImage(image, {}, inFilm())).path).toEqual(text("/film/art/a.png"));
  });

  it("names a library image in its library, and an image picked from the computer as blank", async () => {
    const stored = loader("loadImage", { imagePath: "lib:footage/stills/sunset.png" });
    expect((await NODE_EXECUTORS.loadImage(stored, {}, context())).path).toEqual(text("lib:footage/stills/sunset.png"));
    const pickedImages = new Map([["loadImage-1", { mediaType: "image/png", data: PNG_BASE64, name: "a.png" }]]);
    expect((await NODE_EXECUTORS.loadImage(loader("loadImage"), {}, context({ pickedImages }))).path).toEqual(text(""));
  });

  // A Flow stores a path as a link writes it, and the file's own name is
  // what goes into a prompt or another file's name.
  it("comes with the file's own name, never the encoding its path is stored in", async () => {
    const said = async (type: string, config: Record<string, unknown>, port = "name") => {
      const outputs = await NODE_EXECUTORS[type](loader(type, config), {}, inFilm());
      return [outputs[port], outputs.path];
    };
    const images: [string, Record<string, unknown>][] = [
      ["loadImage", { imagePath: "art/rain%20%231.png" }],
      ["loadFolderImage", { folderPath: "art/", imagePath: "art/rain%20%231.png" }],
    ];
    for (const [type, config] of images) {
      expect(await said(type, config), type).toEqual([text("rain #1"), text("/film/art/rain #1.png")]);
    }
    expect(await said("loadCanvas", { canvasPath: "art/rain%20one.canvas.html" })).toEqual([
      text("rain one"),
      text("/film/art/rain one.canvas.html"),
    ]);
    const facts = { digest: "0".repeat(64), size: 9, width: null, height: null, duration: 2, frameRate: null };
    for (const [kind, type, key, extension] of [
      ["video", "loadVideo", "videoPath", "mp4"],
      ["audio", "loadAudio", "audioPath", "mp3"],
    ]) {
      requestFlowRead.mockResolvedValue({ kind, mediaType: `${kind}/${extension}`, ...facts });
      const named = [text("rain one"), text(`/film/rain one.${extension}`)];
      expect(await said(type, { [key]: `rain%20one.${extension}` }), type).toEqual(named);
    }
    // A note with no title of its own is titled by its file.
    requestFlowRead.mockResolvedValue({ kind: "text", content: "Wet streets." });
    const note = [text("rain one"), text("/film/scenes/rain one.md")];
    expect(await said("loadNote", { notePath: "scenes/rain%20one.md" }, "title")).toEqual(note);
    const inFolder = { folderPath: "scenes/", notePath: "scenes/rain%20one.md" };
    expect(await said("loadFolderNote", inFolder, "title")).toEqual(note);
  });

  it("names the Table its rows came from, and none before one is chosen", async () => {
    requestFlowRead.mockResolvedValue({
      kind: "table",
      columns: [{ id: "c1", label: "Scene", type: "text" }],
      rows: [{ id: "r1", values: { c1: "One" } }],
    });
    for (const type of ["loadRow", "loadRandomRow", "loadTableRows"]) {
      const outputs = await NODE_EXECUTORS[type](loader(type, { tablePath: "shots/log.table.html" }), {}, inFilm());
      expect(outputs.path, type).toEqual(text("/film/shots/log.table.html"));
    }
    expect((await NODE_EXECUTORS.loadTableRows(loader("loadTableRows"), {}, inFilm())).path).toEqual(text(""));
  });
});

describe("Write Note", () => {
  const writeNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "writeNote-1",
    type: "writeNote",
    position: { x: 0, y: 0 },
    config,
  });
  const text = { text: { type: "text" as const, value: "# Log\n\nNew line.\n" } };

  it("writes its text over the note, behind writeDocument on that note, and passes the note on", async () => {
    const write = vi.fn(async () => undefined);
    const ensureCapability = vi.fn(async () => true);
    const access = {
      read: requestFlowRead,
      write,
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    };
    const outputs = await NODE_EXECUTORS.writeNote(
      writeNode({ notePath: "notes/log.md" }),
      text,
      context({ access, ensureCapability }),
    );
    expect(outputs).toEqual({ path: { type: "text", value: "/notes/log.md" } });
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "notes/log.md" });
    expect(write).toHaveBeenCalledWith("flow", "picture.flow.html", "notes/log.md", "# Log\n\nNew line.\n");
  });

  it("writes nothing on a denied grant", async () => {
    const write = vi.fn(async () => undefined);
    const access = {
      read: requestFlowRead,
      write,
      addRow: vi.fn(),
      updateRow: vi.fn(),
      addToNote: vi.fn(),
      generate: vi.fn(),
      generateOptions: vi.fn(),
      generateObjects: vi.fn(),
      writeTable: vi.fn(),
      saveImage: vi.fn(),
      generateImage: vi.fn(),
      classRows: vi.fn(),
      matchDocuments: vi.fn(),
      generateVideo: vi.fn(),
    };
    const denied = context({ access, ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.writeNote(writeNode({ notePath: "notes/log.md" }), text, denied)).rejects.toThrow(
      'Permission denied to write "notes/log.md"',
    );
    expect(write).not.toHaveBeenCalled();
  });

  it("fails, naming why, with no note, a file that isn't a note, or no text", async () => {
    await expect(NODE_EXECUTORS.writeNote(writeNode({}), text, context())).rejects.toThrow(
      "Drag the note to write into onto this node",
    );
    await expect(NODE_EXECUTORS.writeNote(writeNode({ notePath: "plan.table.html" }), text, context())).rejects.toThrow(
      '"plan.table.html" is no longer a markdown note',
    );
    await expect(NODE_EXECUTORS.writeNote(writeNode({ notePath: "notes/log.md" }), {}, context())).rejects.toThrow(
      "Write Note has no text connected",
    );
  });
});

describe("Write Folder Note", () => {
  const folderNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "writeFolderNote-1",
    type: "writeFolderNote",
    position: { x: 0, y: 0 },
    config,
  });
  const writing = (write = vi.fn(async () => undefined)) => ({
    read: requestFlowRead,
    write,
    addRow: vi.fn(),
    updateRow: vi.fn(),
    addToNote: vi.fn(),
    generate: vi.fn(),
    generateOptions: vi.fn(),
    generateObjects: vi.fn(),
    writeTable: vi.fn(),
    saveImage: vi.fn(),
    generateImage: vi.fn(),
    classRows: vi.fn(),
    matchDocuments: vi.fn(),
    generateVideo: vi.fn(),
  });
  const say = (value: string) => ({ type: "text" as const, value });

  it("writes its text as the named note in the folder, behind writeDocument on the folder, and passes it on", async () => {
    const write = vi.fn(async () => undefined);
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.writeFolderNote(
      folderNode({ folderPath: "shots/", name: "Tent" }),
      { text: say("# Shots\n") },
      context({ access: writing(write), ensureCapability }),
    );
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "shots/" });
    expect(write).toHaveBeenCalledWith("flow", "picture.flow.html", "space:shots/Tent.md", "# Shots\n");
    expect(outputs).toEqual({ path: say("/shots/Tent.md") });
  });

  it("asks a wired folder's grant as a wired one, and takes a wired name", async () => {
    const write = vi.fn(async () => undefined);
    const ensureCapability = vi.fn(async () => true);
    await NODE_EXECUTORS.writeFolderNote(
      folderNode({ name: "Unused" }),
      { path: say("/film/shots/"), name: say("Tent"), text: say("x") },
      context({ access: writing(write), ensureCapability }),
    );
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "space:film/shots", wired: true });
    expect(write).toHaveBeenCalledWith("flow", "picture.flow.html", "space:film/shots/Tent.md", "x");
  });

  it("repairs a name into one file name, so it stays in the folder, and adds .md once", async () => {
    const write = vi.fn(async () => undefined);
    for (const [name, written] of [
      ["Act 1/Tent", "space:shots/Act 1-Tent.md"],
      ["Tent.md", "space:shots/Tent.md"],
      ["../Tent", "space:shots/Tent.md"],
    ]) {
      await NODE_EXECUTORS.writeFolderNote(
        folderNode({ folderPath: "shots/" }),
        { name: say(name), text: say("x") },
        context({ access: writing(write) }),
      );
      expect(write, name).toHaveBeenLastCalledWith("flow", "picture.flow.html", written, "x");
    }
  });

  it("fails, naming why, with no folder, no name, a name nothing is left of, no text, or a denied grant", async () => {
    const write = vi.fn(async () => undefined);
    const run = (config: Record<string, unknown>, inputs: Record<string, PortValue>, allowed = true) =>
      NODE_EXECUTORS.writeFolderNote(
        folderNode(config),
        inputs,
        context({ access: writing(write), ensureCapability: vi.fn(async () => allowed) }),
      );
    await expect(run({ name: "Tent" }, { text: say("x") })).rejects.toThrow(
      "Drag the folder to write into onto this node",
    );
    await expect(run({ folderPath: "shots/" }, { text: say("x") })).rejects.toThrow(
      "Write Folder Note has no name for the note",
    );
    await expect(run({ folderPath: "shots/", name: "???" }, { text: say("x") })).rejects.toThrow(
      '"???" can\'t name a note',
    );
    await expect(run({ folderPath: "shots/", name: "Tent" }, {})).rejects.toThrow(
      "Write Folder Note has no text connected",
    );
    await expect(run({ folderPath: "shots/", name: "Tent" }, { text: say("x") }, false)).rejects.toThrow(
      'Permission denied to write in "shots/"',
    );
    expect(write).not.toHaveBeenCalled();
  });
});

describe("Write Table", () => {
  const columns = [
    { id: "name", type: "text", label: "Shot" },
    { id: "framing", type: "select", label: "Framing", options: ["WS", "MS"] },
    { id: "duration", type: "integer", label: "Duration" },
  ];
  const card = [{ field: "name", columns: 2 }, { heading: "Camera" }];
  const tableNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "writeTable-1",
    type: "writeTable",
    position: { x: 0, y: 0 },
    config: { tablePath: "tools/shot-list.table.html", columns, card, layout: "cards", ...config },
  });
  const say = (value: string) => ({ type: "text" as const, value });
  const rows = (value: unknown) => ({ type: "object" as const, value });
  const writing = (writeTable = vi.fn(async (_k, _p, target: string) => ({ path: target.replace("space:", "") }))) => ({
    ...context().access,
    writeTable,
  });

  it("writes the recorded shape and each row's cells as the named Table, behind writeDocument on the folder", async () => {
    const writeTable = vi.fn(async () => ({ path: "shots/Tent.table.html" }));
    const ensureCapability = vi.fn(async () => true);
    const wrote = vi.fn();
    const outputs = await NODE_EXECUTORS.writeTable(
      tableNode({ folderPath: "shots/", name: "Tent" }),
      {
        rows: rows([
          { name: "111A", framing: "WS", duration: 4 },
          { name: "111B", extra: null },
        ]),
      },
      context({ access: writing(writeTable), ensureCapability, wrote }),
    );
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "shots/" });
    expect(writeTable).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      "space:shots/Tent.table.html",
      { columns, card, layout: "cards" },
      [{ name: "111A", framing: "WS", duration: "4" }, { name: "111B" }],
    );
    expect(wrote).toHaveBeenCalledWith("shots/Tent.table.html");
    expect(outputs).toEqual({ path: say("/shots/Tent.table.html") });
  });

  it("asks a wired folder's grant as a wired one, takes a wired name, and adds .table.html once", async () => {
    const writeTable = vi.fn(async (_kind, _path, _target: string) => ({ path: "x" }));
    const ensureCapability = vi.fn(async () => true);
    await NODE_EXECUTORS.writeTable(
      tableNode({ name: "Unused" }),
      { path: say("/film/shots/"), name: say("Act 1/Tent.table.html"), rows: rows([]) },
      context({ access: writing(writeTable), ensureCapability }),
    );
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "space:film/shots", wired: true });
    expect(writeTable.mock.calls[0][2]).toBe("space:film/shots/Act 1-Tent.table.html");
  });

  it("fails, naming why, before any write", async () => {
    const writeTable = vi.fn();
    const run = (config: Record<string, unknown>, inputs: Record<string, PortValue>, allowed = true) =>
      NODE_EXECUTORS.writeTable(
        tableNode(config),
        inputs,
        context({ access: writing(writeTable), ensureCapability: vi.fn(async () => allowed) }),
      );
    const some = { rows: rows([{ name: "111A" }]) };
    await expect(run({ name: "Tent" }, some)).rejects.toThrow("Drag the folder to write into onto this node");
    await expect(run({ folderPath: "shots/" }, some)).rejects.toThrow("Write Table has no name for the Table");
    await expect(run({ folderPath: "shots/", name: "???" }, some)).rejects.toThrow('"???" can\'t name a Table');
    await expect(run({ folderPath: "shots/", name: "Tent", tablePath: "" }, some)).rejects.toThrow(
      "Drag a Table onto this node for its columns",
    );
    await expect(run({ folderPath: "shots/", name: "Tent", columns: [] }, some)).rejects.toThrow(
      "The Table to write has no columns",
    );
    await expect(run({ folderPath: "shots/", name: "Tent" }, {})).rejects.toThrow("Write Table has no rows connected");
    await expect(run({ folderPath: "shots/", name: "Tent" }, { rows: rows({ name: "x" }) })).rejects.toThrow(
      "Its rows input isn't a list of rows",
    );
    await expect(
      run({ folderPath: "shots/", name: "Tent" }, { rows: rows([{ name: "a" }, { name: ["b"] }]) }),
    ).rejects.toThrow('Row 2: Field "name" is a list, not a single value');
    await expect(run({ folderPath: "shots/", name: "Tent" }, some, false)).rejects.toThrow(
      'Permission denied to write in "shots/"',
    );
    expect(writeTable).not.toHaveBeenCalled();
  });
});

describe("Add to Note", () => {
  const addNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "addToNote-1",
    type: "addToNote",
    position: { x: 0, y: 0 },
    config: { notePath: "notes/log.md", ...config },
  });
  const text = { text: { type: "text" as const, value: "- shipped" } };
  const accessWith = (addToNote: NodeExecutionContext["access"]["addToNote"]) => ({
    ...context().access,
    addToNote,
  });

  it("hands the host its text and where it goes, behind writeDocument on the note, and passes the note on", async () => {
    const addToNote = vi.fn(async () => undefined);
    const ensureCapability = vi.fn(async () => true);
    const outputs = await NODE_EXECUTORS.addToNote(
      addNode({ affixMode: "prepend" }),
      text,
      context({ access: accessWith(addToNote), ensureCapability }),
    );
    expect(outputs).toEqual({ path: { type: "text", value: "/notes/log.md" } });
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "notes/log.md" });
    expect(addToNote).toHaveBeenCalledWith("flow", "picture.flow.html", "notes/log.md", "- shipped", "prepend");
  });

  it("appends when its affixMode is blank or unknown", async () => {
    const addToNote = vi.fn(async (..._args: Parameters<NodeExecutionContext["access"]["addToNote"]>) => undefined);
    await NODE_EXECUTORS.addToNote(addNode({}), text, context({ access: accessWith(addToNote) }));
    await NODE_EXECUTORS.addToNote(addNode({ affixMode: "after" }), text, context({ access: accessWith(addToNote) }));
    expect(addToNote.mock.calls.map((call) => call[4])).toEqual(["append", "append"]);
  });

  it("adds nothing on a denied grant", async () => {
    const addToNote = vi.fn(async () => undefined);
    const denied = context({ access: accessWith(addToNote), ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.addToNote(addNode({}), text, denied)).rejects.toThrow(
      'Permission denied to write "notes/log.md"',
    );
    expect(addToNote).not.toHaveBeenCalled();
  });

  it("fails, naming why, with no note, a file that isn't a note, or no text", async () => {
    await expect(NODE_EXECUTORS.addToNote(addNode({ notePath: "" }), text, context())).rejects.toThrow(
      "Drag the note to write into onto this node",
    );
    await expect(NODE_EXECUTORS.addToNote(addNode({ notePath: "plan.table.html" }), text, context())).rejects.toThrow(
      '"plan.table.html" is no longer a markdown note',
    );
    await expect(NODE_EXECUTORS.addToNote(addNode({}), {}, context())).rejects.toThrow(
      "Add to Note has no text connected",
    );
  });
});

describe("Make Object", () => {
  const columns = [
    { id: "prompt", label: "Prompt", type: "text" },
    { id: "image", label: "Image", type: "media" },
    { id: "keep", label: "Keep", type: "checkbox" },
    { id: "width", label: "Width", type: "integer" },
    { id: "status", label: "Status", type: "select", options: ["Draft", "Final"] },
    { id: "added", label: "Added", type: "datetime", default: "now" },
  ];
  const objectNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "makeObject-1",
    type: "makeObject",
    position: { x: 0, y: 0 },
    config: { tablePath: "renders/log.table.html", columns, ...config },
  });

  // What the card holds only stands in for a wire; a column given neither is
  // left out, for the Table to fill in from itself when the row is added.
  it("takes a wired value over what the card holds, and leaves a column given neither out", async () => {
    const outputs = await NODE_EXECUTORS.makeObject(
      objectNode({ values: { prompt: "typed on the card", status: "Final", keep: "", width: "640" } }),
      {
        prompt: { type: "text", value: "a red door" },
        image: { type: "text", value: "renders/red-door-1a2b3c.png" },
        keep: { type: "boolean", value: true },
      },
      context(),
    );
    expect(outputs).toEqual({
      object: {
        type: "object",
        value: { prompt: "a red door", image: "renders/red-door-1a2b3c.png", keep: true, width: 640, status: "Final" },
      },
    });
  });

  it("fails on a number typed on the card that isn't a whole one", async () => {
    await expect(NODE_EXECUTORS.makeObject(objectNode({ values: { width: "wide" } }), {}, context())).rejects.toThrow(
      '"Width" isn\'t a whole number',
    );
  });
});

describe("Add Row", () => {
  const rowNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "addRow-1",
    type: "addRow",
    position: { x: 0, y: 0 },
    config: { tablePath: "renders/log.table.html", ...config },
  });
  const accessWith = (addRow: NodeExecutionContext["access"]["addRow"]) => ({
    read: requestFlowRead,
    write: vi.fn(),
    addRow,
    updateRow: vi.fn(),
    addToNote: vi.fn(),
    generate: vi.fn(),
    generateOptions: vi.fn(),
    generateObjects: vi.fn(),
    writeTable: vi.fn(),
    saveImage: vi.fn(),
    generateImage: vi.fn(),
    classRows: vi.fn(),
    matchDocuments: vi.fn(),
    generateVideo: vi.fn(),
  });
  const row = (value: unknown) => ({ type: "object" as const, value });

  // Everything wired beats everything typed: a column's pin, then the row's
  // field, then what the card holds; a column given none is left out.
  it("fills a column from its pin, else the row's field, else what the card holds", async () => {
    const addRow = vi.fn(async () => ({ path: "renders/log.table.html" }));
    const columns = [
      { id: "prompt", label: "Prompt", type: "text" },
      { id: "keep", label: "Keep", type: "checkbox" },
      { id: "status", label: "Status", type: "select", options: ["Draft", "Final"] },
      { id: "day", label: "Day", type: "text" },
      { id: "note", label: "Note", type: "text" },
    ];
    await NODE_EXECUTORS.addRow(
      rowNode({ columns, values: { prompt: "typed", status: "Final", day: "{{$date}}" } }),
      {
        row: row({ prompt: "from the row", keep: false, status: "Draft" }),
        prompt: { type: "text", value: "from the pin" },
        keep: { type: "boolean", value: true },
      },
      context({ access: accessWith(addRow) }),
    );
    expect(addRow).toHaveBeenCalledWith("flow", "picture.flow.html", "renders/log.table.html", {
      prompt: "from the pin",
      keep: "true",
      status: "Draft",
      day: "2026-11-09",
    });
  });

  it("sends each field of its row as cell text", async () => {
    const addRow = vi.fn(async () => ({ path: "renders/log.table.html" }));
    const ensureCapability = vi.fn(async () => true);
    const wrote = vi.fn();
    const outputs = await NODE_EXECUTORS.addRow(
      rowNode({}),
      { row: row({ prompt: "a red door", image: "renders/red-door-1a2b3c.png", keep: true, width: 1024, gone: null }) },
      context({ access: accessWith(addRow), ensureCapability, wrote }),
    );
    expect(outputs).toEqual({ path: { type: "text", value: "/renders/log.table.html" } });
    expect(ensureCapability).toHaveBeenCalledWith({ type: "writeDocument", path: "renders/log.table.html" });
    expect(addRow).toHaveBeenCalledWith("flow", "picture.flow.html", "renders/log.table.html", {
      prompt: "a red door",
      image: "renders/red-door-1a2b3c.png",
      keep: "true",
      width: "1024",
    });
    expect(wrote).toHaveBeenCalledWith("renders/log.table.html");
  });

  // Read from the Flow's folder, handed on from the root, so it names the
  // Table wherever it is wired. With no row, every column takes a new row's.
  it("passes the Table on from the root, and adds a row of starting values with nothing wired", async () => {
    const addRow = vi.fn(async () => ({ path: "projects/shoot/log.table.html" }));
    const wrote = vi.fn();
    const outputs = await NODE_EXECUTORS.addRow(
      rowNode({ tablePath: "log.table.html" }),
      {},
      context({ access: accessWith(addRow), wrote, flowPath: "projects/shoot/picture.flow.html" }),
    );
    expect(outputs).toEqual({ path: { type: "text", value: "/projects/shoot/log.table.html" } });
    expect(addRow).toHaveBeenCalledWith("flow", "projects/shoot/picture.flow.html", "log.table.html", {});
    expect(wrote).toHaveBeenCalledWith("projects/shoot/log.table.html");
  });

  it("adds nothing on a denied grant, or for a row no Table can hold", async () => {
    const addRow = vi.fn();
    const denied = context({ access: accessWith(addRow), ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.addRow(rowNode({}), {}, denied)).rejects.toThrow(
      'Permission denied to write "renders/log.table.html"',
    );
    const granted = context({ access: accessWith(addRow) });
    await expect(NODE_EXECUTORS.addRow(rowNode({}), { row: row({ tags: ["a"] }) }, granted)).rejects.toThrow(
      'Field "tags" is a list, not a single value',
    );
    expect(addRow).not.toHaveBeenCalled();
  });

  it("fails, naming why, with no Table or a file that isn't one", async () => {
    await expect(NODE_EXECUTORS.addRow(rowNode({ tablePath: "" }), {}, context())).rejects.toThrow(
      "Drag the Table to add rows to onto this node",
    );
    await expect(NODE_EXECUTORS.addRow(rowNode({ tablePath: "notes/log.md" }), {}, context())).rejects.toThrow(
      '"notes/log.md" is no longer a table',
    );
  });
});

describe("Update Row", () => {
  const updateNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "updateRow-1",
    type: "updateRow",
    position: { x: 0, y: 0 },
    config: { tablePath: "renders/log.table.html", ...config },
  });
  const accessWith = (updateRow: NodeExecutionContext["access"]["updateRow"]) => ({
    read: requestFlowRead,
    write: vi.fn(),
    addRow: vi.fn(),
    updateRow,
    addToNote: vi.fn(),
    generate: vi.fn(),
    generateOptions: vi.fn(),
    generateObjects: vi.fn(),
    writeTable: vi.fn(),
    saveImage: vi.fn(),
    generateImage: vi.fn(),
    classRows: vi.fn(),
    matchDocuments: vi.fn(),
    generateVideo: vi.fn(),
  });
  const object = (value: unknown) => ({ type: "object" as const, value });
  const columns = [
    { id: "shot", label: "Shot", type: "text" },
    { id: "frame", label: "Frame", type: "media" },
    { id: "status", label: "Status", type: "select", options: ["Draft", "Framed"] },
    { id: "keep", label: "Keep", type: "checkbox" },
    { id: "note", label: "Note", type: "text" },
  ];

  // As Add Row's: a column's pin, then its field in `values`, then what the
  // card holds. A typed blank sets nothing, so the cell keeps what it holds.
  it("sends every field of the row to change, and sets what its pins, values and card give", async () => {
    const updateRow = vi.fn(async () => ({ path: "renders/log.table.html" }));
    const wrote = vi.fn();
    const outputs = await NODE_EXECUTORS.updateRow(
      updateNode({ columns, values: { status: "Framed", note: "", keep: "{{$date}}" } }),
      {
        row: object({ shot: "12A", take: 3, approved: false, tags: ["wide"], gone: null }),
        values: object({ keep: true, status: "Draft" }),
        frame: { type: "text", value: "renders/12a.png" },
      },
      context({ access: accessWith(updateRow), wrote }),
    );
    expect(updateRow).toHaveBeenCalledWith("flow", "picture.flow.html", "renders/log.table.html", {
      match: { shot: "12A", take: "3", approved: "false" },
      values: { keep: "true", status: "Draft", frame: "renders/12a.png" },
    });
    expect(outputs).toEqual({ path: { type: "text", value: "/renders/log.table.html" } });
    expect(wrote).toHaveBeenCalledWith("renders/log.table.html");
  });

  // However the Flow names the Table, the place and id are sent only for a
  // row read from the one it writes.
  it("sends the place and id of a row read from the Table it writes, and none for another's", async () => {
    const updateRow = vi.fn<NodeExecutionContext["access"]["updateRow"]>(async () => ({
      path: "renders/log.table.html",
    }));
    const ours = { shot: "12A" };
    placeRow(ours, "space:renders/log.table.html", 4, "r_0000002a");
    const theirs = { shot: "12A" };
    placeRow(theirs, "space:renders/other.table.html", 4);
    const run = context({ access: accessWith(updateRow) });
    const set = updateNode({ columns, values: { status: "Framed" } });
    await NODE_EXECUTORS.updateRow(set, { row: object(ours) }, run);
    await NODE_EXECUTORS.updateRow(set, { row: object(theirs) }, run);
    await NODE_EXECUTORS.updateRow(set, { row: object({ ...ours }) }, run);
    expect(updateRow.mock.calls.map(([, , , request]) => request)).toEqual([
      { match: { shot: "12A" }, values: { status: "Framed" }, place: 4, id: "r_0000002a" },
      { match: { shot: "12A" }, values: { status: "Framed" } },
      { match: { shot: "12A" }, values: { status: "Framed" } },
    ]);
  });

  it("asks for unchanged rows only when the node says so", async () => {
    const updateRow = vi.fn<NodeExecutionContext["access"]["updateRow"]>(async () => ({
      path: "renders/log.table.html",
    }));
    const set = updateNode({ columns, values: { status: "Framed" }, onlyUnchanged: "true" });
    await NODE_EXECUTORS.updateRow(set, { row: object({ shot: "12A" }) }, context({ access: accessWith(updateRow) }));
    expect(updateRow.mock.calls[0][3]).toEqual({
      match: { shot: "12A" },
      values: { status: "Framed" },
      onlyUnchanged: true,
    });
  });

  it("changes nothing with no row to change, nothing to set, or a denied grant", async () => {
    const updateRow = vi.fn();
    const granted = context({ access: accessWith(updateRow) });
    const row = { row: object({ shot: "12A" }) };
    await expect(NODE_EXECUTORS.updateRow(updateNode({ columns }), {}, granted)).rejects.toThrow(
      "No row to change: wire one into its row input",
    );
    await expect(NODE_EXECUTORS.updateRow(updateNode({ columns }), { row: object(["12A"]) }, granted)).rejects.toThrow(
      "Its row input isn't a record of fields",
    );
    await expect(NODE_EXECUTORS.updateRow(updateNode({ columns, values: { note: "" } }), row, granted)).rejects.toThrow(
      "Nothing to set: give a column a value, wired or typed",
    );
    const denied = context({ access: accessWith(updateRow), ensureCapability: vi.fn(async () => false) });
    await expect(NODE_EXECUTORS.updateRow(updateNode({ columns, values: { note: "x" } }), row, denied)).rejects.toThrow(
      'Permission denied to write "renders/log.table.html"',
    );
    expect(updateRow).not.toHaveBeenCalled();
  });

  it("fails, naming why, with no Table or a file that isn't one", async () => {
    await expect(NODE_EXECUTORS.updateRow(updateNode({ tablePath: "" }), {}, context())).rejects.toThrow(
      "Drag the Table to update onto this node",
    );
    await expect(NODE_EXECUTORS.updateRow(updateNode({ tablePath: "notes/log.md" }), {}, context())).rejects.toThrow(
      '"notes/log.md" is no longer a table',
    );
  });
});

describe("the Generate Image node", () => {
  const imageNode = (config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: "gen-1",
    type: "generateImage",
    position: { x: 0, y: 0 },
    config: { outputFolderPath: "art", ...config },
  });
  const prompt = { prompt: { type: "text" as const, value: "a lighthouse" } };
  const answer = {
    image: { mediaType: "image/png", data: PNG_BASE64 },
    path: "art/shot-12-0123456789ab.png",
    model: "higgsfield/soul_2",
    take: 1,
    reused: false,
    warnings: ["aspect_ratio: asked for 16:10, used 3:2"],
    notes: ["quality: used 2k (default for model)"],
    cost: { amount: 0.12, unit: "credits" },
  };

  // The host answers with the folder as the node spells it, then the file's
  // own name. Failing to read that back would lose a result already paid for.
  it("names the file it made, whatever its folder and prefix hold", async () => {
    const made = async (path: string, config: Record<string, unknown>, wired: Record<string, PortValue> = {}) => {
      const access = { ...context().access, generateImage: vi.fn(async () => ({ ...answer, path })) };
      const outputs = await NODE_EXECUTORS.generateImage(
        imageNode(config),
        { ...prompt, ...wired },
        context({ access }),
      );
      return [outputs.path, outputs.file_name].map((value) => value.type === "text" && value.value);
    };
    expect(await made("takes%20%231/take #3_ab_1.png", { outputFolderPath: "takes%20%231" })).toEqual([
      "/takes #1/take #3_ab_1.png",
      "take #3_ab_1",
    ]);
    // A wire from the space's top folder.
    expect(await made("space:/50%25_ab_1.png", {}, { folder: { type: "text", value: "/" } })).toEqual([
      "/50%25_ab_1.png",
      "50%25_ab_1",
    ]);
  });

  it("asks for its folder, sends the prompt, references, model, ratio and seed, and reports", async () => {
    const generateImage = vi.fn(async () => answer);
    const ensureCapability = vi.fn(async () => true);
    const report = vi.fn();
    const spent = vi.fn();
    const outputs = await NODE_EXECUTORS.generateImage(
      imageNode({ model: "higgsfield/soul_2", aspect_ratio: "16:10", resolution: "2k", seed: "7", prefix: "typed" }),
      {
        ...prompt,
        image_2: { type: "image", ...inlineMedia("image/png", PNG_BASE64) },
        prefix: { type: "text", value: " shot-12 " },
      },
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage,
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
        ensureCapability,
        report,
        spent,
      }),
    );

    expect(ensureCapability).toHaveBeenCalledWith({ type: "generateImage", path: "art" });
    expect(generateImage).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      {
        node: "gen-1",
        folder: "art",
        prompt: "a lighthouse",
        references: [{ pin: 2, image: inlineMedia("image/png", PNG_BASE64) }],
        model: "higgsfield/soul_2",
        aspectRatio: "16:10",
        resolution: "2k",
        seed: "7",
        // A Run makes every node anew.
        take: "new",
        // A wired prefix wins over the widget's, as on every widget input.
        prefix: "shot-12",
      },
      undefined,
    );
    expect(outputs).toEqual({
      // What it was made from is known, so a save never lands on it.
      image: { type: "image", ...inlineMedia("image/png", PNG_BASE64, { from: [`space:${answer.path}`] }) },
      path: { type: "text", value: `/${answer.path}` },
      file_name: { type: "text", value: "shot-12-0123456789ab" },
      // What the call used and got, the seed as the host sends it for the take.
      details: {
        type: "object",
        value: {
          model: "higgsfield/soul_2",
          take: 1,
          seed: 7,
          aspect_ratio: "16:10",
          resolution: "2k",
          reused: false,
          cost: 0.12,
          cost_unit: "credits",
          path: `/${answer.path}`,
        },
      },
      folder: { type: "text", value: "/art/" },
    });
    // The card shows what changed of what it sent; the record keeps every note.
    expect(report).toHaveBeenCalledWith("gen-1", ["Spent 0.12 credits.", "aspect_ratio: asked for 16:10, used 3:2"]);
    expect(spent).toHaveBeenCalledWith("gen-1", {
      media: "image",
      model: "higgsfield/soul_2",
      path: answer.path,
      reused: false,
      cost: { amount: 0.12, unit: "credits" },
      notes: ["aspect_ratio: asked for 16:10, used 3:2", "quality: used 2k (default for model)"],
    });
  });

  // Each item of a For Each counts its own takes, so the node names no
  // number: the host finds the newest for the inputs it is sent.
  it("asks for a new take on a Run and on its own Generate, and for its newest when a Generate holds it", async () => {
    const generateImage = vi.fn(async (..._args: unknown[]) => answer);
    const access = { ...context().access, generateImage };
    const asked = async (regenerating?: string) => {
      await NODE_EXECUTORS.generateImage(imageNode(), prompt, context({ access, regenerating }));
      return generateImage.mock.lastCall?.[2];
    };
    expect(await asked()).toMatchObject({ take: "new" });
    expect(await asked("gen-1")).toMatchObject({ take: "new" });
    expect(await asked("gen-2")).toMatchObject({ take: "newest" });
  });

  it("says when a result was found again rather than generated", async () => {
    const report = vi.fn();
    const generateImage = vi.fn(async () => ({ ...answer, reused: true, warnings: [], cost: undefined }));
    await NODE_EXECUTORS.generateImage(
      imageNode(),
      prompt,
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage,
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
        report,
      }),
    );
    expect(report).toHaveBeenCalledWith("gen-1", [`Reused ${answer.path}: these inputs were generated before.`]);
  });

  it("sends the prompt as typed, with each reference's pin, for the host to spell", async () => {
    const generateImage = vi.fn(async () => answer);
    const face = { type: "image" as const, ...inlineMedia("image/png", PNG_BASE64) };
    const outfit = { type: "image" as const, ...inlineMedia("image/jpeg", PNG_BASE64) };
    await NODE_EXECUTORS.generateImage(
      imageNode(),
      {
        prompt: { type: "text", value: "The face from @image_2 on the outfit from @image_14, not @image_31." },
        image_2: face,
        image_14: outfit,
      },
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage,
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
    );
    expect(generateImage).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        prompt: "The face from @image_2 on the outfit from @image_14, not @image_31.",
        references: [
          { pin: 2, image: inlineMedia("image/png", PNG_BASE64) },
          { pin: 14, image: inlineMedia("image/jpeg", PNG_BASE64) },
        ],
      }),
      undefined,
    );
  });

  it("refuses a mention of an empty image port before asking for the grant", async () => {
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.generateImage(
        imageNode(),
        {
          prompt: { type: "text", value: "Light it like @image_3" },
          image_1: { type: "image", ...inlineMedia("image/png", PNG_BASE64) },
        },
        context({ ensureCapability }),
      ),
    ).rejects.toThrow("The prompt names @image_3, but no image is connected to image_3");
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  // A prompt bringing one image names image_2's as @image_3.
  it("sends its pins' images after a prompt's own, counted on from them", async () => {
    const generateImage = vi.fn(async () => answer);
    const keeper = inlineMedia("image/png", PNG_BASE64);
    const picture = { type: "image" as const, ...inlineMedia("image/jpeg", PNG_BASE64) };
    await NODE_EXECUTORS.generateImage(
      imageNode(),
      { prompt: { type: "prompt", text: "@image_1 by @image_3", images: [keeper] }, image_2: picture },
      context({ access: { ...context().access, read: requestFlowRead, generateImage } }),
    );
    expect(generateImage).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        prompt: "@image_1 by @image_3",
        references: [
          { pin: 1, image: keeper },
          { pin: 3, image: inlineMedia("image/jpeg", PNG_BASE64) },
        ],
      }),
      undefined,
    );
  });

  it("refuses a mention of an empty pin past a prompt's images, and too many images, before asking for the grant", async () => {
    const ensureCapability = vi.fn(async () => true);
    const picture = { type: "image" as const, ...inlineMedia("image/png", PNG_BASE64) };
    const carried = {
      type: "prompt" as const,
      text: "@image_2 at dusk",
      images: [inlineMedia("image/png", PNG_BASE64)],
    };
    const run = (inputs: Record<string, PortValue>) =>
      NODE_EXECUTORS.generateImage(imageNode(), inputs, context({ ensureCapability }));
    await expect(run({ prompt: carried, image_2: picture })).rejects.toThrow(
      "The prompt names @image_2, but it brings 1 image and no image is connected to image_1",
    );
    const many = { ...carried, text: "@image_1", images: Array.from({ length: 30 }, () => carried.images[0]) };
    await expect(run({ prompt: many, image_1: picture })).rejects.toThrow(
      "The prompt brings 30 images and 1 more is wired in, more than the 30 a node takes",
    );
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("takes a decimal ratio, as Load Image writes one", async () => {
    const generateImage = vi.fn(async () => answer);
    await NODE_EXECUTORS.generateImage(
      imageNode(),
      { ...prompt, aspect_ratio: { type: "text", value: "1.85:1" } },
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate: vi.fn(),
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage,
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
    );
    expect(generateImage).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ aspectRatio: "1.85:1" }),
      undefined,
    );
  });

  it("writes a price as a user reads it", () => {
    expect(describeCost({ amount: 0.12, unit: "credits" })).toBe("0.12 credits");
    expect(describeCost({ amount: 0.1 + 0.2, unit: "credits" })).toBe("0.3 credits");
    expect(describeCost({ amount: 1, unit: "credits" })).toBe("1 credit");
    const image = { media: "image" as const, model: "h/soul_2", path: "art/a.png" };
    expect(describeSpend({ ...image, reused: false, cost: answer.cost })).toBe("Spent 0.12 credits · art/a.png");
    expect(describeSpend({ ...image, reused: true })).toBe("Reused, nothing spent · art/a.png");
    // A video's price is the quote asked before its job.
    const clip = { media: "video" as const, model: "h/seedance1_5", path: "clips/a.mp4", reused: false };
    expect(describeSpend({ ...clip, cost: { amount: 2.4, unit: "credits" } })).toBe("Quoted 2.4 credits · clips/a.mp4");
    expect(spendEntry({ ...clip, cost: { amount: 2.4, unit: "credits" } })).toEqual([
      "VIDEO",
      "Generate Video · h/seedance1_5",
      "Quoted 2.4 credits · clips/a.mp4",
    ]);
    // Every note goes under the price, the ones its card leaves out too.
    const notes = ["duration: asked for 7, used 8 (nearest)", "mode: used omni_reference (a frame came)"];
    expect(spendEntry({ ...clip, cost: { amount: 15, unit: "credits" }, notes })[2]).toBe(
      ["Quoted 15 credits · clips/a.mp4", ...notes].join("\n"),
    );
    expect(spendEntry({ ...image, reused: true })[0]).toBe("IMAGE");
  });

  it("refuses to run without its folder, a prompt, a readable ratio and size, or the grant", async () => {
    await expect(NODE_EXECUTORS.generateImage(imageNode({ outputFolderPath: "" }), prompt, context())).rejects.toThrow(
      "Drag the folder for results onto this node",
    );
    await expect(NODE_EXECUTORS.generateImage(imageNode(), {}, context())).rejects.toThrow("no prompt connected");
    await expect(NODE_EXECUTORS.generateImage(imageNode({ aspect_ratio: "wide" }), prompt, context())).rejects.toThrow(
      "isn't width:height",
    );
    await expect(NODE_EXECUTORS.generateImage(imageNode({ resolution: "2k; rm" }), prompt, context())).rejects.toThrow(
      `Resolution "2k; rm" isn't a size name, such as 2k`,
    );
    await expect(
      NODE_EXECUTORS.generateImage(imageNode(), prompt, context({ ensureCapability: vi.fn(async () => false) })),
    ).rejects.toThrow('Permission denied to generate images into "art"');
  });
});

describe("the Prompt node's images", () => {
  const promptNode = (config: Record<string, unknown>): FlowNodeInstance => ({
    id: "prompt-1",
    type: "prompt",
    position: { x: 0, y: 0 },
    config,
  });
  const held = promptNode({ text: "@image_1 climbs @image_2", imagePaths: ["art/keeper.png", "lib:stills/tower.jpg"] });
  const reading = () =>
    vi.fn(async (_kind: string, _flow: string, path: string) => ({
      kind: "image" as const,
      mediaType: path.endsWith(".png") ? "image/png" : "image/jpeg",
      data: PNG_BASE64,
    }));

  it("hands its text and images on by prompt, each read under its own grant", async () => {
    const read = reading();
    const ensureCapability = vi.fn(async () => true);
    const access = { ...context().access, read };
    const outputs = await NODE_EXECUTORS.prompt(held, {}, context({ access, ensureCapability }), new Set(["prompt"]));
    expect(ensureCapability.mock.calls).toEqual([
      [{ type: "readFile", path: "art/keeper.png" }],
      [{ type: "readFile", path: "lib:stills/tower.jpg" }],
    ]);
    expect(read.mock.calls.map((call) => call[2])).toEqual(["art/keeper.png", "lib:stills/tower.jpg"]);
    expect(outputs.prompt).toEqual({
      type: "prompt",
      text: "@image_1 climbs @image_2",
      images: [
        { ...inlineMedia("image/png", PNG_BASE64), path: "/art/keeper.png" },
        { ...inlineMedia("image/jpeg", PNG_BASE64), path: "lib:stills/tower.jpg" },
      ],
    });
  });

  // What a note holds, so no Generate node reads one as its own pin's.
  it("writes each image in its text output as an embed, reading none while only text is wired", async () => {
    const read = reading();
    const ensureCapability = vi.fn(async () => true);
    const access = { ...context().access, read };
    const outputs = await NODE_EXECUTORS.prompt(held, {}, context({ access, ensureCapability }), new Set(["text"]));
    expect(outputs.text).toEqual({
      type: "text",
      value: "![keeper](/art/keeper.png) climbs ![tower](lib:stills/tower.jpg)",
    });
    expect(outputs.prompt).toEqual({ type: "prompt", text: "@image_1 climbs @image_2", images: [] });
    expect(read).not.toHaveBeenCalled();
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("refuses a file that isn't a raster image before asking, and a read it isn't let make", async () => {
    const ensureCapability = vi.fn(async () => false);
    await expect(
      NODE_EXECUTORS.prompt(promptNode({ imagePaths: ["art/logo.svg"] }), {}, context({ ensureCapability })),
    ).rejects.toThrow("art/logo.svg");
    expect(ensureCapability).not.toHaveBeenCalled();
    await expect(
      NODE_EXECUTORS.prompt(promptNode({ imagePaths: ["art/keeper.png"] }), {}, context({ ensureCapability })),
    ).rejects.toThrow('Permission denied to read "art/keeper.png"');
  });

  it("holds at most as many images as a Generate node takes", async () => {
    const many = Array.from({ length: 31 }, (_, index) => `art/${index}.png`);
    await expect(NODE_EXECUTORS.prompt(promptNode({ imagePaths: many }), {}, context())).rejects.toThrow(
      "A Prompt holds at most 30 images, and this one names 31",
    );
  });

  describe("with text and a prompt wired in", () => {
    const keeper = { ...inlineMedia("image/png", PNG_BASE64), path: "/art/keeper.png" };
    // An image a Generate Text was given on a pin: read from no file.
    const still = { ...inlineMedia("image/png", PNG_BASE64), pin: 1 };
    const brought = { type: "prompt" as const, text: "@image_1 waits by @image_2", images: [keeper, still] };
    const access = () => ({ ...context().access, read: reading() });

    it("takes a wired text in place of its own, as written", async () => {
      const outputs = await NODE_EXECUTORS.prompt(
        promptNode({ text: "typed" }),
        { text: textOf("wired {{$date}}") },
        context(),
        new Set(["prompt"]),
      );
      expect(outputs.prompt).toEqual({ type: "prompt", text: "wired {{$date}}", images: [] });
    });

    // The typed text is kept in the node, for when the wire goes.
    it("takes a wired prompt in place of its own text, the prompt's images before its own", async () => {
      const tower = promptNode({ text: "@image_1 at dusk", imagePaths: ["lib:stills/tower.jpg"] });
      const outputs = await NODE_EXECUTORS.prompt(
        tower,
        { prompt: brought },
        context({ access: access() }),
        new Set(["prompt", "text"]),
      );
      expect(outputs.prompt).toEqual({
        type: "prompt",
        text: "@image_1 waits by @image_2",
        images: [keeper, still, { ...inlineMedia("image/jpeg", PNG_BASE64), path: "lib:stills/tower.jpg" }],
      });
      expect(outputs.text).toEqual({ type: "text", value: "![keeper](/art/keeper.png) waits by @image_2" });
    });

    it("takes a wired prompt that brings no text, never falling back on its own", async () => {
      const outputs = await NODE_EXECUTORS.prompt(
        promptNode({ text: "typed" }),
        { prompt: { ...brought, text: "" } },
        context(),
        new Set(["prompt", "text"]),
      );
      expect(outputs.prompt).toEqual({ type: "prompt", text: "", images: [keeper, still] });
      expect(outputs.text).toEqual({ type: "text", value: "" });
    });

    it("takes a wired text over a wired prompt's, which still brings its images", async () => {
      const outputs = await NODE_EXECUTORS.prompt(
        promptNode({ text: "typed" }),
        { prompt: brought, text: textOf("Only @image_2") },
        context(),
        new Set(["prompt"]),
      );
      expect(outputs.prompt).toEqual({ type: "prompt", text: "Only @image_2", images: [keeper, still] });
    });

    it("holds at most 30 images with those a wired prompt brings", async () => {
      const thirty = { ...brought, images: Array.from({ length: 30 }, () => keeper) };
      await expect(
        NODE_EXECUTORS.prompt(promptNode({ imagePaths: ["art/lamp.png"] }), { prompt: thirty }, context()),
      ).rejects.toThrow("The prompt wired in brings 30 images and this Prompt holds 1, past the 30 a prompt can carry");
    });
  });
});

describe("the Generate Text node's images", () => {
  const textNode: FlowNodeInstance = { id: "text-1", type: "generateText", position: { x: 0, y: 0 }, config: {} };
  const picture = { type: "image" as const, ...inlineMedia("image/png", PNG_BASE64) };

  it("sends each wired image under its pin's id, past the fifth too", async () => {
    const generate = vi.fn(async () => ({ reply: "Similar.", model: "m" }));
    await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "text", value: "Compare @image_2 with @image_12" }, image_2: picture, image_12: picture },
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate,
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
    );
    expect(generate).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        instruction: "Compare @image_2 with @image_12",
        images: {
          image_2: { mediaType: "image/png", data: PNG_BASE64 },
          image_12: { mediaType: "image/png", data: PNG_BASE64 },
        },
      }),
      undefined,
    );
  });

  it("refuses a prompt naming an empty pin before asking for the grant", async () => {
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.generateText(
        textNode,
        { prompt: { type: "text", value: "Describe @image_3" }, image_1: picture },
        context({ ensureCapability }),
      ),
    ).rejects.toThrow("The prompt names @image_3, but no image is connected to image_3");
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("sends a prompt's own images under the first pins' ids", async () => {
    const generate = vi.fn(async () => ({ reply: "Alike.", model: "m" }));
    const image = inlineMedia("image/png", PNG_BASE64);
    const sent = { mediaType: "image/png", data: PNG_BASE64 };
    await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "prompt", text: "Compare @image_1 with @image_2", images: [image, image] } },
      context({
        access: {
          read: requestFlowRead,
          write: vi.fn(),
          addRow: vi.fn(),
          updateRow: vi.fn(),
          addToNote: vi.fn(),
          generate,
          generateOptions: vi.fn(),
          generateObjects: vi.fn(),
          writeTable: vi.fn(),
          saveImage: vi.fn(),
          generateImage: vi.fn(),
          classRows: vi.fn(),
          matchDocuments: vi.fn(),
          generateVideo: vi.fn(),
        },
      }),
    );
    expect(generate).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        instruction: "Compare @image_1 with @image_2",
        images: { image_1: sent, image_2: sent },
      }),
      undefined,
    );
  });
});

describe("a Generate node's details", () => {
  it("records the model that ran and the effort it ran at, null for the model's own", async () => {
    const node = (type: string): FlowNodeInstance => ({ id: "gen-1", type, position: { x: 0, y: 0 }, config: {} });
    const access = {
      ...context().access,
      read: requestFlowRead,
      generate: vi.fn(async () => ({ reply: "Shot 1", model: "openai/gpt-5", effort: "high" as const })),
      generateOptions: vi.fn(async () => ({ options: ["a"], model: "openai/gpt-5" })),
      generateObjects: vi.fn(async () => ({
        objects: [],
        model: "anthropic/claude-haiku-4-5",
        effort: "low" as const,
      })),
    };
    const prompt = { prompt: { type: "prompt" as const, text: "Go", images: [] } };
    const details = async (type: "generateText" | "generateOptions" | "generateObjects") =>
      (await NODE_EXECUTORS[type](node(type), prompt, context({ access }))).details;
    expect(await details("generateText")).toEqual({ type: "object", value: { model: "openai/gpt-5", effort: "high" } });
    expect(await details("generateOptions")).toEqual({
      type: "object",
      value: { model: "openai/gpt-5", effort: null },
    });
    expect(await details("generateObjects")).toEqual({
      type: "object",
      value: { model: "anthropic/claude-haiku-4-5", effort: "low" },
    });
  });

  it("records a reused image as reused, with no cost, and no seed when none was typed", async () => {
    const image: FlowNodeInstance = {
      id: "gen-1",
      type: "generateImage",
      position: { x: 0, y: 0 },
      config: { outputFolderPath: "art" },
    };
    const generateImage = vi.fn(async () => ({
      image: { mediaType: "image/png" as const, data: PNG_BASE64 },
      path: "art/shot_0003.png",
      model: "openai/gpt-image-1",
      take: 3,
      reused: true,
      warnings: [],
    }));
    const outputs = await NODE_EXECUTORS.generateImage(
      image,
      { prompt: { type: "prompt", text: "A lighthouse", images: [] } },
      context({ access: { ...context().access, read: requestFlowRead, generateImage } }),
    );
    expect(outputs.details).toEqual({
      type: "object",
      value: {
        model: "openai/gpt-image-1",
        take: 3,
        seed: null,
        aspect_ratio: "1:1",
        resolution: null,
        reused: true,
        cost: null,
        cost_unit: null,
        path: "/art/shot_0003.png",
      },
    });
  });
});

describe("what Generate Text hands on by prompt", () => {
  const textNode: FlowNodeInstance = { id: "text-1", type: "generateText", position: { x: 0, y: 0 }, config: {} };
  const answering = (reply: string) => ({
    ...context().access,
    read: requestFlowRead,
    generate: vi.fn(async () => ({ reply, model: "m" })),
  });
  const keeper = { ...inlineMedia("image/png", PNG_BASE64), path: "/art/keeper.png" };

  // The user wired them in, so they go on whether the reply names them or not.
  it("hands its reply on with every image its prompt brought, named as it named them", async () => {
    const outputs = await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "prompt", text: "Write a shot for @image_1", images: [keeper, keeper] } },
      context({ access: answering("@image_2 waits as @image_1 climbs") }),
    );
    expect(outputs.prompt).toEqual({
      type: "prompt",
      text: "@image_2 waits as @image_1 climbs",
      images: [keeper, keeper],
    });
    expect(outputs.text).toEqual({ type: "text", value: "@image_2 waits as @image_1 climbs" });
  });

  it("hands its pins' images on in pin order, each mention of one renumbered to match, keeping its pin", async () => {
    const picture = { type: "image" as const, ...inlineMedia("image/png", PNG_BASE64) };
    const outputs = await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "text", value: "Compare them" }, image_2: picture, image_12: picture },
      context({ access: answering("@image_12 is darker than @image_2") }),
    );
    expect(outputs.prompt).toEqual({
      type: "prompt",
      text: "@image_2 is darker than @image_1",
      images: [
        { ...inlineMedia("image/png", PNG_BASE64), pin: 2 },
        { ...inlineMedia("image/png", PNG_BASE64), pin: 12 },
      ],
    });
    expect(outputs.text).toEqual({ type: "text", value: "@image_12 is darker than @image_2" });
  });

  it("hands a prompt's images on first, then its pins', each mention renumbered to match", async () => {
    const picture = { type: "image" as const, ...inlineMedia("image/jpeg", PNG_BASE64) };
    const generate = vi.fn(async () => ({ reply: "@image_3 stands beside @image_1", model: "m" }));
    const outputs = await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "prompt", text: "Place @image_1 by @image_3", images: [keeper] }, image_2: picture },
      context({ access: { ...answering(""), generate } }),
    );
    expect(generate.mock.calls[0]).toEqual([
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        images: {
          image_1: { mediaType: "image/png", data: PNG_BASE64 },
          image_3: { mediaType: "image/jpeg", data: PNG_BASE64 },
        },
      }),
      undefined,
    ]);
    expect(outputs.prompt).toEqual({
      type: "prompt",
      text: "@image_2 stands beside @image_1",
      images: [keeper, { ...inlineMedia("image/jpeg", PNG_BASE64), pin: 2 }],
    });
  });

  // What was wired goes on whatever the reply says; a context's picture only when named.
  it("hands on its context's pictures the reply names, after the images it was given", async () => {
    const picture = {
      pin: 3,
      path: "/story/world/Lina.png",
      note: "/story/world/Lina.md",
      mediaType: "image/png" as const,
      data: "LINA",
    };
    const access = {
      ...context().access,
      read: requestFlowRead,
      generate: vi.fn(async () => ({ reply: "@image_3 waits as @image_1 climbs", model: "m", pictures: [picture] })),
    };
    const outputs = await NODE_EXECUTORS.generateText(
      textNode,
      {
        prompt: { type: "text", value: "Write the shot" },
        image_1: { type: "image", ...inlineMedia("image/png", PNG_BASE64) },
      },
      context({ access }),
    );
    expect(outputs.prompt).toEqual({
      type: "prompt",
      text: "@image_2 waits as @image_1 climbs",
      images: [
        { ...inlineMedia("image/png", PNG_BASE64), pin: 1 },
        { ...inlineMedia("image/png", "LINA"), path: "/story/world/Lina.png", note: "/story/world/Lina.md" },
      ],
    });
  });

  it("hands a reply given no images on as a prompt with none", async () => {
    const outputs = await NODE_EXECUTORS.generateText(
      textNode,
      { prompt: { type: "text", value: "Name a kite." } },
      context({ access: answering("Skylark") }),
    );
    expect(outputs.prompt).toEqual({ type: "prompt", text: "Skylark", images: [] });
  });
});

// One record of each settled call, for the Console and the run's surface.
describe("a text generation as it settles", () => {
  const textNode: FlowNodeInstance = { id: "text-1", type: "generateText", position: { x: 0, y: 0 }, config: {} };
  const prompt = { prompt: { type: "text" as const, value: "Name a kite." } };
  const withGenerate = (generate: NodeExecutionContext["access"]["generate"]) => ({
    read: requestFlowRead,
    write: vi.fn(),
    addRow: vi.fn(),
    updateRow: vi.fn(),
    addToNote: vi.fn(),
    generate,
    generateOptions: vi.fn(),
    generateObjects: vi.fn(),
    writeTable: vi.fn(),
    saveImage: vi.fn(),
    generateImage: vi.fn(),
    classRows: vi.fn(),
    matchDocuments: vi.fn(),
    generateVideo: vi.fn(),
  });

  it("hands on the host's answer, the indicator lit around the call alone", async () => {
    const generated = vi.fn();
    const run = context({ generated, access: withGenerate(vi.fn(async () => ({ reply: "Hawk", model: "m" }))) });
    vi.mocked(run.beginLlmActivity).mockImplementation(() => expect(generated).not.toHaveBeenCalled());
    await NODE_EXECUTORS.generateText(textNode, prompt, run);
    expect(generated).toHaveBeenCalledWith("text-1", { failed: false, result: { reply: "Hawk", model: "m" } });
    expect(run.beginLlmActivity).toHaveBeenCalledTimes(1);
    expect(run.endLlmActivity).toHaveBeenCalledTimes(1);
  });

  it("hands on what a failed call failed with, and still fails the node", async () => {
    const generated = vi.fn();
    const refused = new Error("The model refused.");
    const run = context({ generated, access: withGenerate(vi.fn(async () => Promise.reject(refused))) });
    await expect(NODE_EXECUTORS.generateText(textNode, prompt, run)).rejects.toBe(refused);
    expect(generated).toHaveBeenCalledWith("text-1", { failed: true, error: refused });
    expect(run.endLlmActivity).toHaveBeenCalledTimes(1);
  });

  it("sends the effort its config names, and none at the model's default", async () => {
    const generate = vi.fn(async (_kind: string, _path: string, _body: { effort?: string }) => ({
      reply: "Hawk",
      model: "m",
    }));
    const run = context({ access: withGenerate(generate) });
    await NODE_EXECUTORS.generateText({ ...textNode, config: { effort: "high" } }, prompt, run);
    await NODE_EXECUTORS.generateText(textNode, prompt, run);
    expect(generate.mock.calls[0][2]).toMatchObject({ effort: "high" });
    expect(generate.mock.calls[1][2]).not.toHaveProperty("effort");
  });

  it("hands on nothing of a call the run stopped", async () => {
    const generated = vi.fn();
    const stop = new AbortController();
    const generate = vi.fn(async () => {
      stop.abort();
      throw new DOMException("The operation was aborted.", "AbortError");
    });
    const run = context({ generated, signal: stop.signal, access: withGenerate(generate) });
    await expect(NODE_EXECUTORS.generateText(textNode, prompt, run)).rejects.toThrow("aborted");
    expect(generated).not.toHaveBeenCalled();
  });
});

describe("the Generate Video node", () => {
  const videoNode = (config: Record<string, unknown> = {}): FlowNodeInstance => ({
    id: "clip-1",
    type: "generateVideo",
    position: { x: 0, y: 0 },
    config: { outputFolderPath: "clips", ...config },
  });
  const prompt = { prompt: { type: "text" as const, value: "steam rises from the cup" } };
  const frame = { type: "image" as const, ...inlineMedia("image/png", PNG_BASE64) };
  const answer = {
    path: "clips/shot-12-0123456789ab.mp4",
    model: "higgsfield/seedance1_5",
    take: 1,
    reused: false,
    resumed: false,
    warnings: ["aspect_ratio: asked for 21:9, used 16:9 (closest supported aspect ratio)"],
    quote: { amount: 2.4, unit: "credits" },
  };
  const access = (generateVideo: NodeExecutionContext["access"]["generateVideo"]) => ({
    read: vi.fn(),
    write: vi.fn(),
    addRow: vi.fn(),
    updateRow: vi.fn(),
    addToNote: vi.fn(),
    generate: vi.fn(),
    generateOptions: vi.fn(),
    generateObjects: vi.fn(),
    writeTable: vi.fn(),
    saveImage: vi.fn(),
    generateImage: vi.fn(),
    classRows: vi.fn(),
    matchDocuments: vi.fn(),
    generateVideo,
  });

  it("asks for its folder, sends the prompt, frames, model, ratio, resolution, duration and a new take, and reports", async () => {
    const generateVideo = vi.fn(async () => answer);
    const ensureCapability = vi.fn(async () => true);
    const report = vi.fn();
    const spent = vi.fn();
    const outputs = await NODE_EXECUTORS.generateVideo(
      videoNode({
        model: "higgsfield/seedance1_5",
        aspect_ratio: "21:9",
        resolution: "1080p",
        duration: "4",
        prefix: "shot-12",
      }),
      { ...prompt, start_frame: frame, end_frame: { type: "image", ...inlineMedia("image/jpeg", PNG_BASE64) } },
      context({ access: access(generateVideo), ensureCapability, report, spent }),
    );

    expect(ensureCapability).toHaveBeenCalledWith({ type: "generateVideo", path: "clips" });
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      {
        node: "clip-1",
        folder: "clips",
        prompt: "steam rises from the cup",
        startFrame: inlineMedia("image/png", PNG_BASE64),
        endFrame: inlineMedia("image/jpeg", PNG_BASE64),
        model: "higgsfield/seedance1_5",
        aspectRatio: "21:9",
        resolution: "1080p",
        duration: "4",
        take: "new",
        prefix: "shot-12",
        prefixTyped: "shot-12",
      },
      undefined,
    );
    // No port carries video: the clip leaves by its path, its name and its folder.
    expect(outputs).toEqual({
      path: { type: "text", value: `/${answer.path}` },
      file_name: { type: "text", value: "shot-12-0123456789ab" },
      details: {
        type: "object",
        value: {
          model: "higgsfield/seedance1_5",
          take: 1,
          aspect_ratio: "21:9",
          resolution: "1080p",
          duration: 4,
          reused: false,
          cost: 2.4,
          cost_unit: "credits",
          path: `/${answer.path}`,
        },
      },
      folder: { type: "text", value: "/clips/" },
    });
    expect(report).toHaveBeenCalledWith("clip-1", ["Quoted 2.4 credits.", answer.warnings[0]]);
    expect(spent).toHaveBeenCalledWith("clip-1", {
      media: "video",
      model: "higgsfield/seedance1_5",
      path: answer.path,
      reused: false,
      cost: { amount: 2.4, unit: "credits" },
      notes: answer.warnings,
    });
  });

  it("sends its reference images with their pins, and the prompt as typed", async () => {
    const generateVideo = vi.fn(async () => answer);
    await NODE_EXECUTORS.generateVideo(
      videoNode(),
      { prompt: { type: "text", value: "@image_3 walks past @image_1" }, image_1: frame, image_3: frame },
      context({ access: access(generateVideo) }),
    );
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        prompt: "@image_3 walks past @image_1",
        references: [
          { pin: 1, image: inlineMedia("image/png", PNG_BASE64) },
          { pin: 3, image: inlineMedia("image/png", PNG_BASE64) },
        ],
      }),
      undefined,
    );
  });

  it("refuses frames beside references, and a mention of an empty pin, before asking for the grant", async () => {
    const ensureCapability = vi.fn(async () => true);
    const run = (inputs: Record<string, PortValue>) =>
      NODE_EXECUTORS.generateVideo(videoNode(), { ...prompt, ...inputs }, context({ ensureCapability }));
    await expect(run({ start_frame: frame, image_1: frame })).rejects.toThrow(
      "Generate Video sends frames or references, not both",
    );
    await expect(run({ prompt: { type: "text", value: "@image_2 at dawn" }, image_1: frame })).rejects.toThrow(
      "The prompt names @image_2, but no image is connected to image_2",
    );
    expect(ensureCapability).not.toHaveBeenCalled();
  });

  it("sends a prompt's images as references, and refuses them beside a frame", async () => {
    const generateVideo = vi.fn(async () => answer);
    const image = inlineMedia("image/png", PNG_BASE64);
    const carried = { type: "prompt" as const, text: "@image_1 walks in", images: [image] };
    await NODE_EXECUTORS.generateVideo(videoNode(), { prompt: carried }, context({ access: access(generateVideo) }));
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ prompt: "@image_1 walks in", references: [{ pin: 1, image }] }),
      undefined,
    );
    await expect(
      NODE_EXECUTORS.generateVideo(videoNode(), { prompt: carried, start_frame: frame }, context()),
    ).rejects.toThrow("Generate Video sends frames or references, not both. Put the frame in the prompt instead");
  });

  it("passes mixed references through Prompt and numbers wired clips after the prompt's own", async () => {
    const generateVideo = vi.fn(async () => answer);
    const ctx = context({ access: access(generateVideo) });
    const note = "/world/Lina.md";
    const audio = { note, mediaType: "audio/mpeg", digest: "a".repeat(64), path: "lib:studio/voice #1.mp3" };
    const video = { note, mediaType: "video/mp4", digest: "b".repeat(64), path: "/world/turn.mp4" };
    const carried: PortValue = {
      type: "prompt",
      text: "@audio_1 with @video_1 then @video_2",
      images: [],
      videos: [video],
      audio: [audio],
    };
    const passthrough = await NODE_EXECUTORS.prompt(
      { ...videoNode(), type: "prompt", config: {} },
      { prompt: carried },
      ctx,
    );
    expect(passthrough.prompt).toEqual(carried);
    expect(passthrough.text).toEqual({
      type: "text",
      value: "[voice #1](lib:studio/voice%20%231.mp3) with [turn](/world/turn.mp4) then @video_2",
    });
    const end = "c".repeat(64);
    const facts = { width: 120, height: 90, frameRate: 24, duration: 5 };
    const second: PortValue = { type: "video", ...fileMedia("space:clips/end.mp4", end, "video/mp4", facts) };
    await NODE_EXECUTORS.generateVideo(videoNode(), { prompt: passthrough.prompt, video_1: second }, ctx);
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({
        prompt: carried.text,
        videoReferences: [
          { pin: 1, path: video.path, digest: video.digest },
          { pin: 2, path: "/clips/end.mp4", digest: end },
        ],
        audioReferences: [{ pin: 1, path: "lib:studio/voice%20%231.mp3", digest: audio.digest }],
      }),
      undefined,
    );
    await expect(NODE_EXECUTORS.generateVideo(videoNode(), { prompt: carried }, ctx)).rejects.toThrow("@video_2");
    await expect(
      NODE_EXECUTORS.generateVideo(videoNode(), { prompt: { ...carried, text: "@audio_2" } }, ctx),
    ).rejects.toThrow("no matching audio reference");
    await expect(NODE_EXECUTORS.generateVideo(videoNode(), { prompt: carried, end_frame: frame }, ctx)).rejects.toThrow(
      "frames or references",
    );
    expect(generateVideo).toHaveBeenCalledTimes(1);
  });

  it("refuses audio and video on image-only generators before asking to spend", async () => {
    const ctx = context();
    const clip = { path: "/voice.wav", mediaType: "audio/wav", digest: "a".repeat(64), note: "/Lina.md" };
    const inputs: Record<string, PortValue> = {
      prompt: { type: "prompt", text: "use this voice", images: [], audio: [clip] },
    };
    for (const type of ["generateImage", "generateText"] as const) {
      await expect(NODE_EXECUTORS[type]({ ...videoNode(), type }, inputs, ctx)).rejects.toThrow(
        "only image references",
      );
    }
    expect(ctx.ensureCapability).not.toHaveBeenCalled();
  });

  it("sends no frame it wasn't given, and says when it collected a clip an earlier run started", async () => {
    const report = vi.fn();
    const generateVideo = vi.fn(async () => ({ ...answer, resumed: true, warnings: [] }));
    await NODE_EXECUTORS.generateVideo(videoNode(), prompt, context({ access: access(generateVideo), report }));
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ startFrame: undefined, endFrame: undefined, take: "new" }),
      undefined,
    );
    expect(report).toHaveBeenCalledWith("clip-1", [
      "Collected the clip an earlier run started.",
      "Quoted 2.4 credits.",
    ]);
  });

  it("asks for a new take on its own Generate, and for its newest when a Generate holds it", async () => {
    const generateVideo = vi.fn(async (..._args: unknown[]) => answer);
    const asked = async (regenerating: string) => {
      await NODE_EXECUTORS.generateVideo(videoNode(), prompt, context({ access: access(generateVideo), regenerating }));
      return generateVideo.mock.lastCall?.[2];
    };
    expect(await asked("clip-1")).toMatchObject({ take: "new" });
    expect(await asked("clip-2")).toMatchObject({ take: "newest" });
  });

  it("sends the node's model settings, and none when it keeps none", async () => {
    const generateVideo = vi.fn(async () => ({ ...answer, warnings: [] }));
    const run = (config: Record<string, unknown>) =>
      NODE_EXECUTORS.generateVideo(videoNode(config), prompt, context({ access: access(generateVideo) }));
    await run({ modelSettings: { mode: "pro", generate_audio: false, cfg_scale: 0.5, junk: { deep: 1 } } });
    await run({});
    const sent = (generateVideo.mock.calls as unknown as Array<[string, string, GenerateVideoRequestBody]>).map(
      ([, , request]) => request,
    );
    expect(sent[0].modelSettings).toEqual({ mode: "pro", generate_audio: false, cfg_scale: 0.5 });
    expect(sent[1]).not.toHaveProperty("modelSettings");
  });

  it("refuses a picked mode its inputs can't take, before asking for anything", async () => {
    const generateVideo = vi.fn(async () => ({ ...answer, warnings: [] }));
    const ensureCapability = vi.fn(async () => true);
    await expect(
      NODE_EXECUTORS.generateVideo(
        videoNode({ modelSettings: { mode: "video_edit" } }),
        prompt,
        context({ access: access(generateVideo), ensureCapability }),
      ),
    ).rejects.toThrow('Mode "video_edit" needs a clip on a video reference');
    expect(ensureCapability).not.toHaveBeenCalled();
    expect(generateVideo).not.toHaveBeenCalled();
  });

  // A blank was the model's own default before these selects lost it.
  it("reads a blank setting, saved or wired, as its preset", async () => {
    const generateVideo = vi.fn(async () => ({ ...answer, warnings: [] }));
    const blank = { type: "text" as const, value: "" };
    await NODE_EXECUTORS.generateVideo(
      videoNode({ aspect_ratio: "", duration: "" }),
      { ...prompt, resolution: blank },
      context({ access: access(generateVideo) }),
    );
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ aspectRatio: "1:1", resolution: "480p", duration: "3" }),
      undefined,
    );
  });

  // The digits, as a pick sends them, so a clip made from a pick is found
  // again from the same number on a wire.
  it("sends a wired duration as the digits a pick would, and refuses one that isn't whole seconds", async () => {
    const generateVideo = vi.fn(async () => ({ ...answer, warnings: [] }));
    await NODE_EXECUTORS.generateVideo(
      videoNode({ duration: "4" }),
      { ...prompt, duration: { type: "number", value: 30 } },
      context({ access: access(generateVideo) }),
    );
    expect(generateVideo).toHaveBeenCalledWith(
      "flow",
      "picture.flow.html",
      expect.objectContaining({ duration: "30" }),
      undefined,
    );
    await expect(
      NODE_EXECUTORS.generateVideo(
        videoNode(),
        { ...prompt, duration: { type: "number", value: 7.5 } },
        context({ access: access(generateVideo) }),
      ),
    ).rejects.toThrow('Duration "7.5" isn\'t a whole number of seconds, such as 5');
    expect(generateVideo).toHaveBeenCalledTimes(1);
  });

  it("says when a clip was found again rather than generated", async () => {
    const report = vi.fn();
    const generateVideo = vi.fn(async () => ({ ...answer, reused: true, warnings: [], quote: undefined }));
    await NODE_EXECUTORS.generateVideo(videoNode(), prompt, context({ access: access(generateVideo), report }));
    expect(report).toHaveBeenCalledWith("clip-1", [`Reused ${answer.path}: these inputs were generated before.`]);
  });

  it("refuses to run without its folder, a prompt, a readable ratio, resolution or duration, or the grant", async () => {
    const run = (node: FlowNodeInstance, overrides: Partial<NodeExecutionContext> = {}) =>
      NODE_EXECUTORS.generateVideo(node, prompt, context({ access: access(vi.fn(async () => answer)), ...overrides }));
    await expect(run(videoNode({ outputFolderPath: "" }))).rejects.toThrow(
      "Drag the folder for results onto this node",
    );
    await expect(NODE_EXECUTORS.generateVideo(videoNode(), {}, context())).rejects.toThrow(
      "Generate Video has no prompt connected",
    );
    await expect(run(videoNode({ aspect_ratio: "wide" }))).rejects.toThrow('Aspect ratio "wide" isn\'t width:height');
    await expect(run(videoNode({ resolution: "HD" }))).rejects.toThrow(
      'Resolution "HD" isn\'t a video size, such as 720p',
    );
    await expect(run(videoNode({ duration: "4.5" }))).rejects.toThrow(
      'Duration "4.5" isn\'t a whole number of seconds, such as 5',
    );
    await expect(run(videoNode(), { ensureCapability: async () => false })).rejects.toThrow(
      'Permission denied to generate videos into "clips"',
    );
  });
});

// context()'s clock: Monday 2026-11-09, 14:30:05, an hour east of UTC.
const textOf = (value: string) => ({ type: "text" as const, value });
const nodeOf = (type: string, config: Record<string, unknown>): FlowNodeInstance => ({
  id: `${type}-1`,
  type,
  position: { x: 0, y: 0 },
  config,
});

describe("Active Row", () => {
  const active = nodeOf("activeRow", {});
  const table = () => ({
    path: "work/samples.table.html",
    hasSelection: false,
    read: vi.fn(() => ({ content: "", selection: "" })),
    replaceSelection: vi.fn(),
    showResult: vi.fn(),
    rows: {
      columns: [
        { id: "source", type: "text" as const, label: "Source" },
        { id: "picture", type: "media" as const, label: "Picture" },
      ],
      rows: [{ values: { source: "ticked" } }],
    },
    activeRow: { row: { id: "r2", values: { source: "in focus", picture: "example.png" } }, place: 1 },
  });

  it("gives the row in focus, keeping its identity and resolving its paths against the Table", async () => {
    const run = context({ document: table(), flowPath: "tools/check.flow.html" });
    const { row, path } = await NODE_EXECUTORS.activeRow(active, {}, run, new Set(["row", "path"]));
    expect(path).toEqual(textOf("/work/samples.table.html"));
    expect(row).toEqual({ type: "object", value: { source: "in focus", picture: "/work/example.png" } });
    expect(rowPlace(row.type === "object" && row.value)).toEqual({
      table: "space:work/samples.table.html",
      index: 1,
      id: "r2",
    });
    expect(run.ensureCapability).toHaveBeenCalledWith({ type: "readCurrentDocument" });
    expect(run.document?.read).toHaveBeenCalledOnce();
  });

  it("asks nothing when only path is wired or when the Table has no active row", async () => {
    const document = table();
    const run = context({ document });
    expect(await NODE_EXECUTORS.activeRow(active, {}, run, new Set(["path"]))).toEqual({
      path: textOf("/work/samples.table.html"),
    });
    run.document = { ...document, activeRow: undefined };
    await expect(NODE_EXECUTORS.activeRow(active, {}, run)).rejects.toThrow(/Focus a row/);
    expect(run.ensureCapability).not.toHaveBeenCalled();
    expect(document.read).not.toHaveBeenCalled();
  });

  it("requires permission and a readable Table before returning the row", async () => {
    const document = table();
    const denied = context({ document, ensureCapability: async () => false });
    await expect(NODE_EXECUTORS.activeRow(active, {}, denied)).rejects.toThrow(/Permission denied/);
    expect(document.read).not.toHaveBeenCalled();
    document.read.mockImplementation(() => {
      throw new Error("private Table");
    });
    await expect(NODE_EXECUTORS.activeRow(active, {}, context({ document }))).rejects.toThrow("private Table");
  });
});

describe("Select Item", () => {
  const pick = nodeOf("selectItem", {
    prompt: "Choose",
    template: "{{index}} · {{source}}\n{{match_score}}%",
    allow_skip: "true",
  });
  const listOf = (...value: unknown[]): PortValue => ({ type: "object", value });
  const skipped = { index: { type: "number", value: 0 }, selected: { type: "boolean", value: false } };

  it("formats once, passing only labels to the host and keeping the chosen object intact", async () => {
    const first = { source: "{{source}}", translation: "one", match_score: 97 };
    const second = { ...first, translation: "two" };
    const selectItem = vi.fn(async () => 2);
    const outputs = await NODE_EXECUTORS.selectItem(pick, { list: listOf(first, second) }, context({ selectItem }));
    expect(selectItem).toHaveBeenCalledWith({
      prompt: "Choose",
      options: ["1 · {{source}}\n97%", "2 · {{source}}\n97%"],
      allowSkip: true,
    });
    expect(outputs.index).toEqual({ type: "number", value: 2 });
    expect(outputs.selected).toEqual({ type: "boolean", value: true });
    expect(outputs.item.type === "object" && outputs.item.value).toBe(second);
  });

  it("marks only the filled field, even when other fields and literal text repeat it", async () => {
    const item = { source: "old", translation: "old", hidden: "private" };
    const selectItem = vi.fn(async () => 1);
    const inputs = {
      list: listOf(item, { translation: "old" }),
      template: textOf("{{translation}} {{source}} old {{source}} {{source:fmt}}"),
      compare_field: textOf("source"),
      compare_to: textOf(" new "),
    };
    const outputs = await NODE_EXECUTORS.selectItem(pick, inputs, context({ selectItem }));
    expect(selectItem).toHaveBeenCalledWith({
      prompt: "Choose",
      options: ["old old old old {{source:fmt}}", "old {{source}} old {{source}} {{source:fmt}}"],
      comparison: {
        text: "new",
        ranges: [
          [
            { from: 4, to: 7 },
            { from: 12, to: 15 },
          ],
          [],
        ],
      },
      allowSkip: true,
    });
    expect(outputs.item.type === "object" && outputs.item.value).toBe(item);
  });

  it("keeps Markdown separate from literal values and sends only the fields used by the template", async () => {
    const template = "**{{index}}** {{source}}\n---\n{{translation}}";
    const node = nodeOf("selectItem", { template, compare_to: "new", compare_field: "source" });
    const item = { source: "**old**", translation: "{{source}}", hidden: "private" };
    const selectItem = vi.fn(async () => 1);
    const result = await NODE_EXECUTORS.selectItem(
      node,
      { list: listOf(item), markdown: { type: "boolean", value: true } },
      context({ selectItem }),
    );
    expect(selectItem).toHaveBeenCalledWith({
      prompt: "Select an item",
      options: ["**1** **old**\n---\n{{source}}"],
      markdown: {
        template,
        values: [{ index: "1", source: "**old**", translation: "{{source}}" }],
        compare: { field: "source", text: "new" },
      },
      allowSkip: false,
    });
    expect(result.item.type === "object" && result.item.value).toBe(item);
  });

  it("lets a false wire disable Markdown and keeps untemplated values literal", async () => {
    const node = nodeOf("selectItem", { markdown: "true", template: "{{item}}" });
    const list = listOf("**literal**");
    const selectItem = vi.fn(async () => 1);
    const run = context({ selectItem });
    await NODE_EXECUTORS.selectItem(node, { list, markdown: { type: "boolean", value: false } }, run);
    await NODE_EXECUTORS.selectItem(node, { list, template: textOf("") }, run);
    for (const n of [1, 2]) {
      expect(selectItem).toHaveBeenNthCalledWith(n, {
        prompt: "Select an item",
        options: ["**literal**"],
        allowSkip: false,
      });
    }
  });

  it("compares scalar items and disables the comparison on a blank wire or an unused field", async () => {
    const node = nodeOf("selectItem", { template: "{{item}}", compare_to: "new", compare_field: "item" });
    const inputs = { list: listOf("old") };
    const selectItem = vi.fn(async () => 1);
    const run = context({ selectItem });
    await NODE_EXECUTORS.selectItem(node, inputs, run);
    expect(selectItem).toHaveBeenCalledWith({
      prompt: "Select an item",
      options: ["old"],
      comparison: { text: "new", ranges: [[{ from: 0, to: 3 }]] },
      allowSkip: false,
    });
    for (const [port, value] of Object.entries({ compare_to: "", compare_field: "", template: "old" })) {
      await NODE_EXECUTORS.selectItem(node, { ...inputs, [port]: textOf(value) }, run);
      expect(selectItem).toHaveBeenLastCalledWith({ prompt: "Select an item", options: ["old"], allowSkip: false });
    }
  });

  it("lets a wired blank and false override stored fields and refuses a disallowed skip", async () => {
    const selectItem = vi.fn(async () => 0);
    const inputs = {
      list: listOf("A", "B"),
      prompt: textOf(""),
      template: textOf(""),
      allow_skip: { type: "boolean", value: false } as const,
    };
    await expect(NODE_EXECUTORS.selectItem(pick, inputs, context({ selectItem }))).rejects.toThrow(/from the list/);
    expect(selectItem).toHaveBeenCalledWith({ prompt: "Select an item", options: ["A", "B"], allowSkip: false });
  });

  it("skips without giving an item, asking only for a nonempty list", async () => {
    const selectItem = vi.fn(async () => 0);
    expect(await NODE_EXECUTORS.selectItem(pick, { list: listOf() }, context({ selectItem }))).toEqual(skipped);
    expect(selectItem).not.toHaveBeenCalled();
    expect(
      await NODE_EXECUTORS.selectItem(
        pick,
        { list: listOf("one"), template: textOf("{{item}}") },
        context({ selectItem }),
      ),
    ).toEqual(skipped);
    expect(selectItem).toHaveBeenCalledWith({ prompt: "Choose", options: ["one"], allowSkip: true });
  });

  it("refuses a non-list, missing host or invalid choice", async () => {
    const inputs = { list: listOf("one") };
    await expect(NODE_EXECUTORS.selectItem(pick, { list: textOf("one") }, context())).rejects.toThrow(/list/);
    await expect(NODE_EXECUTORS.selectItem(pick, inputs, context())).rejects.toThrow(/needs a user/);
    for (const index of [-1, 0.5, 2]) {
      const run = context({ selectItem: async () => index });
      await expect(NODE_EXECUTORS.selectItem(pick, inputs, run)).rejects.toThrow(/from the list/);
    }
  });
});

describe("Join Text", () => {
  const join = (config: Record<string, unknown>, inputs: Record<string, PortValue> = {}) =>
    NODE_EXECUTORS.joinText(nodeOf("joinText", { separator: ", ", ...config }), inputs, context());

  it("joins unlisted texts in slot order, keeping whitespace and skipping gaps and empty boxes", async () => {
    expect(await join({ text_1: "a", text_6: "f", text_4: "\n", text_3: "c", textSlots: [5] })).toEqual({
      text: textOf("a, c, \n, f"),
    });
  });

  it("joins a run's value for an exposed text beyond the slots listed", async () => {
    const node = { ...nodeOf("joinText", { text_1: "hello", separator: " " }), exposed: ["text_4"] };
    const run = applyRunInputs({ nodes: [node], edges: [] }, { "joinText-1.text_4": "world" });
    expect(await NODE_EXECUTORS.joinText(run.nodes[0], {}, context())).toEqual({ text: textOf("hello world") });
  });

  it("skips an empty box, but joins an empty text that comes down a wire", async () => {
    const config = { text_1: "a", text_2: "", text_3: "c", textSlots: [3] };
    expect(await join(config)).toEqual({ text: textOf("a, c") });
    expect(await join(config, { text_2: textOf("") })).toEqual({ text: textOf("a, , c") });
  });

  it("joins a wired text the list leaves out", async () => {
    expect(await join({ text_1: "a" }, { text_5: textOf("e") })).toEqual({ text: textOf("a, e") });
  });

  it("keeps a wired empty text in place of the slot's typed value", async () => {
    expect(await join({ text_1: "a", text_5: "typed" }, { text_5: textOf("") })).toEqual({ text: textOf("a, ") });
  });

  it("joins a wired list's empty items too", async () => {
    expect(await join({ text_1: "not joined" }, { list: { type: "object", value: ["a", "", "c"] } })).toEqual({
      text: textOf("a, , c"),
    });
  });
});

describe("dates in typed text", () => {
  it("fills a Prompt's text and a text box's, from the run's one reading", async () => {
    expect(
      await NODE_EXECUTORS.prompt(nodeOf("prompt", { text: "Log {{$date}} at {{$date:%H:%M}}" }), {}, context()),
    ).toEqual({
      prompt: { type: "prompt", text: "Log 2026-11-09 at 14:30", images: [] },
      text: textOf("Log 2026-11-09 at 14:30"),
    });
    const join = nodeOf("joinText", {
      text_1: "{{$date:%A}}",
      text_2: "day {{$date:%-d}}",
      text_3: "{{$Date}}",
      textSlots: [3],
      separator: ", ",
    });
    expect(await NODE_EXECUTORS.joinText(join, {}, context())).toEqual({ text: textOf("Monday, day 9, 2026-11-09") });
  });

  it("uses a wired value as it arrives", async () => {
    const join = nodeOf("joinText", { text_1: "{{$date}}", text_2: "", separator: "" });
    expect(await NODE_EXECUTORS.joinText(join, { text_1: textOf("{{$date}}") }, context())).toEqual({
      text: textOf("{{$date}}"),
    });
  });

  // The host matches a result already made against the prefix as typed, so
  // the run sends it filled and as typed.
  it("fills a Generate node's typed prefix, never a wired one", async () => {
    const generateImage = vi.fn(async (..._args: unknown[]) => ({
      image: { mediaType: "image/png", data: PNG_BASE64 },
      path: "art/x.png",
      model: "m",
      take: 1,
      reused: false,
      warnings: [],
    }));
    const run = (inputs: Record<string, ReturnType<typeof textOf>>) =>
      NODE_EXECUTORS.generateImage(
        nodeOf("generateImage", { outputFolderPath: "art", prefix: "{{$date}}_hero" }),
        { prompt: textOf("a lighthouse"), ...inputs },
        context({ access: { ...context().access, generateImage } }),
      );
    await run({});
    expect(generateImage.mock.lastCall?.[2]).toMatchObject({
      prefix: "2026-11-09_hero",
      prefixTyped: "{{$date}}_hero",
    });
    await run({ prefix: textOf("{{$date}}_wired") });
    expect(generateImage.mock.lastCall?.[2]).toMatchObject({ prefix: "{{$date}}_wired" });
  });

  it("gives a Text's typed text, its dates filled", async () => {
    const text = nodeOf("text", { text: "Shot on {{$date:%b %-d}}, {{starter}} kept" });
    expect(await NODE_EXECUTORS.text(text, {}, context())).toEqual({ text: textOf("Shot on Nov 9, {{starter}} kept") });
    expect(await NODE_EXECUTORS.text(nodeOf("text", {}), {}, context())).toEqual({ text: textOf("") });
  });

  it("fills a Choice's pick after checking it against the options", async () => {
    const choice = nodeOf("choice", { options: "Wide\nShot on {{$date:%b %-d}}", text: "Shot on {{$date:%b %-d}}" });
    expect(await NODE_EXECUTORS.choice(choice, {}, context())).toEqual({ text: textOf("Shot on Nov 9") });
  });

  it("fills Make Object's typed values, never a wired one, and reads nothing", async () => {
    const columns = [
      { id: "day", label: "Day", type: "text" },
      { id: "note", label: "Note", type: "text" },
      { id: "keep", label: "Keep", type: "checkbox" },
    ];
    const values = { day: "{{$date}}", note: "typed", keep: "false" };
    const read = vi.fn();
    const outputs = await NODE_EXECUTORS.makeObject(
      nodeOf("makeObject", { tablePath: "log.table.html", columns, values }),
      { note: textOf("{{$date}}") },
      context({ access: { ...context().access, read } }),
    );
    expect(outputs.object).toEqual({ type: "object", value: { day: "2026-11-09", note: "{{$date}}", keep: false } });
    expect(read).not.toHaveBeenCalled();
  });
});

describe("Template Variables", () => {
  const slots = (...names: string[]) =>
    nodeOf("templateVariables", Object.fromEntries(names.map((name, i) => [`var${i + 1}Name`, name])));

  // A value a slot puts in is never read for placeholders, whichever slot
  // comes first, and a placeholder no slot or date fills stays as written.
  it("fills slots and dates in one pass", async () => {
    const outputs = await NODE_EXECUTORS.templateVariables(
      slots("a", "b"),
      {
        source: textOf("{{a}} / {{b}} / {{$date:%G-W%V}} / {{missing}}"),
        var_1: textOf("has {{b}} and {{$date}}"),
        var_2: textOf("B"),
      },
      context(),
    );
    expect(outputs).toEqual({ text: textOf("has {{b}} and {{$date}} / B / 2026-W46 / {{missing}}") });
  });

  it("keeps a slot's names apart from the host's: one named date fills {{date}}, never {{$date}}", async () => {
    const outputs = await NODE_EXECUTORS.templateVariables(
      slots("date"),
      { source: textOf("{{date}} vs {{$date}} vs {{$date:%Y}}"), var_1: textOf("yesterday") },
      context(),
    );
    expect(outputs).toEqual({ text: textOf("yesterday vs 2026-11-09 vs 2026") });
  });

  it("gives no slot a name a placeholder marks with $", async () => {
    const outputs = await NODE_EXECUTORS.templateVariables(
      slots("$date"),
      { source: textOf("{{$date}}"), var_1: textOf("taken") },
      context(),
    );
    expect(outputs).toEqual({ text: textOf("2026-11-09") });
  });

  describe("with a record wired in", () => {
    const row = { name: "111A", duration: 3, insert: false, lens: null, action: "She wakes {{name}}.", takes: [1, 2] };
    const fill = (source: string, inputs: Record<string, PortValue> = {}, node = slots()) =>
      NODE_EXECUTORS.templateVariables(
        node,
        { source: textOf(source), object: { type: "object", value: row }, ...inputs },
        context(),
      );

    // A field's text is never read for placeholders, as a slot's isn't.
    it("fills each placeholder from the field of that name, as Get Field hands one on", async () => {
      expect(
        await fill("{{name}}, {{duration}}s, insert {{insert}}, [{{lens}}]: {{action}} {{Name}} {{$date}}"),
      ).toEqual({
        text: textOf("111A, 3s, insert false, []: She wakes {{name}}. {{Name}} 2026-11-09"),
      });
    });

    it("lets a named, wired slot win over the field of its name", async () => {
      expect(await fill("{{name}} at {{duration}}s", { var_1: textOf("111B") }, slots("name"))).toEqual({
        text: textOf("111B at 3s"),
      });
    });

    it("fails on a placeholder naming a list field, and on an input that isn't a record", async () => {
      await expect(fill("{{takes}}")).rejects.toThrow('Field "takes" is a list, not a single value');
      await expect(
        NODE_EXECUTORS.templateVariables(
          slots(),
          { source: textOf("{{name}}"), object: { type: "object", value: [row] } },
          context(),
        ),
      ).rejects.toThrow("Its object input isn't a record of fields");
    });
  });
});

describe("Math Expression", () => {
  const numberOf = (value: number) => ({ type: "number" as const, value });
  const run = (expression: string, inputs: Record<string, PortValue>) =>
    NODE_EXECUTORS.mathExpression(nodeOf("mathExpression", { expression }), inputs, context());

  it("works out its expression from the numbers wired into a, b and c", async () => {
    expect(await run("round(a / b * 100) + c", { a: numberOf(16), b: numberOf(9), c: numberOf(1) })).toEqual({
      number: numberOf(179),
    });
  });

  it("needs a wire only into the variables its expression names", async () => {
    expect(await run("a - 1", { a: numberOf(3) })).toEqual({ number: numberOf(2) });
    await expect(run("a + b", { a: numberOf(3) })).rejects.toThrow(
      "The expression uses b, and nothing is wired into it",
    );
  });

  it("fails with a blank expression", async () => {
    await expect(NODE_EXECUTORS.mathExpression(nodeOf("mathExpression", {}), {}, context())).rejects.toThrow(
      "Write an expression",
    );
  });
});

describe("Text to Number", () => {
  const run = (text: string) =>
    NODE_EXECUTORS.textToNumber(nodeOf("textToNumber", {}), { text: textOf(text) }, context());

  it("reads a decimal, with any whitespace around it", async () => {
    for (const [text, value] of [
      ["160", 160],
      [" -2\n", -2],
      ["+2.5", 2.5],
      [".5", 0.5],
      ["007", 7],
      [`1${"0".repeat(308)}`, 1e308],
    ] as const) {
      expect(await run(text)).toEqual({ number: { type: "number", value } });
    }
  });

  it("fails when a decimal overflows in either direction", async () => {
    const huge = "9".repeat(309);
    await expect(run(huge)).rejects.toThrow("isn't a number");
    await expect(run(`-${huge}`)).rejects.toThrow("isn't a number");
  });

  it("fails on any other text, a blank one included, and with none connected", async () => {
    for (const text of ["", " ", "160A", "1,000", "1e3", "0x10", "Infinity", "2026-12-23"]) {
      await expect(run(text)).rejects.toThrow(`"${text}" isn't a number`);
    }
    await expect(run("x".repeat(50))).rejects.toThrow(`"${"x".repeat(40)}…" isn't a number`);
    await expect(NODE_EXECUTORS.textToNumber(nodeOf("textToNumber", {}), {}, context())).rejects.toThrow(
      "Text to Number has no text connected",
    );
  });
});

describe("Number to Text", () => {
  const run = (value: number, digits?: string) =>
    NODE_EXECUTORS.numberToText(
      nodeOf("numberToText", digits === undefined ? {} : { digits }),
      { number: { type: "number", value } },
      context(),
    );

  it("writes the number, a whole one padded with zeros to its digits, the sign in front", async () => {
    expect(await run(7)).toEqual({ text: textOf("7") });
    expect(await run(7, "3")).toEqual({ text: textOf("007") });
    expect(await run(-7, "3")).toEqual({ text: textOf("-007") });
    expect(await run(12345, "3")).toEqual({ text: textOf("12345") });
    expect(await run(1.5, "3")).toEqual({ text: textOf("1.5") });
  });

  it("pads nothing for digits outside 1 to 20, and fails with no number", async () => {
    for (const digits of ["", "0", "21", "two", "-3"]) expect(await run(7, digits)).toEqual({ text: textOf("7") });
    await expect(NODE_EXECUTORS.numberToText(nodeOf("numberToText", { digits: "3" }), {}, context())).rejects.toThrow(
      "Number to Text has no number connected",
    );
  });
});

describe("describeContextSent", () => {
  it("lists what went, then what the model searched for, then each message in the order it came", () => {
    const lines = describeContextSent({
      path: "/story/scene.fountain",
      files: ["/story/AGENTS.md", "/story/notes/arc.md"],
      searches: ["Lina", "the cave"],
      messages: [
        { level: "warn", text: "Left out /story/secret.md: it's private." },
        { level: "info", text: "Cut /story/notes/arc.md to its first 8,000 characters." },
        { level: "warn", text: "Stopped looking after 60 seconds." },
      ],
    });
    expect(lines).toEqual([
      "Sent as context:",
      "/story/AGENTS.md",
      "/story/notes/arc.md",
      'Searched for "Lina", "the cave".',
      "Left out /story/secret.md: it's private.",
      "Cut /story/notes/arc.md to its first 8,000 characters.",
      "Stopped looking after 60 seconds.",
    ]);
  });

  it("says when nothing went, with no search line when there was none", () => {
    expect(describeContextSent({ path: "/top.md", files: [], searches: [], messages: [] })).toEqual([
      "Nothing around /top.md to send as context.",
    ]);
  });

  it("lists the pictures the files showed after the files", () => {
    const sent = { path: "/story/scene.fountain", files: ["/story/Lina.md"], searches: [], messages: [] };
    expect(describeContextSent({ ...sent, pictures: ["/story/Lina.png"] })).toEqual([
      "Sent as context:",
      "/story/Lina.md",
      "With the pictures they show:",
      "/story/Lina.png",
    ]);
  });
});
