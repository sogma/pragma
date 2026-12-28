import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { MockImageModelV4, MockVideoModelV4 } from "ai/test";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import type { FlowReadResult, PickedImagePayload } from "../../src/protocol/api.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { fileMedia, inlineMedia, type MediaGraph, mediaAfter } from "../../src/protocol/mediaValue.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import {
  type FlowDocument,
  FlowRequestError,
  performFlowGenerateImage,
  performFlowGenerateVideo,
  performFlowImage,
  performFlowRead,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { grantCapability, revokeCapability } from "../../src/server/grants.ts";
import { installImageProcessor } from "../../src/server/imageProcessor.ts";
import { createJobRunner } from "../../src/server/jobRunner.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { saveDocument } from "../../src/server/saveDocument.ts";
import { createSharpImageProcessor } from "../../src/server/sharpImageProcessor.ts";
import { avif, decoded } from "../support/avif.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { memoryJobStore } from "../support/memoryJobStore.ts";

// An image a run passes on by reference: what a read says of it, and its
// bytes read again, under the Flow's grants, by each node that needs them.

const sha256 = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const base64 = (data: Uint8Array) => Buffer.from(data).toString("base64");
const solid = (background: string, width = 40, height = 30) =>
  sharp({ create: { width, height, channels: 3, background } });
const loadImage = (id: string, imagePath: string): FlowNodeInstance => ({
  id,
  type: "loadImage",
  position: { x: 0, y: 0 },
  config: { imagePath },
});

let space: string;
let library: string;
let photo: Buffer;

const put = (name: string, content: Uint8Array | string) => writeFileSync(path.join(space, name), content);

const flowLoading = (...paths: string[]): string =>
  serializeFlowFile({
    version: "1.0",
    name: "Pictures",
    graph: { nodes: paths.map((each, index) => loadImage(`load-${index}`, each)), edges: [] },
  });

async function open(content?: string): Promise<FlowDocument> {
  if (content !== undefined) put("a.flow.html", content);
  return readFlowDocument(space, "flow", "a.flow.html");
}

// A Flow loading each of `paths`, allowed to read them.
async function granted(...paths: string[]): Promise<FlowDocument> {
  const doc = await open(flowLoading(...paths));
  for (const { key } of doc.capabilities) await grantCapability(space, doc.subject, key);
  return doc;
}

async function refusal(promise: Promise<unknown>): Promise<{ status?: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FlowRequestError) return { status: error.status, message: error.message };
    throw error;
  }
  throw new Error("It was allowed");
}

// The value Load Image makes of a read.
function mediaOf(address: string, read: FlowReadResult): MediaGraph {
  if (read.kind !== "image" || "data" in read) throw new Error("Not an image file");
  return fileMedia(address, read.digest, read.mediaType);
}

beforeEach(async () => {
  const configDir = isolateConfig();
  space = tempSpace("pragma-access-image-");
  library = tempDir("pragma-access-image-library-");
  giveSpaceLibraries(configDir, space, [{ id: "stills", label: "Stills", path: library, access: "read-only" }]);
  photo = await solid("#c04020").png().toBuffer();
  put("photo.png", photo);
  put("copy.png", photo);
});

describe("a read of an image file", () => {
  it("gives its digest, its bytes' count and the size it shows at, never its bytes", async () => {
    const turned = await solid("#204060").jpeg().withMetadata({ orientation: 6 }).toBuffer();
    put("turned.jpg", turned);
    const doc = await granted("photo.png", "turned.jpg");
    expect(await performFlowRead(space, doc, "photo.png")).toEqual({
      kind: "image",
      mediaType: "image/png",
      digest: sha256(photo),
      size: photo.byteLength,
      width: 40,
      height: 30,
    });
    expect(await performFlowRead(space, doc, "turned.jpg")).toMatchObject({ width: 30, height: 40 });
  });

  it("gives an AVIF as the file it is, and no size for one it can't read", async () => {
    const frame = await avif();
    put("frame.avif", frame);
    put("broken.png", "not a picture");
    const doc = await granted("frame.avif", "broken.png");
    expect(await performFlowRead(space, doc, "frame.avif")).toEqual({
      kind: "image",
      mediaType: "image/avif",
      digest: sha256(frame),
      size: frame.byteLength,
      width: 40,
      height: 30,
    });
    expect(await performFlowRead(space, doc, "broken.png")).toMatchObject({ width: null, height: null });
  });
});

