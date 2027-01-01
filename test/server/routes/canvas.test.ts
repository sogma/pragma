import { createHash } from "node:crypto";
import { mkdir, readFile, symlink, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { FloatType } from "three";
import { EXRLoader } from "three/addons/loaders/EXRLoader.js";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type {
  CanvasDigestsResponse,
  CanvasFileResponse,
  CanvasFontFamily,
  CanvasImagesResponse,
  CanvasImportResponse,
  CanvasMergeLayersRequestBody,
  CanvasTextOutlinesResponse,
  CanvasTextSetting,
  FolderEntry,
  FolderListingResponse,
  RecentCanvasesResponse,
  RootPathsResponse,
  SpaceTreeNode,
  ThumbnailUsageResponse,
} from "../../../src/protocol/api.ts";
import { type CanvasLayer, newCanvasHtml, TEXT_DEFAULTS } from "../../../src/protocol/canvasFile.ts";
import { createDiskCanvasCopyStores, createDiskCanvasPictureStore } from "../../../src/server/canvasPictureStore.ts";
import { installImageProcessor } from "../../../src/server/imageProcessor.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../../src/server/routes.ts";
import { createSharpImageProcessor } from "../../../src/server/sharpImageProcessor.ts";
import { revisionOf } from "../../../src/server/spaceFiles.ts";
import { createFolderFonts, installSystemFonts } from "../../../src/server/systemFonts.ts";
import { createDiskThumbnailStore } from "../../../src/server/thumbnailStore.ts";
import { createDiskWaveformStore } from "../../../src/server/waveformStore.ts";
import { EXTRUSION } from "../../support/extrusion.ts";
import { glb } from "../../support/glb.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";

// The routes a canvas's pictures go through: its flattened image, the
// version its folder listing names, and a layer's image as a still.

const solid = (background: string, width = 4, height = 4) =>
  sharp({ create: { width, height, channels: 4, background } })
    .png()
    .toBuffer();

let space: string;
let app: SpaceApp;

async function put(relative: string, content: string | Buffer): Promise<void> {
  const absolute = path.join(space, ...relative.split("/"));
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, content);
}

const pictureOf = (canvasPath: string, init?: RequestInit) =>
  app.request(`/api/canvas/picture?path=${encodeURIComponent(canvasPath)}`, init);

async function listed(folder: string, name: string): Promise<FolderEntry | undefined> {
  const response = await app.request(`/api/space/folder?path=${encodeURIComponent(folder)}`);
  const { entries } = (await response.json()) as FolderListingResponse;
  return entries.find((entry) => entry.name === name);
}

const listedVersion = async (folder: string, name: string) => (await listed(folder, name))?.canvasPicture;

async function topLeft(response: Response): Promise<number[]> {
  const { data } = await sharp(Buffer.from(await response.arrayBuffer()))
    .raw()
    .toBuffer({ resolveWithObject: true });
  return [...data.subarray(0, 4)];
}

beforeEach(() => {
  isolateConfig();
  space = tempSpace("pragma-canvas-routes-");
  app = createSpaceApiRoutes(space, undefined, {
    ownMachine: true,
    thumbnails: createDiskThumbnailStore(tempDir("pragma-thumbnails-")),
    waveforms: createDiskWaveformStore(tempDir("pragma-waveforms-")),
    canvasPictures: createDiskCanvasPictureStore(tempDir("pragma-canvas-pictures-")),
    canvasCopies: createDiskCanvasCopyStores(tempDir("pragma-canvas-copies-")),
  });
});

describe("browsing a canvas's assets", () => {
  const owner = "poster.canvas.html";
  const file = `projects/${owner}`;
  const folder = "projects/poster.canvas";
  const asset = `${folder}/sun.png`;
  const manifest = `${folder}/_manifest.json`;
  const rows = async () => {
    const tree = (await (await app.request("/api/space/tree")).json()) as SpaceTreeNode[];
    return tree.find((row) => row.path === "projects")?.children ?? [];
  };
  const tiles = async (dir: string) => {
    const listing = (await (await app.request(`/api/space/folder?path=${dir}`)).json()) as FolderListingResponse;
    return listing.entries.map((entry) => entry.path);
  };
  const order = (names: string[]) =>
    app.request("/api/space/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ dir: "projects", order: names }),
    });
  beforeEach(async () => {
    await put(asset, await solid("#ff0000"));
    await put(
      file,
      newCanvasHtml(
        {
          width: 4,
          height: 4,
          layers: [{ name: "Sun", src: "poster.canvas/sun.png", x: 0, y: 0, opacity: 1 }],
        },
        file,
      ),
    );
  });

  it("omits the verified folder from the parent and its manual order, keeping direct paths live", async () => {
    await put(manifest, JSON.stringify({ owner }));
    await put("projects/site.md", "# Site");
    expect((await order([owner, "site.md", "poster.canvas"])).status).toBe(400);
    expect((await order(["site.md", owner])).status).toBe(204);
    expect((await rows()).map((row) => row.path)).toEqual(["projects/site.md", file]);
    expect((await rows())[1]?.canvasAssets).toBe(folder);
    expect(await tiles("projects")).toEqual(["projects/site.md", file]);
    expect(await tiles(folder)).toEqual([asset]);
    const paths = (await (await app.request("/api/space/paths")).json()) as RootPathsResponse;
    expect(paths.files).toContain(asset);
    expect(paths.folders).toContain(folder);
    expect((await app.request(`/api/file/raw?path=${asset}`)).status).toBe(200);
    const version = await listedVersion("projects", owner);
    expect(await topLeft(await pictureOf(file))).toEqual([255, 0, 0, 255]);
    await put(asset, await solid("#0000ff", 5, 5));
    expect(await listedVersion("projects", owner)).not.toBe(version);
    expect(await topLeft(await pictureOf(file))).toEqual([0, 0, 255, 255]);
  });

  it("marks a resolved image as owned only for its verified canvas on open and refresh", async () => {
    const src = "poster.canvas/sun.png";
    const other = "projects/other.canvas.html";
    await put(other, await readFile(path.join(space, file)));
    const image = async (url: string) => {
      const response = await app.request(url);
      expect(response.status).toBe(200);
      return ((await response.json()) as CanvasImagesResponse).images[src];
    };
    const open = (path: string) => image(`/api/file?path=${path}`);
    const refresh = (path: string) => image(`/api/canvas/images?path=${path}&src=${src}`);
    const linked = await open(file);
    expect(linked.path).toBe(asset);
    expect(linked.owned).toBeUndefined();
    await put(manifest, JSON.stringify({ owner }));
    expect(await open(file)).toEqual({ ...linked, owned: true });
    expect(await refresh(file)).toEqual({ ...linked, owned: true });
    expect(await open(other)).toEqual(linked);
    expect(await refresh(other)).toEqual(linked);
    await put(`${folder}/keep.md`, "Unrelated");
    expect(await refresh(file)).toEqual(linked);
  });

  it("keeps unverified folders visible, even with a direct link from a matching canvas", async () => {
    const visible = async () => {
      expect(await tiles("projects")).toEqual([folder, file]);
      const children = await rows();
      expect(children.map((row) => row.path)).toEqual([folder, file]);
      expect(children[1]?.canvasAssets).toBeUndefined();
    };
    await visible();
    await put(manifest, JSON.stringify({ owner: "elsewhere.canvas.html" }));
    await visible();
    await put(manifest, JSON.stringify({ owner }));
    await put(`${folder}/keep.md`, "Keep");
    await visible();
    expect((await order(["poster.canvas", owner])).status).toBe(204);
  });
});

