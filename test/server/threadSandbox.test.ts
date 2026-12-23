import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Tool, type ToolSet, tool } from "ai";
import { afterEach, assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import { findSpaceId, globalConfigDir, globalSpaceStorageDir, loadGlobalConfig } from "../../src/config/loadConfig.ts";
import type {
  PutFileResponse,
  SkillFileResponse,
  SkillsResponse,
  SpaceChangesResponse,
  TextFileResponse,
  ThreadLogResponse,
  ThreadReviewOriginalResponse,
  ThreadReviewResponse,
} from "../../src/protocol/api.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { MetadataEntry } from "../../src/protocol/types.ts";
import * as chat from "../../src/server/chatHandler.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { historyVersions } from "../../src/server/history.ts";
import { createSpaceApiRoutes, type SpaceApp } from "../../src/server/routes.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { keepChatImage, runChatTurn } from "../../src/server/threads.ts";
import { agentSnapshots } from "../../src/server/workArea/agentImages.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import { openSandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { openThreadSandbox } from "../../src/server/workArea/threadSandbox.ts";
import { avif, decoded } from "../support/avif.ts";
import { isolateConfig, tempDir, tempSpace, trustSpace } from "../support/isolation.ts";
import { giveSpaceLibraries } from "../support/libraries.ts";
import { canLockFolders, lockedFolder } from "../support/lockedFolder.ts";
import { verifyMultiFileReview } from "../support/multiFileReview.ts";
import { testStep } from "../support/workAreaFixtures.ts";

const A = "a".repeat(32);
const B = "b".repeat(32);
const note = "Notes/Cast.md";
const title = async () => undefined;
beforeEach(() => {
  isolateConfig();
});
afterEach(() => {
  vi.restoreAllMocks();
});

function fixture() {
  const root = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), root);
  assert(spaceId);
  for (const dir of ["Notes", "Other"]) {
    mkdirSync(path.join(root, dir));
    writeFileSync(path.join(root, dir, "AGENTS.md"), "---\npragma:\n---\n");
  }
  writeFileSync(path.join(root, note), "Mara");
  const mount = (editorSandbox = true, ownMachine = true) =>
    createSpaceApiRoutes(root, undefined, { editorSandbox, ownMachine, changes: { version: () => "stable" } });
  const start = (id = A, scope = "Notes") =>
    runChatTurn(root, { thread: id, scope, message: "Revise" }, async () => ({ reply: "Ready" }), {
      title,
      sandboxId: "default",
    });
  return { root, spaceId, mount, app: mount(), start };
}