describe("the bytes of an image a run passes on", () => {
  const image = (name: string, data: Uint8Array, mediaType = "image/png") =>
    fileMedia(`space:${name}`, sha256(data), mediaType);

  it("are a file's as it is, or an AVIF's as the WebP a model takes", async () => {
    const frame = await avif();
    put("frame.avif", frame);
    const doc = await granted("photo.png", "frame.avif");
    expect(await performFlowImage(space, doc, image("photo.png", photo))).toEqual({
      mediaType: "image/png",
      data: base64(photo),
    });
    const sent = await performFlowImage(space, doc, image("frame.avif", frame, "image/avif"));
    expect(sent.mediaType).toBe("image/webp");
    expect(await decoded(Buffer.from(sent.data, "base64"))).toEqual({ format: "webp", width: 40, height: 30 });

    installImageProcessor({
      ...createSharpImageProcessor(),
      convert: () => Promise.reject(new Error("no image library")),
    });
    try {
      expect(await refusal(performFlowImage(space, doc, image("frame.avif", frame, "image/avif")))).toEqual({
        status: 400,
        message: `"/frame.avif": Couldn't convert this AVIF image to WebP: no image library`,
      });
    } finally {
      installImageProcessor(createSharpImageProcessor());
    }
  });

  it("are a file's by its name, where a stored path escapes a # and a %", async () => {
    writeFileSync(path.join(library, "take #1 50%.png"), photo);
    const doc = await granted("lib:stills/take%20%231%2050%25.png");
    const read = await performFlowRead(space, doc, "lib:stills/take%20%231%2050%25.png");
    const media = mediaOf("lib:stills/take #1 50%.png", read);
    expect((await performFlowImage(space, doc, media)).data).toBe(base64(photo));
  });

  it("are refused for a file the Flow may not read, one that changed and one that is gone, each by name", async () => {
    const doc = await granted("photo.png");
    expect(await refusal(performFlowImage(space, doc, image("copy.png", photo)))).toEqual({
      status: 400,
      message: `This flow doesn't declare a read of "/copy.png"`,
    });
    put("photo.png", await solid("#000000").png().toBuffer());
    expect(await refusal(performFlowImage(space, doc, image("photo.png", photo)))).toEqual({
      status: 400,
      message: '"/photo.png" changed after the Flow read it. Run again to use the new version',
    });
    rmSync(path.join(space, "photo.png"));
    expect(await refusal(performFlowImage(space, doc, image("photo.png", photo)))).toEqual({
      status: 404,
      message: 'No file at "/photo.png"',
    });
  });

  it.each(["photo.png", "copy.png"])("need the permission for each of two files alike, %s too", async (name) => {
    const doc = await granted("photo.png", "copy.png");
    const both: MediaGraph = {
      ...image("photo.png", photo),
      files: [...image("photo.png", photo).files, ...image("copy.png", photo).files],
    };
    expect((await performFlowImage(space, doc, both)).data).toBe(base64(photo));
    await revokeCapability(space, doc.subject, `readFile:space:${name}`);
    expect((await refusal(performFlowImage(space, doc, both))).status).toBe(403);
  });

  it("are its own for an image no file holds, unless it isn't one a model takes", async () => {
    const doc = await granted("photo.png");
    expect(await performFlowImage(space, doc, inlineMedia("image/png", base64(photo)))).toEqual({
      mediaType: "image/png",
      data: base64(photo),
    });
    expect((await refusal(performFlowImage(space, doc, inlineMedia("image/svg+xml", base64(photo))))).message).toBe(
      "An image in a run must be a JPEG, PNG, GIF or WebP as base64",
    );
    const edited = mediaAfter("sparkle", "", [inlineMedia("image/png", base64(photo))]);
    expect(await refusal(performFlowImage(space, doc, edited))).toEqual({
      status: 400,
      message: `This version of Pragma can't draw the step "sparkle"`,
    });
  });
});

