import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { CanvasImportResponse, PutFileRequestBody } from "../../src/protocol/api.ts";
import { newCanvasHtml, parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import { historyVersions } from "../../src/server/history.ts";
import { createLocalHistoryStore } from "../../src/server/historyStore.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

const interrupt = vi.hoisted(() => new Map<string, () => void>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...fs,
    writeFile: async (...args: Parameters<typeof fs.writeFile>) => {
      await fs.writeFile(...args);
      interrupt.get(String(args[0]))?.();
    },
  };
});

let root: string;
let app: ReturnType<typeof createSpaceApiRoutes>;
let data: Buffer;
const owner = "poster.canvas.html";
const folder = "poster.canvas";
const asset = "poster.canvas/sun.png";
const manifest = "poster.canvas/_manifest.json";
const place = (name: string) => path.join(root, name);
const bytes = (name: string) => readFileSync(place(name));
const html = (...srcs: string[]) =>
  newCanvasHtml(
    { width: 20, height: 12, layers: srcs.map((src) => ({ name: "Sun", x: 0, y: 0, opacity: 1, src })) },
    owner,
  );
const initial = html();

beforeEach(async () => {
  isolateConfig();
  root = tempSpace("pragma-canvas-import-");
  app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true });
  writeFileSync(place(owner), initial);
  data = await sharp({ create: { width: 7, height: 5, channels: 4, background: "#22222280" } })
    .png()
    .toBuffer();
  interrupt.clear();
});