describe("a live text layer's outlines", () => {
  afterEach(() => installSystemFonts(createFolderFonts([])));

  const route = "/api/canvas/text-outlines";
  const file = "projects/poster.canvas.html";
  const setting: CanvasTextSetting = {
    text: "Just do it!",
    size: 40,
    lineHeight: 1.2,
    color: "#123456",
    align: "center",
  };
  const request = (layer: unknown, path = file) =>
    app.request(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, layer }),
    });
  const ink = async (layer: CanvasTextSetting) => {
    const response = await request(layer);
    expect(response.status).toBe(200);
    const body = (await response.json()) as CanvasTextOutlinesResponse;
    if (!body) throw new Error("no ink");
    return body;
  };

  async function expectDrawnAsPng(layer: CanvasTextSetting, result: Awaited<ReturnType<typeof ink>>): Promise<void> {
    const title = { ...layer, kind: "text" as const, name: "Title", x: 30, y: 30, opacity: 1 };
    await put(file, newCanvasHtml({ width: 380, height: 130, layers: [title] }, file));
    const png = await pictureOf(file);
    const { left, top, width, height } = result;
    const drawn = await sharp(Buffer.from(await png.arrayBuffer()))
      .extract({ left: left + title.x, top: top + title.y, width, height })
      .raw()
      .toBuffer();
    const preview = await sharp(Buffer.from(result.svg)).raw().toBuffer();
    expect(preview.equals(drawn)).toBe(true);
  }

  it("draws an unsaved relative font link and outside stroke exactly as the saved PNG", async () => {
    const layer: CanvasTextSetting = {
      ...setting,
      width: 320,
      font: "../fonts/Face.woff2",
      stroke: { width: 2, color: "#990000", position: "outside" },
    };
    await put("fonts/Face.woff2", await readFile("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"));
    await put(file, "");
    const result = await ink(layer);
    expect(result).toMatchObject({ boxWidth: 320, boxHeight: 48 });
    expect(result.svg).toContain('<g fill="none" stroke="#990000">');
    expect(result.svg).toContain('<g fill="#123456">');
    expect(result.svg).not.toMatch(/Just do it|Face.woff2|base64|<text|href=/);
    expect(await readFile(path.join(space, file), "utf8")).toBe("");
    await expectDrawnAsPng(layer, result);
  });

  it("draws a text at its weight, and one that is thickened, exactly as the saved PNG", async () => {
    await put(file, "");
    const plain = await ink(setting);
    const heavy = await ink({ ...setting, weight: 700 });
    const thick = await ink({ ...setting, weight: 700, thicken: 1.5 });
    expect(heavy.boxWidth).toBeGreaterThan(plain.boxWidth);
    expect(thick.boxWidth).toBe(heavy.boxWidth);
    expect(thick.svg).toContain('<g fill="#123456" stroke="#123456">');
    await expectDrawnAsPng({ ...setting, weight: 700, thicken: 1.5 }, thick);
    const stroke = { position: "outside" as const, width: 2, color: "#990000" };
    expect(await ink({ ...setting, weight: 700, thicken: 1.5, stroke })).toEqual(thick);
  });

  it("uses the same installed family and fallback, without publishing the font or its path", async () => {
    const courier = path.resolve("web/public/fonts/courier-prime/CourierPrime-Regular.woff2");
    installSystemFonts({
      families: async () => [],
      find: async (family) =>
        family === "Courier" ? { path: courier, version: "1", postscriptName: "CourierPrime-Regular" } : undefined,
    });
    await put(file, "");
    await put("fonts/Face.woff2", await readFile(courier));
    const linked = await ink({ ...setting, font: "../fonts/Face.woff2" });
    const installed = await ink({ ...setting, fontFamily: "Courier", font: "gone.ttf" });
    expect(installed).toEqual(linked);
    expect(installed.svg).not.toMatch(/Courier|\.woff2|base64/);
    const fallback = await ink(setting);
    expect(fallback.boxWidth).toBeLessThan(installed.boxWidth);
    expect(await ink({ ...setting, font: "../../outside.woff2", fontFamily: "Missing" })).toEqual(fallback);
    expect(await ink({ ...setting, font: "../fonts/Face.woff2", fontFamily: "Missing" })).toEqual(linked);
  });

  it("delivers a center stroke, leaves out hidden and inside strokes, and answers null for blank lines", async () => {
    await put(file, "");
    const stroke = { position: "center" as const, width: 1, color: "#990000" };
    const center = await ink({ ...setting, stroke });
    expect(center.svg.indexOf('<g fill="none" stroke="#990000">')).toBeGreaterThan(
      center.svg.indexOf('<g fill="#123456">'),
    );
    const plain = await ink(setting);
    expect(await ink({ ...setting, stroke: { ...stroke, hidden: true } })).toEqual(plain);
    expect(await ink({ ...setting, stroke: { ...stroke, position: "inside" } })).toEqual(plain);
    const blank = await request({ ...setting, text: " \n " });
    expect(await blank.json()).toBeNull();
  });

  it("refuses malformed, excessive and unsafe preview requests", async () => {
    expect((await app.request(route)).status).toBe(405);
    expect((await app.request(route, { method: "POST", body: "{" })).status).toBe(400);
    expect((await request(setting, "note.md")).status).toBe(400);
    expect((await request(setting, "bad\0name.canvas.html")).status).toBe(400);
    expect((await request(setting, "../out.canvas.html")).status).toBe(400);
    expect((await request(setting, ".hidden/poster.canvas.html")).status).toBe(404);
    const bad = '#ffffff"><image href="file:///other';
    for (const change of [
      { text: 1 },
      { width: 10.5 },
      { lineHeight: -1 },
      { size: 90000 },
      { align: "top" },
      { text: "a".repeat(4097) },
      { color: bad },
      { font: { path: "other" } },
      { stroke: { width: 1, position: "outside", color: bad } },
      { stroke: { width: 251, position: "center", color: "#000000" } },
      { weight: 0 },
      { weight: 650.5 },
      { weight: 1001 },
      { thicken: -0.5 },
      { thicken: 10.5 },
    ])
      expect((await request({ ...setting, ...change })).status).toBe(400);
    expect((await request({ ...setting, text: "a".repeat(65536) })).status).toBe(413);
    expect((await request({ ...setting, size: 4000, text: "W".repeat(64) })).status).toBe(422);
  });
});

describe("merging canvas layers", () => {
  const file = "poster.canvas.html";
  const canvas = (...layers: CanvasLayer[]) => newCanvasHtml({ width: 4, height: 1, layers }, file);
  const request = (content: string, change: Partial<CanvasMergeLayersRequestBody> = {}) =>
    app.request("/api/canvas/merge", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path: file, revision: revisionOf(content), at: [0], count: 2, ...change }),
    });
  const base = { name: "Paper", kind: "solid", opacity: 1, color: "#ffffff" } as const;
  const image = { name: "Ink", src: "ink.png", opacity: 1, x: 0, y: 0 };

  it("stages only the selected siblings over transparency and applies their parent's opacity once", async () => {
    await put("ink.png", await solid("#0000ff", 2, 1));
    const group = { kind: "group", name: "Art", isolation: "isolate", opacity: 0.5 } as const;
    const outside = { ...image, src: "missing.png" };
    const before = canvas({
      ...group,
      layers: [
        outside,
        { ...image, opacity: 0.5, adjustments: [{ filter: "solid-color" as const, color: "#ff0000" }] },
        { ...image, x: 1 },
        base,
      ],
    });
    await put(file, before);
    const response = await request(before, { at: [0, 1] });
    expect(response.status).toBe(200);
    const { src, size, token } = (await response.json()) as CanvasImportResponse;
    expect(src).toMatch(/^poster\.canvas\/[a-f0-9]{32}\.png$/);
    expect(size).toEqual({ width: 4, height: 1 });
    expect(await readFile(path.join(space, file), "utf8")).toBe(before);
    expect((await app.request(`/api/file/raw?path=${src}`)).status).toBe(404);
    const content = canvas({ ...group, layers: [outside, { ...image, src }, base] });
    const saved = await app.request(`/api/file?path=${file}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ content, baseRevision: revisionOf(before), canvasImport: token }),
    });
    expect(saved.status).toBe(200);
    const pixels = await sharp(path.join(space, src)).raw().toBuffer();
    expect([...pixels]).toEqual([255, 0, 0, 128, 128, 0, 128, 255, 0, 0, 255, 255, 0, 0, 0, 0]);
    expect(await topLeft(await pictureOf(file))).toEqual([255, 127, 127, 128]);
  });

  it("keeps a canvas-owned original in place if Undo cannot identify it", async () => {
    const asset = "poster.canvas/ink.png";
    const original = await solid("#0000ff");
    await put(asset, original);
    await put("poster.canvas/_manifest.json", JSON.stringify({ owner: file }));
    const before = canvas({ ...image, src: asset }, base).replace(/ data-id="[^"]+"/, "");
    await put(file, before);
    const response = await request(before);
    expect(response.status).toBe(200);
    const { src, token } = (await response.json()) as CanvasImportResponse;
    const saved = await app.request(`/api/file?path=${file}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        content: canvas({ ...image, src }),
        baseRevision: revisionOf(before),
        canvasImport: token,
      }),
    });
    expect(saved.status).toBe(400);
    expect(await saved.text()).toContain("restored");
    expect(await readFile(path.join(space, file), "utf8")).toBe(before);
    expect(await readFile(path.join(space, asset))).toEqual(original);
  });

  it("checks the path, saved revision and sibling range before rendering", async () => {
    const content = canvas(base, base, { ...base, hidden: true }, { ...base, locked: true }, base);
    await put(file, content);
    await symlink(path.join(space, file), path.join(space, "link.canvas.html"));
    for (const change of [{ path: "page.md" }, { count: 1 }, { at: [] }, { at: [-1] }, { at: [0.5] }])
      expect((await request(content, change)).status).toBe(400);
    expect((await request(content, { path: "link.canvas.html" })).status).toBe(403);
    expect((await request(content, { revision: "stale" })).status).toBe(409);
    for (const at of [[1], [3], [4], [0, 0]]) expect((await request(content, { at })).status).toBe(422);
    expect(await readFile(path.join(space, file), "utf8")).toBe(content);
    const readOnly = content.replace('data-type="solid"', 'data-type="solid" data-unknown="1"');
    await put(file, readOnly);
    expect((await request(readOnly)).status).toBe(422);
  });

  it("refuses to bake missing images, masks, fonts or LUTs into a merged image", async () => {
    await put("broken.cube", "invalid");
    const text = { ...TEXT_DEFAULTS, kind: "text", name: "Title", text: "Hi", x: 0, y: 0, opacity: 1 } as const;
    const layers: CanvasLayer[] = [
      image,
      { ...base, mask: { src: "mask.png", x: 0, y: 0, width: 2, height: 2 } },
      { ...text, font: "unknown.ttf" },
      { ...text, fontFamily: "Missing family" },
      { kind: "adjustment", name: "Look", filter: "lut", lut: "missing.cube", opacity: 1 },
      { kind: "adjustment", name: "Look", filter: "lut", lut: "broken.cube", opacity: 1 },
    ];
    for (const layer of layers) {
      const content = canvas(layer, base);
      await put(file, content);
      const response = await request(content);
      expect(response.status).toBe(422);
      expect(await response.text()).toContain("Missing or unreadable");
    }
  });
});

