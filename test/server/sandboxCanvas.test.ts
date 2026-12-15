import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../src/protocol/types.ts";
import { createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
import { grantCapability, grantedCapabilities, revokeCapability } from "../../src/server/grants.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import {
  declaresCanvasLayer,
  performSandboxRead,
  readSandboxDocument,
  type SandboxDocument,
  SandboxRequestError,
} from "../../src/server/sandbox.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

// A Flow's read of a canvas: its flattened picture, which holds the pixels
// of every image its layers draw, so each is allowed too, by its scope.

const solid = (background: string, width = 4, height = 4) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();

let space: string;
let configDir: string;

async function put(root: string, relative: string, content: string | Buffer): Promise<void> {
  const absolute = path.join(root, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

type Layer = { name: string; src: string; hidden?: boolean };
const SUN: Layer = { name: "Sun", src: "sun.png" };
const SKY: Layer = { name: "Sky", src: "../sky.png" };

const poster = (layers: Layer[], metadata?: { key: string; values: string[] }[]) =>
  newCanvasHtml(
    {
      name: "Poster",
      width: 4,
      height: 4,
      metadata,
      layers: layers.map((layer) => ({ ...layer, x: 0, y: 0, opacity: 1 })),
    },
    "art/poster.canvas.html",
  );

const node = (id: string, type: string, config: Record<string, unknown>): FlowNodeInstance =>
  ({ id, type, position: { x: 0, y: 0 }, config }) as FlowNodeInstance;

async function flowReading(nodes: FlowNodeInstance[], edges: FlowEdgeInstance[] = []) {
  await put(space, "poster.flow.html", serializeFlowFile({ version: "1.0", name: "Poster", graph: { nodes, edges } }));
  return readSandboxDocument(space, "flow", "poster.flow.html");
}

async function refusal(promise: Promise<unknown>): Promise<{ status?: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SandboxRequestError) return { status: error.status, message: error.message };
    throw error;
  }
  throw new Error("The read was allowed");
}

const LOAD_POSTER = node("load", "loadImage", { imagePath: "space:art/poster.canvas.html" });
const CANVAS = "readFile:space:art/poster.canvas.html";

// `art/` opens a scope of its own, so Sun sits in it and Sky in the space's.
beforeEach(async () => {
  configDir = isolateConfig();
  space = tempSpace("pragma-sandbox-canvas-");
  await put(space, "art/AGENTS.md", "---\npragma:\n---\n");
  await put(space, "art/sun.png", await solid("#ff0000"));
  await put(space, "art/moon.png", await solid("#ffffff"));
  await put(space, "sky.png", await solid("#0000ff"));
  await put(space, "art/poster.canvas.html", poster([SUN, { name: "Missing", src: "gone.png" }, SKY]));
});

