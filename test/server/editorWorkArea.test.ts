import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { assert, beforeEach, describe, expect, it } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import {
  type AppletFileResponse,
  type BacklinksResponse,
  CHANGES_HEADER,
  FILE_VERSION_HEADER,
  type FolderListingResponse,
  type PassageResults,
  type PutFileRequestBody,
  type PutFileResponse,
  type RecentFlowsResponse,
  type RootPathsResponse,
  type SpaceChangesResponse,
  type SpaceSearchResponse,
  type SpaceTagsResponse,
  type SpaceTreeNode,
  type TextFileResponse,
  type ThumbnailUsageResponse,
} from "../../src/protocol/api.ts";
import { newCanvasHtml } from "../../src/protocol/canvasFile.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { emptyClass } from "../../src/protocol/types.ts";
import { historyVersion, historyVersions } from "../../src/server/history.ts";
import { createSpaceApiRoutes, type SpaceApp, spaceRoutes } from "../../src/server/routes.ts";
import { createServedSpace } from "../../src/server/servedSpace.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import type { Mutation } from "../../src/server/workArea/stagingBackend.ts";
import { isolateConfig, tempDir, tempSpace } from "../support/isolation.ts";
import { testStep } from "../support/workAreaFixtures.ts";

beforeEach(() => {
  isolateConfig();
});

const plan = "Notes/Plan.md";

async function fixture(files: Record<string, string | Uint8Array>) {
  const root = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), root);
  assert(spaceId);
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(root, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const backend = await openSandboxBackend({ spaceRoot: root, spaceId });
  const set = backend.begin(backend.thread("A"));
  // A log-only change has to wake the editor even when disk watchers are silent.
  const options = { ownMachine: true, changes: { version: () => "unchanged" } };
  const app = createSpaceApiRoutes(root, undefined, { ...options, editorSandbox: true });
  const kept = createSpaceApiRoutes(root, undefined, { ...options, editorSandbox: false });
  function revision(name: string) {
    const entry = backend.working().stat(name);
    assert(entry);
    return entry.revision;
  }
  const stage = (...mutations: Mutation[]) =>
    backend.stage({ set, turnId: "turn", callId: "change" }, mutations, () => undefined);
  return { root, app, kept, backend, set, revision, stage };
}

async function json<T>(app: SpaceApp, url: string): Promise<T> {
  const response = await app.request(url);
  expect(response.status, url).toBe(200);
  return response.json();
}

const fileUrl = (name: string) => `/api/file?path=${encodeURIComponent(name)}`;
const read = (app: SpaceApp, name: string) => json<TextFileResponse>(app, fileUrl(name));
const changes = (app: SpaceApp, ...names: string[]) =>
  json<SpaceChangesResponse>(app, `/api/space/changes?${new URLSearchParams(names.map((name) => ["file", name]))}`);