describe("a canvas's flattened image", () => {
  it("only previews the editor's saved revision, even with a cached picture", async () => {
    const file = "poster.canvas.html";
    const content = newCanvasHtml({ width: 10, height: 10, layers: [] }, file);
    await put(file, content);
    const url = `/api/canvas/picture?path=${file}&revision=${revisionOf(content)}`;
    expect((await app.request(url)).status).toBe(200);
    await put(file, content.replace('data-width="10"', 'data-width="12"'));
    expect((await app.request(url)).status).toBe(409);
  });

  it("answers a PNG under the version its folder lists, which follows an image it links in another folder", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await put(
      "projects/poster.canvas.html",
      newCanvasHtml(
        { width: 4, height: 4, layers: [{ name: "Beach", src: "../art/beach.png", x: 0, y: 0, opacity: 1 }] },
        "projects/poster.canvas.html",
      ),
    );
    const version = await listedVersion("projects", "poster.canvas.html");
    expect(version).toMatch(/^[0-9a-f]{32}$/);
    expect(await listed("projects", "poster.canvas.html")).toMatchObject({ width: 4, height: 4 });

    const drawn = await pictureOf("projects/poster.canvas.html");
    expect(drawn.status).toBe(200);
    expect(drawn.headers.get("content-type")).toBe("image/png");
    expect(drawn.headers.get("etag")).toBe(`"${version}"`);
    expect(await topLeft(drawn)).toEqual([255, 0, 0, 255]);
    const again = await pictureOf("projects/poster.canvas.html", { headers: { "if-none-match": `"${version}"` } });
    expect(again.status).toBe(304);

    await put("art/beach.png", await solid("#0000ff", 5, 5));
    const next = await listedVersion("projects", "poster.canvas.html");
    expect(next).not.toBe(version);
    const redrawn = await pictureOf("projects/poster.canvas.html", { headers: { "if-none-match": `"${version}"` } });
    expect(redrawn.status).toBe(200);
    expect(await topLeft(redrawn)).toEqual([0, 0, 255, 255]);
  });

  it("draws one layer alone, under a tag of its own, and keeps nothing of it", async () => {
    await put("red.png", await solid("#ff0000"));
    await put("blue.png", await solid("#0000ff"));
    const file = "poster.canvas.html";
    const at = { x: 0, y: 0, opacity: 1 };
    const layers = [
      { name: "Red", src: "red.png", ...at },
      { name: "Blue", src: "blue.png", ...at },
    ];
    const content = newCanvasHtml({ width: 4, height: 4, layers }, file);
    await put(file, content);
    const url = `/api/canvas/picture?path=${file}&revision=${revisionOf(content)}`;
    const drawn = await app.request(`${url}&layer=1`);
    expect([drawn.status, drawn.headers.get("content-type")]).toEqual([200, "image/png"]);
    expect(await topLeft(drawn)).toEqual([0, 0, 255, 255]);
    expect(await topLeft(await app.request(url))).toEqual([255, 0, 0, 255]);
    const etag = drawn.headers.get("etag") ?? "";
    const again = (query: string) => app.request(url + query, { headers: { "if-none-match": etag } });
    expect([(await again("&layer=1")).status, (await again("&layer=0")).status]).toEqual([304, 200]);
    expect((await again("")).status).toBe(200);
    const usage = (await (await app.request("/api/thumbnails")).json()) as ThumbnailUsageResponse;
    expect(usage.count).toBe(1);

    for (const [query, status] of [
      ["&layer=2", 404],
      ["&layer=0.0", 404],
      ["&layer=", 400],
      ["&layer=-1", 400],
      ["&layer=1&copy=tile", 400],
    ] as const) {
      expect((await app.request(url + query)).status, query).toBe(status);
    }
    await put(file, content.replace('data-width="4"', 'data-width="5"'));
    expect((await app.request(`${url}&layer=1`)).status).toBe(409);
  });

  it("refuses a skipped layer's picture and keeps its neighbors at their own indexes", async () => {
    const file = "poster.canvas.html";
    const layers = [
      { kind: "solid", name: "Red", color: "#ff0000", opacity: 1 } as const,
      { kind: "solid", name: "Blue", color: "#0000ff", opacity: 1 } as const,
    ];
    const content = newCanvasHtml({ width: 4, height: 4, layers }, file);
    await put(file, content.replace('data-name="Red"', 'data-name="Red" data-unknown="1"'));
    const url = `/api/canvas/picture?path=${file}`;
    for (const suffix of ["", "&as=png"]) {
      const skipped = await app.request(`${url}&layer=0${suffix}`);
      expect(skipped.status).toBe(422);
      expect(await skipped.text()).toContain('Layer "Red" uses data-unknown');
      expect(await topLeft(await app.request(`${url}&layer=1${suffix}`))).toEqual([0, 0, 255, 255]);
    }
  });

  it("is drawn ahead of others for the editor and a gallery, and in its turn for an export", async () => {
    const processor = createSharpImageProcessor();
    const flatten = vi.fn(processor.flatten);
    installImageProcessor({ ...processor, flatten });
    onTestFinished(() => installImageProcessor(processor));
    const queries = { "": true, "&copy=tile": true, "&layer=0": true, "&as=png": false, "&as=jpeg&quality=80": false };
    for (const [i, [query, onScreen]] of Object.entries(queries).entries()) {
      const file = `poster-${i}.canvas.html`;
      const layers = [{ kind: "solid", name: "Sky", color: "#8090a0", opacity: 1 } as const];
      await put(file, newCanvasHtml({ width: 4, height: 4, layers }, file));
      expect((await app.request(`/api/canvas/picture?path=${file}${query}`)).status, query).toBe(200);
      expect(flatten.mock.lastCall?.[1], query).toEqual({ onScreen });
    }
    expect(flatten).toHaveBeenCalledTimes(5);
  });

  it("refuses what isn't a canvas, and says why one can't be drawn", async () => {
    await put("note.md", "# Note\n");
    await put("broken.canvas.html", "<p>Not a canvas</p>");
    await put("listless.canvas.html", '<html data-format="canvas" data-format-version="0.5"><body></body></html>');
    expect((await pictureOf("note.md")).status).toBe(400);
    expect((await pictureOf("broken.canvas.html")).status).toBe(422);
    expect((await pictureOf("gone.canvas.html")).status).toBe(404);
    const listless = await pictureOf("listless.canvas.html");
    expect(listless.status).toBe(422);
    expect(await listless.text()).toContain("It has no layer list.");
    expect(await listedVersion("", "broken.canvas.html")).toBeUndefined();
  });

  it("counts among the host's thumbnails, and goes when they're cleared", async () => {
    await put("art/red.png", await solid("#ff0000"));
    await put(
      "poster.canvas.html",
      newCanvasHtml(
        { width: 4, height: 4, layers: [{ name: "Red", src: "art/red.png", x: 0, y: 0, opacity: 1 }] },
        "poster.canvas.html",
      ),
    );
    expect((await pictureOf("poster.canvas.html")).status).toBe(200);
    const usage = (await (await app.request("/api/thumbnails")).json()) as ThumbnailUsageResponse;
    expect(usage.count).toBe(1);
    expect((await app.request("/api/thumbnails/clear", { method: "POST" })).status).toBe(204);
    expect(((await (await app.request("/api/thumbnails")).json()) as ThumbnailUsageResponse).count).toBe(0);
  });
});

