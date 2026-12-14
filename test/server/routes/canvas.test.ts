import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it } from "vitest";
import type { FolderListingResponse, ThumbnailUsageResponse } from "../../../src/protocol/api.ts";
import { newCanvasHtml } from "../../../src/protocol/canvasFile.ts";
import { createDiskCanvasPictureStore } from "../../../src/server/canvasPictureStore.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../../src/server/routes.ts";
import { createDiskThumbnailStore } from "../../../src/server/thumbnailStore.ts";
import { createDiskWaveformStore } from "../../../src/server/waveformStore.ts";
import { isolateConfig, tempDir, tempSpace } from "../../support/isolation.ts";

// The routes a canvas's pictures go through: its flattened picture, the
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

async function listedVersion(folder: string, name: string): Promise<string | undefined> {
  const response = await app.request(`/api/space/folder?path=${encodeURIComponent(folder)}`);
  const { entries } = (await response.json()) as FolderListingResponse;
  return entries.find((entry) => entry.name === name)?.canvasPicture;
}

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
  });
});

describe("a canvas's flattened picture", () => {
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

  it("refuses what isn't a canvas, and says why one can't be drawn", async () => {
    await put("note.md", "# Note\n");
    await put("broken.canvas.html", "<p>Not a canvas</p>");
    await put("listless.canvas.html", '<html data-format="canvas"><body></body></html>');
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

  it("refuses a file that isn't a raster image", async () => {
    await put("note.md", "# Note\n");
    expect((await still("note.md")).status).toBe(400);
    expect(await readFile(path.join(space, "note.md"), "utf8")).toBe("# Note\n");
  });
});
