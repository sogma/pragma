import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { CanvasImportResponse, PutFileRequestBody } from "../../src/protocol/api.ts";
import { drawsPicture } from "../../src/protocol/canvasExtrusion.ts";
import { asImage, newCanvasHtml, parseCanvasFile, writeCanvas } from "../../src/protocol/canvasFile.ts";
import { MAX_IMPORT_BYTES } from "../../src/server/canvasAssets.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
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

  it("keeps an unsupported group's shared picture through edits and restores it on Undo without a layer id", async () => {
    const original = await drop();
    const group = `<li data-kind="group" data-name="Group" data-filter="future"><ol><li data-name="Sun" data-src="${asset}"></li></ol></li>`;
    const mixed = original.replace("<li ", `${group}\n    <li `);
    writeFileSync(place(owner), mixed);
    const canvas = parseCanvasFile(mixed);
    if (!canvas) throw new Error("no canvas");
    expect(canvas.layers[0].kind).toBe("unsupported");
    const alone = writeCanvas(canvas, { ...canvas, layers: [canvas.layers[0]] }, owner);
    expect((await save(alone)).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
    expect(bytes(owner).toString()).toContain(group);
    expect((await prepare()).name).toBe("sun 2.png");

    expect((await save(initial)).status).toBe(200);
    expect(existsSync(place(folder))).toBe(false);
    expect((await save(alone)).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
  });

  it("keeps an absolute mask on an unsupported layer when its last relative reference is removed", async () => {
    await drop();
    const masked = html("sky.png").replace("<li ", `<li data-filter="future" data-mask="/${asset}" `);
    expect((await save(masked)).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
  });

  it("never claims a companion file named only by an unknown attribute", async () => {
    const original = await drop();
    const other = "poster.canvas/other.png";
    writeFileSync(place(other), data);
    const mixed = original.replace("<li ", `<li data-future="${other}" `);
    writeFileSync(place(owner), mixed);
    expect((await save(mixed.replace('data-width="20"', 'data-width="21"'))).status).toBe(200);
    expect((await save(initial)).status).toBe(409);
    expect(bytes(other)).toEqual(data);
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

describe("painted images", () => {
  const nameOf = (digit: string) => `${digit.repeat(32)}.png`;
  const [first, second] = [nameOf("a"), nameOf("b")];
  const painted = (name: string) => `poster.canvas/${name}`;
  const png = (background: string) =>
    sharp({ create: { width: 4, height: 4, channels: 4, background } })
      .png()
      .toBuffer();
  const send = (name: string, image: Buffer, canvas = owner) =>
    app.request(`/api/canvas/pixels?${new URLSearchParams({ path: canvas, name })}`, {
      method: "POST",
      headers: { "content-length": String(image.length) },
      body: new Uint8Array(image),
    });
  // One layer whose image is replaced keeps its id, as a stroke does.
  const layered = (src: string) =>
    newCanvasHtml(
      { width: 20, height: 12, layers: [{ id: "paint", name: "Paint", x: 0, y: 0, opacity: 1, src }] },
      owner,
    );

  it("writes the image a save names, and takes away the one it replaced", async () => {
    const [one, two] = [await png("#ff0000"), await png("#00ff00")];
    expect((await send(first, one)).status).toBe(204);
    expect(existsSync(place(folder))).toBe(false);
    expect((await save(layered(painted(first)), { canvasPixels: [first] })).status).toBe(200);
    expect(JSON.parse(bytes(manifest).toString())).toEqual({ owner });
    expect(bytes(painted(first))).toEqual(one);
    await send(second, two);
    expect((await save(layered(painted(second)), { canvasPixels: [second] })).status).toBe(200);
    expect(readdirSync(place(folder)).sort()).toEqual(["_manifest.json", second]);
    expect(bytes(painted(second))).toEqual(two);
  });

  it("keeps a layer's mask as it keeps an image, on a layer that has none of its own too", async () => {
    const invert = { kind: "adjustment", name: "Invert", filter: "invert", amount: 100, opacity: 1 } as const;
    const mask = { src: painted(first), x: 0, y: 0, width: 4, height: 4 };
    const written = newCanvasHtml({ width: 20, height: 12, layers: [{ ...invert, mask }] }, owner);
    const masked = (name: string) => written.replaceAll(painted(first), painted(name));
    const [one, two] = [await png("#000000"), await png("#ffffff")];
    await send(first, one);
    await send(second, two);
    expect((await save(masked(first), { canvasPixels: [first] })).status).toBe(200);
    expect((await save(masked(second), { canvasPixels: [second] })).status).toBe(200);
    expect(readdirSync(place(folder)).sort()).toEqual(["_manifest.json", second]);
    const read = await app.request(`/api/file?path=${encodeURIComponent(owner)}`);
    expect(Object.keys((await read.json()).images)).toEqual([painted(second)]);
    // Undo, though History is off and no image names the file.
    expect((await save(masked(first))).status).toBe(200);
    expect(bytes(painted(first))).toEqual(one);
    expect((await save(initial)).status).toBe(200);
    expect(existsSync(place(folder))).toBe(false);
  });

  it("keeps an object's picture as it keeps an image, through Undo, and as an image's once it is made one", async () => {
    const chair = {
      kind: "object",
      name: "Chair",
      model: "chair.glb",
      snapshot: painted(first),
      x: 0,
      y: 0,
      width: 4,
      height: 4,
      opacity: 1,
      view: { turn: 0, tilt: 0, lens: 50 },
    } as const;
    const written = newCanvasHtml({ width: 20, height: 12, layers: [chair] }, owner);
    const seen = (name: string) => written.replaceAll(painted(first), painted(name));
    const [one, two] = [await png("#000000"), await png("#ffffff")];
    await send(first, one);
    await send(second, two);
    writeFileSync(place("chair.glb"), "glTF");
    expect((await save(seen(first), { canvasPixels: [first] })).status).toBe(200);
    expect((await save(seen(second), { canvasPixels: [second] })).status).toBe(200);
    expect(readdirSync(place(folder)).sort()).toEqual(["_manifest.json", second]);
    const read = await (await app.request(`/api/file?path=${encodeURIComponent(owner)}`)).json();
    expect(read.images).toEqual({ [painted(second)]: expect.objectContaining({ owned: true }) });
    expect(read.models).toEqual({ "chair.glb": expect.objectContaining({ path: "chair.glb", bytes: 4 }) });
    expect((await save(seen(first))).status).toBe(200);
    expect(bytes(painted(first))).toEqual(one);
    const canvas = parseCanvasFile(bytes(owner).toString());
    if (!canvas) throw new Error("no canvas");
    const layers = canvas.layers.map((layer) => (drawsPicture(layer) ? asImage(layer, canvas) : layer));
    const { width, height } = canvas;
    expect((await save(writeCanvas(canvas, { width, height, layers }, owner))).status).toBe(200);
    expect(readdirSync(place(folder)).sort()).toEqual(["_manifest.json", first]);
    expect(bytes(painted(first))).toEqual(one);
  });

  it("writes an imported layer with the mask made for it in one save, or neither", async () => {
    const { src, token } = await prepare();
    const mask = { src: painted(first), x: 0, y: 0, width: 7, height: 5 };
    const written = newCanvasHtml(
      { width: 20, height: 12, layers: [{ name: "Fill", x: 0, y: 0, opacity: 1, src, mask }] },
      owner,
    );
    const options = { canvasImport: token, canvasPixels: [first] };
    expect((await save(written, options)).status).toBe(400);
    expect([bytes(owner).toString(), existsSync(place(folder))]).toEqual([initial, false]);
    const shown = await png("#808080");
    await send(first, shown);
    expect((await save(written, options)).status).toBe(200);
    expect(readdirSync(place(folder)).sort()).toEqual(["_manifest.json", first, path.basename(src)].sort());
    expect([bytes(painted(first)), bytes(src)]).toEqual([shown, data]);
    // Undo and Redo, each a save that names no image.
    expect((await save(initial)).status).toBe(200);
    expect(existsSync(place(folder))).toBe(false);
    expect((await save(written)).status).toBe(200);
    expect([bytes(painted(first)), bytes(src)]).toEqual([shown, data]);
  });

  it("refuses a save whose image never came, as a failure to try again", async () => {
    const refused = await save(layered(painted(first)), { canvasPixels: [first] });
    expect(refused.status).toBe(400);
    expect(bytes(owner).toString()).toBe(initial);
    await send(first, await png("#ff0000"));
    expect((await save(layered(painted(first)), { canvasPixels: [first] })).status).toBe(200);
  });

  it("lets the same save come twice, and leaves an image alone the text doesn't use", async () => {
    const image = await png("#ff0000");
    await send(first, image);
    await save(layered(painted(first)), { canvasPixels: [first] });
    const written = bytes(owner).toString();
    await send(first, await png("#0000ff"));
    expect((await save(written, { canvasPixels: [first, second] })).status).toBe(200);
    expect(bytes(painted(first))).toEqual(image);
  });

  it("saves a stroke along with the assistant's change made right after it", async () => {
    const image = await png("#ff0000");
    await send(first, image);
    const saved = await save(layered(painted(first)), { canvasPixels: [first], source: "assistant" });
    expect(saved.status).toBe(200);
    expect(bytes(painted(first))).toEqual(image);
  });

  it("takes only a PNG under a name the editor gives, for a canvas whose folder is free", async () => {
    const image = await png("#ff0000");
    expect((await send("sun.png", image)).status).toBe(400);
    expect((await send(`../${first}`, image)).status).toBe(400);
    expect((await send(first, Buffer.from("not a png"))).status).toBe(400);
    expect((await save(initial, { canvasPixels: [first], source: "restored" })).status).toBe(400);
    mkdirSync(place(folder));
    const taken = await send(first, image);
    expect(taken.status).toBe(409);
    expect(await taken.text()).toContain("already in use");
  });

  it("brings the photo a stroke replaced back with Undo, after many strokes", async () => {
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
    const photo = await drop();
    const id = parseCanvasFile(photo)?.layers[0].id;
    const over = (src: string) => photo.replaceAll(asset, src);
    const stroke = async (name: string, image: Buffer) => {
      expect((await send(name, image)).status).toBe(204);
      expect((await save(over(painted(name)), { canvasPixels: [name] })).status).toBe(200);
    };
    const red = await png("#ff0000");
    const strokes = [first, second, nameOf("c")];
    // Only a replaced stroke enters Undo. Share one padded PNG for those
    // reads so the test fills the cache without moving 128 MiB through HTTP.
    const padded = Buffer.alloc(Math.ceil((2 * MAX_IMPORT_BYTES) / strokes.length));
    red.copy(padded);
    const saved = new Set<string>();
    const read = contentFiles.readBytes;
    const spy = vi
      .spyOn(contentFiles, "readBytes")
      .mockImplementation(async (file) => (saved.has(file) ? padded : read(file)));
    onTestFinished(() => spy.mockRestore());
    for (const name of strokes) {
      await stroke(name, red);
      saved.add(place(painted(name)));
    }
    const last = nameOf("d");
    const green = await png("#00ff00");
    await stroke(last, green);
    expect((await save(photo)).status).toBe(200);
    expect(bytes(asset)).toEqual(data);
    expect(parseCanvasFile(bytes(owner).toString())?.layers[0].id).toBe(id);
    // The latest of them, which a reloaded window can't send again.
    expect((await save(over(painted(last)))).status).toBe(200);
    expect(bytes(painted(last))).toEqual(green);
  });

  it("keeps a version every few minutes of strokes, and always one of a photo or a painted layer that goes", async () => {
    const photo = await drop();
    const count = async () => (await historyVersions(root, owner)).length;
    const before = await count();
    const over = (src: string) => photo.replaceAll(asset, src);
    const stroke = async (name: string) => {
      await send(name, await png("#ff0000"));
      expect((await save(over(painted(name)), { canvasPixels: [name] })).status).toBe(200);
    };
    await stroke(first);
    expect(await count()).toBe(before + 1);
    await stroke(second);
    await stroke(nameOf("c"));
    expect(await count()).toBe(before + 1);
    expect((await save(initial)).status).toBe(200);
    expect(await count()).toBe(before + 2);
  });
});