describe("a canvas's picture as an export asks for it", () => {
  const file = "projects/poster.canvas.html";
  const exported = (type: string, init?: RequestInit) =>
    app.request(`/api/canvas/picture?path=${encodeURIComponent(file)}&as=${type}`, init);
  const poster = (width: number, height: number) =>
    put(
      file,
      newCanvasHtml({ width, height, layers: [{ name: "Red", src: "../art/red.png", x: 0, y: 0, opacity: 1 }] }, file),
    );

  it("comes in each type at full size, under a tag of its own", async () => {
    await put("art/red.png", await solid("#ff0000", 40, 40));
    await poster(80, 40);
    const version = await listedVersion("projects", "poster.canvas.html");
    for (const [type, etag, right] of [
      ["png", `"${version}"`, [0, 0, 0, 0]],
      ["jpeg", `"${version}-as=jpeg"`, [255, 255, 255]],
      ["jpeg&quality=40", `"${version}-as=jpeg&quality=40"`, [255, 255, 255]],
      ["webp", `"${version}-as=webp"`, [0, 0, 0, 0]],
      ["webp&quality=40&opaque=1", `"${version}-as=webp&quality=40&opaque=1"`, [255, 255, 255]],
      ["png&opaque=1", `"${version}-as=png&opaque=1"`, [255, 255, 255]],
    ] as const) {
      const response = await exported(type);
      const [named] = type.split("&");
      expect(response.status, type).toBe(200);
      expect(response.headers.get("content-type"), type).toBe(`image/${named}`);
      expect(response.headers.get("etag"), type).toBe(etag);
      const image = sharp(Buffer.from(await response.arrayBuffer()));
      const { format, width, height } = await image.metadata();
      expect({ format, width, height }).toEqual({ format: named, width: 80, height: 40 });
      // The right half holds no layer: clear, or white where the type can't be.
      const { data, info } = await image.raw().toBuffer({ resolveWithObject: true });
      const at = (20 * info.width + 70) * info.channels;
      const pixel = [...data.subarray(at, at + info.channels)];
      if (right.length === 4) expect(pixel[3], type).toBe(0);
      else expect(pixel, type).toEqual(right);
      expect((await exported(type, { headers: { "if-none-match": etag } })).status, type).toBe(304);
    }
  });

  it("keeps a 16-bit source's neighboring shades past a cached eight-bit picture", async () => {
    const colors = Uint16Array.of(31000, 31001, 31002, 65535, 31, 32, 33, 32768);
    const source = await sharp(colors, { raw: { width: 2, height: 1, channels: 4 } })
      .toColourspace("rgb16")
      .png()
      .toBuffer();
    await put("art/red.png", source);
    await poster(3, 1);
    const plain = await exported("png");
    const bytes = Buffer.from(await plain.arrayBuffer());
    expect((await sharp(bytes).metadata()).bitsPerSample).toBe(8);
    const deep = await exported("png&depth=16");
    expect(deep.headers.get("etag")).not.toBe(plain.headers.get("etag"));
    const image = sharp(Buffer.from(await deep.arrayBuffer()));
    expect(await image.metadata()).toMatchObject({ bitsPerSample: 16, channels: 4 });
    const data = await image.toColourspace("rgb16").raw({ depth: "ushort" }).toBuffer();
    expect(new Uint16Array(data.buffer, data.byteOffset, data.length / 2)).toEqual(
      Uint16Array.of(...colors, 0, 0, 0, 0),
    );
    const opaque = sharp(Buffer.from(await (await exported("png&depth=16&opaque=1")).arrayBuffer()));
    expect(await opaque.metadata()).toMatchObject({ bitsPerSample: 16, channels: 3 });
    const rgb = await opaque.toColourspace("rgb16").raw({ depth: "ushort" }).toBuffer();
    expect(new Uint16Array(rgb.buffer, rgb.byteOffset, rgb.length / 2)).toEqual(
      Uint16Array.of(31000, 31001, 31002, 32783, 32783, 32784, 65535, 65535, 65535),
    );
    expect(Buffer.from(await (await exported("png")).arrayBuffer())).toEqual(bytes);
  });

  it("exports fractional opacity before rounding, with independent tags for each EXR depth and transparency", async () => {
    const layers = [{ kind: "solid" as const, color: "#ff0000", name: "Red", opacity: 0.5 }];
    await put(file, newCanvasHtml({ width: 4, height: 2, layers }, file));
    expect(await topLeft(await exported("png"))).toEqual([255, 0, 0, 128]);
    const png = Buffer.from(await (await exported("png&depth=16")).arrayBuffer());
    const pixel = await sharp(png).toColourspace("rgb16").raw({ depth: "ushort" }).toBuffer();
    expect(pixel.readUInt16LE(6)).toBe(32768);
    const tags = new Set<string>();
    for (const [type, bits, opaque] of [
      ["exr", 16, false],
      ["exr&depth=32", 32, false],
      ["exr&depth=32&opaque=1", 32, true],
    ] as const) {
      const response = await exported(type);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("image/x-exr");
      const tag = response.headers.get("etag") ?? "";
      expect(tag).toContain("as=exr");
      tags.add(tag);
      expect((await exported(type, { headers: { "if-none-match": tag } })).status).toBe(304);
      const image = new EXRLoader().setDataType(FloatType).parse(await response.arrayBuffer());
      expect(image).toMatchObject({
        width: 4,
        height: 2,
        header: { channels: Array.from(opaque ? "BGR" : "ABGR", (name) => ({ name, pixelType: bits === 16 ? 1 : 2 })) },
      });
      expect(image.data?.slice(0, 4)).toEqual(
        opaque ? Float32Array.of(1, 0.21404114, 0.21404114, 1) : Float32Array.of(0.5, 0, 0, 0.5),
      );
    }
    expect(tags.size).toBe(3);
    expect(await topLeft(await pictureOf(file))).toEqual([255, 0, 0, 128]);
  });

  it("refuses what no export offers, and any of it for a smaller copy", async () => {
    await put("art/red.png", await solid("#ff0000"));
    await poster(4, 4);
    expect((await exported("gif")).status).toBe(400);
    for (const wrong of [
      "jpeg&copy=tile",
      "png&opaque=1&copy=tile",
      "png&quality=50",
      "jpeg&quality=0",
      "png&depth=16&copy=tile",
      "exr&copy=tile",
      "exr&depth=8",
      "png&trim=1",
      "png&trim=1&copy=tile",
      "png&trim=yes&layer=0",
    ])
      expect((await exported(wrong)).status, wrong).toBe(400);
  });

  it("comes of one layer in each type, cut to what shows or as large as the canvas, each under a tag of its own", async () => {
    await put("art/red.png", await solid("#ff000080", 10, 6));
    const at = { src: "../art/red.png", x: 4, y: 3, opacity: 1 };
    const layers = [{ name: "Sky", kind: "solid", color: "#0000ff", opacity: 1 } as const, { name: "Red", ...at }];
    const content = newCanvasHtml({ width: 40, height: 20, layers }, file);
    await put(file, content);
    const tags = new Set<string>();
    for (const [query, type] of [
      ["png", "png"],
      ["png&depth=16", "png"],
      ["png&opaque=1", "png"],
      ["png&depth=16&opaque=1", "png"],
      ["jpeg&quality=90", "jpeg"],
      ["webp&quality=90", "webp"],
    ] as const) {
      for (const [trim, size] of [
        ["", { width: 40, height: 20 }],
        ["&trim=1", { width: 10, height: 6 }],
      ] as const) {
        const asked = `${query}&revision=${revisionOf(content)}&layer=1${trim}`;
        const response = await exported(asked);
        expect([response.status, response.headers.get("content-type")], asked).toEqual([200, `image/${type}`]);
        const tag = response.headers.get("etag") ?? "";
        tags.add(tag);
        expect((await exported(asked, { headers: { "if-none-match": tag } })).status, asked).toBe(304);
        const made = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
        expect({ format: made.format, width: made.width, height: made.height }, asked).toEqual({
          format: type,
          ...size,
        });
      }
    }
    const exr = await exported("exr&layer=1&trim=1");
    expect(exr.headers.get("content-type")).toBe("image/x-exr");
    const image = new EXRLoader().setDataType(FloatType).parse(await exr.arrayBuffer());
    expect(image).toMatchObject({ width: 10, height: 6 });
    tags.add(exr.headers.get("etag") ?? "").add((await pictureOf(`${file}`)).headers.get("etag") ?? "");
    expect(tags.size).toBe(14);

    await put(file, content.replace('data-width="40"', 'data-width="41"'));
    expect((await exported(`png&revision=${revisionOf(content)}&layer=1&trim=1`)).status).toBe(409);
  });

  it("says why a layer has no picture, or one too long for its type", async () => {
    await put("art/red.png", await solid("#ff0000", 4, 2));
    const red = { name: "Red", src: "../art/red.png", x: 0, y: 0, opacity: 1 };
    const layers = [
      { ...red, name: "Away", x: -90 },
      { name: "Sky", kind: "solid", color: "#0000ff", opacity: 1 } as const,
      red,
    ];
    await put(file, newCanvasHtml({ width: 16384, height: 2, layers }, file));
    const refusal = async (query: string) => {
      const response = await exported(query);
      return [response.status, response.status === 200 ? "" : await response.text()];
    };
    expect(await refusal("png&layer=0&trim=1")).toEqual([422, "Nothing of this layer shows on the canvas."]);
    expect(await refusal("webp&layer=1&trim=1")).toEqual([
      422,
      "A side of a WebP image can't be over 16,383 pixels, and this layer is 16384 × 2. Export it as a PNG instead.",
    ]);
    expect(await refusal("webp&layer=2&trim=1")).toEqual([200, ""]);
    expect(await refusal("webp&layer=2")).toEqual([
      422,
      "A side of a WebP image can't be over 16,383 pixels, and this canvas is 16384 × 2. Export it as a PNG instead.",
    ]);
    expect(await refusal("png&layer=3")).toEqual([404, "The canvas has no such layer"]);
  });

  it("says why a canvas longer than a WebP can be isn't exported as one, and draws the others", async () => {
    await put("art/red.png", await solid("#ff0000"));
    await poster(16384, 2);
    const refused = await exported("webp");
    expect(refused.status).toBe(422);
    expect(await refused.text()).toBe(
      "A side of a WebP image can't be over 16,383 pixels, and this canvas is 16384 × 2. Export it as a PNG instead.",
    );
    expect((await exported("jpeg")).status).toBe(200);
    expect((await exported("png")).status).toBe(200);
  });
});

