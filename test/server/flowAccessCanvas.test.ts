import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CanvasReplacement,
  FlowCanvasPictureResponse,
  FlowCanvasSolid,
  FlowSolidPicture,
} from "../../src/protocol/api.ts";
import { type CanvasLayer, everyLayer, newCanvasHtml, parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { adjustMedia } from "../../src/protocol/mediaSteps.ts";
import { inlineMedia, type MediaGraph } from "../../src/protocol/mediaValue.ts";
import type { FlowEdgeInstance, FlowNodeInstance } from "../../src/protocol/types.ts";
import { createDiskCanvasPictureStore } from "../../src/server/canvasPictureStore.ts";
import {
  declaresCanvasLayer,
  type FlowDocument,
  FlowRequestError,
  performFlowCanvasPicture,
  performFlowRead,
  readFlowDocument,
} from "../../src/server/flowAccess.ts";
import { checkSavedDependencies } from "../../src/server/flowDependencies.ts";
import { grantCapability, grantedCapabilities, revokeCapability } from "../../src/server/grants.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { EXTRUSION } from "../support/extrusion.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return { ...actual, readFile: vi.fn(actual.readFile) };
});

// A Flow's read of a canvas: its flattened image, which holds the pixels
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
  return readFlowDocument(space, "flow", "poster.flow.html");
}

async function refusal(promise: Promise<unknown>): Promise<{ status?: number; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FlowRequestError) return { status: error.status, message: error.message };
    throw error;
  }
  throw new Error("The read was allowed");
}

// A canvas's read, which carries the image drawn rather than a reference.
function drawn(read: Awaited<ReturnType<typeof performFlowRead>>) {
  if (read.kind !== "image" || !("data" in read)) throw new Error(`read as ${read.kind}`);
  return read;
}

const LOAD_POSTER = node("load", "loadImage", { imagePath: "space:art/poster.canvas.html" });
const CANVAS = "readFile:space:art/poster.canvas.html";

// `art/` opens a scope of its own, so Sun sits in it and Sky in the space's.
beforeEach(async () => {
  configDir = isolateConfig();
  space = tempSpace("pragma-access-canvas-");
  await put(space, "art/AGENTS.md", "---\npragma:\n---\n");
  await put(space, "art/sun.png", await solid("#ff0000"));
  await put(space, "art/moon.png", await solid("#ffffff"));
  await put(space, "sky.png", await solid("#0000ff"));
  await put(space, "art/poster.canvas.html", poster([SUN, { name: "Missing", src: "gone.png" }, SKY]));
});

