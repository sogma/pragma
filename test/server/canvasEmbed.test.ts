import { existsSync, mkdirSync, readdirSync, readFileSync, truncateSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { CanvasEmbedResponse, CanvasImagesResponse, PutFileRequestBody } from "../../src/protocol/api.ts";
import { type CanvasLayer, newCanvasHtml, parseCanvasFile, writeCanvas } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT } from "../../src/protocol/canvasObject.ts";
import { MAX_IMPORT_BYTES } from "../../src/server/canvasAssets.ts";
import { historyVersions } from "../../src/server/history.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

// Embedding: the file a layer links, copied into the folder its canvas owns.
// The folder's own rules, which every file in it shares, are in
// canvasAssets.test.ts and canvasEntries.test.ts.

const OWNER = "poster.canvas.html";
const FOLDER = "poster.canvas";
const CUBE = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";
const SUN: CanvasLayer = { name: "Sun", src: "art/sun.png", x: 0, y: 0, width: 4, height: 4, opacity: 1 };
const LOOK: CanvasLayer = { kind: "adjustment", name: "Look", filter: "lut", lut: "looks/warm.cube", opacity: 0.5 };
const CHAIR: CanvasLayer = {
  ...{ kind: "object", name: "Chair", model: "models/chair.glb", snapshot: "poster.canvas/shot.png", mark: "9a41" },
  ...{ x: 0, y: 0, width: 8, height: 8, opacity: 1, view: { turn: 0, tilt: 0, lens: 50 }, light: DEFAULT_LIGHT },
};

let config: string;
let root: string;
let app: ReturnType<typeof createSpaceApiRoutes>;

const place = (name: string) => path.join(root, ...name.split("/"));
const bytes = (name: string) => readFileSync(place(name));
const text = (name: string) => bytes(name).toString();
function put(name: string, content: string) {
  mkdirSync(path.dirname(place(name)), { recursive: true });
  writeFileSync(place(name), content);
}
const layersIn = (name = OWNER) => parseCanvasFile(text(name))?.layers ?? [];

// The canvas of `layers`, and the files they link.
function setup(...layers: CanvasLayer[]) {
  put("art/sun.png", "sun");
  put("looks/warm.cube", CUBE);
  put("models/chair.glb", "glTF");
  put(OWNER, newCanvasHtml({ width: 20, height: 12, layers }, OWNER));
}

beforeEach(() => {
  config = isolateConfig();
  root = tempSpace("pragma-canvas-embed-");
  app = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true });
});

