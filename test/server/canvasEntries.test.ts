import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { newCanvasHtml, parseCanvasFile } from "../../src/protocol/canvasFile.ts";
import { DEFAULT_LIGHT } from "../../src/protocol/canvasObject.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { placedCanvas } from "../../src/server/canvasEntries.ts";
import { linksInto } from "../../src/server/heldPaths.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";

const failures = vi.hoisted(() => new Set<string>());
vi.mock("node:fs/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...original,
    rename: async (...args: Parameters<typeof original.rename>) => {
      if (failures.delete(String(args[1]))) throw new Error("Interrupted move");
      return original.rename(...args);
    },
  };
});

let config: string;
let root: string;
let api: ReturnType<typeof createSpaceApiRoutes>;
beforeEach(() => {
  config = isolateConfig();
  root = tempSpace("pragma-canvas-entries-");
  api = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true });
  failures.clear();
});

const post = (action: string, body: unknown) =>
  api.request(`/api/space/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const read = (name: string, dir = root) => readFileSync(path.join(dir, name), "utf8");

function poster(parent: string, pixels = "pixels", space = root) {
  const folder = path.join(space, parent, "poster.canvas");
  mkdirSync(folder, { recursive: true });
  const file = `${parent}/poster.canvas.html`;
  const srcs = ["./poster.canvas/sun%20spot.png", "sky.png"];
  const layers = srcs.map((src) => ({ name: "Image", x: 0, y: 0, opacity: 1, src }));
  writeFileSync(path.join(space, file), newCanvasHtml({ width: 12, height: 10, layers }, file));
  writeFileSync(path.join(folder, "_manifest.json"), JSON.stringify({ owner: "poster.canvas.html" }));
  writeFileSync(path.join(folder, "sun spot.png"), pixels);
  writeFileSync(path.join(space, parent, "sky.png"), "linked");
  return file;
}

describe("a canvas and its owned images", () => {
  it("rebases aliases of a single asset together and undoes each spelling in order", () => {
    const from = "photos/poster.canvas.html";
    const to = "work/film.canvas.html";
    const layers = ["./poster.canvas/sun.png", "/photos/poster.canvas/sun.png", "sky.png"].map((src) => ({
      name: "Image",
      x: 0,
      y: 0,
      opacity: 1,
      src,
    }));
    const original = newCanvasHtml({ width: 12, height: 10, layers }, from);
    const renamed = placedCanvas(root, original, from, to, new Map([["sun.png", "day.png"]]));
    expect(renamed.content.match(/data-src="film.canvas\/day.png"/g)).toHaveLength(2);
    expect(renamed.content).toContain('data-src="../photos/sky.png"');
    const restored = placedCanvas(root, renamed.content, to, from, new Map([["day.png", "sun.png"]]), renamed.pairs);
    expect(restored.content).toBe(original);
  });

  it("checks references to both entries, ignoring the owner itself", async () => {
    const file = poster("photos");
    writeFileSync(
      path.join(root, "view.md"),
      "See [[photos/poster.canvas.html]] and ![](photos/poster.canvas/sun%20spot.png).",
    );
    writeFileSync(
      path.join(root, "view.table.html"),
      serializeTableFile({
        version: "1.0",
        columns: [{ id: "img", type: "media", label: "Image" }],
        rows: [{ values: { img: "photos/poster.canvas/sun%20spot.png" } }],
      }),
    );
    expect(await linksInto(root, [file])).toEqual({ files: ["view.md", "view.table.html"], links: 3 });
    expect(await linksInto(root, ["photos/poster.canvas/sun spot.png"], file)).toEqual({
      files: ["view.md", "view.table.html"],
      links: 2,
    });
  });

  it("renames the pair across scopes, rewrites both targets and restores original link forms on Undo", async () => {
    const from = poster("photos");
    const to = "work/film cover.canvas.html";
    const original = read(from);
    const note = "See [[photos/poster.canvas.html|poster]] and ![](photos/poster.canvas/sun%20spot.png).";
    writeFileSync(path.join(root, "view.md"), note);
    mkdirSync(path.join(root, "work"));
    writeFileSync(path.join(root, "work/AGENTS.md"), "---\npragma:\n---\n");
    const response = await post("move", { from, to });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.companion).toEqual({ from: "photos/poster.canvas", to: "work/film cover.canvas" });
    expect(result.rewritten.sort()).toEqual(["view.md", to]);
    expect(result.warnings).toEqual([]);
    expect(read(to)).toContain('data-src="film%20cover.canvas/sun%20spot.png"');
    expect(read(to)).toContain('data-src="/photos/sky.png"');
    expect(read(to)).toContain('<img src="../photos/sky.png"');
    expect(JSON.parse(read("work/film cover.canvas/_manifest.json"))).toEqual({ owner: "film cover.canvas.html" });
    expect(read("view.md")).toBe(
      "See [[/work/film cover.canvas.html|poster]] and ![](/work/film%20cover.canvas/sun%20spot.png).",
    );
    expect((await post("move", { from: to, to: from, restore: result.rewrites })).status).toBe(200);
    expect(read(from)).toBe(original);
    expect(read("view.md")).toBe(note);
  });

  it("keeps a case-only rename on disk and a parent move carries its children once", async () => {
    const from = poster("photos");
    const to = "photos/Poster.canvas.html";
    expect((await post("move", { from, to })).status).toBe(200);
    expect(JSON.parse(read("photos/Poster.canvas/_manifest.json")).owner).toBe("Poster.canvas.html");
    expect(read(to)).toContain('src="Poster.canvas/sun%20spot.png"');
    const before = read(to);
    expect((await post("move", { from: "photos", to: "archive" })).status).toBe(200);
    expect(read("archive/Poster.canvas.html")).toBe(before);
    expect(read("archive/Poster.canvas/sun spot.png")).toBe("pixels");
  });

  it("moves an unsupported layer's companion only where its verbatim path still works", async () => {
    const from = poster("photos");
    const to = "work/poster.canvas.html";
    const original = read(from).replace("<li ", '<li data-filter="future" ');
    writeFileSync(path.join(root, from), original);
    mkdirSync(path.join(root, "work"));
    expect((await post("duplicate", { path: from })).status).toBe(409);
    expect((await post("move", { from, to: "work/renamed.canvas.html" })).status).toBe(409);
    expect(read(from)).toBe(original);
    expect(read("photos/poster.canvas/sun spot.png")).toBe("pixels");
    expect(readdirSync(path.join(root, "work"))).toEqual([]);

    const response = await post("move", { from, to });
    expect(response.status).toBe(200);
    expect((await response.json()).warnings).toEqual([]);
    expect(read(to)).toContain('data-src="./poster.canvas/sun%20spot.png"');
    expect(read(to)).toContain('data-src="../photos/sky.png"');
    expect(read("work/poster.canvas/sun spot.png")).toBe("pixels");
  });

  it("warns about an unsupported external link when moving a canvas with its own images", async () => {
    const from = poster("photos");
    const to = "work/film.canvas.html";
    writeFileSync(
      path.join(root, from),
      read(from).replace('data-src="sky.png"', 'data-filter="future" data-src="sky.png"'),
    );
    mkdirSync(path.join(root, "work"));
    const response = await post("move", { from, to });
    expect(response.status).toBe(200);
    expect((await response.json()).warnings).toEqual([`“${to}” has unsupported layers. Check their links.`]);
    expect(read(to)).toContain('data-src="sky.png"');
    expect(read(to)).toContain('data-src="film.canvas/sun%20spot.png"');
  });

  it("picks a common free name and a private copy of owned files only", async () => {
    const from = poster("photos");
    const original = read(from);
    mkdirSync(path.join(root, "photos/Poster 2.canvas"));
    writeFileSync(path.join(root, "photos/poster 3.canvas.html"), "unrelated");
    const duplicate = await post("duplicate", { path: from });
    expect(duplicate.status).toBe(200);
    const { path: copy } = await duplicate.json();
    expect(copy).toBe("photos/poster 4.canvas.html");
    expect(read(copy)).toContain('data-src="poster%204.canvas/sun%20spot.png"');
    expect(read(copy)).toContain('data-src="sky.png"');
    expect(JSON.parse(read("photos/poster 4.canvas/_manifest.json")).owner).toBe("poster 4.canvas.html");
    writeFileSync(path.join(root, "photos/poster 4.canvas/sun spot.png"), "changed");
    expect(read("photos/poster.canvas/sun spot.png")).toBe("pixels");
    expect(read(from)).toBe(original);
    expect((await post("delete", { path: copy, trash: false })).status).toBe(200);
    expect(existsSync(path.join(root, "photos/poster 4.canvas"))).toBe(false);
    expect(existsSync(path.join(root, ".trash"))).toBe(false);
    expect(read("photos/sky.png")).toBe("linked");
    expect(read(from)).toBe(original);
  });

  it("rejects a collision on the companion alone and rolls back a failed second rename", async () => {
    const from = poster("photos");
    const original = read(from);
    const to = "photos/next.canvas.html";
    writeFileSync(path.join(root, "photos/next.canvas"), "JSON Canvas");
    const refused = await post("move", { from, to });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      taken: { name: "next.canvas", type: "file" },
      free: "next 2.canvas.html",
    });
    expect(read("photos/next.canvas")).toBe("JSON Canvas");
    const failure = "photos/failed.canvas.html";
    failures.add(path.join(root, failure));
    expect((await post("move", { from, to: failure })).status).toBe(500);
    expect(read(from)).toBe(original);
    expect(JSON.parse(read("photos/poster.canvas/_manifest.json")).owner).toBe("poster.canvas.html");
    expect(read("photos/poster.canvas/sun spot.png")).toBe("pixels");
    expect(existsSync(path.join(root, "photos/failed.canvas"))).toBe(false);
  });

  it("refuses paired operations on a folder with a foreign file", async () => {
    const from = poster("photos");
    writeFileSync(path.join(root, "photos/poster.canvas/other.txt"), "foreign");
    expect((await post("move", { from, to: "next.canvas.html" })).status).toBe(409);
    expect((await post("delete", { path: from, trash: false })).status).toBe(409);
    expect((await post("duplicate", { path: from })).status).toBe(409);
    expect(read("photos/poster.canvas/other.txt")).toBe("foreign");
    expect(existsSync(path.join(root, from))).toBe(true);
  });

  it("retains each original base through Trash and a reverse-order restore under a new name", async () => {
    const a = poster("a", "first");
    const b = poster("b", "second");
    for (const file of [a, b]) {
      expect((await post("delete", { path: file, trash: true })).status).toBe(200);
      expect(existsSync(path.join(root, file))).toBe(false);
    }
    const trash = await api.request("/api/space/trash");
    expect((await trash.json()).entries).toEqual(
      expect.arrayContaining([
        { name: "poster.canvas.html", type: "file" },
        { name: "poster 2.canvas.html", type: "file" },
      ]),
    );
    mkdirSync(path.join(root, "other/poster.canvas"), { recursive: true });
    const destination = await post("trash/move", { name: "poster 2.canvas.html", dir: "other" });
    expect(destination.status).toBe(200);
    expect(await destination.json()).toEqual({ path: "other/poster 2.canvas.html" });
    expect(read("other/poster 2.canvas.html")).toContain('data-src="../b/sky.png"');
    expect(read("other/poster 2.canvas.html")).toContain('data-src="poster%202.canvas/sun%20spot.png"');
    expect(read("other/poster 2.canvas/sun spot.png")).toBe("second");
    expect((await post("trash/move", { name: "poster.canvas.html", dir: "a" })).status).toBe(200);
    expect(read("a/poster.canvas/sun spot.png")).toBe("first");
    expect(read(a)).toContain('data-src="sky.png"');
    expect(readdirSync(path.join(root, ".trash"))).toEqual([]);
  });

  it("returns a failed Trash move to its source and leaves an interrupted restore ready to retry", async () => {
    const file = poster("photos");
    const body = { name: "poster.canvas.html", dir: "photos" };
    failures.add(path.join(root, ".trash/poster.canvas.html/poster.canvas.html"));
    expect((await post("delete", { path: file })).status).toBe(500);
    expect(read("photos/poster.canvas/sun spot.png")).toBe("pixels");
    expect(readdirSync(path.join(root, ".trash"))).toEqual([]);
    const trash = await post("delete", { path: file });
    expect(await trash.json()).toMatchObject({ companion: "photos/poster.canvas" });
    failures.add(path.join(root, file));
    expect((await post("trash/move", body)).status).toBe(500);
    expect(existsSync(path.join(root, "photos/poster.canvas"))).toBe(false);
    expect((await post("trash/move", body)).status).toBe(200);
    expect(read("photos/poster.canvas/sun spot.png")).toBe("pixels");
  });

  it("carries an object's model and its snapshot through a rename, a duplicate and Trash", async () => {
    const file = "photos/set.canvas.html";
    const object = {
      kind: "object",
      name: "Chair",
      model: "chair.glb",
      snapshot: "set.canvas/one.png",
      mark: "9a41",
      x: 0,
      y: 0,
      width: 8,
      height: 8,
      opacity: 1,
      view: { turn: -32, tilt: 14, lens: 50 },
      light: DEFAULT_LIGHT,
    } as const;
    for (const folder of ["photos/set.canvas", "work", "models"])
      mkdirSync(path.join(root, folder), { recursive: true });
    writeFileSync(path.join(root, "photos/chair.glb"), "glTF");
    writeFileSync(path.join(root, "photos/set.canvas/one.png"), "pixels");
    writeFileSync(path.join(root, "photos/set.canvas/_manifest.json"), JSON.stringify({ owner: "set.canvas.html" }));
    writeFileSync(path.join(root, file), newCanvasHtml({ width: 12, height: 10, layers: [object] }, file));
    const layerIn = (name: string) => parseCanvasFile(read(name))?.layers[0];

    const moved = "work/show.canvas.html";
    expect((await post("move", { from: file, to: moved })).status).toBe(200);
    const snapshot = "show.canvas/one.png";
    expect(layerIn(moved)).toMatchObject({ ...object, model: "../photos/chair.glb", snapshot });
    expect(read(moved)).toContain(`<img src="${snapshot}"`);
    expect(read(`work/${snapshot}`)).toBe("pixels");

    const { path: copy } = await (await post("duplicate", { path: moved })).json();
    expect(copy).toBe("work/show 2.canvas.html");
    expect(layerIn(copy)).toMatchObject({ model: "../photos/chair.glb", snapshot: "show%202.canvas/one.png" });
    expect(read("work/show 2.canvas/one.png")).toBe("pixels");

    expect((await post("delete", { path: moved, trash: true })).status).toBe(200);
    expect(existsSync(path.join(root, "work/show.canvas"))).toBe(false);
    expect(read("photos/chair.glb")).toBe("glTF");
    expect((await post("trash/move", { name: "show.canvas.html", dir: "work" })).status).toBe(200);
    expect(layerIn(moved)).toMatchObject({ ...object, model: "../photos/chair.glb", snapshot });
    expect(read(`work/${snapshot}`)).toBe("pixels");

    expect((await post("move", { from: "photos/chair.glb", to: "models/seat.glb" })).status).toBe(200);
    expect(layerIn(moved)).toMatchObject({ model: "../models/seat.glb", snapshot });
    expect(await linksInto(root, ["models/seat.glb"])).toMatchObject({ files: [copy, moved] });
  });

  it("moves a writable library's verified assets in that root alone", async () => {
    const library = tempDir();
    giveSpaceLibraries(config, root, [{ id: "art", label: "Art", path: library, access: "read-write" }]);
    const file = poster("photos", "original", library);
    const to = "lib:art/album.canvas.html";
    const response = await post("move", { from: `lib:art/${file}`, to });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ rewritten: [to] });
    expect(read("album.canvas/sun spot.png", library)).toBe("original");
    expect(read("album.canvas.html", library)).toContain('data-src="album.canvas/sun%20spot.png"');
    expect(read("album.canvas.html", library)).toContain('data-src="photos/sky.png"');
    expect((await post("delete", { path: to })).status).toBe(200);
    expect(existsSync(path.join(library, ".trash/album.canvas.html/album.canvas/sun spot.png"))).toBe(true);
    expect(existsSync(path.join(root, ".trash"))).toBe(false);
  });
});