// An edit made while a run goes changes what the Flow on disk declares, and
// the run goes on with what it read.
describe("a run's images after an edit", () => {
  const media = () => fileMedia("space:photo.png", sha256(photo), "image/png");
  const KEY = "readFile:space:photo.png";

  // The run reads photo.png, then its node is given another file.
  async function edited(run: string): Promise<FlowDocument> {
    const doc = await granted("photo.png");
    await performFlowRead(space, doc, "photo.png", run);
    const file = { filePath: path.join(space, "a.flow.html"), relativePath: "a.flow.html" };
    await saveDocument(space, file, flowLoading("copy.png"));
    return open();
  }

  it("are still read for the run that read them, and for no other", async () => {
    const doc = await edited("run-1");
    expect((await performFlowImage(space, doc, media(), "run-1")).data).toBe(base64(photo));
    const undeclared = { status: 400, message: `This flow doesn't declare a read of "/photo.png"` };
    expect(await refusal(performFlowImage(space, doc, media(), "run-2"))).toEqual(undeclared);
    expect(await refusal(performFlowImage(space, doc, media()))).toEqual(undeclared);
  });

  it("are refused once the permission is taken back, or the file changes", async () => {
    const doc = await edited("run-3");
    put("photo.png", await solid("#000000").png().toBuffer());
    expect((await refusal(performFlowImage(space, doc, media(), "run-3"))).message).toContain("changed after");
    put("photo.png", photo);
    await revokeCapability(space, doc.subject, KEY);
    expect((await refusal(performFlowImage(space, doc, media(), "run-3"))).status).toBe(400);
  });
});