describe("a Flow's read of a canvas", () => {
  const pictures = () => createDiskCanvasPictureStore(tempDir("pragma-canvas-pictures-"));
  const read = (flow: SandboxDocument, store = pictures()) =>
    performSandboxRead(space, flow, "space:art/poster.canvas.html", undefined, store);
  async function grant(flow: SandboxDocument, keys: string[]) {
    for (const key of keys) await grantCapability(space, flow.subject, key);
  }

  it("draws its picture only once each scope its layers sit in is granted, naming a layer refused", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    await grant(flow, [CANVAS]);

    const first = await refusal(read(flow));
    expect(first.status).toBe(403);
    expect(first.message).toContain('"readLayers:space:art" for layer "Sun" of "art/poster.canvas.html"');

    await grant(flow, ["readLayers:space:art"]);
    expect((await refusal(read(flow))).message).toContain('"readLayers:space:" for layer "Sky"');

    await grant(flow, ["readLayers:space:"]);
    const picture = await read(flow);
    if (picture.kind !== "image") throw new Error(`read as ${picture.kind}`);
    expect(picture.mediaType).toBe("image/png");
    const { info } = await sharp(Buffer.from(picture.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([4, 4]);
  });

  it("draws a layer added later from a granted scope, and checks every layer again on a cached read", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    const store = pictures();
    await grant(flow, [CANVAS, "readLayers:space:art", "readLayers:space:"]);
    expect((await read(flow, store)).kind).toBe("image");

    await put(space, "art/poster.canvas.html", poster([{ name: "Moon", src: "moon.png" }, SUN, SKY]));
    expect((await read(flow, store)).kind).toBe("image");

    await revokeCapability(space, flow.subject, "readLayers:space:");
    expect((await refusal(read(flow, store))).status).toBe(403);
  });

  it("asks nothing for a hidden layer, which the picture leaves out", async () => {
    await put(space, "art/poster.canvas.html", poster([SUN, { ...SKY, hidden: true }]));
    const flow = await flowReading([LOAD_POSTER]);
    await grant(flow, [CANVAS, "readLayers:space:art"]);
    expect((await read(flow)).kind).toBe("image");
    expect(await declaresCanvasLayer(space, flow, "readLayers:space:")).toBe(false);
  });

  it("lets a grant that covers the image itself allow its layer", async () => {
    const flow = await flowReading([
      LOAD_POSTER,
      node("folder", "loadFolderImage", { folderPath: "space:art", imagePath: "space:art/sun.png" }),
    ]);
    await grant(flow, [CANVAS, "readFile:space:art", "readFile:space:sky.png"]);
    expect((await read(flow)).kind).toBe("image");
  });

  it("refuses a private canvas as a private note is refused", async () => {
    await put(space, "art/poster.canvas.html", poster([SUN, SKY], [{ key: "visibility", values: ["private"] }]));
    const flow = await flowReading([LOAD_POSTER]);
    await grant(flow, [CANVAS, "readLayers:space:art", "readLayers:space:"]);
    await expect(read(flow)).rejects.toThrow(/private/i);
  });

  it("refuses a canvas in a library, which hands a Flow only its raster images and clips", async () => {
    const library = tempDir("pragma-sandbox-canvas-library-");
    giveSpaceLibraries(configDir, space, [{ id: "art", label: "Art", path: library, access: "read-only" }]);
    await put(library, "poster.canvas.html", poster([SUN]));
    const flow = await flowReading([node("load", "loadImage", { imagePath: "lib:art/poster.canvas.html" })]);
    await grant(flow, ["readFile:lib:art/poster.canvas.html"]);
    expect(
      (await refusal(performSandboxRead(space, flow, "lib:art/poster.canvas.html", undefined, pictures()))).status,
    ).toBe(400);
  });
});

describe("a canvas layers grant", () => {
  it("may be asked for a scope a canvas the Flow reads draws from now, or any while a wire could bring one", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    expect(await declaresCanvasLayer(space, flow, "readLayers:space:art")).toBe(true);
    expect(await declaresCanvasLayer(space, flow, "readLayers:space:")).toBe(true);
    expect(await declaresCanvasLayer(space, flow, "readLayers:space:projects")).toBe(false);
    expect(await declaresCanvasLayer(space, flow, "readFile:space:art/sun.png")).toBe(false);

    const other = await flowReading([node("load", "loadImage", { imagePath: "space:sky.png" })]);
    expect(await declaresCanvasLayer(space, other, "readLayers:space:art")).toBe(false);

    const wired = await flowReading(
      [node("src", "prompt", { text: "x" }), node("load", "loadImage", {})],
      [{ id: "e1", source: "src", sourcePort: "text", target: "load", targetPort: "path" }],
    );
    expect(await declaresCanvasLayer(space, wired, "readLayers:space:projects")).toBe(true);
    expect(await declaresCanvasLayer(space, wired, "readLayers:projects")).toBe(false);
  });

  it("is recorded and revoked through the consent routes, and revoked once the canvas no longer draws from it", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    const app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
    const consent = (name: string, capabilityKey: string) =>
      app.request(`/api/sandbox/${name}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ kind: "flow", path: "poster.flow.html", capabilityKey }),
      });

    expect((await consent("grant", "readLayers:space:art")).status).toBe(204);
    expect((await consent("grant", "readLayers:space:projects")).status).toBe(400);
    expect(await grantedCapabilities(space, flow.subject)).toEqual(["readLayers:space:art"]);

    await put(space, "art/poster.canvas.html", poster([]));
    expect((await consent("grant", "readLayers:space:")).status).toBe(400);
    expect((await consent("revoke", "readLayers:space:art")).status).toBe(204);
    expect(await grantedCapabilities(space, flow.subject)).toEqual([]);
  });
});