describe("a canvas's smaller copies", () => {
  const file = "projects/poster.canvas.html";
  const poster = (width: number, height: number) =>
    put(
      file,
      newCanvasHtml(
        { width, height, layers: [{ name: "Beach", src: "../art/beach.png", x: 0, y: 0, opacity: 1 }] },
        file,
      ),
    );
  const copyOf = (query: string, init?: RequestInit) =>
    app.request(`/api/canvas/picture?path=${encodeURIComponent(file)}&${query}`, init);
  const open = async () => (await (await app.request(`/api/file?path=${file}`)).json()) as CanvasFileResponse;
  const tile = (width: number, height: number, background = "#ff0000") =>
    sharp({ create: { width, height, channels: 4, background } })
      .webp()
      .toBuffer();
  function upload(
    opened: CanvasFileResponse,
    bytes: Uint8Array,
    sources = { ...opened.images, ...opened.fonts, ...opened.luts },
  ) {
    const body = new FormData();
    body.set("sources", JSON.stringify(sources));
    body.set("tile", new Blob([Uint8Array.from(bytes)], { type: "image/webp" }), "tile.webp");
    return app.request(`/api/canvas/tile?path=${file}&revision=${opened.revision}`, { method: "PUT", body });
  }
  const usage = async () => (await (await app.request("/api/thumbnails")).json()) as ThumbnailUsageResponse;
  // A WebP's colors are near the picture's, not equal to them.
  const nearly = async (response: Response, color: number[]) => {
    const seen = (await topLeft(response)).slice(0, 3);
    const near = seen.every((channel, at) => Math.abs(channel - color[at]) < 12);
    expect(near, `${seen}`).toBe(true);
  };

  it("are WebPs sized for a tile and a preview, under the picture's version", async () => {
    await put("art/beach.png", await solid("#ff0000", 1200, 1500));
    await poster(1200, 1500);
    const version = await listedVersion("projects", "poster.canvas.html");
    for (const [copy, width, height] of [
      ["tile", 410, 512],
      ["preview", 1200, 1500],
    ] as const) {
      const response = await copyOf(`copy=${copy}`);
      expect(response.status, copy).toBe(200);
      expect(response.headers.get("content-type"), copy).toBe("image/webp");
      const etag = response.headers.get("etag") ?? "";
      expect(etag, copy).toBe(`"${version}-${copy}"`);
      const made = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      expect({ format: made.format, width: made.width, height: made.height }).toEqual({
        format: "webp",
        width,
        height,
      });
      expect((await copyOf(`copy=${copy}`, { headers: { "if-none-match": etag } })).status, copy).toBe(304);
    }
    // The picture itself stays a PNG at full size, under a tag of its own.
    const full = await pictureOf(file);
    expect(full.headers.get("etag")).toBe(`"${version}"`);
    expect((await sharp(Buffer.from(await full.arrayBuffer())).metadata()).format).toBe("png");
  });

  it("list the tile's until a changed image's new one is drawn, then let the old one go", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    expect((await listed("projects", "poster.canvas.html"))?.canvasTile).toBeUndefined();
    await nearly(await copyOf("copy=tile"), [255, 0, 0]);
    const before = await listed("projects", "poster.canvas.html");
    const first = { version: before?.canvasPicture, width: 4, height: 4 };
    expect(before?.canvasTile).toEqual(first);

    await put("art/beach.png", await solid("#0000ff", 5, 5));
    const edited = await listed("projects", "poster.canvas.html");
    expect(edited?.canvasPicture).not.toBe(first.version);
    expect(edited?.canvasTile).toEqual(first);
    const held = await copyOf(`copy=tile&held=${first.version}`);
    expect(held.status).toBe(200);
    expect(held.headers.get("content-type")).toBe("image/webp");
    await nearly(held, [255, 0, 0]);

    await nearly(await copyOf("copy=tile"), [0, 0, 255]);
    expect((await copyOf(`copy=tile&held=${first.version}`)).status).toBe(404);
    expect((await listed("projects", "poster.canvas.html"))?.canvasTile?.version).toBe(edited?.canvasPicture);
  });

  it("keep the size the canvas had when the tile's was made", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    await copyOf("copy=tile");
    await poster(8, 4);
    expect(await listed("projects", "poster.canvas.html")).toMatchObject({
      width: 8,
      height: 4,
      canvasTile: { width: 4, height: 4 },
    });
  });

  it("give an opening tab only a cached tile matching both the file and its layers", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    const opened = (await (await app.request(`/api/file?path=${file}`)).json()) as CanvasFileResponse;
    const current = () => copyOf(`copy=tile&held=current&revision=${opened.revision}`);
    const miss = async () => {
      const response = await current();
      expect(response.status).toBe(204);
      expect(response.headers.get("cache-control")).toBe("no-store");
    };
    await miss();
    expect((await usage()).count).toBe(0);

    const tile = await copyOf("copy=tile");
    const cached = await current();
    expect(cached.status).toBe(200);
    expect(cached.headers.get("cache-control")).toBe("no-store");
    expect(cached.headers.get("content-type")).toBe("image/webp");
    expect(await cached.arrayBuffer()).toEqual(await tile.arrayBuffer());

    await put("art/beach.png", await solid("#0000ff", 5, 5));
    await miss();
    const entry = await listed("projects", "poster.canvas.html");
    expect(entry?.canvasTile?.version).not.toBe(entry?.canvasPicture);
    await poster(8, 4);
    await copyOf("copy=tile");
    await miss();
  });

  it("allow a current copy only for a tile with the tab's revision", async () => {
    for (const query of ["held=current", "copy=tile&held=current", "copy=preview&held=current&revision=abc"]) {
      expect((await copyOf(query)).status, query).toBe(400);
    }
  });

  it("shares the editor's tile with the gallery and a fresh open without rendering the full picture", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(1200, 1500);
    const opened = await open();
    const image = await tile(410, 512);
    expect((await upload(opened, image)).status).toBe(204);
    const entry = await listed("projects", "poster.canvas.html");
    expect(entry?.canvasTile).toEqual({ version: entry?.canvasPicture, width: 1200, height: 1500 });
    expect((await upload(opened, await tile(410, 512, "#0000ff"))).status).toBe(204);
    for (const query of ["copy=tile", `copy=tile&held=current&revision=${opened.revision}`]) {
      const response = await copyOf(query);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(image);
    }
    expect((await usage()).count).toBe(1);
  });

  it("rejects stale captures after a linked file or the canvas changes without evicting a newer tile", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    const old = await open();
    await put("art/beach.png", await solid("#0000ff", 5, 5));
    const edited = await open();
    expect(old.revision).toBe(edited.revision);
    const blue = await tile(4, 4, "#0000ff");
    expect((await upload(edited, blue)).status).toBe(204);
    expect((await upload(old, await tile(4, 4))).status).toBe(409);
    expect((await upload(edited, blue, {})).status).toBe(409);
    expect(Buffer.from(await (await copyOf("copy=tile")).arrayBuffer())).toEqual(blue);
    await poster(8, 4);
    expect((await upload(edited, blue)).status).toBe(409);
    expect((await usage()).count).toBe(1);
  });

  it("checks a captured mask, linked font and LUT by both path and version", async () => {
    const mask = { src: "mask.png", x: 0, y: 0, width: 4, height: 4 };
    const layers: CanvasLayer[] = [
      { kind: "adjustment", name: "Look", filter: "lut", lut: "look.cube", opacity: 1 },
      { ...TEXT_DEFAULTS, kind: "text", name: "Title", text: "A", x: 0, y: 0, opacity: 1, font: "face.woff2", mask },
    ];
    await put(file, newCanvasHtml({ width: 4, height: 4, layers }, file));
    await put("projects/mask.png", await solid("#ffffff"));
    await put("projects/face.woff2", await readFile("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"));
    await put("projects/look.cube", "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");
    const opened = await open();
    const sources = { ...opened.images, ...opened.fonts, ...opened.luts };
    const bytes = await tile(4, 4);
    for (const src of ["mask.png", "face.woff2", "look.cube"]) {
      for (const change of [{ version: "other" }, { path: "other" }]) {
        const stale = { ...sources, [src]: { ...sources[src], ...change } };
        expect((await upload(opened, bytes, stale)).status, src).toBe(409);
      }
    }
    expect((await upload(opened, bytes)).status).toBe(204);
  });

  it("refuses undecodable, oversized or wrongly scaled editor tiles", async () => {
    await poster(800, 800);
    const opened = await open();
    const truncated = (await tile(512, 512)).subarray(0, 32);
    for (const bytes of [truncated, await solid("#ff0000", 512, 512), await tile(513, 513), await tile(128, 128)]) {
      expect((await upload(opened, bytes)).status).toBe(422);
    }
    expect((await upload(opened, new Uint8Array(1024 * 1024 + 1))).status).toBe(413);
    expect((await usage()).count).toBe(0);
  });

  it("keeps an editor tile when an older gallery draw finishes late", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    const processor = createSharpImageProcessor();
    const started = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    installImageProcessor({
      ...processor,
      async fit(...args) {
        started.resolve();
        await release.promise;
        return processor.fit(...args);
      },
    });
    onTestFinished(() => installImageProcessor(processor));
    const older = copyOf("copy=tile");
    await started.promise;
    try {
      await poster(8, 4);
      expect((await upload(await open(), await tile(8, 4))).status).toBe(204);
    } finally {
      release.resolve();
    }
    expect((await older).status).toBe(200);
    const entry = await listed("projects", "poster.canvas.html");
    expect(entry?.canvasTile).toEqual({ version: entry?.canvasPicture, width: 8, height: 4 });
  });

  it("refuse any other kind and any version that isn't one, and never draw for a held one", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    const version = await listedVersion("projects", "poster.canvas.html");
    expect((await copyOf("copy=poster")).status).toBe(400);
    expect((await copyOf(`held=${version}`)).status).toBe(400);
    expect((await copyOf("copy=tile&held=..%2F..%2Fsecrets")).status).toBe(400);
    expect((await copyOf(`copy=tile&held=${version}`)).status).toBe(404);
    expect((await usage()).count).toBe(0);
  });

  it("count among the host's thumbnails with the picture they were made from, and go with it", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await poster(4, 4);
    await copyOf("copy=tile");
    await copyOf("copy=preview");
    expect((await usage()).count).toBe(3);
    expect((await app.request("/api/thumbnails/clear", { method: "POST" })).status).toBe(204);
    expect((await usage()).count).toBe(0);
    expect((await listed("projects", "poster.canvas.html"))?.canvasTile).toBeUndefined();
  });
});