describe("a Flow's read of a canvas", () => {
  const pictures = () => createDiskCanvasPictureStore(tempDir("pragma-canvas-pictures-"));
  const read = (flow: FlowDocument, store = pictures()) =>
    performFlowRead(space, flow, "space:art/poster.canvas.html", undefined, store);
  async function grant(flow: FlowDocument, keys: string[]) {
    for (const key of keys) await grantCapability(space, flow.subject, key);
  }

  it("reads a shared canvas once at preflight and draws the revision checked at execution", async () => {
    const canvasPath = "art/poster.canvas.html";
    await put(space, canvasPath, poster([SUN]));
    const flow = await flowReading([LOAD_POSTER, node("card", "loadCanvas", { canvasPath })]);
    await grant(flow, [CANVAS, "readLayers:space:art", "readLayers:space:"]);
    const file = path.join(space, canvasPath);
    const reads = () => vi.mocked(readFile).mock.calls.filter(([name]) => name === file).length;
    const problems = await checkSavedDependencies(space, flow, ["load", "card"], new AbortController().signal);
    expect(problems).toEqual([]);
    expect(reads()).toBe(1);

    const metadata = [{ key: "description", values: ["Sky"] }];
    await put(space, canvasPath, poster([SKY], metadata));
    const store = pictures();
    const picture = drawn(await read(flow, store));
    expect(reads()).toBe(2);
    expect(picture.metadata).toEqual(metadata);
    const pixels = await sharp(Buffer.from(picture.data, "base64")).raw().toBuffer();
    expect([...pixels.subarray(0, 3)]).toEqual([0, 0, 255]);

    await put(space, canvasPath, poster([SKY], [{ key: "visibility", values: ["private"] }]));
    await expect(read(flow, store)).rejects.toThrow(/private/i);
    expect(reads()).toBe(3);
  });

  it("draws its picture only once each scope its layers sit in is granted, naming a layer refused", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    await grant(flow, [CANVAS]);

    const first = await refusal(read(flow));
    expect(first.status).toBe(403);
    expect(first.message).toContain('"readLayers:space:art" for layer "Sun" of "art/poster.canvas.html"');

    await grant(flow, ["readLayers:space:art"]);
    expect((await refusal(read(flow))).message).toContain('"readLayers:space:" for layer "Sky"');

    await grant(flow, ["readLayers:space:"]);
    const picture = drawn(await read(flow));
    expect(picture.mediaType).toBe("image/png");
    const { info } = await sharp(Buffer.from(picture.data, "base64")).raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([4, 4]);
  });

  it("checks the same layer grant for a companion image before drawing and on a cache hit", async () => {
    await put(space, "art/poster.canvas/_manifest.json", JSON.stringify({ owner: "poster.canvas.html" }));
    await put(space, "art/poster.canvas/sun.png", await solid("#ff0000"));
    await put(space, "art/poster.canvas.html", poster([{ ...SUN, src: "poster.canvas/sun.png" }]));
    const flow = await flowReading([LOAD_POSTER]);
    const store = pictures();
    await grant(flow, [CANVAS]);
    expect((await refusal(read(flow, store))).status).toBe(403);
    await grant(flow, ["readLayers:space:art"]);
    expect((await read(flow, store)).kind).toBe("image");
    await revokeCapability(space, flow.subject, "readLayers:space:art");
    expect((await refusal(read(flow, store))).status).toBe(403);
  });

  it("draws layers from under a folder a user allowed, and still asks for one outside it", async () => {
    const flow = await flowReading([LOAD_POSTER]);
    await grant(flow, ["readFolder:space:art"]);
    expect((await refusal(read(flow))).message).toContain('for layer "Sky"');
    await grant(flow, ["readFile:space:sky.png"]);
    expect((await read(flow)).kind).toBe("image");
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
    const library = tempDir("pragma-access-canvas-library-");
    giveSpaceLibraries(configDir, space, [{ id: "art", label: "Art", path: library, access: "read-only" }]);
    await put(library, "poster.canvas.html", poster([SUN]));
    const flow = await flowReading([node("load", "loadImage", { imagePath: "lib:art/poster.canvas.html" })]);
    await grant(flow, ["readFile:lib:art/poster.canvas.html"]);
    expect(
      (await refusal(performFlowRead(space, flow, "lib:art/poster.canvas.html", undefined, pictures()))).status,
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
      app.request(`/api/flow/${name}`, {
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

describe("a Load Canvas's picture with layers replaced", () => {
  const pictures = () => createDiskCanvasPictureStore(tempDir("pragma-canvas-pictures-"));
  const POSTER = "space:art/poster.canvas.html";
  const pixels = async (picture: Awaited<ReturnType<typeof performFlowRead>>) =>
    sharp(Buffer.from(drawn(picture).data, "base64"))
      .raw()
      .toBuffer();
  const idsOf = async (relative: string) => {
    const read = parseCanvasFile(await readFile(path.join(space, ...relative.split("/")), "utf8"));
    return Object.fromEntries((read?.layers ?? []).map((layer) => [layer.name, layer.id as string]));
  };
  const loadCanvas = (canvasPath = POSTER) => node("load", "loadCanvas", { canvasPath });
  async function granted(keys: string[]) {
    const flow = await flowReading([
      loadCanvas(),
      node("copy", "loadImage", { imagePath: "space:art/copy.canvas.html" }),
    ]);
    for (const key of keys) await grantCapability(space, flow.subject, key);
    return flow;
  }
  const ALL = [CANVAS, "readFile:space:art/copy.canvas.html", "readLayers:space:art", "readLayers:space:"];
  const green = () => solid("#00ff00", 2, 2);
  describe("temporary 3D pictures", () => {
    const label = {
      id: "heading",
      kind: "text",
      name: "tag line",
      x: 0,
      y: 0,
      size: 12,
      lineHeight: 1,
      width: 160,
      color: "#ff00ff",
      align: "left",
      text: "Saved",
      opacity: 1,
      extrusion: { ...EXTRUSION, snapshot: "sun.png" },
    } as const;
    const words = { id: label.id, name: label.name, text: "THIS IS IT!" };
    async function start(layers: CanvasLayer[] = [label], keys: string[] = [CANVAS]) {
      const saved = everyLayer(layers);
      const html = newCanvasHtml({ width: 160, height: 60, layers }, "art/poster.canvas.html").replace(
        /data-id="[^"]+"/g,
        (attribute) => {
          const id = saved.shift()?.id;
          return id ? `data-id="${id}"` : attribute;
        },
      );
      await put(space, "art/poster.canvas.html", html);
      const flow = await granted(keys);
      const app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
      const ask = (extra: Record<string, unknown> = {}) =>
        app.request("/api/flow/canvas-picture", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ kind: "flow", path: flow.path, targetPath: POSTER, replacements: [words], ...extra }),
        });
      const request = async (extra: Record<string, unknown> = {}) => {
        const result = await ask(extra);
        if (!result.ok) throw new Error(await result.text());
        const reply = (await result.json()) as FlowCanvasPictureResponse;
        if (reply.kind !== "solids") throw new Error(`Expected solids, got ${reply.kind}`);
        return reply;
      };
      return { ask, request, html, flow };
    }

    const replyTo = async ({ id, flat }: FlowCanvasSolid): Promise<FlowSolidPicture> => {
      const width = Math.round(flat.width);
      const height = Math.round(flat.height);
      const data = (await solid("#00ff00", width, height)).toString("base64");
      return { id, box: { width, height, left: 0, top: 0 }, data };
    };

    it("uses the checked layout and a run's PNG once, without reading the saved snapshot or changing the file", async () => {
      const { ask, request, html, flow } = await start();
      expect((await refusal(performFlowCanvasPicture(space, flow, POSTER, [words]))).message).toMatch(
        /tag line.*WebGL/,
      );
      const first = await request();
      expect(first.solids).toMatchObject([
        {
          name: "tag line",
          flat: { width: 160, height: 12 },
          outlines: { svg: expect.stringContaining("<path ") },
          look: { color: "#ff00ff", depth: 60, bevel: 4, view: EXTRUSION.view },
        },
      ]);
      expect(JSON.stringify(first.solids)).not.toContain("sun.png");
      const drawn = { request: first.request, pictures: [await replyTo(first.solids[0])] };
      const result = await ask({ drawn });
      expect(result.status).toBe(200);
      const raw = await pixels(await result.json());
      expect([...raw.subarray(0, 4)]).toEqual([0, 255, 0, 255]);
      expect(raw[12 * 160 * 4 + 3]).toBe(0);
      expect((await ask({ drawn })).status).toBe(400);
      expect(await readFile(path.join(space, "art/poster.canvas.html"), "utf8")).toBe(html);
      const empty = await ask({ replacements: [{ ...words, text: "" }] });
      expect((await pixels(await empty.json())).some((byte) => byte)).toBe(false);
    });

    it("fits a new solid to the image supplied, then applies the saved adjustment", async () => {
      const { ask, request } = await start([
        {
          ...SUN,
          id: "photo",
          x: 0,
          y: 0,
          width: 4,
          height: 4,
          opacity: 1,
          extrusion: label.extrusion,
          replacementFit: "fit",
          adjustments: [{ filter: "invert", amount: 100 }],
        },
      ]);
      const image = inlineMedia("image/png", (await solid("#cc0099", 8, 4)).toString("base64"));
      const replacements = [{ id: "photo", name: "Photo", image }];
      const first = await request({ replacements });
      expect(first.solids).toMatchObject([{ flat: { width: 120, height: 60 }, image: { mediaType: "image/png" } }]);
      const picture = await replyTo(first.solids[0]);
      const result = await ask({ replacements, drawn: { request: first.request, pictures: [picture] } });
      const raw = await pixels(await result.json());
      expect(raw[19 * 4 + 3]).toBe(0);
      expect([...raw.subarray(20 * 4, 21 * 4)]).toEqual([255, 0, 255, 255]);
    });

    it("rejects missing, duplicate, wrong, off-center, oversized and unreadable returns", async () => {
      const { ask, request } = await start();
      const example = await replyTo((await request()).solids[0]);
      for (const pictures of [
        [],
        [example, example],
        [{ ...example, id: "other" }],
        [{ ...example, box: { ...example.box, left: 1 } }],
        [{ ...example, box: { ...example.box, width: 100_000_000, left: -49_999_920 } }],
        [{ ...example, data: "AAAA" }],
        [{ ...example, data: (await green()).toString("base64") }],
      ]) {
        const result = await ask({ drawn: { request: (await request()).request, pictures } });
        expect(result.status).toBe(400);
      }
    });

    it("rejects a different input, preview, run or revision and checks grants again before accepting pixels", async () => {
      await put(space, "face.woff2", await readFile("web/public/fonts/dinish/DINish-Regular.woff2"));
      const { ask, request, flow, html } = await start([{ ...label, font: "../face.woff2" }]);
      expect((await ask()).status).toBe(403);
      await grantCapability(space, flow.subject, "readLayers:space:");
      const next = async () => {
        const first = await request();
        return { request: first.request, pictures: [await replyTo(first.solids[0])] };
      };
      for (const extra of [{ preview: true }, { run: "run2" }, { replacements: [{ ...words, text: "Other" }] }]) {
        expect((await ask({ ...extra, drawn: await next() })).status).toBe(400);
      }
      const denied = await next();
      await revokeCapability(space, flow.subject, "readLayers:space:");
      expect((await ask({ drawn: denied })).status).toBe(403);
      await grantCapability(space, flow.subject, "readLayers:space:");
      const stale = await next();
      await put(space, "art/poster.canvas.html", html.replace("Saved", "Edited"));
      expect((await ask({ drawn: stale })).status).toBe(400);
    });

    it("keeps the mask and LUT of a replacement under their own grants and skips hidden solids", async () => {
      await put(space, "look.cube", "LUT_3D_SIZE 2\n");
      const { ask, flow } = await start([
        {
          ...label,
          mask: { src: "moon.png", x: 0, y: 0, width: 4, height: 4 },
          adjustments: [{ filter: "lut", lut: "../look.cube" }],
        },
      ]);
      expect((await ask()).status).toBe(403);
      await grantCapability(space, flow.subject, "readLayers:space:");
      expect((await ask()).status).toBe(403);
      await grantCapability(space, flow.subject, "readLayers:space:art");
      expect(await (await ask()).json()).toMatchObject({ kind: "solids" });
      const hidden = await start([
        { kind: "group", name: "Art", isolation: "pass-through", hidden: true, opacity: 1, layers: [label] },
      ]);
      expect(await (await hidden.ask()).json()).toMatchObject({ kind: "image" });
    });
  });

  it("shrinks only the card, retaining the original dimensions and checking layer grants on every draw", async () => {
    const layers = [SUN, SKY].map((layer) => ({ ...layer, x: 0, y: 0, opacity: 1 }));
    await put(
      space,
      "art/poster.canvas.html",
      newCanvasHtml({ width: 960, height: 540, layers }, "art/poster.canvas.html"),
    );
    const flow = await granted([CANVAS, "readLayers:space:"]);
    const { Sun } = await idsOf("art/poster.canvas.html");
    const image = inlineMedia("image/png", (await green()).toString("base64"));
    const app = createSpaceApiRoutes(space, undefined, { ownMachine: true });
    const request = (preview: boolean) =>
      app.request("/api/flow/canvas-picture", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          kind: "flow",
          path: flow.path,
          targetPath: POSTER,
          replacements: [{ id: Sun, name: "Sun", image }],
          preview,
        }),
      });
    const card = drawn(await (await request(true)).json());
    expect(card.canvas).toMatchObject({ width: 960, height: 540, preview: true });
    expect(await sharp(Buffer.from(card.data, "base64")).metadata()).toMatchObject({ width: 480, height: 270 });
    const full = drawn(await (await request(false)).json());
    expect(full.canvas).toEqual({ ...card.canvas, preview: false });
    expect(await sharp(Buffer.from(full.data, "base64")).metadata()).toMatchObject({ width: 960, height: 540 });
    await revokeCapability(space, flow.subject, "readLayers:space:");
    expect((await request(true)).status).toBe(403);
    expect((await request(false)).status).toBe(403);
  });

  const scaled = (sun: string) =>
    newCanvasHtml(
      {
        width: 4,
        height: 4,
        layers: [
          { name: "Sun", src: sun, x: 0, y: 0, width: 3, height: 3, replacementFit: "crop", opacity: 1 },
          { name: "Sky", src: "../sky.png", x: 0, y: 0, opacity: 1 },
        ],
      },
      "art/poster.canvas.html",
    );

  it.each([100, 50])(
    "fits a wired picture to the canvas bottom at %i%% without reading the linked file",
    async (scale) => {
      const html = newCanvasHtml(
        {
          width: 6,
          height: 6,
          layers: [
            {
              ...SUN,
              x: 0,
              y: 0,
              width: 4,
              height: 4,
              opacity: 1,
              replacementFit: "fit",
              replacementAlign: "bottom",
              scaleX: scale,
              scaleY: scale,
            },
          ],
        },
        "art/poster.canvas.html",
      );
      await put(space, "art/poster.canvas.html", html);
      const flow = await granted([CANVAS]);
      const { Sun } = await idsOf("art/poster.canvas.html");
      const image = inlineMedia("image/png", (await solid("#00ff00", 8, 4)).toString("base64"));
      const result = await performFlowCanvasPicture(space, flow, POSTER, [{ id: Sun, name: "Sun", image }]);
      const raw = await pixels(result);
      for (let y = 0; y < 6; y++) {
        for (let x = 0; x < 6; x++) {
          const inside = scale === 100 ? y >= 3 : y >= 4 && x >= 1 && x < 4;
          expect(raw[(y * 6 + x) * 4 + 3]).toBe(inside ? 255 : 0);
        }
      }
      expect(await readFile(path.join(space, "art/poster.canvas.html"), "utf8")).toBe(html);
    },
  );

  it("crops a replacement at its own size, the file and cache untouched", async () => {
    await put(space, "art/poster.canvas.html", scaled("sun.png"));
    await put(space, "art/green.png", await green());
    await put(space, "art/copy.canvas.html", scaled("green.png"));
    const before = await readFile(path.join(space, "art/poster.canvas.html"), "utf8");
    const flow = await granted([...ALL, "readFile:space:art/green.png"]);
    const store = tempDir("pragma-canvas-pictures-");
    const image = inlineMedia("image/png", (await green()).toString("base64"));
    const { Sun } = await idsOf("art/poster.canvas.html");

    const replaced = await performFlowCanvasPicture(
      space,
      flow,
      POSTER,
      [{ id: Sun, name: "Sun", image }],
      undefined,
      createDiskCanvasPictureStore(store),
    );
    const copy = await performFlowRead(space, flow, "space:art/copy.canvas.html", undefined, pictures());
    expect(await pixels(replaced)).toEqual(await pixels(copy));
    expect(await readFile(path.join(space, "art/poster.canvas.html"), "utf8")).toBe(before);
    expect(await readdir(store)).toEqual([]);
  });

  // Sent to a model it would go as a JPEG, and be encoded a second time here.
  it("draws a photo its steps changed without loss", async () => {
    const noise = Buffer.from(Array.from({ length: 4 * 4 * 3 }, (_, at) => (at * 89) % 256));
    const photo = await sharp(noise, { raw: { width: 4, height: 4, channels: 3 } })
      .jpeg({ quality: 100, chromaSubsampling: "4:4:4" })
      .toBuffer();
    const stored = await sharp(photo).ensureAlpha().raw().toBuffer();
    const image = adjustMedia(inlineMedia("image/jpeg", photo.toString("base64")), { filter: "invert", amount: 100 });
    await put(space, "art/poster.canvas.html", poster([SUN]));
    const flow = await granted([CANVAS]);
    const { Sun } = await idsOf("art/poster.canvas.html");
    const result = await performFlowCanvasPicture(space, flow, POSTER, [{ id: Sun, name: "Sun", image }]);
    expect(await pixels(result)).toEqual(Buffer.from(stored.map((value, at) => (at % 4 === 3 ? value : 255 - value))));
  });

  it("draws a wired text with every other text setting the layer has", async () => {
    const text = (said: string): CanvasLayer => ({
      kind: "text",
      name: "Title",
      text: said,
      x: 0,
      y: 0,
      size: 3,
      lineHeight: 1,
      color: "#ffffff",
      align: "left",
      opacity: 1,
    });
    const metadata = [{ key: "title", values: ["A"] }];
    const titled = (said: string) =>
      newCanvasHtml(
        { width: 8, height: 4, metadata, layers: [text(said), { ...SKY, x: 0, y: 0, opacity: 1 }] },
        "art/x.canvas.html",
      );
    await put(space, "art/poster.canvas.html", titled("A"));
    await put(space, "art/copy.canvas.html", titled("W"));
    const flow = await granted(ALL);
    const { Title } = await idsOf("art/poster.canvas.html");
    const replaced = await performFlowCanvasPicture(space, flow, POSTER, [{ id: Title, name: "Title", text: "W" }]);
    const copy = await performFlowRead(space, flow, "space:art/copy.canvas.html", undefined, pictures());
    const original = await performFlowRead(space, flow, POSTER, undefined, pictures());
    expect(replaced).toMatchObject({ metadata });
    expect(await pixels(replaced)).toEqual(await pixels(copy));
    expect(await pixels(replaced)).not.toEqual(await pixels(original));
  });

  it("needs no grant of a replaced image layer's scope, whose image it never reads", async () => {
    const flow = await granted([CANVAS, "readLayers:space:"]);
    const { Sun } = await idsOf("art/poster.canvas.html");
    const image = inlineMedia("image/png", (await green()).toString("base64"));
    expect((await performFlowCanvasPicture(space, flow, POSTER, [{ id: Sun, name: "Sun", image }])).kind).toBe("image");
    expect((await refusal(performFlowCanvasPicture(space, flow, POSTER, []))).message).toContain(
      '"readLayers:space:art" for layer "Sun"',
    );
  });

  it("refuses an id that names no layer, one two layers share, and a layer of the other kind, by the pin's name", async () => {
    const flow = await granted(ALL);
    const { Sun } = await idsOf("art/poster.canvas.html");
    const image = inlineMedia("image/png", (await green()).toString("base64"));
    const refused = async (replacement: CanvasReplacement<MediaGraph>) =>
      refusal(performFlowCanvasPicture(space, flow, POSTER, [replacement]));

    expect(await refused({ id: "l_00000000", name: "Gone", image })).toEqual({
      status: 400,
      message: `"Gone" (l_00000000) isn't a layer of "art/poster.canvas.html" now`,
    });
    expect((await refused({ id: Sun, name: "Sun", text: "Hi" })).message).toBe(
      `"Sun" (${Sun}) isn't a text layer of "art/poster.canvas.html"`,
    );
    const shared = (await readFile(path.join(space, "art/poster.canvas.html"), "utf8")).replace(
      /data-id="l_[0-9a-f]{8}"(\s*data-name="Sky")/,
      `data-id="${Sun}"$1`,
    );
    await put(space, "art/poster.canvas.html", shared);
    expect((await refused({ id: Sun, name: "Sun", image })).message).toBe(
      `Two layers of "art/poster.canvas.html" share the id of "Sun" (${Sun}), so it names neither`,
    );
  });
});