function post(app: SpaceApp, route: string, body: unknown, method = "POST") {
  return app.request(`/api/${route}`, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}
async function get<T>(app: SpaceApp, route: string): Promise<T> {
  const response = await app.request(`/api/${route}`);
  expect(response.status, route).toBe(200);
  return response.json();
}
const details = (app: SpaceApp, id = A) => get<ThreadReviewResponse>(app, `threads/review?id=${id}`);
const ask = (app: SpaceApp, id = A, scope = "Notes") =>
  post(app, "chat", { thread: id, scope, message: "Rename Mara" });
const shownOutside = ({ changes }: ThreadReviewResponse) =>
  changes.flatMap(({ path, outside }) => (outside === undefined ? [] : [path]));
// As the app decides: what it showed as outside the thread's folders goes along.
const decide = (app: SpaceApp, review: ThreadReviewResponse, action: "keep" | "discard") => {
  const { id, setId, version } = review;
  return post(app, "threads/review", { id, setId, version, action, outside: shownOutside(review) });
};
const read = (app: SpaceApp, name = note) => get<TextFileResponse>(app, `file?path=${encodeURIComponent(name)}`);

function model(run: (tools: ToolSet) => Promise<void>, reply = "Changes ready for review.") {
  return vi.spyOn(chat, "runChat").mockImplementation(async (root, _shown, _history, message, _model, options) => {
    assert(options?.sandbox);
    return options.sandbox.run({ message, mode: options.mode ?? "suggesting" }, async ({ tools, consult }) => {
      // Answers with the file's text alone, as the thread may see it.
      const read_space_file = tool({
        inputSchema: z.object({ path: z.string() }),
        execute: ({ path }) =>
          consult(async () => {
            const content = await contentFiles.readText(contentFiles.path(root, path));
            return { text: content, whole: { path, content } };
          }),
      });
      await run({ ...tools, read_space_file });
      return { reply };
    });
  });
}
async function invoke(tools: ToolSet, name: string, args: Record<string, string>) {
  const execute = tools[name]?.execute as Tool<Record<string, string>, string>["execute"];
  assert(execute);
  const output = await execute(args, { toolCallId: "provider", messages: [], context: undefined });
  assert(typeof output === "string");
  return output;
}
async function edit(tools: ToolSet, name = note, text = "Mira") {
  await invoke(tools, "read_space_file", { path: name });
  expect(await invoke(tools, "propose_edit_file", { path: name, newContent: text })).toContain("Staged");
}

const flowPath = "Notes/Story.flow.html";
const tablePath = "Notes/Cast.table.html";
const table = (id: string, metadata?: MetadataEntry[]) =>
  serializeTableFile({
    version: "1.0",
    metadata,
    columns: [{ id, type: "text", label: id }],
    rows: [],
  });
const flow = (type: string, config: Record<string, unknown>) =>
  serializeFlowFile({
    version: "1.0",
    name: "Story",
    graph: { nodes: [{ id: "one", type, config, position: { x: 0, y: 0 } }], edges: [] },
  });

describe("the built-in thread sandbox", () => {
  it("derives Flow pins from a staged Table and keeps both files in one review", async () => {
    const { app, root, mount } = fixture();
    model(async (tools) => {
      const create = (path: string, content: string) => invoke(tools, "propose_create_document", { path, content });
      expect(await create(tablePath, table("name"))).toContain("Staged");
      expect(await create(flowPath, flow("makeObject", { tablePath: "Cast.table.html" }))).toContain("Staged");
    });
    expect((await ask(app)).status).toBe(200);
    const review = await details(app);
    expect(review.changes.map((change) => change.path)).toEqual([tablePath, flowPath]);
    const proposed = review.changes[1].after;
    assert(proposed);
    expect(parseFlowFile(proposed)?.graph.nodes[0].config.columns).toMatchObject([{ id: "name" }]);
    expect(existsSync(path.join(root, flowPath))).toBe(false);
    expect((await decide(mount(), review, "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, flowPath), "utf8")).toBe(proposed);
  });

  it("refuses invalid graphs, and dependencies that are private or gone, without consulting the disk as a fallback", async () => {
    const { app, root } = fixture();
    const secret = table("secretField", [{ key: "visibility", values: ["private"] }]);
    writeFileSync(path.join(root, "Other/Cast.table.html"), secret);
    writeFileSync(path.join(root, "Notes/Private.md"), "---\nvisibility: private\n---\nsecret");
    model(async (tools) => {
      for (const content of [
        '<html data-format="flow"></html>',
        flow("prompt", {}).replace('"id": "one"', '"id": ""'),
        flow("notAType", {}),
        flow("applet", { appletPath: "app.applet.html" }),
        flow("makeObject", { tablePath: "../Other/Cast.table.html" }),
        flow("loadNote", { notePath: "Private.md" }),
        flow("generateVideo", { outputFolderPath: "../Gone" }),
        flow("generateVideo", { outputFolderPath: "Cast.md" }),
      ]) {
        const result = await invoke(tools, "propose_create_document", { path: flowPath, content });
        expect(result).toContain("invalid");
        expect(result).not.toContain("secretField");
      }
    });
    expect((await ask(app)).status).toBe(200);
    expect((await details(app)).changes).toEqual([]);
  });

  it("lets a Flow outside the thread's folder write there, and one inside it only within", async () => {
    const { app, root } = fixture();
    for (const folder of ["Notes/Clips", "Other/Clips"]) mkdirSync(path.join(root, folder));
    const clips = (outputFolderPath: string) => flow("generateVideo", { outputFolderPath });
    const outside = "Other/Story.flow.html";
    model(async (tools) => {
      const create = (path: string, content: string) => invoke(tools, "propose_create_document", { path, content });
      expect(await create(flowPath, clips("../Other/Clips"))).toContain("invalid");
      expect(await create(flowPath, clips("Clips"))).toContain("Staged");
      expect(await create(outside, clips("Clips"))).toContain("Staged");
    });
    expect((await ask(app)).status).toBe(200);
    const review = await details(app);
    expect(shownOutside(review)).toEqual([outside]);
    expect((await decide(app, review, "keep")).status).toBe(204);
    for (const name of [flowPath, outside]) expect(existsSync(path.join(root, name)), name).toBe(true);
  });

  // The second Table sits outside the thread's folder, where the assistant
  // reads and never changes anything.
  it.each(["Notes/Cast.table.html", "Other/Cast.table.html"])(
    "brings a Flow that takes its pins from %s up to date at Keep, for the user to look at again",
    async (tablePath) => {
      const { app, root } = fixture();
      const source = flow("prompt", { text: "before" });
      writeFileSync(path.join(root, flowPath), source);
      writeFileSync(path.join(root, tablePath), table("name"));
      const named = path.relative("Notes", tablePath);
      model((tools) => edit(tools, flowPath, flow("makeObject", { tablePath: named })));
      expect((await ask(app)).status).toBe(200);
      const stale = await details(app);
      writeFileSync(path.join(root, tablePath), table("different"));
      const refused = await decide(app, stale, "keep");
      expect(refused.status).toBe(409);
      expect(await refused.text()).toContain("the Flow was brought up to date");
      expect(readFileSync(path.join(root, flowPath), "utf8")).toBe(source);
      // What it says now is a later version, which no screen has shown.
      expect((await decide(app, stale, "keep")).status).toBe(409);
      expect((await decide(app, await details(app), "keep")).status).toBe(204);
      const kept = parseFlowFile(readFileSync(path.join(root, flowPath), "utf8"));
      expect(kept?.graph.nodes[0].config.columns).toMatchObject([{ id: "different" }]);
    },
  );

  it("refuses to keep a Flow whose Table is gone, and says so", async () => {
    const { app, root } = fixture();
    writeFileSync(path.join(root, tablePath), table("name"));
    model(async (tools) => {
      const made = flow("makeObject", { tablePath: "Cast.table.html" });
      await invoke(tools, "propose_create_document", { path: flowPath, content: made });
    });
    expect((await ask(app)).status).toBe(200);
    rmSync(path.join(root, tablePath));
    const refused = await decide(app, await details(app), "keep");
    expect(refused.status).toBe(409);
    expect(await refused.text()).toContain("“Story.flow.html” no longer fits the files it uses");
    expect((await decide(app, await details(app), "discard")).status).toBe(204);
  });

  it("keeps a whole project in new folders at once, an empty one among them", async () => {
    const { app, root } = fixture();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    const applet = "<p>Dials</p>";
    model(async (tools) => {
      for (const [name, content] of Object.entries({
        "Notes/Film/Stills/": undefined,
        "Notes/Film/Art/Logo.svg": svg,
        "Notes/Film/Dials.applet.html": applet,
        "Notes/Film/Cast.table.html": table("name"),
        "Notes/Film/Story.flow.html": flow("makeObject", { tablePath: "Cast.table.html" }),
      })) {
        const said = await invoke(tools, "propose_create_document", { path: name, ...(content && { content }) });
        expect(said).toContain("Staged");
      }
    });
    expect((await ask(app)).status).toBe(200);
    const review = await details(app);
    expect(review.changes.map(({ path, kind }) => [path, kind])).toEqual([
      ["Notes/Film/Stills", "folder"],
      ["Notes/Film/Art/Logo.svg", "create"],
      ["Notes/Film/Dials.applet.html", "create"],
      ["Notes/Film/Cast.table.html", "create"],
      ["Notes/Film/Story.flow.html", "create"],
    ]);
    expect(review.changes[1].after).toBe(svg);
    expect(review.changes[2].after).toBe(applet);
    expect(existsSync(path.join(root, "Notes/Film"))).toBe(false);
    expect((await decide(app, review, "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, "Notes/Film/Art/Logo.svg"), "utf8")).toBe(svg);
    expect(existsSync(path.join(root, "Notes/Film/Stills"))).toBe(true);
  });

  it("uses one index for distinct views and refuses stale thread actions in either direction", async () => {
    const { root, spaceId, app, start, mount } = fixture();
    const ordinary = mount(false);
    await start();
    await runChatTurn(root, { thread: B, scope: "", message: "Original" }, async () => ({ reply: "Hello" }), { title });
    await threadStore().append(spaceId, "c".repeat(32), [
      { type: "created", scope: "", at: 1, sandboxId: "other", agent: "claude-code" },
      { type: "asked", text: "Elsewhere", at: 2 },
    ]);
    for (const [view, own, other] of [
      [app, A, B],
      [ordinary, B, A],
    ] as const) {
      const before = await threadStore().read(spaceId, other);
      const name = await threadStore().addImage(spaceId, other, "scene", {
        mediaType: "image/png",
        data: Buffer.from("picture"),
      });
      expect(await get(view, "threads")).toMatchObject({ threads: [{ id: own }] });
      expect(await get(view, `threads/open?id=${own}`)).toMatchObject({ thread: { id: own } });
      expect((await view.request(`/api/threads/open?id=${other}`)).status).toBe(404);
      const image = `/api/threads/images?id=${other}&name=${encodeURIComponent(name)}`;
      expect((await view.request(image)).status).toBe(404);
      expect((await (view === app ? ordinary : app).request(image)).status).toBe(200);
      const upload = await view.request(`/api/threads/files?id=${other}&name=extra.md`, {
        method: "POST",
        body: "file",
      });
      expect(upload.ok).toBe(false);
      expect(await threadStore().readFile(spaceId, other, "extra.md")).toBeUndefined();
      for (const [what, body] of [
        ["rename", { title: "Changed" }],
        ["record", { note: "Changed" }],
        ["allow", { folder: "Other", allow: true }],
        ["close", { closed: true }],
        ["delete", {}],
      ] as const) {
        expect((await post(view, `threads/${what}`, { id: other, ...body })).status, what).toBe(404);
      }
      expect(await threadStore().read(spaceId, other)).toEqual(before);
    }
  });

  it("binds a fresh ID to only one view when two built-in turns race", async () => {
    const { spaceId } = fixture();
    const start = (sandboxId?: string) =>
      threadStore().append(spaceId, A, [{ type: "created", at: 1, scope: "", sandboxId }]);
    const results = await Promise.allSettled([start(), start("default")]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({ reason: { code: "conflict" } });
    expect(await threadStore().read(spaceId, A)).toHaveLength(1);
  });

  it("can discard, ask again and keep after a download outside the thread adds a Windows sidecar", async () => {
    const { root, app } = fixture();
    model(async (tools) => edit(tools));
    expect((await ask(app)).status).toBe(200);
    const pending = await details(app);

    // Windows treats the colon as a stream separator. Simulate the directory
    // listing from a checkout where the sidecar is a separate file.
    const other = path.join(root, "Other");
    const names = contentFiles.namesSync;
    vi.spyOn(contentFiles, "namesSync").mockImplementation((dir) =>
      dir === other ? [...names(dir), "Slide.png:Zone.Identifier"] : names(dir),
    );
    expect((await decide(app, pending, "discard")).status).toBe(204);
    expect((await read(app)).content).toBe("Mara");
    expect((await ask(app)).status).toBe(200);
    expect((await decide(app, await details(app), "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mira");
  });

  it("passes the same multi-file review as external agents across a remount", async () => {
    const { root, app, mount } = fixture();
    const initial = model(async (tools) => edit(tools));
    expect((await ask(app)).status).toBe(200);
    initial.mockRestore();
    for (const start of [true, false]) {
      await verifyMultiFileReview(root, start, mount(), A, async (paths, viewing, submit) => {
        const turn = model(
          async (tools) => {
            expect(!!tools.propose_edit_file).toBe(!viewing);
            for (const path of paths) {
              const content = await invoke(tools, "read_space_file", { path });
              if (viewing) {
                if (path === "Scene.fountain") expect(content).toBe("Mira leaves first.");
              } else {
                const newContent = content.replaceAll("Mara", "Mira");
                expect(await invoke(tools, "propose_edit_file", { path, newContent })).toContain("Staged");
              }
            }
          },
          viewing ? "Confirmed." : "Ready for review.",
        );
        await submit();
        turn.mockRestore();
      });
    }
  });

  it("stages tool calls from successive turns, keeps just one thread after restart and rejects a stale window", async () => {
    const { root, app, mount } = fixture();
    const create = "Notes/Scene.fountain";
    const other = "Other/B.md";
    let turn = 0;
    model(async (tools) => {
      if (++turn === 1) await edit(tools);
      else {
        const target = turn === 2 ? create : other;
        expect(await invoke(tools, "propose_create_document", { path: target, content: "Mira" })).toContain("Staged");
      }
    });
    const result = await ask(app);
    expect(await result.json()).toEqual({ reply: "Changes ready for review." });
    const stale = await details(app);
    expect(stale.changes).toEqual([{ kind: "edit", path: note, actors: ["assistant"], before: "Mara", after: "Mira" }]);
    expect((await ask(app, A, "")).status).toBe(200);
    expect((await ask(app, B, "Other")).status).toBe(200);
    const poll = await get<SpaceChangesResponse>(app, "space/changes");
    expect(poll.reviews).toMatchObject([
      {
        id: A,
        changes: [
          { path: note, kind: "edit" },
          { path: create, kind: "create" },
        ],
      },
      { id: B, changes: [{ path: other, kind: "create" }] },
    ]);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mara");
    expect(existsSync(path.join(root, create))).toBe(false);
    expect((await decide(app, stale, "keep")).status).toBe(409);
    const restarted = mount();
    const review = await details(restarted);
    expect(review.setId).toBe(stale.setId);
    expect(review.version).toBeGreaterThan(stale.version);
    expect((await decide(restarted, review, "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mira");
    expect(readFileSync(path.join(root, create), "utf8")).toBe("Mira");
    expect((await historyVersions(root, note))[0].source).toBe("assistant");
    expect((await details(restarted)).changes).toEqual([]);
    expect((await decide(app, review, "discard")).status).toBe(409);
    expect((await read(app, other)).content).toBe("Mira");
    expect(existsSync(path.join(root, other))).toBe(false);
  });

  it.each(["keep", "discard"] as const)(
    "refuses to %s from another window until the assistant has finished its turn",
    async (action) => {
      const { app, root, mount } = fixture();
      const other = mount();
      const scene = "Notes/Scene.fountain";
      writeFileSync(path.join(root, scene), "Mara");
      model(async (tools) => {
        await edit(tools);
        const refused = await decide(other, await details(other), action);
        expect([refused.status, await refused.text()]).toEqual([409, "This thread is still answering."]);
        await edit(tools, scene);
      });
      expect((await ask(app)).status).toBe(200);
      const review = await details(other);
      expect(review.changes.map((change) => change.path)).toEqual([note, scene]);
      expect((await decide(other, review, action)).status).toBe(204);
      for (const name of [note, scene])
        expect(readFileSync(path.join(root, name), "utf8")).toBe(action === "keep" ? "Mira" : "Mara");
    },
  );

  it("lets a failed turn's edits be decided, and refuses a turn while another process answers", async () => {
    const { app, root } = fixture();
    model(async (tools) => {
      await edit(tools);
      throw new Error("The provider hung up");
    });
    expect((await ask(app)).status).toBe(500);
    const elsewhere = createEditorSandbox(root);
    assert(elsewhere);
    await elsewhere.withAgentTurn(A, async () => {
      const refused = await ask(app);
      expect([refused.status, await refused.text()]).toEqual([409, "This thread is still answering."]);
    });
    expect((await decide(app, await details(app), "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mira");
  });

  it("marks a question cut off without an answer, but not while something is answering it", async () => {
    const { app, root, spaceId } = fixture();
    model(async () => {});
    expect((await ask(app)).status).toBe(200);
    const open = () => get<ThreadLogResponse>(app, `threads/open?id=${A}`);
    const { entries } = await open();
    expect(JSON.stringify(entries)).not.toContain("interrupted");
    const question = { kind: "asked", text: "Go on" };
    await threadStore().append(spaceId, A, [{ type: "asked", at: Date.now(), text: question.text }]);
    await createEditorSandbox(root)?.withAgentTurn(A, async () => {
      expect(await open()).toMatchObject({ entries: [...entries, question] });
      expect(JSON.stringify(await open())).not.toMatch(/interrupted|agentBusy/);
    });
    expect((await open()).entries).toEqual([...entries, { ...question, interrupted: true }]);
    expect((await ask(app)).status).toBe(200);
    expect((await open()).entries.filter((entry) => "interrupted" in entry)).toHaveLength(1);
  });

  it("serves a pending document as the thread first found it, and says once the space's copy moves on", async () => {
    const { app, root, start } = fixture();
    const added = "Notes/New.md";
    model(async (tools) => {
      await edit(tools);
      expect(await invoke(tools, "propose_create_document", { path: added, content: "Fresh" })).toContain("Staged");
    });
    expect((await ask(app)).status).toBe(200);
    const { setId } = await details(app);
    const route = (name: string, id = A) => `threads/review/original?id=${id}&path=${encodeURIComponent(name)}`;
    const original = (name: string) => get<ThreadReviewOriginalResponse>(app, route(name));
    expect(await original(note)).toEqual({ setId, text: "Mara", outdated: false });
    expect(await original(added)).toEqual({ setId, text: null, outdated: false });

    // A manual edit of the pending page leaves its original as it was.
    const { revision } = await read(app);
    const edited = { content: "Mira!", baseRevision: revision };
    expect((await post(app, `file?path=${encodeURIComponent(note)}`, edited, "PUT")).status).toBe(200);
    expect(await original(note)).toEqual({ setId, text: "Mara", outdated: false });

    writeFileSync(path.join(root, note), "Maura");
    writeFileSync(path.join(root, added), "Taken");
    expect(await original(note)).toEqual({ setId, text: "Mara", outdated: true });
    expect(await original(added)).toEqual({ setId, text: null, outdated: true });

    await start(B);
    for (const [asked, status] of [
      [route("Notes/AGENTS.md"), 404],
      [route("../secret.md"), 404],
      [route(note, B), 404],
      [route(note, "c".repeat(32)), 404],
      [`threads/review/original?id=${A}`, 400],
    ] as const) {
      expect((await app.request(`/api/${asked}`)).status, asked).toBe(status);
    }
    expect((await decide(app, await details(app), "discard")).status).toBe(204);
    expect((await app.request(`/api/${route(note)}`)).status).toBe(404);
  });

  it.skipIf(!canLockFolders)("says which folder stopped a Keep and lets the same review be kept later", async () => {
    const { app, root } = fixture();
    model(async (tools) => edit(tools));
    await ask(app);
    const review = await details(app);
    const folder = path.join(root, "Notes");
    chmodSync(folder, 0o555);
    onTestFinished(() => chmodSync(folder, 0o755));
    const refused = await decide(app, review, "keep");
    expect([refused.status, await refused.text()]).toEqual([409, 'Can\'t write in "Notes"']);
    expect(await details(app)).toEqual(review);
    expect((await read(app)).content).toBe("Mira");
    chmodSync(folder, 0o755);
    expect((await decide(app, review, "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mira");
  });

  it.each(["discard", "keep"] as const)(
    "reads on after an interrupted Keep and takes %s from its review",
    async (action) => {
      const { app, root, spaceId, start } = fixture();
      model(async (tools) => edit(tools));
      await ask(app);
      await start(B);
      const review = await details(app);
      const backend = await openSandboxBackend({
        spaceRoot: root,
        spaceId,
        onBoundary(name) {
          if (name === "intent") throw new Error("stopped");
        },
      });
      const pending = backend.pendingReview(A);
      assert(pending);
      await expect(backend.decide(pending, "keep", () => undefined)).rejects.toThrow("stopped");
      // The write can land before the log says so.
      writeFileSync(path.join(root, note), "Mira");
      for (const route of ["space/tree", "space/changes", "threads", `threads/open?id=${B}`]) await get(app, route);
      expect(await details(app)).toEqual(review);
      const original = `threads/review/original?id=${A}&path=${encodeURIComponent(note)}`;
      expect(await get<ThreadReviewOriginalResponse>(app, original)).toMatchObject({ text: "Mara", outdated: false });
      const { revision } = await read(app);
      const save = await post(app, `file?path=${note}`, { content: "Mina", baseRevision: revision }, "PUT");
      expect([save.status, await save.text()]).toEqual([409, expect.stringContaining("Keep was interrupted")]);
      expect((await post(app, "file?path=Notes/Other.md", { content: "typed" }, "PUT")).status).toBe(200);
      expect((await decide(app, review, action)).status).toBe(204);
      expect(readFileSync(path.join(root, note), "utf8")).toBe(action === "keep" ? "Mira" : "Mara");
      expect(await details(app)).toMatchObject({ changes: [] });
      expect(await historyVersions(root, note)).toHaveLength(action === "keep" ? 1 : 0);
    },
  );

  it("reads a space restored from a copy, both in the running server and after a restart", async () => {
    const { app, root, mount } = fixture();
    model(async (tools) => edit(tools));
    await ask(app);
    const review = await details(app);
    renameSync(root, `${root}-old`);
    onTestFinished(() => rmSync(`${root}-old`, { recursive: true, force: true }));
    cpSync(`${root}-old`, root, { recursive: true });
    for (const running of [app, mount()]) {
      await get(running, "space/tree");
      expect((await read(running)).content).toBe("Mira");
      expect(await details(running)).toEqual(review);
    }
    expect((await decide(app, review, "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mira");
    await get(mount(), "space/tree");
  });

  it("retains manual versions on Discard and restricts each download to its original thread", async () => {
    const { app, mount, root, start } = fixture();
    await start(B);
    model(async (tools) => edit(tools));
    expect((await ask(app)).status).toBe(200);
    const earlier = await details(app);
    const { revision } = await read(app);
    const saved = await post(app, `file?path=${note}`, { content: "My Mira", baseRevision: revision }, "PUT");
    expect(saved.status).toBe(200);
    expect((await decide(app, earlier, "discard")).status).toBe(409);
    const latest = await details(app);
    const step = { setId: latest.setId, previous: earlier.version, version: latest.version };
    expect(await saved.json()).toMatchObject({ review: step });
    expect(latest.changes[0]).toMatchObject({ actors: ["assistant", "user"], after: "My Mira" });
    writeFileSync(path.join(root, note), "Outside edit");
    expect((await decide(app, latest, "keep")).status).toBe(409);
    expect((await decide(app, latest, "discard")).status).toBe(204);
    const reopened = mount();
    expect((await read(reopened)).content).toBe("Outside edit");
    const recovered = await details(reopened);
    expect(recovered).toMatchObject({ recoveries: 1, changes: [], recovered: [{ text: "My Mira", path: note }] });
    const copy = (id: string) =>
      reopened.request(`/api/threads/recovery?id=${id}&revision=${recovered.recovered[0].revision}`);
    expect((await copy(B)).status).toBe(404);
    const response = await copy(A);
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(await response.text()).toBe("My Mira");
    expect((await post(reopened, "threads/delete", { id: A })).status).toBe(409);
  });

  it.skipIf(!canLockFolders)("says when it can't read its own folder, without giving its place away", async () => {
    const { app, spaceId } = fixture();
    model(async (tools) => edit(tools));
    await ask(app);
    const folder = path.join(globalSpaceStorageDir(spaceId), "waiting");
    await lockedFolder(folder, async () => {
      const response = await app.request(`/api/threads/review?id=${A}`);
      expect(response.status).toBe(500);
      expect(await response.text()).toBe("Pragma has no permission to use the folder where it keeps pending changes");
    });
    expect((await details(app)).changes).toHaveLength(1);
  });

  it("deletes the recovered edits a review named, then lets the thread go", async () => {
    const { app, mount, start } = fixture();
    await start(B);
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => void vi.useRealTimers());
    const save = async (content: string) => {
      const { revision } = await read(app);
      const response = await post(app, `file?path=${note}`, { content, baseRevision: revision }, "PUT");
      expect(response.status).toBe(200);
    };
    // The second review ends on the text the first one's recovered edit holds.
    for (const saves of [
      ["First", "My Mira"],
      ["My Mira", "Last"],
    ]) {
      model(async (tools) => edit(tools));
      expect((await ask(app)).status).toBe(200);
      for (const text of saves) await save(text);
      if (saves[1] === "My Mira") expect((await decide(app, await details(app), "discard")).status).toBe(204);
    }
    const { recovered, setId } = await details(app);
    expect(recovered).toMatchObject([{ text: "My Mira" }]);
    expect(setId).toBeDefined();
    const [{ revision }] = recovered;
    const remove = (revisions: unknown, id: unknown = A) => post(app, "threads/recovery/delete", { id, revisions });
    for (const body of [[], [""], "all"]) expect((await remove(body)).status).toBe(400);
    expect((await remove([revision], "guess")).status).toBe(400);
    expect((await remove([revision], "c".repeat(32))).status).toBe(404);
    expect((await remove([revision], B)).status).toBe(409);
    expect((await remove([revision, "another"])).status).toBe(409);
    expect((await details(app)).recovered).toHaveLength(1);
    expect((await remove([revision])).status).toBe(204);
    expect((await remove([revision])).status).toBe(409);

    // The open review is untouched, down to the version a decision names.
    vi.advanceTimersByTime(61_000);
    const reopened = mount();
    const review = await details(reopened);
    expect(review).toMatchObject({ setId, recovered: [], recoveries: 0, changes: [{ after: "Last" }] });
    expect((await decide(reopened, review, "discard")).status).toBe(204);
    const [last] = (await details(reopened)).recovered;
    expect(last.text).toBe("Last");
    expect((await remove([last.revision])).status).toBe(204);
    expect((await get<SpaceChangesResponse>(reopened, "space/changes")).reviews).toEqual([]);
    expect((await post(reopened, "threads/delete", { id: A })).status).toBe(204);
  });

  it("keeps a change outside the thread's folders once, only as one shown that way, and lets it change no more", async () => {
    const { app, root, start } = fixture();
    await start();
    const allow = (allow: boolean) => post(app, "threads/allow", { id: A, folder: "Other", allow });
    const create = (name: string) =>
      model(async (tools) => {
        const made = await invoke(tools, "propose_create_document", { path: name, content: "Draft" });
        expect(made).toContain("Staged");
        expect(made.includes("outside the folders this thread changes"), name).toBe(name.startsWith("Other/"));
      });
    create("Other/Copy.md");
    // The thread's own scope decides, not the one the request names.
    expect((await ask(app, A, "")).status).toBe(200);
    const outside = await details(app);
    expect(outside.changes).toMatchObject([{ path: "Other/Copy.md", outside: "Other" }]);

    // Allowing the folder decides nothing, and leaves the version alone.
    expect((await allow(true)).status).toBe(200);
    const allowed = await details(app);
    expect(allowed).toMatchObject({ setId: outside.setId, version: outside.version });
    expect(allowed.changes[0]).not.toHaveProperty("outside");
    expect((await allow(false)).status).toBe(200);
    const refused = await decide(app, allowed, "keep");
    expect([refused.status, await refused.text()]).toEqual([
      409,
      "What this thread can change is different now. Review its changes again.",
    ]);
    expect(existsSync(path.join(root, "Other", "Copy.md"))).toBe(false);
    expect((await decide(app, await details(app), "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, "Other", "Copy.md"), "utf8")).toBe("Draft");

    // Kept once: the next change there is outside again.
    create("Other/Next.md");
    expect((await ask(app)).status).toBe(200);
    const next = await details(app);
    expect(next.changes).toMatchObject([{ path: "Other/Next.md", outside: "Other" }]);
    // Discarding takes no word of where the changes are.
    expect((await decide(app, { ...next, changes: [] }, "discard")).status).toBe(204);
    expect((await details(app)).changes).toEqual([]);
  });

  it("says where each waiting change falls, and still discards them once the thread's folder is gone", async () => {
    const { app, root, start } = fixture();
    mkdirSync(path.join(root, "Notes", "Act"));
    writeFileSync(path.join(root, "Notes", "Act", "AGENTS.md"), "---\npragma:\n---\n");
    await start(A, "Notes/Act");
    const places = { "Loose.md": "", "Notes/Up.md": "Notes", "Notes/Act/In.md": undefined, "Other/AGENTS.md": "Other" };
    model(async (tools) => {
      for (const name of Object.keys(places)) {
        if (name === "Other/AGENTS.md") {
          await invoke(tools, "read_space_file", { path: name });
          const edit = { path: name, newContent: "---\npragma:\n---\nBe brief.\n" };
          expect(await invoke(tools, "propose_edit_file", edit)).toContain("changes instructions");
        } else expect(await invoke(tools, "propose_create_document", { path: name, content: "x" })).toContain("Staged");
      }
    });
    expect((await ask(app, A, "Notes/Act")).status).toBe(200);
    const review = await details(app);
    expect(Object.fromEntries(review.changes.map((change) => [change.path, change.outside]))).toEqual(places);
    renameSync(path.join(root, "Notes", "Act"), path.join(root, "Notes", "Gone"));
    const gone = await details(app);
    expect(gone.changes.map((change) => change.path).toSorted()).toEqual(Object.keys(places).toSorted());
    expect(gone.changes.every((change) => change.outside === undefined)).toBe(true);
    expect((await decide(app, review, "keep")).status).not.toBe(204);
    expect((await decide(app, gone, "discard")).status).toBe(204);
    expect(existsSync(path.join(root, "Loose.md"))).toBe(false);
  });

  describe("a skill with a change waiting", () => {
    const skill = ".agents/skills/review/SKILL.md";
    const text = (name: string, steps: string) => `---\nname: ${name}\ndescription: Reviews a draft.\n---\n${steps}\n`;
    const at = (route: string) => `space/skills${route}`;
    const fileAt = (address: string) => at(`/file?address=${encodeURIComponent(address)}`);

    async function waiting() {
      const fixed = fixture();
      const { app, root, start } = fixed;
      trustSpace(root);
      mkdirSync(path.join(root, path.dirname(skill)), { recursive: true });
      writeFileSync(path.join(root, skill), text("review", "Quokka."));
      await start();
      model(async (tools) => {
        await edit(tools, skill, text("review", "Numbat."));
        const made = { path: ".agents/skills/plan/SKILL.md", content: text("plan", "Plan.") };
        expect(await invoke(tools, "propose_create_document", made)).toContain("Staged");
      });
      expect((await ask(app)).status).toBe(200);
      return fixed;
    }

    it("shows it in the Skills list and its tab, whose save joins the thread", async () => {
      const { app, root } = await waiting();
      const { skills, version } = await get<SkillsResponse>(app, at(""));
      expect(skills.map(({ folder, problems }) => [folder, problems])).toEqual([
        ["plan", []],
        ["review", []],
      ]);
      const shown = await get<SkillFileResponse>(app, fileAt(skill));
      expect(shown.content).toContain("Numbat.");
      const changes = await get<SpaceChangesResponse>(app, `space/changes?skills&file=${encodeURIComponent(skill)}`);
      expect(changes.files).toEqual({ [skill]: shown.revision });
      expect(changes.skills).toBe(version);

      const save = (content: string, baseRevision: string) =>
        post(app, fileAt(skill), { content, baseRevision }, "PUT");
      expect((await save("lost", "guess")).status).toBe(409);
      const saved = await save(text("review", "By hand."), shown.revision);
      expect(saved.status).toBe(200);
      const { revision, review } = (await saved.json()) as PutFileResponse;
      expect((await get<SkillFileResponse>(app, fileAt(skill))).revision).toBe(revision);
      const thread = await details(app);
      expect(review?.version).toBe(thread.version);
      expect(thread.changes.find((change) => change.path === skill)).toMatchObject({
        actors: ["assistant", "user"],
        after: text("review", "By hand."),
      });
      expect(thread.changes.some((change) => change.outside !== undefined)).toBe(false);
      expect(readFileSync(path.join(root, skill), "utf8")).toContain("Quokka.");
      expect((await decide(app, thread, "keep")).status).toBe(204);
      expect(readFileSync(path.join(root, skill), "utf8")).toContain("By hand.");
      expect(readFileSync(path.join(root, ".agents/skills/plan/SKILL.md"), "utf8")).toContain("Plan.");
      expect((await get<SkillFileResponse>(app, fileAt(skill))).content).toContain("By hand.");
    });

    it("lets nothing else move, replace or remove it, and leaves the other skills alone", async () => {
      const { app, root } = await waiting();
      const before = readFileSync(path.join(root, skill), "utf8");
      const content = Buffer.from(text("review", "Imported.")).toString("base64");
      const tried = {
        "rename from": post(app, at("/rename"), { from: "review", to: "proof" }),
        "rename to": post(app, at("/rename"), { from: "review", to: "plan" }),
        delete: post(app, at("/delete"), { folder: "review" }),
        create: post(app, at(""), { name: "plan", description: "Mine." }),
        import: post(app, at("/import"), { name: "plan", files: [{ path: "SKILL.md", content }] }),
        "new file": post(app, fileAt(skill), { content: "Mine." }),
        "new skill file": post(app, fileAt(".agents/skills/plan/SKILL.md"), { content: text("plan", "Mine.") }),
        adopt: post(app, at("/adopt"), { from: "Other", name: "plan" }),
        restore: post(app, at("/restore"), { entry: "gone", name: "plan" }),
      };
      for (const [what, response] of Object.entries(tried)) expect((await response).status, what).toBe(409);
      expect(readFileSync(path.join(root, skill), "utf8")).toBe(before);
      expect(existsSync(path.join(root, ".agents/skills/plan"))).toBe(false);

      expect((await post(app, at(""), { name: "cast", description: "Mine." })).status).toBe(200);
      expect((await post(app, at("/rename"), { from: "cast", to: "extras" })).status).toBe(204);
      expect((await post(app, at("/delete"), { folder: "extras" })).status).toBe(204);
      expect((await decide(app, await details(app), "discard")).status).toBe(204);
      expect((await get<SkillsResponse>(app, at(""))).skills.map(({ folder }) => folder)).toEqual(["review"]);
      expect((await post(app, at("/rename"), { from: "review", to: "proof" })).status).toBe(204);
    });

    it("can't be kept once the space isn't trusted", async () => {
      const { app, root } = await waiting();
      const review = await details(app);
      trustSpace(root, false);
      const refused = await decide(app, review, "keep");
      expect([refused.status, await refused.text()]).toEqual([
        403,
        "This space isn't trusted, so its skills can't change from a thread.",
      ]);
      expect(readFileSync(path.join(root, skill), "utf8")).toContain("Quokka.");
      expect((await decide(app, review, "discard")).status).toBe(204);
    });
  });

  it("offers decisions only to a local sandbox host and never accepts path subsets or guessed bindings", async () => {
    const { app, mount, root, start } = fixture();
    const ordinary = mount(false);
    await runChatTurn(root, { thread: B, scope: "", message: "Original" }, async () => ({ reply: "Hello" }), { title });
    await start();
    for (const other of [ordinary, mount(true, false)]) {
      expect((await other.request(`/api/threads/review?id=${A}`)).status).toBe(404);
      expect((await post(other, "threads/review", {})).status).toBe(404);
      expect(await get(other, "space/changes")).toEqual({
        space: "stable",
        textDefault: null,
        textDefaultEffort: null,
      });
    }
    expect((await ask(app, B)).status).toBe(409);
    expect((await ask(ordinary, A)).status).toBe(409);
    expect((await app.request(`/api/threads/review?id=${B}`)).status).toBe(404);
    const decision = { id: A, setId: "guessed", version: 1, action: "keep", outside: [] };
    expect((await post(app, "threads/review", decision)).status).toBe(409);
    for (const body of [
      { ...decision, paths: [note] },
      { ...decision, sandboxId: "alternate" },
      { ...decision, action: "merge" },
      { ...decision, version: 0 },
      { ...decision, outside: undefined },
      { ...decision, outside: note },
    ])
      expect((await post(app, "threads/review", body)).status).toBe(400);
  });

  it("lets the built-in assistant read everything open to it, and any other agent the thread's folders alone", async () => {
    const { root, spaceId } = fixture();
    const host = createEditorSandbox(root);
    assert(host);
    const [open, shut] = [tempDir("pragma-library-open-"), tempDir("pragma-library-shut-")];
    giveSpaceLibraries(globalConfigDir(), root, [
      { id: "open", label: "Open", path: open, access: "read-write", assistant: "read-only" },
      { id: "shut", label: "Shut", path: shut, access: "read-write" },
    ]);
    const agents = [undefined, "claude-code", `codex-account:${"0".repeat(64)}`, "an-agent-made-later"];
    for (const [at, agent] of agents.entries()) {
      const id = String(at).repeat(32);
      await threadStore().append(spaceId, id, [
        { type: "created", at: 1, scope: "Notes", sandboxId: "default", ...(agent && { agent }) },
      ]);
      const { backend, grants } = await openThreadSandbox(root, host, id);
      await backend.refresh();
      expect(grants(), agent).toEqual({ read: agent ? ["Notes"] : ["", "lib:open"], edit: ["Notes"], skills: false });
      for (const trusted of [true, false]) {
        trustSpace(root, trusted);
        await backend.refresh();
        expect(grants()?.skills, `${agent}, trusted ${trusted}`).toBe(trusted && !agent);
      }
    }
  });

  it("keeps what the user attached with the thread, from before its first turn, a waiting document with it", async () => {
    const { app, spaceId } = fixture();
    const waiting = "Notes/Waiting.md";
    const other = model(async (tools) => {
      const created = await invoke(tools, "propose_create_document", { path: waiting, content: "Mira" });
      expect(created).toContain("Staged");
    });
    expect((await ask(app, B)).status).toBe(200);
    other.mockRestore();
    const upload = async (name: string, body: BodyInit) =>
      app.request(`/api/threads/files?id=${A}&name=${name}`, { method: "POST", body });
    const kept = await upload("scene.md", "INT. KITCHEN");
    expect(kept.status).toBe(200);
    expect(await kept.json()).toEqual({ name: "scene.md" });
    const sent = vi.spyOn(chat, "runChat").mockResolvedValue({ reply: "Seen." });
    const attached = [{ path: waiting }, { path: "Notes", folder: true }, { file: "scene.md" }];
    const turn = { thread: A, scope: "Notes", message: "Read these" };
    expect((await post(app, "chat", { ...turn, attached })).status).toBe(200);
    const options = sent.mock.lastCall?.[5];
    expect(options?.attached).toEqual(attached);
    expect(options?.fileText?.("scene.md")).toBe("INT. KITCHEN");
    expect(options?.sandbox).toBeDefined();
    const refused = await post(app, "chat", { ...turn, attached: [{ path: "Notes/Gone.md" }] });
    expect(refused.status).toBe(400);
    expect((await get<ThreadLogResponse>(app, `threads/open?id=${A}`)).entries).toHaveLength(2);
    expect(await threadStore().readFile(spaceId, A, "scene.md", { sandboxId: "other" })).toBeUndefined();
  });

  it("rejects image references before sending anything to a provider", async () => {
    const { app, start, mount } = fixture();
    await start();
    const request = { id: A, card: "image", prompt: "Frame", references: [{ pin: 1, path: "Other/Portrait.png" }] };
    const image = await post(app, "threads/images", request);
    expect(image.status).toBe(400);
    expect(await image.text()).toContain("confirmed prompt only");
    expect((await post(mount(false), "threads/images", request)).status).toBe(409);
  });

  it("rejects an old set ID even with the new set's version and identical edits", async () => {
    const { app, root } = fixture();
    model(async (tools) => edit(tools));
    expect((await ask(app)).status).toBe(200);
    const first = await details(app);
    expect((await decide(app, first, "discard")).status).toBe(204);
    expect((await ask(app)).status).toBe(200);
    const second = await details(app);
    expect(second.changes).toEqual(first.changes);
    expect(second.setId).not.toBe(first.setId);
    expect((await decide(app, { ...first, version: second.version }, "keep")).status).toBe(409);
    expect(await details(app)).toEqual(second);
    expect(readFileSync(path.join(root, note), "utf8")).toBe("Mara");
  });

  it("stages only logged attachments and saves the original after Keep, even when the agent receives WebP", async () => {
    const { app, root, spaceId } = fixture();
    const bytes = await avif();
    const uploads = await agentSnapshots(
      [{ name: "still.avif", data: bytes.toString("base64") }],
      AbortSignal.timeout(5000),
    );
    expect(uploads[0].image.mediaType).toBe("image/webp");
    expect(await decoded(Buffer.from(uploads[0].image.data, "base64"))).toMatchObject({ format: "webp" });
    await runChatTurn(root, { thread: A, scope: "Notes", message: "Describe" }, async () => ({ reply: "Ready" }), {
      title,
      sandboxId: "default",
      agent: "claude-code",
      uploads,
    });
    const save = (image: string, folder = "Notes") => post(app, "threads/images/save", { id: A, image, folder });
    await threadStore().addFile(spaceId, A, "other.avif", bytes, { sandboxId: "default" });
    expect((await save("other.avif")).ok).toBe(false);
    expect((await save("still.avif", "Other")).status).toBe(403);
    expect(await (await save("still.avif")).json()).toEqual({ path: "Notes/still.avif", pending: true });
    expect(existsSync(path.join(root, "Notes/still.avif"))).toBe(false);
    expect((await decide(app, await details(app), "keep")).status).toBe(204);
    expect(readFileSync(path.join(root, "Notes/still.avif"))).toEqual(bytes);
  });

  it("credits a saved picture to the thread, saves it once per set and keeps generated bytes out of the space until review", async () => {
    const { app, root, start, spaceId, mount } = fixture();
    await start();
    const image = await keepChatImage(
      spaceId,
      A,
      { card: "image", model: "test", prompt: "Frame" },
      { mediaType: "image/png", data: new Uint8Array([1, 2, 3]) },
    );
    assert(image);
    const direct = await post(mount(false), "threads/images/save", { id: A, image: image.name, folder: "Notes" });
    expect(direct.status).toBe(409);
    expect(existsSync(path.join(root, "Notes", image.name))).toBe(false);
    const save = (folder: string) => post(app, "threads/images/save", { id: A, image: image.name, folder });
    expect((await save("Other")).status).toBe(403);
    const first = await save("Notes");
    expect(first.status).toBe(200);
    const output = await first.json();
    expect(output).toEqual({ path: `Notes/${image.name}`, pending: true });
    expect(await (await save("Notes")).json()).toEqual(output);
    const review = await details(app);
    expect(review.jobs).toBe(0);
    expect(review.changes).toEqual([{ kind: "create", path: output.path, actors: ["picture"] }]);
    expect(existsSync(path.join(root, output.path))).toBe(false);
    expect((await decide(app, review, "keep")).status).toBe(204);
    expect([...readFileSync(path.join(root, output.path))]).toEqual([1, 2, 3]);
  });

  it("blocks Keep with pending output and rejects a late job after Discard", async () => {
    const { root, spaceId, app, start } = fixture();
    await start();
    const backend = await openSandboxBackend({ spaceRoot: root, spaceId });
    const set = backend.begin(backend.thread(A));
    const job = { set, jobId: "job", step: testStep, inputs: "approved", path: "Notes/Output.png" };
    await backend.reserveJob(job, () => undefined);
    const review = await details(app);
    expect(review.pendingJobs).toEqual([job.path]);
    expect((await decide(app, review, "keep")).status).toBe(409);
    expect((await decide(app, review, "discard")).status).toBe(204);
    await expect(backend.settleJob(job, new Uint8Array([1]), () => undefined)).rejects.toMatchObject({
      code: "closed",
    });
    expect(existsSync(path.join(root, job.path))).toBe(false);
    expect((await threadStore().read(spaceId, A))?.[0]).toMatchObject({ sandboxId: "default" });
  });
});