function stage(name = "sun.png", image = data, canvas = owner) {
  const query = new URLSearchParams({ path: canvas, name, baseRevision: revisionOf(bytes(canvas)) });
  return app.request(`/api/canvas/import?${query}`, { method: "POST", body: new Uint8Array(image) });
}
async function prepare(name?: string, image?: Buffer) {
  const response = await stage(name, image);
  expect(response.status).toBe(200);
  return (await response.json()) as CanvasImportResponse;
}
function save(content: string, options: Partial<PutFileRequestBody> = {}, file = owner) {
  return app.request(`/api/file?path=${encodeURIComponent(file)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, baseRevision: revisionOf(bytes(file)), ...options }),
  });
}
async function drop() {
  const staged = await prepare();
  const content = html(staged.src);
  expect((await save(content, { canvasImport: staged.token })).status).toBe(200);
  return content;
}
describe("canvas image imports", () => {
  it("counts a shared image once and retires whole versions when the image budget is full", async () => {
    const store = createLocalHistoryStore(6);
    const space = findSpaceId(loadGlobalConfig(), root) as string;
    const add = (id: string, pixels: string) =>
      store.add(space, owner, { id, source: "edit", time: Date.now() }, initial, {
        path: owner,
        files: [{ name: "a.png", data: Buffer.from(pixels) }],
      });
    await add("one", "abc");
    await add("two", "def");
    await add("three", "def");
    expect((await store.versions(space, owner)).map((v) => v.id)).toEqual(["three", "two", "one"]);
    await add("four", "xyz");
    expect((await store.versions(space, owner)).map((v) => v.id)).toEqual(["four", "three", "two"]);
    expect(await store.read(space, owner, "one")).toBeUndefined();
    await store.remove(space, owner, ["three"]);
    expect((await store.images(space, owner, "two"))?.files[0].data.toString()).toBe("def");
  });

  it("keeps an image while a second layer still refers to its absolute path", async () => {
    await drop();
    const absolute = "/poster.canvas/sun.png";
    expect((await save(html(asset, absolute))).status).toBe(200);
    expect((await save(html(absolute))).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
  });

  it("rebases a historical layer after a paired move while keeping outside sources linked", async () => {
    const { src, token } = await prepare();
    const original = html(src, "sky.png");
    expect((await save(original, { canvasImport: token })).status).toBe(200);
    writeFileSync(place("sky.png"), data);
    mkdirSync(place("moved"));
    const moved = "moved/print.canvas.html";
    const response = await app.request("/api/space/move", {
      method: "POST",
      body: JSON.stringify({ from: owner, to: moved }),
    });
    expect(response.status).toBe(200);
    const id = (await historyVersions(root, moved))[0].id;
    expect((await save(initial, {}, moved)).status).toBe(200);
    expect((await save(original, { source: "restored", canvasVersion: id }, moved)).status).toBe(200);
    expect(bytes(moved).toString()).toContain('data-src="../sky.png"');
    expect(bytes(moved).toString()).toContain('data-src="print.canvas/sun.png"');
    expect(bytes("moved/print.canvas/sun.png")).toEqual(data);
    expect(readdirSync(place("moved/print.canvas")).sort()).toEqual(["_manifest.json", "sun.png"]);
  });
  it("keeps bytes outside the space until the layer is saved, then restores them with Undo and Redo even with History off", async () => {
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
    const staged = await prepare();
    expect(staged).toMatchObject({ size: { width: 7, height: 5 }, name: "sun.png", src: asset });
    expect(existsSync(place(folder))).toBe(false);
    const content = html(staged.src);
    expect((await save(content, { canvasImport: staged.token })).status).toBe(200);
    expect(JSON.parse(bytes(manifest).toString())).toEqual({ owner });
    expect(bytes(asset)).toEqual(data);
    expect(bytes(owner).toString()).toContain('src="poster.canvas/sun.png"');
    const id = parseCanvasFile(content)?.layers[0].id;
    expect(id).toBeTruthy();
    expect((await save(initial)).status).toBe(200);
    expect(existsSync(place(folder))).toBe(false);
    expect((await save(content)).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
    expect(parseCanvasFile(bytes(owner).toString())?.layers[0].id).toBe(id);
    expect(await historyVersions(root, owner)).toEqual([]);
  });

  it("repairs filenames, encodes reserved characters, and avoids collisions on folded names", async () => {
    const first = await prepare("../a: #é.png");
    expect(first).toMatchObject({ name: "a- #é.png", src: "poster.canvas/a-%20%23%C3%A9.png" });
    expect((await save(html(first.src), { canvasImport: first.token })).status).toBe(200);
    const other = await sharp(data).negate().png().toBuffer();
    const second = await prepare("A- #e\u0301.png", other);
    expect(second.name).toBe("A- #e\u0301 2.png");
    expect((await save(html(first.src, second.src), { canvasImport: second.token })).status).toBe(200);
    expect(bytes(`${folder}/${first.name}`)).toEqual(data);
    expect(bytes(`${folder}/${second.name}`)).toEqual(other);
  });

  it("refuses unsupported, corrupt and mislabeled bytes, and a read-only document", async () => {
    expect((await stage("test.txt")).status).toBe(400);
    expect((await stage("test.jpg")).status).toBe(400);
    expect((await stage("test.png", data.subarray(0, 30))).status).toBe(400);
    writeFileSync(place(owner), initial.replace('data-format-version="1.0"', 'data-format-version="99.0"'));
    expect((await stage()).status).toBe(400);
    expect(existsSync(place(folder))).toBe(false);
  });

  it("uses the displayed dimensions from EXIF and keeps the original JPEG", async () => {
    const jpeg = await sharp(data).jpeg().withMetadata({ orientation: 6 }).toBuffer();
    const staged = await prepare("sun.jpg", jpeg);
    expect(staged.size).toEqual({ width: 5, height: 7 });
    expect((await save(html(staged.src), { canvasImport: staged.token })).status).toBe(200);
    expect(bytes(staged.src)).toEqual(jpeg);
  });

  it("measures SVGs without rasterizing the copy", async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="17" height="12"><rect width="7" height="8"/></svg>',
    );
    const staged = await prepare("piece.svg", svg);
    expect(staged.size).toEqual({ width: 17, height: 12 });
    expect((await save(html(staged.src), { canvasImport: staged.token })).status).toBe(200);
    expect(bytes(staged.src)).toEqual(svg);
  });

  it("allows an ordinary edit without touching an unverified folder", async () => {
    const content = await drop();
    const extra = "poster.canvas/keep.md";
    writeFileSync(place(extra), "unrelated");
    const edited = content.replace('data-width="20"', 'data-width="21"');
    expect((await save(edited)).status).toBe(200);
    expect(bytes(owner).toString()).toBe(edited);
    expect(bytes(extra).toString()).toBe("unrelated");
    expect(bytes(asset)).toEqual(data);
  });

  it("leaves a replaced manifest alone when a second import races a folder change", async () => {
    const original = await drop();
    const staged = await prepare("moon.png");
    const foreign = JSON.stringify({ owner: "other.canvas.html" });
    interrupt.set(place(staged.src), () => writeFileSync(place(manifest), foreign));
    expect((await save(html(asset, staged.src), { canvasImport: staged.token })).status).toBe(409);
    expect(bytes(manifest).toString()).toBe(foreign);
    expect(bytes(asset)).toEqual(data);
    expect(bytes(owner).toString()).toBe(original);
    expect(existsSync(place(staged.src))).toBe(false);
  });

  it("checks the document, layer, revision and destination again on publication", async () => {
    const staged = await prepare();
    const other = "other.canvas.html";
    writeFileSync(place(other), initial);
    const options = { canvasImport: staged.token };
    expect((await save(html(staged.src), options, other)).status).toBe(409);
    expect((await save(initial, options)).status).toBe(409);
    writeFileSync(place(owner), html("link.jpg"));
    expect((await save(html(staged.src), options)).status).toBe(409);
    expect(existsSync(place(folder))).toBe(false);
    writeFileSync(place(owner), initial);
    mkdirSync(place(folder));
    expect((await save(html(staged.src), options)).status).toBe(409);
    expect(readdirSync(place(folder))).toEqual([]);
    expect(bytes(owner).toString()).toBe(initial);
  });

  it("rolls back only its own bytes if a concurrent edit wins just before publishing", async () => {
    const staged = await prepare();
    const changed = html("link.jpg");
    interrupt.set(place(asset), () => writeFileSync(place(owner), changed));
    expect((await save(html(staged.src), { canvasImport: staged.token })).status).toBe(409);
    expect(existsSync(place(folder))).toBe(false);
    expect(bytes(owner).toString()).toBe(changed);
  });

  it("keeps a shared image until the last layer releases it and binds confirmation to outside references", async () => {
    await drop();
    writeFileSync(place("note.md"), "![Sun](poster.canvas/sun.png)");
    expect((await save(html(asset, asset))).status).toBe(200);
    const one = html(asset);
    expect((await save(one)).status).toBe(200);
    const response = await save(initial);
    expect(response.status).toBe(409);
    const { files, canvasRelease } = (await response.json()) as { files: string[]; canvasRelease: string };
    expect(files).toEqual(["note.md"]);
    expect(bytes(owner).toString()).toBe(one);
    expect(bytes(asset)).toEqual(data);
    writeFileSync(place("also.md"), "![Also](poster.canvas/sun.png)");
    const again = await save(initial, { canvasRelease });
    expect(again.status).toBe(409);
    const proof = (await again.json()) as { canvasRelease: string };
    expect((await save(initial, { canvasRelease: proof.canvasRelease })).status).toBe(200);
    expect(existsSync(place(folder))).toBe(false);
  });

  it("restores historical pixels after the last layer goes away and the canvas is renamed", async () => {
    const original = await drop();
    expect((await save(initial)).status).toBe(200);
    const id = (await historyVersions(root, owner))[0].id;
    const moved = "New Poster.canvas.html";
    const response = await app.request("/api/space/move", {
      method: "POST",
      body: JSON.stringify({ from: owner, to: moved }),
    });
    expect(response.status).toBe(200);
    const options = { source: "restored" as const, canvasVersion: id };
    expect((await save(initial, options, moved)).status).toBe(409);
    expect((await save(original, options, moved)).status).toBe(200);
    expect(bytes("New Poster.canvas/sun.png")).toEqual(data);
    expect(bytes(moved).toString()).toContain('data-src="New%20Poster.canvas/sun.png"');
    expect(JSON.parse(bytes("New Poster.canvas/_manifest.json").toString())).toEqual({ owner: moved });
    expect(existsSync(place(folder))).toBe(false);
  });

  it("recovers older pixels without overwriting an image that took the same name", async () => {
    const original = await drop();
    await save(initial);
    const id = (await historyVersions(root, owner))[0].id;
    const other = await sharp(data).negate().png().toBuffer();
    const staged = await prepare("sun.png", other);
    expect((await save(html(asset), { canvasImport: staged.token })).status).toBe(200);
    expect((await save(original, { source: "restored", canvasVersion: id })).status).toBe(200);
    expect(bytes("poster.canvas/sun 2.png")).toEqual(data);
    expect(bytes(owner).toString()).toContain('data-src="poster.canvas/sun%202.png"');
  });

  it.each(["file", "folder", "symlink", "missing marker", "bad owner", "extra entry"])(
    "leaves an occupied destination alone (%s)",
    async (kind) => {
      if (kind === "file") writeFileSync(place(folder), "keep");
      else if (kind === "symlink") symlinkSync(tempDir(), place(folder), "dir");
      else {
        mkdirSync(place(folder));
        writeFileSync(place(asset), data);
        if (kind !== "folder") writeFileSync(place(owner), html(asset));
        if (kind === "bad owner") writeFileSync(place(manifest), JSON.stringify({ owner: "../poster.canvas.html" }));
        if (kind === "extra entry") {
          writeFileSync(place(manifest), JSON.stringify({ owner }));
          writeFileSync(place("poster.canvas/keep.md"), "keep");
        }
      }
      const before = bytes(owner);
      expect((await stage()).status).toBe(409);
      expect(bytes(owner)).toEqual(before);
      if (kind !== "symlink" && kind !== "file") expect(bytes(asset)).toEqual(data);
    },
  );
});