const post = (route: string, body: unknown) =>
  app.request(route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const stage = (src: string, canvas = OWNER, revision = revisionOf(bytes(canvas))) =>
  post("/api/canvas/embed", { path: canvas, revision, src });
const save = (content: string, options: Partial<PutFileRequestBody> = {}, file = OWNER) =>
  app.request(`/api/file?path=${encodeURIComponent(file)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, baseRevision: revisionOf(bytes(file)), ...options }),
  });

// The canvas with its layer at `index` drawn from `src`, as the editor writes it.
function pointed(index: number, src: string, canvas = OWNER): string {
  const parsed = parseCanvasFile(text(canvas));
  if (!parsed) throw new Error("not a canvas");
  const key = { adjustment: "lut", object: "model" }[parsed.layers[index].kind as string] ?? "src";
  const layers = parsed.layers.map((layer, at) => (at === index ? { ...layer, [key]: src } : layer));
  return writeCanvas(parsed, { width: 20, height: 12, layers }, canvas);
}

async function embed(index: number, src: string, canvas = OWNER): Promise<CanvasEmbedResponse> {
  const response = await stage(src, canvas);
  expect(response.status, await response.clone().text()).toBe(200);
  const staged = (await response.json()) as CanvasEmbedResponse;
  const saved = await save(pointed(index, staged.src, canvas), { canvasImport: staged.token }, canvas);
  expect(saved.status, await saved.clone().text()).toBe(200);
  return staged;
}

describe("embedding a file a canvas links", () => {
  it.each([
    ["an image", SUN, "src", "art/sun.png", "poster.canvas/sun.png"],
    ["a LUT file", LOOK, "lut", "looks/warm.cube", "poster.canvas/warm.cube"],
    ["a 3D model", { ...CHAIR, snapshot: "art/sun.png" }, "model", "models/chair.glb", "poster.canvas/chair.glb"],
  ])(
    "copies %s into the canvas's folder with the save, which Undo and Redo take back and forth",
    async (_, layer, key, from, to) => {
      saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
      setup(layer as CanvasLayer, { ...(layer as CanvasLayer), name: "Other" });
      const before = text(OWNER);
      const [was, other] = layersIn();
      const response = await stage(from);
      expect(existsSync(place(FOLDER))).toBe(false);
      const { src, token } = (await response.json()) as CanvasEmbedResponse;
      expect(src).toBe(to);
      const after = pointed(0, src);
      expect((await save(after, { canvasImport: token })).status).toBe(200);
      expect(layersIn()).toEqual([{ ...was, [key]: to }, other]);
      expect(bytes(to)).toEqual(bytes(from));
      expect(JSON.parse(text("poster.canvas/_manifest.json"))).toEqual({ owner: OWNER });

      expect((await save(before)).status).toBe(200);
      expect(existsSync(place(FOLDER))).toBe(false);
      expect((await save(after)).status).toBe(200);
      expect(bytes(to)).toEqual(bytes(from));
    },
  );

  it("keeps the copy as it was when the file it came from changes or goes", async () => {
    setup(LOOK);
    await embed(0, "looks/warm.cube");
    put("looks/warm.cube", CUBE.replace("1 1 1", "1 1 0"));
    expect(text("poster.canvas/warm.cube")).toBe(CUBE);
    expect((await post("/api/space/delete", { path: "looks/warm.cube" })).status).toBe(200);
    expect(text("poster.canvas/warm.cube")).toBe(CUBE);
  });

  it("uses the copy it has for the same file, and steps around another file of that name", async () => {
    setup(LOOK, { ...LOOK, name: "Again" }, { ...LOOK, name: "Else", lut: "other/Warm.cube" });
    put("other/Warm.cube", `# Another\n${CUBE}`);
    expect((await embed(0, "looks/warm.cube")).src).toBe("poster.canvas/warm.cube");
    expect((await embed(1, "looks/warm.cube")).src).toBe("poster.canvas/warm.cube");
    expect((await embed(2, "other/Warm.cube")).src).toBe("poster.canvas/Warm%202.cube");
    expect(readdirSync(place(FOLDER)).sort()).toEqual(["Warm 2.cube", "_manifest.json", "warm.cube"]);
    expect(text("poster.canvas/Warm 2.cube")).toBe(`# Another\n${CUBE}`);
  });

  it("lets go of the copy once no layer draws from it, a layer's own adjustments among them", async () => {
    setup(LOOK, SUN);
    const { src } = await embed(0, "looks/warm.cube");
    const [look, sun] = layersIn();
    const write = (layers: CanvasLayer[]) => {
      const parsed = parseCanvasFile(text(OWNER));
      if (!parsed) throw new Error("not a canvas");
      return save(writeCanvas(parsed, { width: 20, height: 12, layers }, OWNER));
    };
    const graded = { ...sun, adjustments: [{ filter: "lut", lut: src }] } as CanvasLayer;
    expect((await write([look, graded])).status).toBe(200);
    expect((await write([layersIn()[1]])).status).toBe(200);
    expect(text(src)).toBe(CUBE);
    expect((await write([{ ...layersIn()[0], adjustments: undefined } as CanvasLayer])).status).toBe(200);
    expect(existsSync(place(FOLDER))).toBe(false);
  });

  it("copies a library's file, so the canvas no longer needs the library", async () => {
    const library = tempDir("pragma-embed-library-");
    writeFileSync(path.join(library, "film.cube"), CUBE);
    giveSpaceLibraries(config, root, [{ id: "film", label: "Film", path: library, access: "read-only" }]);
    setup({ ...LOOK, lut: "lib:film/film.cube" } as CanvasLayer);
    expect((await embed(0, "lib:film/film.cube")).src).toBe("poster.canvas/film.cube");
    expect(text("poster.canvas/film.cube")).toBe(CUBE);
  });

  it("copies only an image, a LUT file or a model that a layer of the canvas links, as it is saved", async () => {
    setup(LOOK, { ...SUN, src: "art/gone.png" }, { ...SUN, src: "art/large.png" });
    put("private.md", "Mine");
    put("other.cube", CUBE);
    put("art/large.png", "");
    truncateSync(place("art/large.png"), MAX_IMPORT_BYTES + 1);
    const refused = async (src: string, status: number, revision?: string) => {
      const response = await stage(src, OWNER, revision);
      expect(response.status, src).toBe(status);
      return response.text();
    };
    for (const src of ["private.md", "other.cube", "panchromatic"])
      expect(await refused(src, 400)).toContain("No layer of this canvas links that file.");
    expect(await refused("art/gone.png", 400)).toContain("gone.png isn't in the space.");
    expect(await refused("art/large.png", 400)).toContain("over 64 MiB");
    expect(await refused("looks/warm.cube", 409, "older")).toContain("The canvas changed.");
    const { src } = await embed(0, "looks/warm.cube");
    expect(await refused(src, 400)).toContain("already the canvas's own");
    expect(readdirSync(place(FOLDER)).sort()).toEqual(["_manifest.json", "warm.cube"]);
  });

  it("leaves a folder that isn't the canvas's alone", async () => {
    setup(LOOK);
    put("poster.canvas/notes.md", "Mine");
    expect((await stage("looks/warm.cube")).status).toBe(409);
    expect(readdirSync(place(FOLDER))).toEqual(["notes.md"]);
  });
});