function post(app: SpaceApp, route: string, body: unknown) {
  return app.request(`/api/space/${route}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function related(app: SpaceApp, body: unknown) {
  return app.request("/api/file/related", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function write(
  app: SpaceApp,
  name: string,
  content: string,
  baseRevision?: string,
  source?: PutFileRequestBody["source"],
) {
  return app.request(fileUrl(name), {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ content, baseRevision, source }),
  });
}

describe("editor reads and saves with the default sandbox", () => {
  it("requires a local host opt-in and resolves the registration again on every space switch", async () => {
    const { root, stage, revision } = await fixture({ [plan]: "first kept" });
    await stage({ kind: "replace", path: plan, expected: revision(plan), content: "first staged" });
    const other = await fixture({ [plan]: "second kept" });
    await other.stage({ kind: "replace", path: plan, expected: other.revision(plan), content: "second staged" });
    const served = createServedSpace(root);
    const options = { ownMachine: true, changes: { version: () => "steady" } };
    const local = spaceRoutes(served, { ...options, editorSandbox: true });
    const standard = spaceRoutes(served, options);
    const remote = spaceRoutes(served, { ...options, ownMachine: false, editorSandbox: true });
    expect((await read(local(), plan)).content).toBe("first staged");
    expect((await read(standard(), plan)).content).toBe("first kept");
    expect((await read(remote(), plan)).content).toBe("first kept");
    const first = await changes(local());
    served.switchTo(other.root);
    expect((await changes(local())).space).not.toBe(first.space);
    expect((await read(local(), plan)).content).toBe("second staged");
    expect((await read(remote(), plan)).content).toBe("second kept");
    served.switchTo(tempDir());
    expect(await changes(local())).toEqual({ space: "steady", textDefault: null, textDefaultEffort: null });
    served.switchTo(root);
    expect(await changes(local())).toEqual(first);
  });

  it("keeps library declarations and bytes on disk, even for a missing drive or a second address for a pending file", async () => {
    const catalog = "_libraries.json";
    const { root, stage, revision } = await fixture({
      [plan]: "kept",
      [catalog]: JSON.stringify({ libraries: [{ id: "alias" }, { id: "offline" }, { id: "shared" }] }),
    });
    const config = loadGlobalConfig();
    const id = findSpaceId(config, root);
    assert(id);
    const shared = tempDir();
    writeFileSync(path.join(shared, "Book.md"), "book");
    const libraries = {
      alias: { path: path.join(root, "Notes"), access: "read-write" },
      offline: { path: path.join(tempDir(), "absent"), access: "read-only" },
      shared: { path: shared, access: "read-write" },
    } as const;
    saveGlobalConfig({ ...config, spaces: { ...config.spaces, [id]: { path: root, libraries } } });
    const app = createSpaceApiRoutes(root, undefined, {
      ownMachine: true,
      editorSandbox: true,
      changes: { version: () => "steady" },
    });
    await stage(
      { kind: "replace", path: catalog, expected: revision(catalog), content: '{"libraries":[]}' },
      { kind: "replace", path: plan, expected: revision(plan), content: "working" },
    );
    const alias = "lib:alias/Plan.md";
    expect((await read(app, plan)).content).toBe("working");
    const original = await read(app, alias);
    expect(original.content).toBe("kept");
    expect((await changes(app, alias, "lib:offline/Missing.md")).files).toEqual({ [alias]: original.revision });
    expect((await write(app, alias, "overwritten", original.revision)).status).toBe(409);
    expect((await post(app, "delete", { path: alias })).status).toBe(409);
    expect(readFileSync(path.join(root, plan), "utf8")).toBe("kept");
    const name = "lib:shared/Book.md";
    const book = await read(app, name);
    expect((await write(app, name, "edited", book.revision)).status).toBe(200);
    expect(readFileSync(path.join(shared, "Book.md"), "utf8")).toBe("edited");
  });

  it("isolates preview versions for equal-length media and refuses a text save to a pending image", async () => {
    const name = "Frame.png";
    const { app, kept, revision, stage } = await fixture({ [name]: new Uint8Array([1, 2, 3]) });
    const url = `/api/file/thumbnail?path=${name}`;
    const version = async (view: SpaceApp) => {
      const response = await view.request(url);
      expect(response.status).toBe(404);
      const token = response.headers.get(FILE_VERSION_HEADER);
      assert(token);
      return token;
    };
    const original = await version(app);
    await stage({ kind: "replace", path: name, expected: revision(name), content: new Uint8Array([3, 2, 1]) });
    const staged = await version(app);
    expect(staged).not.toBe(original);
    expect(await version(kept)).toBe(original);
    expect((await app.request(`${url}&version=${original}`, { method: "PUT" })).status).toBe(409);
    expect((await kept.request(`${url}&version=${staged}`, { method: "PUT" })).status).toBe(409);
    const pending = (await changes(app, name)).files?.[name];
    assert(pending);
    expect((await write(app, name, "text", pending)).status).toBe(409);
    expect(await version(app)).toBe(staged);
  });

  it("keeps a pending canvas capture out of the shared gallery cache", async () => {
    const path = "Cover.canvas.html";
    const canvas = (width: number) => newCanvasHtml({ width, height: 4, layers: [] }, path);
    const { app, kept, revision, stage } = await fixture({ [path]: canvas(4) });
    const original = await read(kept, path);
    await stage({ kind: "replace", path, expected: revision(path), content: canvas(8) });
    const pending = await read(app, path);
    const bytes = await sharp({ create: { width: 8, height: 4, channels: 4, background: "#00000000" } })
      .webp()
      .toBuffer();
    const body = new FormData();
    body.set("tile", new Blob([bytes]));
    body.set("sources", "{}");
    const response = await app.request(`/api/canvas/tile?path=${path}&revision=${pending.revision}`, {
      method: "PUT",
      body,
    });
    expect(response.status).toBe(409);
    const current = (revision: string) =>
      `/api/canvas/picture?path=${path}&copy=tile&held=current&revision=${revision}`;
    expect((await app.request(current(pending.revision))).status).toBe(204);
    expect((await kept.request(current(original.revision))).status).toBe(204);
    expect((await json<ThumbnailUsageResponse>(kept, "/api/thumbnails")).count).toBe(0);
  });

  it("follows working revisions and credits a manual save without writing the kept copy or History", async () => {
    const { root, app, kept, backend, set, revision, stage } = await fixture({ [plan]: "kept" });
    const original = await read(app, plan);
    const before = await changes(app, plan);
    await stage({ kind: "replace", path: plan, expected: revision(plan), content: "working" });
    const working = await read(app, plan);
    expect(working).toMatchObject({ kind: "text", content: "working" });
    expect(working.revision).not.toBe(original.revision);
    const staged = await changes(app, plan);
    expect(staged.space).not.toBe(before.space);
    expect(staged.sandbox).toBe("default");
    expect(await changes(kept, plan)).toEqual({
      space: "unchanged",
      textDefault: null,
      textDefaultEffort: null,
      files: { [plan]: original.revision },
    });
    expect(staged.files).toEqual({ [plan]: working.revision });
    expect((await write(app, plan, "stale window", original.revision)).status).toBe(409);
    expect((await write(app, plan, "no base")).status).toBe(409);
    for (const source of ["restored", "assistant", "flow"] as const) {
      expect((await write(app, plan, "attributed", working.revision, source)).status).toBe(409);
    }

    const response = await write(app, plan, "manual", working.revision);
    expect(response.status).toBe(200);
    const saved: PutFileResponse = await response.json();
    expect(saved.revision).not.toBe(working.revision);
    expect((await write(app, plan, "stale working copy", working.revision)).status).toBe(409);
    expect(await read(app, plan)).toMatchObject({ content: "manual", revision: saved.revision });
    expect((await changes(app, plan)).files).toEqual({ [plan]: saved.revision });
    expect(await read(kept, plan)).toMatchObject({ content: "kept", revision: original.revision });
    expect(readFileSync(path.join(root, plan), "utf8")).toBe("kept");
    await backend.refresh();
    expect(backend.review(set).operations).toMatchObject([
      { by: { kind: "assistant" } },
      { by: { kind: "user" }, changes: [{ path: plan, after: backend.working().stat(plan) }] },
    ]);
    expect(backend.working().readText(plan)).toBe("manual");
    expect(await historyVersions(root, plan)).toEqual([]);
  });

  it("reopens a manual save in the default sandbox and keeps it without taking another sandbox's variant", async () => {
    const { root, app, kept, backend, set, stage, revision } = await fixture({ [plan]: "original" });
    const expected = revision(plan);
    await stage({ kind: "replace", path: plan, expected, content: "draft" });
    const reviewed = backend.review(set);
    const stamp = await changes(app, plan);
    const options = { spaceId: set.spaceId, spaceRoot: root, sandboxIds: ["other"] };
    const other = await openSandboxBackend(options);
    const variant = other.begin(other.thread("B", "other"));
    const allow = () => undefined;
    await other.stage(
      { set: variant, turnId: "turn", callId: "change" },
      [{ kind: "replace", path: plan, expected, content: "variant" }],
      allow,
    );
    expect(await changes(app, plan)).toEqual(stamp);
    const response = await write(app, plan, "manual", (await read(app, plan)).revision);
    expect(response.status).toBe(200);
    const saved: PutFileResponse = await response.json();
    const restarted = createSpaceApiRoutes(root, undefined, { ownMachine: true, editorSandbox: true });
    expect(await read(restarted, plan)).toMatchObject({ content: "manual", revision: saved.revision });
    const reopened = await openSandboxBackend(options);
    await expect(reopened.decide(reviewed, "keep", allow)).rejects.toMatchObject({ code: "conflict" });
    await reopened.decide(reopened.review(set), "keep", allow);
    expect((await read(kept, plan)).content).toBe("manual");
    expect(await read(restarted, plan)).toEqual(await read(kept, plan));
    expect((await write(app, plan, "late", saved.revision)).status).toBe(409);
    expect(reopened.working("other").readText(plan)).toBe("variant");
    await expect(reopened.decide(reopened.review(variant), "keep", allow)).rejects.toMatchObject({ code: "conflict" });
  });

  it("keeps a reserved output free even before the file appears", async () => {
    const { root, app, backend, set } = await fixture({ [plan]: "unrelated" });
    const job = { set, jobId: "job", step: testStep, path: "Notes/Result.md", inputs: "input" };
    const allow = () => undefined;
    await backend.reserveJob(job, allow);
    const create = () => post(app, "create", { parentPath: "Notes", type: "file", name: "Result.md" });
    expect((await create()).status).toBe(409);
    expect((await write(app, job.path, "intervening edit")).status).toBe(409);
    expect(existsSync(path.join(root, job.path))).toBe(false);
    await backend.settleJob(job, undefined, allow);
    expect((await create()).status).toBe(200);
  });

  it("distinguishes a byte-identical pending edit and keeps unrelated saves on the normal History path", async () => {
    const budget = "Budget.md";
    const { app, root, backend, set, revision, stage } = await fixture({ [plan]: "same", [budget]: "draft" });
    const original = await read(app, plan);
    await stage({ kind: "replace", path: plan, expected: revision(plan), content: "same" });
    expect((await read(app, plan)).revision).not.toBe(original.revision);
    expect((await write(app, plan, "stale", original.revision)).status).toBe(409);
    const response = await write(app, budget, "final", (await read(app, budget)).revision);
    expect(response.status).toBe(200);
    const saved: PutFileResponse = await response.json();
    expect(await read(app, budget)).toMatchObject({ content: "final", revision: saved.revision });
    expect(readFileSync(path.join(root, budget), "utf8")).toBe("final");
    const versions = await historyVersions(root, budget);
    expect(versions).toMatchObject([{ source: "edit" }]);
    expect(await historyVersion(root, budget, versions[0].id)).toMatchObject({ content: "draft" });
    await backend.refresh();
    expect(backend.review(set).operations).toHaveLength(1);
  });

  it("refuses an old pending revision after Discard and keeps the ordinary missing-file signal", async () => {
    const { root, app, backend, set, stage } = await fixture({});
    const created = "New.md";
    const prior = await changes(app, created);
    expect(prior.files).toEqual({ [created]: null });
    await stage({ kind: "create", path: created, content: "draft" });
    const pending = await read(app, created);
    expect((await changes(app, created)).files).toEqual({ [created]: pending.revision });
    await backend.decide(backend.review(set), "discard", () => undefined);
    expect((await changes(app, created)).files).toEqual(prior.files);
    expect((await app.request(fileUrl(created))).status).toBe(404);
    expect((await write(app, created, "late", pending.revision)).status).toBe(409);
    expect(existsSync(path.join(root, created))).toBe(false);
  });

  it("hides deleted and moved sources and lets the user edit both new destinations", async () => {
    const removed = "Notes/Gone.md";
    const moved = "Notes/Moved.md";
    const created = "Notes/New.md";
    const { root, app, kept, revision, stage } = await fixture({ [plan]: "original", [removed]: "gone" });
    const prior = await changes(app, removed, plan);
    await stage(
      { kind: "delete", path: removed, expected: revision(removed) },
      { kind: "move", path: plan, expected: revision(plan), to: moved },
      { kind: "create", path: created, content: "" },
    );
    const after = await changes(app, plan, removed, moved, created);
    for (const name of [plan, removed]) {
      expect(after.files?.[name]).toBeNull();
      expect((await app.request(fileUrl(name))).status).toBe(404);
      const stale = prior.files?.[name];
      assert(stale);
      expect((await write(app, name, "resurrected", stale)).status).toBe(409);
      expect((await read(kept, name)).revision).toBe(stale);
    }
    for (const name of [moved, created]) {
      const file = await read(app, name);
      expect(file.content).toBe(name === moved ? "original" : "");
      expect(after.files?.[name]).toBe(file.revision);
      expect((await write(app, name, "edited", file.revision)).status).toBe(200);
      expect((await read(app, name)).content).toBe("edited");
      expect(existsSync(path.join(root, name))).toBe(false);
    }
  });

  it("isolates the same address in two registered spaces and a kept-only mount", async () => {
    const one = await fixture({ [plan]: "first" });
    const two = await fixture({ [plan]: "second" });
    await one.stage({ kind: "replace", path: plan, expected: one.revision(plan), content: "pending" });
    const copies = await Promise.all([one.app, two.app, one.kept].map((app) => read(app, plan)));
    expect(copies.map((file) => file.content)).toEqual(["pending", "second", "first"]);
    expect((await write(two.app, plan, "independent", copies[1].revision)).status).toBe(200);
    expect(readFileSync(path.join(two.root, plan), "utf8")).toBe("independent");
    expect((await read(one.app, plan)).content).toBe("pending");
  });
});

describe("editor listings and previews", () => {
  it("draws a pending Flow's geometry only for the matching folder listing, leaving execution blocked", async () => {
    const name = "Draft.flow.html";
    const flow = (x: number) =>
      serializeFlowFile({
        version: "1.0",
        graph: { nodes: [{ id: "a", type: "text", position: { x, y: 0 }, config: {} }], edges: [] },
      });
    const { app, kept, revision, stage } = await fixture({ [name]: flow(10) });
    await stage({ kind: "replace", path: name, expected: revision(name), content: flow(20) });
    const preview = async (view: SpaceApp) => {
      const { entries } = await json<FolderListingResponse>(view, "/api/space/folder?path=");
      return `/api/file/flow-tile?path=${name}&version=${entries[0].version}`;
    };
    const pending = await preview(app);
    const original = await preview(kept);
    expect(await json(app, pending)).toEqual({ graph: { nodes: [{ x: 20, y: 0, type: "text" }], edges: [] } });
    expect(await json(kept, original)).toEqual({ graph: { nodes: [{ x: 10, y: 0, type: "text" }], edges: [] } });
    expect((await app.request(original)).status).toBe(409);
    expect((await kept.request(pending)).status).toBe(409);
    // The recent Flows name the version the same tile takes.
    const { flows } = await json<RecentFlowsResponse>(app, "/api/space/recent-flows");
    expect(flows.map((each) => `/api/file/flow-tile?path=${each.path}&version=${each.version}`)).toEqual([pending]);
    expect((await app.request(fileUrl(name))).status).toBe(409);
  });

  it("refuses tree commands that would change a pending path or one of its parents", async () => {
    const { app, root, stage, revision, backend, set } = await fixture({ [plan]: "original", "Elsewhere.md": "plain" });
    await stage(
      { kind: "replace", path: plan, expected: revision(plan), content: "edited" },
      { kind: "create", path: "Notes/Draft.md", content: "draft" },
      { kind: "create", path: "Notes/Image.png", content: new Uint8Array([1, 2]) },
    );
    expect((await post(app, "delete", { path: plan })).status).toBe(409);
    expect((await post(app, "delete", { path: "Notes" })).status).toBe(409);
    expect((await post(app, "move", { from: "Elsewhere.md", to: "Notes/Draft.md" })).status).toBe(409);
    expect((await post(app, "move", { from: plan, to: "Renamed.md" })).status).toBe(409);
    expect((await post(app, "duplicate", { path: plan })).status).toBe(409);
    const column = { path: "Shots.table.html", from: "take", to: "shot" };
    expect((await post(app, "table-column-id", column)).status).toBe(200);
    expect((await post(app, "table-column-id", { ...column, apply: true })).status).toBe(409);
    expect((await post(app, "create", { parentPath: "Notes", type: "file", name: "draft.md" })).status).toBe(409);
    expect(
      (await app.request("/api/space/upload?dir=Notes&name=Image.png", { method: "POST", body: new Uint8Array([9]) }))
        .status,
    ).toBe(409);
    expect((await post(app, "create", { parentPath: "Notes", type: "file", name: "Unrelated.md" })).status).toBe(200);
    expect(readFileSync(path.join(root, plan), "utf8")).toBe("original");
    expect(existsSync(path.join(root, "Notes/Image.png"))).toBe(false);
    expect((await read(app, plan)).content).toBe("edited");
    await backend.decide(backend.review(set), "discard", () => undefined);
    expect((await post(app, "move", { from: plan, to: "Renamed.md" })).status).toBe(200);
  });

  it("uses the working note for property suggestions, tag counts and the links in a deletion warning", async () => {
    const target = "Notes/Target.md";
    const { app, kept, stage } = await fixture({ [target]: "Target" });
    await stage({ kind: "create", path: plan, content: "---\nphase: draft\n---\n[[Target]] #ready" });
    const url = `/api/space/property-values?path=${target}&key=phase`;
    expect(await json(app, url)).toEqual({ values: [{ value: "draft", count: 1 }] });
    expect(await json(kept, url)).toEqual({ values: [] });
    expect(await (await post(app, "linked-from", { paths: [target] })).json()).toEqual({ files: [plan], links: 1 });
    expect(await (await post(kept, "linked-from", { paths: [target] })).json()).toEqual({ files: [], links: 0 });
    const declared = await post(app, "tags", { name: "ready", color: "#ff0000" });
    expect(await declared.json()).toMatchObject({ counts: { ready: 1 } });
    expect((await json<SpaceTagsResponse>(kept, "/api/space/tags")).tags).toHaveLength(1);
  });

  it("never hands over a pending Flow, and loads only kept imports for an existing Applet", async () => {
    const launcher = "Launch.applet.html";
    const module = "helper.js";
    const flow = "Pending.flow.html";
    const { app, kept, revision, stage } = await fixture({
      [launcher]: '<script type="application/json" data-role="manifest">{"imports":{"lib":"helper.js"}}</script>',
      [module]: "export default 1",
      [flow]: "",
    });
    await stage(
      { kind: "replace", path: module, expected: revision(module), content: "export default 2" },
      { kind: "replace", path: flow, expected: revision(flow), content: "<html></html>" },
    );
    expect((await app.request(fileUrl(flow))).status).toBe(409);
    const pending = (await changes(app, flow)).files?.[flow];
    assert(pending);
    expect((await write(app, flow, "changed", pending)).status).toBe(409);
    const frame = await json<AppletFileResponse>(app, fileUrl(launcher));
    expect(frame.imports).toEqual([{ specifier: "lib", path: module, source: "export default 1" }]);
    expect(frame).toEqual(await json<AppletFileResponse>(kept, fileUrl(launcher)));
  });

  // With a sandbox it is read first, and fails with the folder it follows.
  it("says the space's folder is away while it is, whatever it is asked", async () => {
    const { app, kept, root } = await fixture({ [plan]: "kept", "pic.png": "png" });
    const readBoth = async () => [(await read(app, plan)).content, (await read(kept, plan)).content];
    expect(await readBoth()).toEqual(["kept", "kept"]);
    renameSync(root, `${root}-away`);
    try {
      const urls = [fileUrl(plan), "/api/file/raw?path=pic.png", "/api/space/folder?path=", fileUrl("lib:drive/a.md")];
      for (const url of urls) {
        for (const each of [app, kept]) {
          const answer = await each.request(url);
          expect([url, answer.status, await answer.text()]).toEqual([
            url,
            503,
            "This space's folder can't be reached right now.",
          ]);
        }
      }
    } finally {
      renameSync(`${root}-away`, root);
    }
    expect(await readBoth()).toEqual(["kept", "kept"]);
  });

  it("shows a pending Applet's code with why it mustn't run, takes an edit to it, and runs the kept one", async () => {
    const applet = "Clock.applet.html";
    const added = "Added.applet.html";
    const kept = '<script type="application/json" data-role="manifest">{"imports":{"lib":"helper.js"}}</script>';
    const {
      app,
      kept: plain,
      revision,
      stage,
      backend,
      set,
    } = await fixture({
      [applet]: kept,
      "helper.js": "export default 1",
    });
    const keptUrl = (name: string) => `${fileUrl(name)}&kept=1`;
    await stage(
      { kind: "replace", path: applet, expected: revision(applet), content: `${kept}\n<p>waiting</p>` },
      { kind: "create", path: added, content: "<p>new</p>" },
    );
    const refusal = "Keep or discard the assistant’s changes before running this Applet.";
    const waiting = await json<AppletFileResponse>(app, fileUrl(applet));
    expect(waiting).toMatchObject({ html: `${kept}\n<p>waiting</p>`, imports: [], refusal });
    expect(await json<AppletFileResponse>(app, fileUrl(added))).toMatchObject({ html: "<p>new</p>", refusal });

    const running = await json<AppletFileResponse>(app, keptUrl(applet));
    expect(running).toMatchObject({ html: kept, imports: [{ source: "export default 1" }] });
    expect(running).toEqual(await json<AppletFileResponse>(plain, fileUrl(applet)));
    expect(running.refusal).toBeUndefined();
    const missing = await app.request(keptUrl(added));
    expect([missing.status, await missing.text()]).toEqual([404, expect.stringContaining("waiting for your review")]);

    expect((await write(app, applet, `${kept}\n<p>mine</p>`, waiting.revision)).status).toBe(200);
    expect(await json<AppletFileResponse>(app, fileUrl(applet))).toMatchObject({
      html: `${kept}\n<p>mine</p>`,
      refusal,
    });
    await backend.refresh();
    await backend.decide(backend.review(set), "keep", () => undefined);
    const decided = await json<AppletFileResponse>(app, fileUrl(applet));
    expect(decided).toMatchObject({ html: `${kept}\n<p>mine</p>`, imports: [{ specifier: "lib" }] });
    expect(decided.refusal).toBeUndefined();
  });

  it("opens a new file no Class can list yet, in a folder that waits with it too", async () => {
    const { app, stage } = await fixture({
      "All.class.html": serializeClassFile({ ...emptyClass(), fields: [{ id: "role", type: "text", label: "Role" }] }),
    });
    const files = {
      "Story/Cast.md": "Mara",
      "Story/Scene.fountain": "INT. TOWER",
      "Story/Shots.table.html": serializeTableFile({ version: "1.0", columns: [], rows: [] }),
    };
    await stage(...Object.entries(files).map(([path, content]) => ({ kind: "create" as const, path, content })));
    for (const name of Object.keys(files)) expect((await app.request(fileUrl(name))).status, name).toBe(200);
  });

  it("ranks the draft text against other working notes, including private ones in the chosen folder", async () => {
    const old = "Notes/Old.md";
    const added = "Notes/Research/Trial.md";
    const { root, app, kept, stage, revision } = await fixture({
      [plan]: "orchard",
      [old]: "a kept harvest",
      "Outside.md": "harvest",
      "Notes/.drafts/Hidden.md": "harvest",
      "Notes/Sample.fountain": "harvest",
      "Notes/Bytes.md": "harvest\0",
      "Notes/Templates/First.md": "harvest",
      "_presets.json": JSON.stringify({ templates: ["Notes/Templates/"] }),
    });
    await stage(
      { kind: "delete", path: old, expected: revision(old) },
      { kind: "mkdir", path: "Notes/Research" },
      { kind: "create", path: added, content: "---\nvisibility: private\n---\n## Test\nOrchard harvest" },
    );
    symlinkSync(path.join(root, "Outside.md"), path.join(root, "Notes/Link.md"));
    async function search(view: SpaceApp, folder: string) {
      const reply = await related(view, { path: plan, folder, query: "orchard harvest" });
      expect(reply.status).toBe(200);
      return (await reply.json()) as PassageResults;
    }
    const initial = await search(app, "Notes");
    expect(initial).toMatchObject({
      matches: [{ path: added, line: 4, heading: "Test", anchor: "test", passage: "Orchard harvest" }],
      references: [],
    });
    expect((await search(app, "")).matches.map(({ path }) => path).sort()).toEqual([added, "Outside.md"]);
    expect((await search(kept, "Notes")).matches.map(({ path }) => path)).toEqual([old]);
    writeFileSync(path.join(root, plan), "## Change\n\nOrchard harvest\n\n## More\nOrchard");
    expect(await search(app, "Notes")).toEqual(initial);
  });

  it("rejects a related passage request outside the space or outside the note's parent folders", async () => {
    const { app } = await fixture({ [plan]: "orchard", "Other/Trial.md": "orchard" });
    const request = { path: plan, folder: "Notes", query: "orchard" };
    expect((await app.request("/api/file/related")).status).toBe(405);
    for (const invalid of [
      { query: null },
      { folder: undefined },
      { folder: "Other" },
      { folder: ".." },
      { folder: "lib:books" },
      { path: "lib:books/Trial.md" },
      { path: "Notes/Source.fountain" },
    ]) {
      expect((await related(app, { ...request, ...invalid })).status).toBe(400);
    }
    expect((await related(app, { ...request, path: "Notes/.hidden.md" })).status).toBe(404);
  });

  it("refreshes the tree, paths, search, tags and backlinks across staging and Discard", async () => {
    const target = "Notes/Cast.md";
    const old = "Notes/Scene.md";
    const added = "Notes/Story.md";
    const folder = "Notes/Empty";
    const { app, kept, backend, set, stage, revision } = await fixture({
      [target]: "Cast",
      [old]: "Marker in [[Cast]] #original",
    });

    async function inspect(view: SpaceApp) {
      const [tree, paths, stamp, search, tags, links] = await Promise.all([
        view.request("/api/space/tree"),
        view.request("/api/space/paths"),
        changes(view),
        json<SpaceSearchResponse>(view, "/api/space/search?q=marker"),
        json<SpaceTagsResponse>(view, "/api/space/tags"),
        json<BacklinksResponse>(view, `/api/file/backlinks?path=${encodeURIComponent(target)}`),
      ]);
      expect(tree.headers.get(CHANGES_HEADER)).toBe(stamp.space);
      expect(paths.headers.get(CHANGES_HEADER)).toBe(stamp.space);
      const listing: SpaceTreeNode[] = await tree.json();
      const names: RootPathsResponse = await paths.json();
      return {
        tree: listing
          .find((item) => item.path === "Notes")
          ?.children?.map((child) => child.path)
          .sort(),
        paths: names.files.sort(),
        folders: names.folders.sort(),
        hits: search.files.map((file) => file.path),
        used: tags.used,
        counts: tags.counts,
        backlinks: links.backlinks.map((link) => link.path),
      };
    }

    const original = await inspect(app);
    expect(original).toEqual({
      tree: [target, old],
      paths: [target, old],
      folders: ["Notes"],
      hits: [old],
      used: ["original"],
      counts: { original: 1 },
      backlinks: [old],
    });
    await stage(
      { kind: "delete", path: old, expected: revision(old) },
      { kind: "create", path: added, content: "Marker in [[Cast]] #revised" },
      { kind: "mkdir", path: folder },
    );
    const [working, unchanged] = await Promise.all([inspect(app), inspect(kept)]);
    expect(working).toEqual({
      tree: [target, folder, added],
      paths: [target, added],
      folders: ["Notes", folder],
      hits: [added],
      used: ["revised"],
      counts: { revised: 1 },
      backlinks: [added],
    });
    expect(unchanged).toEqual(original);
    await backend.decide(backend.review(set), "discard", () => undefined);
    expect(await inspect(app)).toEqual(original);
  });

  it("serves the selected media bytes, headers and range errors independently of kept media", async () => {
    const name = "Clip.mp4";
    const { app, kept, revision, stage } = await fixture({ [name]: new Uint8Array([1, 2, 3, 4]) });
    await stage({
      kind: "replace",
      path: name,
      expected: revision(name),
      content: new Uint8Array([0, 128, 255, 0, 17, 16]),
    });
    const url = `/api/file/raw?path=${name}`;
    const head = await app.request(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("6");
    expect(head.headers.get("accept-ranges")).toBe("bytes");
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    const range = (view: SpaceApp) => view.request(url, { headers: { range: "bytes=1-3" } });
    const response = await range(app);
    expect(response.status).toBe(206);
    expect(response.headers.get("content-range")).toBe("bytes 1-3/6");
    expect(response.headers.get("content-length")).toBe("3");
    expect(response.headers.get("content-security-policy")).toBe("sandbox");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([128, 255, 0]));
    const disk = await range(kept);
    expect(disk.headers.get("content-range")).toBe("bytes 1-3/4");
    expect(new Uint8Array(await disk.arrayBuffer())).toEqual(new Uint8Array([2, 3, 4]));
    const invalid = await app.request(url, { headers: { range: "bytes=6-" } });
    expect(invalid.status).toBe(416);
    expect(invalid.headers.get("content-range")).toBe("bytes */6");
  });
});