describe("the space's recent canvases", () => {
  const recent = async () =>
    ((await (await app.request("/api/canvas/recent")).json()) as RecentCanvasesResponse).canvases;
  // Edited so many minutes after one moment.
  async function edited(file: string, minute: number, content?: string): Promise<void> {
    await put(file, content ?? newCanvasHtml({ width: 40, height: 20, layers: [] }, file));
    const when = new Date(Date.UTC(2026, 0, 1, 0, minute));
    await utimes(path.join(space, ...file.split("/")), when, when);
  }

  it("lists them by last edit, each with the picture facts its folder lists", async () => {
    await edited("cover.canvas.html", 1);
    await edited("projects/deep/poster.canvas.html", 3);
    await edited("projects/plan.canvas.html", 2);
    await edited("projects/note.md", 4, "# Note");
    await app.request("/api/canvas/picture?path=projects%2Fplan.canvas.html&copy=tile");
    const canvases = await recent();
    expect(canvases.map((canvas) => canvas.path)).toEqual([
      "projects/deep/poster.canvas.html",
      "projects/plan.canvas.html",
      "cover.canvas.html",
    ]);
    const entry = await listed("projects", "plan.canvas.html");
    expect(entry?.canvasTile).toBeDefined();
    expect(canvases[1]).toEqual({
      path: "projects/plan.canvas.html",
      modified: "2026-01-01T00:02:00.000Z",
      canvasPicture: entry?.canvasPicture,
      width: 40,
      height: 20,
      canvasTile: entry?.canvasTile,
    });
  });

  it("leaves out presets, hidden folders and links, and keeps a file that isn't a canvas without a picture", async () => {
    await edited("a.canvas.html", 1, "not a canvas");
    await edited("kit/b.canvas.html", 2);
    await edited(".hidden/c.canvas.html", 3);
    await symlink(path.join(space, "a.canvas.html"), path.join(space, "d.canvas.html"));
    await put("_presets.json", JSON.stringify({ templates: ["kit/"] }));
    expect(await recent()).toEqual([{ path: "a.canvas.html", modified: "2026-01-01T00:01:00.000Z" }]);
  });

  it("stops at the twenty edited last, and answers a space with none", async () => {
    expect(await recent()).toEqual([]);
    for (let minute = 0; minute < 22; minute++) await edited(`c${minute}.canvas.html`, minute);
    const paths = (await recent()).map((canvas) => canvas.path);
    expect([paths.length, paths[0], paths.at(-1)]).toEqual([20, "c21.canvas.html", "c2.canvas.html"]);
  });
});

describe("a note that embeds a canvas", () => {
  it("lists the canvas as its tile's picture, under the picture's version", async () => {
    const listed = async () => {
      const response = await app.request(`/api/space/folder?path=${encodeURIComponent("projects")}`);
      const { entries } = (await response.json()) as FolderListingResponse;
      return entries.find((entry) => entry.name === "cast.md")?.notePicture;
    };
    await put("art/beach.png", await solid("#ff0000"));
    await put(
      "projects/poster.canvas.html",
      newCanvasHtml(
        { width: 4, height: 4, layers: [{ name: "Beach", src: "../art/beach.png", x: 0, y: 0, opacity: 1 }] },
        "projects/poster.canvas.html",
      ),
    );
    await put("projects/cast.md", "# Cast\n\n![Poster](poster.canvas.html)\n");
    const version = await listedVersion("projects", "poster.canvas.html");
    expect(await listed()).toEqual({ path: "projects/poster.canvas.html", version, thumbnail: false });

    await put("art/beach.png", await solid("#0000ff", 5, 5));
    const next = await listedVersion("projects", "poster.canvas.html");
    expect(next).not.toBe(version);
    expect((await listed())?.version).toBe(next);
  });
});

describe("a canvas downloaded", () => {
  it("leaves with each layer's image inlined and its paths as written", async () => {
    const beach = await solid("#ff0000");
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>';
    await put("art/beach.png", beach);
    await put("art/mark.svg", svg);
    const layers = [
      { name: "Mark", src: "../art/mark.svg", x: 0, y: 0, opacity: 1, width: 2, height: 2 },
      { name: "Beach", src: "../art/beach.png", x: 0, y: 0, opacity: 1 },
      { name: "Gone", src: "gone.png", x: 0, y: 0, opacity: 1 },
    ];
    const stored = newCanvasHtml({ width: 4, height: 4, layers }, "projects/poster.canvas.html");
    await put("projects/poster.canvas.html", stored);

    const response = await app.request(`/api/file/download?path=${encodeURIComponent("projects/poster.canvas.html")}`);
    const text = await response.text();
    expect(response.headers.get("content-length")).toBe(String(Buffer.byteLength(text)));
    const inlined = stored
      .replace(
        '<img src="../art/mark.svg"',
        `<img src="data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}"`,
      )
      .replace('<img src="../art/beach.png"', `<img src="data:image/png;base64,${beach.toString("base64")}"`);
    expect(text).toBe(inlined);
    expect(text).toContain('data-src="../art/beach.png"');
    expect(text).toContain('<img src="gone.png" alt="">');
  });

  it("leaves with each font file its text is set in inlined in its face", async () => {
    const font = await readFile("web/public/fonts/dinish/DINish-Regular.woff2");
    await put("fonts/Face.woff2", font);
    const title = {
      kind: "text" as const,
      name: "Title",
      text: "Hi",
      x: 0,
      y: 0,
      opacity: 1,
      font: "../fonts/Face.woff2",
    };
    const stored = newCanvasHtml(
      {
        width: 4,
        height: 4,
        layers: [{ ...title, size: 2, lineHeight: 1.2, color: "#000000", align: "left" as const }],
      },
      "projects/poster.canvas.html",
    );
    await put("projects/poster.canvas.html", stored);
    const response = await app.request(`/api/file/download?path=${encodeURIComponent("projects/poster.canvas.html")}`);
    expect(await response.text()).toBe(
      stored.replace(
        "src: url('../fonts/Face.woff2')",
        `src: url('data:font/woff2;base64,${font.toString("base64")}')`,
      ),
    );
  });

  it("leaves a file that doesn't read as a canvas as stored", async () => {
    await put("broken.canvas.html", "<p>Not a canvas</p>");
    const response = await app.request(`/api/file/download?path=${encodeURIComponent("broken.canvas.html")}`);
    expect(await response.text()).toBe("<p>Not a canvas</p>");
  });
});