describe("a canvas with embedded files", () => {
  beforeEach(async () => {
    setup(LOOK, CHAIR, SUN);
    put("poster.canvas/shot.png", "shot");
    put("poster.canvas/_manifest.json", JSON.stringify({ owner: OWNER }));
    await embed(0, "looks/warm.cube");
    await embed(1, "models/chair.glb");
  });
  const FILES = ["_manifest.json", "chair.glb", "shot.png", "warm.cube"];
  const drawnFrom = (name: string) =>
    layersIn(name).map((layer) =>
      layer.kind === "object" ? layer.model : layer.kind === "adjustment" && layer.filter === "lut" ? layer.lut : "",
    );

  it("takes them along when it is renamed, duplicated, moved to the Trash and restored", async () => {
    mkdirSync(place("work"));
    const moved = "work/show.canvas.html";
    expect((await post("/api/space/move", { from: OWNER, to: moved })).status).toBe(200);
    expect(existsSync(place(FOLDER))).toBe(false);
    expect(readdirSync(place("work/show.canvas")).sort()).toEqual(FILES);
    expect(drawnFrom(moved)).toEqual(["show.canvas/warm.cube", "show.canvas/chair.glb", ""]);

    const copy = "work/show 2.canvas.html";
    expect(await (await post("/api/space/duplicate", { path: moved })).json()).toMatchObject({ path: copy });
    expect(readdirSync(place("work/show 2.canvas")).sort()).toEqual(FILES);
    expect(drawnFrom(copy)).toEqual(["show%202.canvas/warm.cube", "show%202.canvas/chair.glb", ""]);

    expect((await post("/api/space/delete", { path: moved, trash: true })).status).toBe(200);
    expect(existsSync(place("work/show.canvas"))).toBe(false);
    expect((await post("/api/space/trash/move", { name: "show.canvas.html", dir: "work" })).status).toBe(200);
    expect(readdirSync(place("work/show.canvas")).sort()).toEqual(FILES);
    expect(drawnFrom(moved)).toEqual(["show.canvas/warm.cube", "show.canvas/chair.glb", ""]);
  });

  it("gets them back with a version from History", async () => {
    const whole = text(OWNER);
    expect((await save(newCanvasHtml({ width: 20, height: 12, layers: [SUN] }, OWNER))).status).toBe(200);
    expect(existsSync(place(FOLDER))).toBe(false);
    const { id } = (await historyVersions(root, OWNER))[0];
    expect((await save(whole, { source: "restored", canvasVersion: id })).status).toBe(200);
    expect(readdirSync(place(FOLDER)).sort()).toEqual(FILES);
    expect(text("poster.canvas/warm.cube")).toBe(CUBE);
  });

  it("says they are its own to its editor, and to no other canvas's", async () => {
    const ask = async (canvas: string) => {
      const srcs = ["poster.canvas/warm.cube", "poster.canvas/chair.glb", "looks/warm.cube", "models/chair.glb"];
      const query = srcs.map((src) => `&src=${encodeURIComponent(src)}`).join("");
      const { luts, models } = (await (
        await app.request(`/api/canvas/images?path=${canvas}${query}`)
      ).json()) as CanvasImagesResponse;
      return srcs.map((src) => (luts[src] ?? models[src])?.owned);
    };
    put("other.canvas.html", text(OWNER));
    expect(await ask(OWNER)).toEqual([true, true, undefined, undefined]);
    expect(await ask("other.canvas.html")).toEqual([undefined, undefined, undefined, undefined]);
  });
});
