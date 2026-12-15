import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import { forgottenContexts, movedContexts, readContext } from "../../src/server/contextMemory.ts";
import { readContextPicks } from "../../src/server/layout.ts";
import { spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";

beforeEach(() => {
  isolateConfig();
});

// A space with two projects, each a context, and a Table in one.
function space(): string {
  const root = tempSpace("pragma-contexts-");
  for (const folder of ["a/shots", "b"]) mkdirSync(path.join(root, folder), { recursive: true });
  for (const project of ["a", "b"]) writeFileSync(path.join(root, project, "AGENTS.md"), "---\npragma:\n---\n");
  writeFileSync(path.join(root, "a", "list.table.html"), "");
  return root;
}

// Declares the library `id` and locates it here, read-only, with a folder.
function locate(root: string, id: string): void {
  const folder = tempDir(`pragma-contexts-${id}-`);
  mkdirSync(path.join(folder, "day1"));
  writeFileSync(path.join(root, "_libraries.json"), JSON.stringify({ libraries: [{ id, label: id }] }));
  const config = loadGlobalConfig();
  const spaceId = findSpaceId(config, root);
  const entry = spaceId === undefined ? undefined : config.spaces?.[spaceId];
  if (spaceId === undefined || !entry) throw new Error(`${root} is not registered`);
  saveGlobalConfig({
    ...config,
    spaces: { ...config.spaces, [spaceId]: { ...entry, libraries: { [id]: { path: folder, access: "read-only" } } } },
  });
}

describe("a context", () => {
  it("is the space or a folder of it that is there, never a file or a path out", async () => {
    const root = space();
    expect(await readContext(root, "")).toBe("");
    expect(await readContext(root, "a")).toBe("a");
    expect(await readContext(root, "a/shots")).toBe("a/shots");
    for (const value of ["gone", "a/list.table.html", "../elsewhere", 7, undefined]) {
      expect(await readContext(root, value), String(value)).toBeUndefined();
    }
  });

  it("is a located library's top or a folder of it, never a library not located here", async () => {
    const root = space();
    expect(await readContext(root, "lib:footage")).toBeUndefined();
    locate(root, "footage");
    expect(await readContext(root, "lib:footage")).toBe("lib:footage");
    expect(await readContext(root, "lib:footage/day1")).toBe("lib:footage/day1");
    expect(await readContext(root, "lib:footage/gone")).toBeUndefined();
    expect(await readContext(root, "lib:elsewhere")).toBeUndefined();
  });
});

describe("what a context keeps, after a move or a delete", () => {
  const views = { a: { guides: { frames: ["16:9"] } }, "a/shots": { look: { lut: "panchromatic" } }, "": {} };

  it("follows its folder, and only that, its value as it was", () => {
    expect(movedContexts(views, "a", "projects/a")).toEqual({
      "projects/a": views.a,
      "projects/a/shots": views["a/shots"],
      "": {},
    });
    expect(movedContexts(views, "a/shot", "a/takes")).toBeUndefined();
  });

  it("goes with its folder, the others kept", () => {
    expect(forgottenContexts(views, "a/shots")).toEqual({ a: views.a, "": {} });
    expect(forgottenContexts(views, "a")).toEqual({ "": {} });
    expect(forgottenContexts(views, "c")).toBeUndefined();
  });
});

describe("the context picks route", () => {
  const routes = (root: string) => spaceRoutes(createServedSpace(root), { ownMachine: true })();
  const read = async (root: string, context: string) =>
    (await routes(root).request(`/api/space/context-picks?context=${encodeURIComponent(context)}`)).json();
  const post = (root: string, route: string, body: unknown) =>
    routes(root).request(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const guides = { shown: true, frames: ["2.39"], protection: 0.07 };
  const look = { lut: "panchromatic", on: true };
  const none = {
    guides: null,
    look: null,
    cardMode: null,
    galleryLayout: null,
    canvasMode: null,
    chatModel: null,
    chatEffort: null,
  };

  it("answers none for a context never picked for, and keeps each pick apart", async () => {
    const root = space();
    expect(await read(root, "a")).toEqual(none);
    expect((await post(root, "/api/space/context-picks", { context: "a", guides })).status).toBe(204);
    expect((await post(root, "/api/space/context-picks", { context: "a", look })).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, guides, look });
    // Another context, the space's own among them, keeps none.
    expect(await read(root, "b")).toEqual(none);
    expect(await read(root, "")).toEqual(none);
    expect(await readContextPicks(root)).toEqual({ a: { guides, look } });
  });

  it("keeps a located library's picks apart from the space's", async () => {
    const root = space();
    locate(root, "footage");
    expect((await post(root, "/api/space/context-picks", { context: "lib:footage", look })).status).toBe(204);
    expect(await read(root, "lib:footage")).toEqual({ ...none, look });
    expect(await read(root, "")).toEqual(none);
  });

  it("refuses a context that is no folder of the space, and guides or a look that are no small object", async () => {
    const root = space();
    for (const context of ["gone", "a/list.table.html", "lib:footage", undefined]) {
      expect((await post(root, "/api/space/context-picks", { context, guides })).status, String(context)).toBe(400);
    }
    for (const value of ["2.39", [1], null, { note: "x".repeat(5000) }]) {
      expect((await post(root, "/api/space/context-picks", { context: "a", guides: value })).status).toBe(400);
      expect((await post(root, "/api/space/context-picks", { context: "a", look: value })).status).toBe(400);
    }
    expect((await routes(root).request("/api/space/context-picks")).status).toBe(400);
    // A context deleted since reads as none.
    expect(await read(root, "gone")).toEqual(none);
    expect(await readContextPicks(root)).toEqual({});
  });

  it("keeps a context's card mode beside its guides and look, and refuses one that is no mode", async () => {
    const root = space();
    expect((await post(root, "/api/space/context-picks", { context: "a", cardMode: "edit" })).status).toBe(204);
    expect((await post(root, "/api/space/context-picks", { context: "a", guides })).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, guides, cardMode: "edit" });
    expect(await read(root, "b")).toEqual(none);
    for (const value of ["design", true, null, { mode: "read" }]) {
      expect((await post(root, "/api/space/context-picks", { context: "a", cardMode: value })).status).toBe(400);
    }
    expect(await readContextPicks(root)).toEqual({ a: { guides, cardMode: "edit" } });
    expect((await post(root, "/api/space/move", { from: "a", to: "film" })).status).toBe(200);
    expect(await read(root, "film")).toEqual({ ...none, guides, cardMode: "edit" });
  });

  // Every gallery seen in a context draws its one layout, a library's apart
  // from the space's.
  it("keeps a context's gallery layout beside its other picks, and refuses one that is no layout", async () => {
    const root = space();
    locate(root, "footage");
    const pick = (context: string, galleryLayout: unknown) =>
      post(root, "/api/space/context-picks", { context, galleryLayout });
    expect((await pick("a", "cards")).status).toBe(204);
    expect((await post(root, "/api/space/context-picks", { context: "a", look })).status).toBe(204);
    expect((await pick("lib:footage", "tiles-large")).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, look, galleryLayout: "cards" });
    expect(await read(root, "lib:footage")).toEqual({ ...none, galleryLayout: "tiles-large" });
    expect(await read(root, "")).toEqual(none);
    for (const value of ["tiles", "large", "list", null, 3]) {
      expect((await pick("a", value)).status, String(value)).toBe(400);
    }
    expect((await pick("a", "tiles-small")).status).toBe(204);
    expect((await post(root, "/api/space/move", { from: "a", to: "film" })).status).toBe(200);
    expect(await read(root, "film")).toEqual({ ...none, look, galleryLayout: "tiles-small" });
  });

  // A new canvas starts in the mode a canvas in its context was last
  // switched to.
  it("keeps a context's canvas mode beside its other picks, and refuses one that is no mode", async () => {
    const root = space();
    const pick = (context: string, canvasMode: unknown) =>
      post(root, "/api/space/context-picks", { context, canvasMode });
    expect((await pick("a", "infinite")).status).toBe(204);
    expect((await post(root, "/api/space/context-picks", { context: "a", look })).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, look, canvasMode: "infinite" });
    expect(await read(root, "")).toEqual(none);
    for (const value of ["endless", "Fixed", null, 1]) {
      expect((await pick("a", value)).status, String(value)).toBe(400);
    }
    expect((await pick("a", "fixed")).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, look, canvasMode: "fixed" });
  });

  it("keeps a context's picks through a rename of its folder, and forgets them with a delete", async () => {
    const root = space();
    await post(root, "/api/space/context-picks", { context: "a", guides });
    expect((await post(root, "/api/space/move", { from: "a", to: "film" })).status).toBe(200);
    expect(await read(root, "film")).toEqual({ ...none, guides });
    expect((await post(root, "/api/space/delete", { path: "film" })).status).toBe(200);
    expect(await readContextPicks(root)).toEqual({});
  });

  it("keeps a context's chat model and effort apart from its other picks, through a move, until a delete", async () => {
    const root = space();
    const pick = (body: object) => post(root, "/api/space/context-picks", { context: "a", ...body });
    expect((await pick({ chatModel: "lmstudio/qwen/q" })).status).toBe(204);
    expect((await pick({ chatEffort: "high" })).status).toBe(204);
    expect((await pick({ guides })).status).toBe(204);
    expect(await read(root, "a")).toEqual({ ...none, guides, chatModel: "lmstudio/qwen/q", chatEffort: "high" });
    expect(await read(root, "b")).toEqual(none);
    // A blank pick is the default's.
    expect((await pick({ chatEffort: "" })).status).toBe(204);
    expect((await read(root, "a")).chatEffort).toBe("");

    for (const body of [
      { chatModel: 7 },
      { chatModel: "x".repeat(301) },
      { chatEffort: "max" },
      { chatEffort: null },
    ]) {
      expect((await pick(body)).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }

    expect((await post(root, "/api/space/move", { from: "a", to: "film" })).status).toBe(200);
    expect(await read(root, "film")).toEqual({ ...none, guides, chatModel: "lmstudio/qwen/q", chatEffort: "" });
    expect((await post(root, "/api/space/delete", { path: "film" })).status).toBe(200);
    expect(await readContextPicks(root)).toEqual({});
  });
});