// The id a new layer is given, drawn at random.
const LAYER_ID = expect.stringMatching(/^l_[0-9a-f]{8}$/);

describe("an open canvas", () => {
  afterEach(() => installSystemFonts(createFolderFonts([])));

  const poster = (layers: { name: string; src: string; opacity?: number }[]) =>
    newCanvasHtml(
      {
        name: "Poster",
        width: 4,
        height: 4,
        layers: layers.map((layer) => ({ x: 0, y: 0, opacity: 1, ...layer })),
      },
      "projects/poster.canvas.html",
    );

  it("reads as its text, its name, and where each layer's image is now", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    const text = poster([
      { name: "Beach", src: "../art/beach.png" },
      { name: "Gone", src: "gone.png" },
    ]);
    await put("projects/poster.canvas.html", text);
    const response = await app.request("/api/file?path=projects%2Fposter.canvas.html");
    const file = (await response.json()) as CanvasFileResponse;
    expect(file).toMatchObject({ kind: "canvas", path: "projects/poster.canvas.html", name: "Poster", content: text });
    expect(Object.keys(file.images)).toEqual(["../art/beach.png"]);
    expect(file.images["../art/beach.png"]).toEqual({ path: "art/beach.png", version: expect.any(String) });
  });

  it("reads where each text layer's font file is now and the weights it holds, and finds one a font path names", async () => {
    await put("fonts/Face.woff2", await readFile("web/public/fonts/dinish/DINish-Regular.woff2"));
    const text = { kind: "text" as const, name: "Title", text: "Hi", x: 0, y: 0, opacity: 1, size: 2, lineHeight: 1.2 };
    const typed = { ...text, color: "#000000", align: "left" as const };
    await put(
      "projects/poster.canvas.html",
      newCanvasHtml(
        {
          width: 4,
          height: 4,
          layers: [
            { ...typed, font: "../fonts/Face.woff2" },
            { ...typed, font: "gone.ttf" },
          ],
        },
        "projects/poster.canvas.html",
      ),
    );
    const file = (await (
      await app.request("/api/file?path=projects%2Fposter.canvas.html")
    ).json()) as CanvasFileResponse;
    const weights = { named: [{ weight: 400, name: "Regular" }] };
    const fonts = { "../fonts/Face.woff2": { path: "fonts/Face.woff2", version: expect.any(String), weights } };
    expect(file.fonts).toEqual(fonts);
    const found = await app.request(
      `/api/canvas/images?path=${encodeURIComponent("projects/poster.canvas.html")}&src=${encodeURIComponent("../fonts/Face.woff2")}`,
    );
    expect(await found.json()).toEqual({
      images: {},
      fonts,
      luts: {},
      models: {},
    });
    const raw = await app.request("/api/file/raw?path=fonts%2FFace.woff2");
    expect([raw.status, raw.headers.get("content-type")]).toEqual([200, "font/woff2"]);
  });

  it("reads where each LUT layer's file is now, and finds one a LUT path names", async () => {
    await put("looks/film.cube", "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");
    const look = (lut: string) => ({ kind: "adjustment" as const, name: lut, filter: "lut" as const, lut, opacity: 1 });
    await put(
      "projects/poster.canvas.html",
      newCanvasHtml(
        { width: 4, height: 4, layers: [look("../looks/film.cube"), look("gone.cube"), look("panchromatic")] },
        "projects/poster.canvas.html",
      ),
    );
    const film = { "../looks/film.cube": { path: "looks/film.cube", version: expect.any(String) } };
    const file = (await (
      await app.request("/api/file?path=projects%2Fposter.canvas.html")
    ).json()) as CanvasFileResponse;
    expect(file.luts).toEqual(film);
    const query = ["../looks/film.cube", "panchromatic"].map((src) => `&src=${encodeURIComponent(src)}`).join("");
    const found = await app.request(
      `/api/canvas/images?path=${encodeURIComponent("projects/poster.canvas.html")}${query}`,
    );
    expect(await found.json()).toEqual({ images: {}, fonts: {}, luts: film, models: {} });
  });

  it("says where each object's model is now, and finds one a path names", async () => {
    const [canvasPath, src] = ["projects/poster.canvas.html", "models/chair.glb"];
    const chair = {
      ...{ kind: "object" as const, name: "Chair", model: src, snapshot: "poster.canvas/a.png" },
      ...{ x: 0, y: 0, width: 4, height: 4, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 } },
    };
    await put("projects/models/chair.glb", Buffer.from(glb()));
    await put(canvasPath, newCanvasHtml({ width: 4, height: 4, layers: [chair] }, canvasPath));
    const file = await app.request(`/api/file?path=${encodeURIComponent(canvasPath)}`);
    const { models } = (await file.json()) as CanvasFileResponse;
    const digest = expect.stringMatching(/^[0-9a-f]{32}$/);
    const said = { path: "projects/models/chair.glb", version: expect.any(String), bytes: glb().length, digest };
    expect(models).toEqual({ [src]: said });
    const asked = `/api/canvas/images?path=${encodeURIComponent(canvasPath)}&src=${encodeURIComponent(src)}`;
    expect(await (await app.request(asked)).json()).toEqual({ images: {}, fonts: {}, luts: {}, models });
  });

  it("gives the digest of each file a layer is drawn in 3D from, an image's size too, and of no other", async () => {
    const canvasPath = "projects/poster.canvas.html";
    await put("art/beach.png", await solid("#ff0000"));
    await put("art/copy.png", await solid("#ff0000"));
    await put("art/dune.png", await solid("#00ff00"));
    await put("fonts/Face.woff2", "face");
    const images = ["beach", "copy", "dune"].map(
      (name): CanvasLayer => ({
        ...{ kind: "image", name, src: `../art/${name}.png`, x: 0, y: 0, width: 4, height: 4, opacity: 1 },
        ...(name === "dune" ? {} : { extrusion: EXTRUSION }),
      }),
    );
    const title: CanvasLayer = {
      ...{ kind: "text", name: "Title", text: "Hi", font: "../fonts/Face.woff2", x: 0, y: 0, size: 4, lineHeight: 1 },
      ...{ color: "#000000", align: "left" as const, opacity: 1, extrusion: { ...EXTRUSION, hidden: true } },
    };
    const group: CanvasLayer = { kind: "group", name: "Beach", opacity: 1, isolation: "isolate", layers: images };
    await put(canvasPath, newCanvasHtml({ width: 4, height: 4, layers: [title, group] }, canvasPath));
    const file = (await (
      await app.request(`/api/file?path=${encodeURIComponent(canvasPath)}`)
    ).json()) as CanvasFileResponse;
    const digestOf = (name: string) => file.images[`../art/${name}.png`].digest;
    expect(digestOf("beach")).toMatch(/^[0-9a-f]{32}$/);
    expect(digestOf("copy")).toBe(digestOf("beach"));
    expect(file.images["../art/beach.png"].size).toEqual({ width: 4, height: 4 });
    expect(file.images["../art/dune.png"]).not.toHaveProperty("digest");
    expect(file.images["../art/dune.png"]).not.toHaveProperty("size");
    expect(file.fonts["../fonts/Face.woff2"].digest).toMatch(/^[0-9a-f]{32}$/);

    const query = ["src=../art/beach.png", "src=../art/dune.png", "digest=../art/dune.png", "digest=../gone.png"];
    const found = (await (
      await app.request(`/api/canvas/images?path=${encodeURIComponent(canvasPath)}&${query.join("&")}`)
    ).json()) as CanvasImagesResponse;
    expect(found.images["../art/beach.png"]).not.toHaveProperty("digest");
    expect(found.images["../art/dune.png"].digest).toMatch(/^[0-9a-f]{32}$/);
    expect(found.images["../art/dune.png"].size).toEqual({ width: 4, height: 4 });
    expect(found.images["../art/dune.png"].digest).not.toBe(digestOf("beach"));
  });

  it("gives the digest of each linked image and LUT file, anew once one is replaced", async () => {
    const canvasPath = "projects/poster.canvas.html";
    await put(canvasPath, newCanvasHtml({ width: 4, height: 4, layers: [] }, canvasPath));
    const lut = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
    const [red, blue] = [await solid("#ff0000"), await solid("#0000ff", 5, 5)];
    await put("art/beach.png", red);
    await put("looks/warm.cube", lut);
    await put("note.md", "# Note\n");
    const query = ["../art/beach.png", "../looks/warm.cube", "../note.md", "../gone.png"].map((src) => `src=${src}`);
    const asked = async () => {
      const response = await app.request(
        `/api/canvas/digests?path=${encodeURIComponent(canvasPath)}&${query.join("&")}`,
      );
      return ((await response.json()) as CanvasDigestsResponse).digests;
    };
    const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
    const version = expect.any(String);
    const first = await asked();
    expect(first).toEqual({
      "../art/beach.png": { version, digest: sha256(red) },
      "../looks/warm.cube": { version, digest: sha256(lut) },
    });
    await put("art/beach.png", blue);
    expect((await asked())["../art/beach.png"]).toEqual({ version, digest: sha256(blue) });
    expect((await app.request("/api/canvas/digests")).status).toBe(400);
    expect((await app.request("/api/canvas/digests?path=note.md")).status).toBe(400);
  });

  it("lists the font families installed where its picture is drawn, with the weights of each", async () => {
    const families: CanvasFontFamily[] = [
      { name: "Alpha Sans", weights: { named: [{ weight: 400, name: "Regular" }] } },
      { name: "India Sans", weights: { named: [{ weight: 700, name: "Bold" }], range: [650, 800] } },
    ];
    installSystemFonts({ families: async () => families, find: async () => undefined });
    expect(await (await app.request("/api/canvas/fonts")).json()).toEqual({ families });
  });

  it("finds the images a layer path names, one the file doesn't hold yet among them", async () => {
    await put("art/beach.png", await solid("#ff0000"));
    await put("projects/poster.canvas.html", poster([]));
    await put("note.md", "# Note\n");
    const imagesOf = async (canvasPath: string, srcs: string[]) => {
      const query = srcs.map((src) => `&src=${encodeURIComponent(src)}`).join("");
      return app.request(`/api/canvas/images?path=${encodeURIComponent(canvasPath)}${query}`);
    };

    const found = (await (
      await imagesOf("projects/poster.canvas.html", ["../art/beach.png", "../note.md"])
    ).json()) as {
      images: Record<string, { path: string; version: string }>;
    };
    expect(Object.keys(found.images)).toEqual(["../art/beach.png"]);
    const before = found.images["../art/beach.png"].version;

    await put("art/beach.png", await solid("#0000ff", 5, 5));
    const again = (await (await imagesOf("projects/poster.canvas.html", ["../art/beach.png"])).json()) as {
      images: Record<string, { version: string }>;
    };
    expect(again.images["../art/beach.png"].version).not.toBe(before);
    expect((await imagesOf("note.md", ["art/beach.png"])).status).toBe(400);

    await put("art/mark.svg", '<svg xmlns="http://www.w3.org/2000/svg" width="1in" viewBox="0 0 2 1"/>');
    const vector = (await (await imagesOf("projects/poster.canvas.html", ["../art/mark.svg"])).json()) as {
      images: Record<string, { path: string; size?: { width: number; height: number } }>;
    };
    expect(vector.images["../art/mark.svg"]).toMatchObject({ path: "art/mark.svg", size: { width: 96, height: 48 } });
  });

  it("lists the images its layers draw, top first, each with the scope a grant names", async () => {
    await put("projects/AGENTS.md", "---\npragma:\n---\n");
    await put("art/beach.png", await solid("#ff0000"));
    await put("projects/sun.png", await solid("#ffff00"));
    await put(
      "projects/poster.canvas.html",
      poster([
        { name: "Sun", src: "sun.png" },
        { name: "Gone", src: "gone.png" },
        { name: "Beach", src: "../art/beach.png" },
      ]),
    );
    const layersOf = (canvasPath: string) => app.request(`/api/canvas/layers?path=${encodeURIComponent(canvasPath)}`);

    expect(await (await layersOf("projects/poster.canvas.html")).json()).toEqual({
      layers: [
        { name: "Sun", path: "space:projects/sun.png", scope: "space:projects", id: LAYER_ID, when: "saved" },
        { name: "Beach", path: "space:art/beach.png", scope: "space:", id: LAYER_ID, when: "saved" },
      ],
    });
    expect((await layersOf("art/beach.png")).status).toBe(400);
    expect((await layersOf("projects/gone.canvas.html")).status).toBe(404);
  });

  it("names the scope a file sits in as the disk spells it, whatever case the layer links it in", async () => {
    await put("Art/AGENTS.md", "---\npragma:\n---\n");
    await put("Art/Beach.png", await solid("#ff0000"));
    await put("Art/Face.woff2", await readFile("web/public/fonts/courier-prime/CourierPrime-Regular.woff2"));
    await put("Art/Look.cube", "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n");
    const layers: CanvasLayer[] = [
      { kind: "adjustment", name: "Look", filter: "lut", lut: "art/look.cube", opacity: 1 },
      {
        kind: "text",
        name: "Title",
        text: "Hi",
        x: 0,
        y: 0,
        size: 20,
        lineHeight: 1.2,
        color: "#000000",
        align: "left",
        opacity: 1,
        font: "art/face.woff2",
      },
      { name: "Beach", src: "art/beach.png", x: 0, y: 0, opacity: 1 },
    ];
    await put("poster.canvas.html", newCanvasHtml({ width: 4, height: 4, layers }, "poster.canvas.html"));
    const response = await app.request("/api/canvas/layers?path=poster.canvas.html");

    expect(await response.json()).toEqual({
      layers: [
        { name: "Beach", path: "space:Art/Beach.png", scope: "space:Art", id: LAYER_ID, when: "saved" },
        { name: "Title", path: "space:Art/Face.woff2", scope: "space:Art", id: LAYER_ID },
        { name: "Look", path: "space:Art/Look.cube", scope: "space:Art", id: LAYER_ID },
      ],
    });
  });

  it("restored from History, draws its old order and opacity over the images as they are now", async () => {
    await put("art/top.png", await solid("#ff0000"));
    await put("art/under.png", await solid("#0000ff"));
    await put(
      "projects/poster.canvas.html",
      poster([
        { name: "Top", src: "../art/top.png", opacity: 0.5 },
        { name: "Under", src: "../art/under.png" },
      ]),
    );
    const save = (content: string, source = "edit") =>
      app.request("/api/file?path=projects%2Fposter.canvas.html", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ content, source }),
      });
    expect(
      (
        await save(
          poster([
            { name: "Under", src: "../art/under.png" },
            { name: "Top", src: "../art/top.png" },
          ]),
        )
      ).status,
    ).toBe(200);
    expect(await topLeft(await pictureOf("projects/poster.canvas.html"))).toEqual([0, 0, 255, 255]);

    await put("art/top.png", await solid("#00ff00"));
    const { versions } = (await (await app.request("/api/history/file?path=projects%2Fposter.canvas.html")).json()) as {
      versions: { id: string }[];
    };
    const old = (await (
      await app.request(`/api/history/version?path=projects%2Fposter.canvas.html&id=${versions[0].id}`)
    ).json()) as { content: string };
    expect((await save(old.content, "restored")).status).toBe(200);

    const [red, green, blue, alpha] = await topLeft(await pictureOf("projects/poster.canvas.html"));
    expect(red).toBe(0);
    expect(Math.abs(green - 128)).toBeLessThanOrEqual(3);
    expect(Math.abs(blue - 128)).toBeLessThanOrEqual(3);
    expect(alpha).toBe(255);
  });
});