// A result is found again by a name made from what its model was sent, so
// the name of one already paid for never changes.
describe("the name of a result made from an image", () => {
  const PROMPT = "A red door at dusk";
  let doc: FlowDocument;
  let sent: Record<"PNG" | "AVIF" | "picked image", { image: MediaGraph; bytes: PickedImagePayload }>;

  let made: Uint8Array;
  const CLIP = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
  const response = { timestamp: new Date(), modelId: "m", headers: undefined };
  const store = memoryJobStore(new Map());
  const runner = createJobRunner({
    store: () => store,
    resolve: () => ({
      model: new MockVideoModelV4({
        doStart: async () => ({ operation: {}, warnings: [], response }),
        doStatus: async () => ({
          status: "completed",
          videos: [{ type: "binary", data: CLIP, mediaType: "video/mp4" }],
          warnings: [],
          response,
        }),
      }),
      providerId: "test",
      modelId: "m",
    }),
    resolveImage: () => {
      throw new Error("no image jobs here");
    },
    sleep: () => new Promise((wake) => setTimeout(wake, 1)),
    now: Date.now,
    spaceRoot: () => space,
    keepChatImage: async () => {
      throw new Error("no threads here");
    },
  });

  beforeEach(async () => {
    made = new Uint8Array(await solid("#ffffff", 1, 1).png().toBuffer());
    const frame = await avif();
    put("frame.avif", frame);
    mkdirSync(path.join(space, "out"));
    const config = { outputFolderPath: "out" };
    const nodes = [
      loadImage("photo", "photo.png"),
      loadImage("frame", "frame.avif"),
      { id: "still", type: "generateImage", position: { x: 0, y: 0 }, config },
      { id: "clip", type: "generateVideo", position: { x: 0, y: 0 }, config },
    ];
    doc = await open(serializeFlowFile({ version: "1.0", name: "Pictures", graph: { nodes, edges: [] } }));
    for (const { key } of doc.capabilities) await grantCapability(space, doc.subject, key);
    const webp = await createSharpImageProcessor().convert({ mediaType: "image/avif", data: frame }, "image/webp");
    const png = { mediaType: "image/png", data: base64(photo) };
    sent = {
      PNG: { image: mediaOf("space:photo.png", await performFlowRead(space, doc, "photo.png")), bytes: png },
      AVIF: {
        image: mediaOf("space:frame.avif", await performFlowRead(space, doc, "frame.avif")),
        bytes: { mediaType: "image/webp", data: base64(webp.data) },
      },
      "picked image": { image: inlineMedia(png.mediaType, png.data), bytes: png },
    };
  });

  const named = (covers: object, extension: string) =>
    `out/_${sha256(JSON.stringify(covers)).slice(0, 12)}_0001.${extension}`;

  const SOURCES = ["PNG", "AVIF", "picked image"] as const;

  it.each(SOURCES)("counts a %s as a reference by the bytes sent", async (source) => {
    const { image, bytes } = sent[source];
    const digest = sha256(Buffer.from(bytes.data, "base64"));
    const still = await performFlowGenerateImage(
      space,
      doc,
      { folder: "out", prompt: PROMPT, references: [{ pin: 1, image }], take: "newest" },
      undefined,
      () => ({
        model: new MockImageModelV4({ doGenerate: async () => ({ images: [made], warnings: [], response }) }),
        providerId: "test",
        modelId: "m",
      }),
    );
    const covers = { model: "test/m", prompt: PROMPT, references: [digest], aspectRatio: "", seed: "" };
    expect(still.path).toBe(named(covers, "png"));

    const clip = await performFlowGenerateVideo(
      space,
      doc,
      { folder: "out", prompt: PROMPT, references: [{ pin: 1, image }], take: "newest" },
      undefined,
      runner,
    );
    const rest = { startFrame: "", endFrame: "", references: [digest], aspectRatio: "", duration: "" };
    expect(clip.path).toBe(named({ model: "test/m", prompt: PROMPT, ...rest }, "mp4"));
  });

  it.each(SOURCES)("counts a %s as a start or an end frame by the bytes sent", async (source) => {
    const { image, bytes } = sent[source];
    const digest = sha256(Buffer.from(bytes.data, "base64"));
    for (const frame of ["startFrame", "endFrame"] as const) {
      const clip = await performFlowGenerateVideo(
        space,
        doc,
        { folder: "out", prompt: PROMPT, [frame]: image, take: "newest" },
        undefined,
        runner,
      );
      const frames = { startFrame: "", endFrame: "", [frame]: digest };
      const covers = { model: "test/m", prompt: PROMPT, ...frames, aspectRatio: "", duration: "" };
      expect(clip.path, frame).toBe(named(covers, "mp4"));
    }
  });
});

describe("POST /api/flow/image", () => {
  const post = async (body: unknown) =>
    createSpaceApiRoutes(space, undefined, { ownMachine: true, editorSandbox: true }).request("/api/flow/image", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("answers an image's bytes, and refuses a value whose ids don't match what it holds", async () => {
    await granted("photo.png");
    const flow = { kind: "flow", path: "a.flow.html" };
    const image = fileMedia("space:photo.png", sha256(photo), "image/png");
    const answer = await post({ ...flow, image });
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ mediaType: "image/png", data: base64(photo) });

    const forged = inlineMedia("image/png", base64(photo));
    const other = { [forged.id]: { mediaType: "image/png", data: base64(await avif()) } };
    for (const wrong of [undefined, {}, { mediaType: "image/png", data: base64(photo) }, { ...forged, parts: other }]) {
      const refused = await post({ ...flow, image: wrong });
      expect(refused.status).toBe(400);
      expect(await refused.text()).toContain("This isn't an image a run passes on");
    }
  });
});