describe("a layer's image as a still", () => {
  const still = (imagePath: string) => app.request(`/api/file/still?path=${encodeURIComponent(imagePath)}`);

  it("serves an image that doesn't move as it is", async () => {
    const bytes = await solid("#ff0000");
    await put("art/red.png", bytes);
    const response = await still("art/red.png");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(true);
  });

  it("serves the first frame of one that moves, as a PNG", async () => {
    const frames = [await solid("#ff0000"), await solid("#0000ff")];
    await put(
      "art/blink.gif",
      await sharp(frames, { join: { animated: true } })
        .gif()
        .toBuffer(),
    );
    const response = await still("art/blink.gif");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    const bytes = Buffer.from(await response.arrayBuffer());
    expect((await sharp(bytes).metadata()).pages ?? 1).toBe(1);
    const [red, green, blue] = [...(await sharp(bytes).raw().toBuffer()).subarray(0, 3)];
    expect(red).toBeGreaterThan(200);
    expect(green + blue).toBeLessThan(40);
  });

  it("serves an SVG as it is, under the policy that keeps it from loading or running anything", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2 1"><script>alert(1)</script></svg>';
    await put("art/mark.svg", svg);
    const response = await still("art/mark.svg");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml");
    expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect(await response.text()).toBe(svg);
  });

  it("refuses a file that isn't an image", async () => {
    await put("note.md", "# Note\n");
    expect((await still("note.md")).status).toBe(400);
    expect(await readFile(path.join(space, "note.md"), "utf8")).toBe("# Note\n");
  });
});
