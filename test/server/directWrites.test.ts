import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import { assert, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { findSpaceId, loadGlobalConfig, saveGlobalConfig } from "../../src/config/loadConfig.ts";
import type { ChatMode, ChatResponse, HandedWrite, ThreadLogResponse, WrittenChange } from "../../src/protocol/api.ts";
import { capabilityDigest } from "../../src/protocol/flowFile.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { readFrontmatter } from "../../src/protocol/frontmatter.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { contentFiles } from "../../src/server/contentFiles.ts";
import { grantCapability, isCapabilityGranted } from "../../src/server/grants.ts";
import { historyVersions } from "../../src/server/history.ts";
import { readFlowFile } from "../../src/server/readFlowFile.ts";
import { mountFileRoutes } from "../../src/server/routes/file.ts";
import { answerError, type RouteContext } from "../../src/server/routes/shared.ts";
import { mountThreadReviewRoutes } from "../../src/server/routes/threadReview.ts";
import { createSpaceApiRoutes } from "../../src/server/routes.ts";
import { revisionOf } from "../../src/server/spaceFiles.ts";
import { modelHistory, spaceWrites, type ThreadEvent } from "../../src/server/threadLog.ts";
import { threadStore } from "../../src/server/threadStore.ts";
import { runChatTurn } from "../../src/server/threads.ts";
import { type AgentCommand, type CommandResult, createAgentHost } from "../../src/server/workArea/agentHost.ts";
import { documentWriter, undoWrite } from "../../src/server/workArea/directWrites.ts";
import { createEditorSandbox } from "../../src/server/workArea/editorSandbox.ts";
import type { SandboxBackend } from "../../src/server/workArea/sandboxBackend.ts";
import { decideThread, openThreadSandbox } from "../../src/server/workArea/threadSandbox.ts";
import { isolateConfig, tempSpace, trustSpace } from "../support/isolation.ts";
import { rewriteFile } from "../support/rewriteFile.ts";

const A = "a".repeat(32);
const B = "b".repeat(32);
const note = "Notes/Cast.md";
const flowPath = "Notes/Story.flow.html";
const tablePath = "Notes/Cast.table.html";
const title = async () => undefined;

const table = (id: string) =>
  serializeTableFile({ version: "1.0", columns: [{ id, type: "text", label: id }], rows: [] });
const flow = serializeFlowFile({
  version: "1.0",
  graph: {
    nodes: [{ id: "one", type: "makeObject", position: { x: 0, y: 0 }, config: { tablePath: "Cast.table.html" } }],
    edges: [],
  },
});

const read = (target: string): AgentCommand => ({ name: "read_space_file", arguments: { path: target } });
const replace = (target: string, newContent: string): AgentCommand => ({
  name: "propose_edit_file",
  arguments: { path: target, newContent },
});
const change = (target: string, find: string, to: string): AgentCommand => ({
  name: "propose_edits",
  arguments: { path: target, changes: [{ find, replace: to }] },
});
const create = (target: string, content?: string): AgentCommand => ({
  name: "propose_create_document",
  arguments: { path: target, content },
});

const sitePage = "Notes/Site/Page.md";
const siteManifest = JSON.stringify({ id: "site", name: "Site", slug: "site" });
const published =
  "---\nid: doc_1\npushed: 2026-01-03\ncreated: 2026-01-01\nupdated: 2026-01-02\n# kept\ntags: [essay]\n---\n\nLong text\n";
function addSite(root: string, files: Record<string, string>) {
  mkdirSync(path.join(root, "Notes/Site"));
  const site = { "_site.json": siteManifest, ...files };
  for (const [name, content] of Object.entries(site)) writeFileSync(path.join(root, "Notes/Site", name), content);
}
const queueOf = (root: string) => JSON.parse(readFileSync(path.join(root, "Notes/Site/_queue.json"), "utf8"));
const datesOf = (content: string) => readFrontmatter(content).data as { created: string; updated: string };

beforeEach(() => {
  isolateConfig();
});

function fixture() {
  const root = tempSpace();
  const spaceId = findSpaceId(loadGlobalConfig(), root);
  assert(spaceId);
  mkdirSync(path.join(root, "Notes"));
  mkdirSync(path.join(root, "Other"));
  writeFileSync(path.join(root, "Notes", "AGENTS.md"), "---\npragma:\n---\n");
  writeFileSync(path.join(root, note), "Mara");
  const sandbox = createEditorSandbox(root);
  assert(sandbox);
  const host = sandbox;
  const app = createSpaceApiRoutes(root, undefined, { editorSandbox: true, ownMachine: true });
  let turns = 0;

  // One turn, bound as both the built-in agent's and an external one's are.
  async function turn(
    mode: ChatMode,
    script: (invoke: (command: AgentCommand) => Promise<CommandResult>, backend: SandboxBackend) => Promise<void>,
    id = A,
    page?: string,
  ): Promise<ChatResponse> {
    const turnId = String(++turns).padStart(32, "0");
    return host.withAgentTurn(id, () =>
      runChatTurn(
        root,
        { thread: id, turn: turnId, scope: "Notes", message: "Rename Mara", mode },
        async () => {
          const { backend, thread, grants } = await openThreadSandbox(root, host, id);
          const agent = createAgentHost(backend, thread, {
            async run({ invoke }) {
              await script(invoke, backend);
              return { status: "completed" };
            },
          });
          const { signal } = new AbortController();
          const write =
            mode === "editing"
              ? documentWriter({ root, panes: host.panes, backend, thread, turn: turnId, signal, page })
              : undefined;
          await agent.prompt({ turnId, prompt: "Rename Mara", signal, grants, write });
          return { reply: "Done." };
        },
        { title, sandboxId: "default" },
      ),
    );
  }
  const text = (name: string) => readFileSync(path.join(root, name), "utf8");
  const log = async (id = A) => (await threadStore().read(spaceId, id)) ?? [];
  const undo = (operation: string, id = A) => undoWrite(root, host, id, operation);
  const open = async (id = A): Promise<ThreadLogResponse> => (await app.request(`/api/threads/open?id=${id}`)).json();
  const written = async (id = A): Promise<WrittenChange[]> =>
    (await open(id)).entries.flatMap((entry) => (entry.kind === "written" ? entry.changes : []));
  const waiting = async (id = A) => (await host.review(id)).changes.map(({ path }) => path);
  // Rewrites `Mara` in the note, and answers the one change that made.
  async function rename(to = "Mira") {
    const response = await turn("editing", async (invoke) => {
      await invoke(read(note));
      expect(await invoke(replace(note, to))).toEqual({ kind: "written", path: note, undo: true });
    });
    assert(response.written);
    return response.written[0];
  }
  return { root, spaceId, host, app, turn, text, log, undo, open, written, waiting, rename };
}

describe("where a change goes", () => {
  it("checks a single note without walking unrelated folders and still sees outside edits", async () => {
    const { root, turn } = fixture();
    const other = path.join(root, "Other");
    const file = path.join(root, note);
    await turn("editing", async (invoke) => {
      const listed = vi.spyOn(contentFiles, "namesSync");
      onTestFinished(() => listed.mockRestore());
      expect(await invoke(read(note))).toMatchObject({ content: "Mara" });
      expect(await invoke(change(note, "missing", "new"))).toMatchObject({ kind: "refused", code: "invalid" });
      expect(listed).not.toHaveBeenCalledWith(other);

      rewriteFile(file, "Mira");
      expect(await invoke(read(note))).toMatchObject({ content: "Mira" });
      rewriteFile(file, "Luna");
      expect(await invoke(replace(note, "Lost"))).toMatchObject({ kind: "refused", code: "conflict" });
      rewriteFile(file, "---\nvisibility: private\n---\nMine");
      expect(await invoke(read(note))).toEqual({ kind: "refused", code: "unavailable" });
      writeFileSync(path.join(other, "New.md"), "new");
      expect(await invoke({ name: "list_space_files", arguments: { path: "Other" } })).toMatchObject({
        paths: ["Other/New.md"],
      });
      expect(listed).toHaveBeenCalledWith(other);
    });
  });

  it("writes to the space in Editing, with its text before kept in History and in the thread", async () => {
    const { root, text, log, written, waiting, rename } = fixture();
    const made = await rename();
    expect(text(note)).toBe("Mira");
    expect(await waiting()).toEqual([]);
    const [version] = await historyVersions(root, note);
    expect(version.source).toBe("assistant");
    const [asked, writing, wrote, answered] = (await log()).slice(1);
    expect(writing).toMatchObject({
      type: "writing",
      turn: (asked as { turn: string }).turn,
      path: note,
      before: revisionOf("Mara"),
      after: revisionOf("Mira"),
      history: version.id,
    });
    expect(wrote).toMatchObject({ type: "wrote", operation: (writing as { operation: string }).operation });
    expect(answered.type).toBe("answered");
    expect(made).toEqual({ operation: made.operation, path: note, state: "made", undo: true });
    expect(await written()).toEqual([made]);
  });

  it("stages the same change in Suggesting, and leaves the space alone", async () => {
    const { root, turn, text, waiting } = fixture();
    const response = await turn("suggesting", async (invoke) => {
      const listed = vi.spyOn(contentFiles, "namesSync");
      onTestFinished(() => listed.mockRestore());
      await invoke(read(note));
      expect(await invoke(replace(note, "Mira"))).toMatchObject({ kind: "staged" });
      expect(listed.mock.calls.filter(([dir]) => dir === path.join(root, "Other"))).toHaveLength(1);
    });
    expect(response).not.toHaveProperty("written");
    expect([text(note), await waiting()]).toEqual(["Mara", [note]]);
  });

  it("stops showing a skill's reference as soon as its head goes private", async () => {
    const { root, turn } = fixture();
    trustSpace(root);
    const folder = ".agents/skills/review";
    const head = path.join(root, folder, "SKILL.md");
    const tips = `${folder}/tips.md`;
    mkdirSync(path.dirname(head), { recursive: true });
    writeFileSync(head, "---\nname: review\ndescription: Reviews a draft.\n---\n");
    writeFileSync(path.join(root, tips), "Advice");
    await turn("suggesting", async (invoke) => {
      expect(await invoke(read(tips))).toMatchObject({ content: "Advice" });
      rewriteFile(head, "---\nname: review\ndescription: Reviews a draft.\nvisibility: private\n---\n");
      expect(await invoke(read(tips))).toEqual({ kind: "refused", code: "unavailable" });
      expect(await invoke(replace(tips, "Mine"))).toEqual({ kind: "refused", code: "unavailable" });
    });
  });

  it("makes several changes in a turn, each on the one before", async () => {
    const { turn, text } = fixture();
    const { written } = await turn("editing", async (invoke) => {
      expect(await invoke(create("Notes/New.md", "One two"))).toMatchObject({ kind: "written", undo: true });
      // The turn's own text needs no fresh read to change part of, or it
      // would undo nothing it hasn't read. A whole new text does.
      expect(await invoke(change("Notes/New.md", "two", "three"))).toMatchObject({ kind: "written" });
      expect(await invoke(replace("Notes/New.md", "Four"))).toEqual({ kind: "refused", code: "invalid" });
      expect(await invoke(read("Notes/New.md"))).toMatchObject({ content: "One three" });
      expect(await invoke(create("Notes/New.md", "Again"))).toEqual({ kind: "refused", code: "conflict" });
    });
    expect(text("Notes/New.md")).toBe("One three");
    expect(written).toMatchObject([{ created: true, undo: true }, { undo: true }]);
  });

  it("refuses a file changed since it was read", async () => {
    const { root, turn, text } = fixture();
    await turn("editing", async (invoke) => {
      await invoke(read(note));
      writeFileSync(path.join(root, note), "Mine");
      expect(await invoke(replace(note, "Mira"))).toEqual({ kind: "refused", code: "conflict" });
    });
    expect(text(note)).toBe("Mine");
  });

  it("makes a change to instructions, a skill or a file outside the thread's folders wait in Editing too", async () => {
    const { root, turn, text, waiting } = fixture();
    trustSpace(root);
    writeFileSync(path.join(root, "Other", "Plan.md"), "Plan");
    const skill = ".agents/skills/review/SKILL.md";
    const head = "---\nname: review\ndescription: Reviews a draft.\n---\n";
    mkdirSync(path.join(root, path.dirname(skill)), { recursive: true });
    writeFileSync(path.join(root, skill), head);
    const targets = ["Notes/AGENTS.md", "Other/Plan.md", skill];
    const before = targets.map(text);
    await turn("editing", async (invoke) => {
      for (const target of targets) {
        const seen = await invoke(read(target));
        assert(seen.kind === "read");
        const result = await invoke(replace(target, `${seen.content}More.`));
        expect(result).toMatchObject({ kind: "staged", receipt: { paths: [target] } });
        // Only the file in another folder is one the user could let it change.
        expect("outside" in result, target).toBe(target === "Other/Plan.md");
      }
      await invoke(read(note));
      expect(await invoke(replace(note, "Mira"))).toMatchObject({ kind: "written" });
    });
    expect(targets.map(text)).toEqual(before);
    expect((await waiting()).toSorted()).toEqual(targets.toSorted());
  });

  it("keeps a Flow's permissions through an edit, as the user's own save does", async () => {
    const { root, turn } = fixture();
    writeFileSync(path.join(root, tablePath), table("name"));
    writeFileSync(path.join(root, flowPath), flow);
    const subject = async () => ({
      path: flowPath,
      contentHash: capabilityDigest((await readFlowFile(path.join(root, flowPath))).graph),
    });
    const before = await subject();
    await grantCapability(root, before, "readFile:Cast.table.html");
    await turn("editing", async (invoke) => {
      await invoke(read(flowPath));
      expect(await invoke(change(flowPath, "makeObject", "loadRow"))).toMatchObject({ kind: "written" });
    });
    const after = await subject();
    expect(after.contentHash).not.toBe(before.contentHash);
    expect(await isCapabilityGranted(root, after, "readFile:Cast.table.html")).toBe(true);
  });

  it("waits in Editing with the thread's own changes on the file, or on one it needs", async () => {
    const { turn, text, waiting, root } = fixture();
    writeFileSync(path.join(root, tablePath), table("name"));
    await turn("suggesting", async (invoke) => {
      await invoke(read(note));
      await invoke(replace(note, "Mira"));
      await invoke(create("Notes/Crew.table.html", table("role")));
    });
    await turn("editing", async (invoke) => {
      expect(await invoke(read(note))).toMatchObject({ content: "Mira" });
      expect(await invoke(change(note, "Mira", "Mina"))).toMatchObject({ kind: "staged" });
      const uses = flow.replace("Cast.table.html", "Crew.table.html");
      expect(await invoke(create("Notes/Crew.flow.html", uses))).toMatchObject({ kind: "staged" });
      expect(await invoke(create(flowPath, flow))).toMatchObject({ kind: "written" });
    });
    expect(text(note)).toBe("Mara");
    expect((await waiting()).sort()).toEqual([note, "Notes/Crew.flow.html", "Notes/Crew.table.html"].sort());
  });

  it.each(["editing", "suggesting"] as const)(
    "blocks a change in %s that another thread's waiting ones hold or supply, and names that thread",
    async (mode) => {
      const { root, turn, text, waiting } = fixture();
      await turn("suggesting", async (invoke) => {
        await invoke(read(note));
        await invoke(replace(note, "Mira"));
        await invoke(create(tablePath, table("name")));
      });
      await turn(
        mode,
        async (invoke) => {
          await invoke(read(note));
          expect(await invoke(replace(note, "Mona"))).toEqual({ kind: "blocked", path: note, thread: A });
          expect(await invoke(create(tablePath, "x"))).toEqual({ kind: "blocked", path: tablePath, thread: A });
          expect(await invoke(create(flowPath, flow))).toEqual({
            kind: "blocked",
            path: flowPath,
            thread: A,
            needs: [tablePath],
          });
        },
        B,
      );
      expect(text(note)).toBe("Mara");
      expect(existsSync(path.join(root, flowPath))).toBe(false);
      expect(await waiting(B)).toEqual([]);
    },
  );
});

describe("a file open in the window that sent the turn", () => {
  const page = "c".repeat(32);
  // The window's half, against the routes it calls: `act` decides on each
  // change it is handed.
  function openWindow(act: (write: HandedWrite, window: Window) => Promise<unknown>) {
    const space = fixture();
    const { root, host, turn } = space;
    const app = new Hono();
    app.onError((error, c) => answerError(error, c, root));
    mountThreadReviewRoutes(app, root, host);
    mountFileRoutes(app, { spaceRoot: root, editorSandbox: host, canvasCopies: {} } as RouteContext);
    const send = (method: string, url: string, body: unknown) =>
      app.request(url, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const window = {
      answer: async (operation: string, answer: string) =>
        (await send("POST", "/api/threads/handed", { operation, answer })).status,
      save: (operation: string, content: string, at = note) =>
        send("PUT", `/api/file?path=${encodeURIComponent(at)}`, { content, source: "assistant", operation }),
    };
    async function during(script: (invoke: (command: AgentCommand) => Promise<CommandResult>) => Promise<void>) {
      const closing = new AbortController();
      const window_ = (async () => {
        while (!closing.signal.aborted) {
          const asked = await app.request(`/api/threads/handed?page=${page}`, { signal: closing.signal });
          if (asked.status === 200) await act(await asked.json(), window);
        }
      })();
      try {
        return await turn("editing", script, A, page);
      } finally {
        closing.abort();
        await window_;
      }
    }
    return { ...space, ...window, during };
  }
  type Window = Pick<ReturnType<typeof openWindow>, "answer" | "save">;
  const rename = async (invoke: (command: AgentCommand) => Promise<CommandResult>, result: object) => {
    await invoke(read(note));
    expect(await invoke(replace(note, "Mira"))).toMatchObject(result);
  };

  it("takes the change itself, and the thread can undo what its pane saved", async () => {
    const seen: unknown[] = [];
    const { during, text, log, undo, written } = openWindow(async (write, { answer, save }) => {
      seen.push(write);
      expect(await answer(write.operation, "take")).toBe(204);
      expect(text(note)).toBe("Mara");
      const saved = await save(write.operation, "Mira\n");
      expect([saved.status, await saved.json()]).toEqual([200, { revision: revisionOf("Mira\n") }]);
      expect((await save(write.operation, "Mira\n")).status).toBe(200);
      expect((await save(write.operation, "Mine")).status).toBe(409);
    });
    await during((invoke) => rename(invoke, { kind: "written", path: note, undo: true }));
    expect(seen).toMatchObject([{ path: note, revision: revisionOf("Mara"), before: "Mara", content: "Mira" }]);
    expect(text(note)).toBe("Mira\n");
    expect((await log()).filter(({ type }) => type === "writing")).toMatchObject([
      { before: revisionOf("Mara"), after: revisionOf("Mira\n") },
    ]);
    const [{ operation }] = await written();
    await undo(operation);
    expect(text(note)).toBe("Mara");
  });

  it("leaves one it doesn't have open to the host, and is never asked about a new one", async () => {
    const seen: string[] = [];
    const { during, text } = openWindow(async (write, { answer }) => {
      seen.push(write.path);
      await answer(write.operation, "leave");
    });
    await during(async (invoke) => {
      await rename(invoke, { kind: "written" });
      expect(await invoke(create("Notes/New.md", "New"))).toMatchObject({ kind: "written" });
    });
    expect([text(note), text("Notes/New.md"), seen]).toEqual(["Mira", "New", [note]]);
  });

  it("keeps the assistant from a file the user has changed, or one that can't take a change", async () => {
    for (const [said, result] of [
      ["changed", { kind: "refused", code: "conflict" }],
      ["refuse", { kind: "refused", code: "busy", problems: [expect.stringContaining("can't take a change")] }],
    ] as const) {
      const { during, text, written } = openWindow((write, { answer }) => answer(write.operation, said));
      await during((invoke) => rename(invoke, result));
      expect([text(note), await written()]).toEqual(["Mara", []]);
    }
  });

  it("asks no window about a file that has changed on disk since the turn last looked", async () => {
    const { root, host, turn } = fixture();
    await turn("editing", async () => {});
    const { backend, thread } = await openThreadSandbox(root, host, A);
    const hand = vi.fn();
    const { signal } = new AbortController();
    const write = documentWriter({ root, panes: { hand }, backend, thread, turn: "1", signal, page });
    const expected = backend.kept().stat(note, "literal")?.revision;
    writeFileSync(path.join(root, note), "Mine");
    const document = { set: backend.begin(thread), path: note, expected, content: "Mira" };
    await expect(write(document, () => undefined)).rejects.toMatchObject({ code: "conflict" });
    expect(hand).not.toHaveBeenCalled();
  });

  it("refuses the save when the file changed on disk after it was taken", async () => {
    const { root, during, text, written } = openWindow(async (write, { answer, save }) => {
      await answer(write.operation, "take");
      writeFileSync(path.join(root, note), "Mine");
      expect((await save(write.operation, "Mira")).status).toBe(409);
    });
    await during((invoke) => rename(invoke, { kind: "refused", code: "conflict" }));
    expect([text(note), await written()]).toEqual(["Mine", []]);
  });

  it("refuses the save when a site appears after the window took the edit", async () => {
    const statuses: number[] = [];
    const { root, during, text, written, waiting } = openWindow(async (write, { answer, save }) => {
      statuses.push(await answer(write.operation, "take"));
      writeFileSync(path.join(root, "_site.json"), siteManifest);
      statuses.push((await save(write.operation, write.content)).status);
    });
    writeFileSync(path.join(root, note), published);
    await during((invoke) => rename(invoke, { kind: "refused", code: "conflict" }));
    expect(statuses).toEqual([204, 409]);
    expect(text(note)).toBe(published);
    expect(await written()).toEqual([]);
    expect(await waiting()).toEqual([]);
    expect(existsSync(path.join(root, "_queue.json"))).toBe(false);
  });

  it("tells the window the dates its save of a site's page got", async () => {
    const answers: unknown[] = [];
    const { root, during, text, log } = openWindow(async (write, { answer, save }) => {
      await answer(write.operation, "take");
      answers.push(await (await save(write.operation, write.content, sitePage)).json());
      answers.push(await (await save(write.operation, write.content, sitePage)).json());
    });
    addSite(root, { "Page.md": published });
    await during(async (invoke) => {
      await invoke(read(sitePage));
      expect(await invoke(change(sitePage, "Long text", "Short"))).toMatchObject({ kind: "written" });
      expect(await invoke(change(sitePage, "Short", "Shorter"))).toMatchObject({ kind: "written" });
    });
    const { updated } = datesOf(text(sitePage));
    const last = { revision: revisionOf(text(sitePage)), dates: { created: "2026-01-01", updated } };
    expect(answers.slice(2)).toEqual([last, last]);
    expect((await log()).findLast(({ type }) => type === "writing")).toMatchObject({ after: last.revision });
  });

  it("refuses a save the host knows nothing of", async () => {
    const { text, save } = openWindow(async () => {});
    expect((await save("unknown", "x")).status).toBe(409);
    expect(text(note)).toBe("Mara");
  });
});

describe("a page of a publishing site", () => {
  it("protects page metadata when a site appears above a note between reading and editing", async () => {
    const { root, turn, host } = fixture();
    writeFileSync(path.join(root, note), published);
    await turn("suggesting", async (invoke) => {
      await invoke(read(note));
      writeFileSync(path.join(root, "_site.json"), '{"id":"site-1"}');
      expect(await invoke(replace(note, "New text"))).toMatchObject({ kind: "staged" });
    });
    expect((await host.review(A)).changes[0].after).toContain("id: doc_1");
  });

  it("refuses an edit when a site appears before staging and keeps a fresh edit under the original ID", async () => {
    const { root, turn, host, text, waiting, written } = fixture();
    writeFileSync(path.join(root, note), published);
    await turn("suggesting", async (invoke, backend) => {
      expect(await invoke(read(note))).toMatchObject({ content: published });
      const { stage } = backend;
      backend.stage = (...args) => {
        writeFileSync(path.join(root, "_site.json"), siteManifest);
        return stage(...args);
      };
      expect(await invoke(replace(note, "New text"))).toEqual({ kind: "refused", code: "conflict" });
    });
    expect(await waiting()).toEqual([]);
    expect(await written()).toEqual([]);
    expect(text(note)).toBe(published);
    expect(existsSync(path.join(root, "_queue.json"))).toBe(false);

    await turn("suggesting", async (invoke) => {
      await invoke(read(note));
      expect(await invoke(replace(note, "New text"))).toMatchObject({ kind: "staged" });
    });
    const { setId, version } = await host.review(A);
    assert(setId);
    await decideThread(root, host, { id: A, setId, version, action: "keep", outside: [] });
    const page = readFrontmatter(text(note));
    expect(page.body).toBe("New text");
    expect(page.data).toMatchObject({ id: "doc_1", pushed: "2026-01-03", created: "2026-01-01" });
    expect(JSON.parse(text("_queue.json"))).toEqual([{ op: "publish", id: "doc_1" }]);
  });

  it("gets its dates and its place in the queue, and an Undo puts back its text as it was", async () => {
    const { root, turn, text, undo } = fixture();
    addSite(root, { "Page.md": published });
    const { written } = await turn("editing", async (invoke) => {
      await invoke(read(sitePage));
      expect(await invoke(change(sitePage, "Long text", "Short"))).toMatchObject({ kind: "written", undo: true });
    });
    const { created, updated } = datesOf(text(sitePage));
    expect(created).toBe("2026-01-01");
    expect(Date.now() - Date.parse(updated)).toBeLessThan(60_000);
    expect(text(sitePage)).toBe(published.replace("2026-01-02", updated).replace("Long text", "Short"));
    expect(queueOf(root)).toEqual([{ op: "publish", id: "doc_1" }]);
    assert(written);
    expect(await undo(written[0].operation)).toMatchObject([{ state: "undone" }]);
    expect(text(sitePage)).toBe(published);
  });

  it("keeps the ID and dates an edit drops or makes up", async () => {
    const { root, turn, text, waiting, host } = fixture();
    addSite(root, { "Page.md": published });
    const fake = "---\nid: doc_9\npushed: 2030-01-01\ntags: [new]\n---\n\nNew\n";
    await turn("editing", async (invoke) => {
      await invoke(read(sitePage));
      expect(await invoke(replace(sitePage, "Short\n"))).toMatchObject({ kind: "written" });
      expect(await invoke(create("Notes/Site/New.md", fake))).toMatchObject({ kind: "written" });
      // The same keys are the user's own anywhere else.
      expect(await invoke(create("Notes/Fake.md", fake))).toMatchObject({ kind: "written" });
    });
    const page = readFrontmatter(text(sitePage));
    expect(page.body).toBe("Short\n");
    expect(page.data).toMatchObject({ id: "doc_1", pushed: "2026-01-03", created: "2026-01-01" });
    const made = readFrontmatter(text("Notes/Site/New.md")).data;
    expect(Object.keys(made)).toEqual(["tags", "created", "updated"]);
    expect(text("Notes/Fake.md")).toBe(fake);
    await turn("suggesting", async (invoke) => {
      await invoke(read(sitePage));
      expect(await invoke(replace(sitePage, "Shorter\n"))).toMatchObject({ kind: "staged" });
    });
    expect(await waiting()).toEqual([sitePage]);
    expect((await host.review(A)).changes[0].after).toContain("id: doc_1");
  });

  it("leaves the queue once an Undo takes a new page away, and other pages stay in it", async () => {
    const { root, turn, undo } = fixture();
    addSite(root, { "_queue.json": JSON.stringify([{ op: "publish", id: "doc_2" }]) });
    const { written } = await turn("editing", async (invoke) => {
      expect(await invoke(create("Notes/Site/New.md", "New"))).toMatchObject({ kind: "written" });
    });
    expect(queueOf(root)).toEqual([
      { op: "publish", id: "doc_2" },
      { op: "publish", path: "Notes/Site/New.md" },
    ]);
    assert(written);
    await undo(written[0].operation);
    expect(queueOf(root)).toEqual([{ op: "publish", id: "doc_2" }]);
  });

  it("holds back a publish only while a change to it waits", async () => {
    const { root, host, turn } = fixture();
    addSite(root, { "Page.md": published });
    expect(await host.waits(sitePage)).toBe(false);
    await turn("suggesting", async (invoke) => {
      await invoke(read(sitePage));
      await invoke(change(sitePage, "Long text", "Short"));
    });
    expect([await host.waits(sitePage), await host.waits("notes/site/page.md")]).toEqual([true, true]);
    expect(await host.waits(note)).toBe(false);
  });
});

describe("Undo", () => {
  it("puts back an edit once, keeps the undone text in History, and tells the model", async () => {
    const { text, log, undo, written, rename, app } = fixture();
    const { operation } = await rename();
    const response = await app.request("/api/threads/undo", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: A, operation }),
    });
    const undone = [{ operation, path: note, state: "undone" }];
    expect([response.status, await response.json()]).toEqual([200, undone]);
    expect(text(note)).toBe("Mara");
    // The page can lose the first answer and ask again, with a save since.
    const lines = (await log()).length;
    expect(await undo(operation)).toEqual(undone);
    expect((await log()).length).toBe(lines);
    expect(await written()).toEqual(undone);
    expect(modelHistory(await log()).at(-1)?.content).toContain(`(The user undid your change to "${note}".)`);
  });

  it("moves a file the assistant made to the Trash", async () => {
    const { root, turn, undo } = fixture();
    const { written } = await turn("editing", async (invoke) => void (await invoke(create("Notes/New.md", "New"))));
    assert(written);
    expect(await undo(written[0].operation)).toEqual([
      { operation: written[0].operation, path: "Notes/New.md", created: true, state: "undone" },
    ]);
    expect(existsSync(path.join(root, "Notes/New.md"))).toBe(false);
    expect(readFileSync(path.join(root, ".trash", "New.md"), "utf8")).toBe("New");
  });

  it("refuses a file saved since, whoever saved it, and takes back a later change first", async () => {
    const { root, turn, text, undo, rename } = fixture();
    const first = await rename("Mira");
    const { written } = await turn("editing", async (invoke) => {
      await invoke(read(note));
      await invoke(replace(note, "Mona"));
    });
    assert(written);
    await expect(undo(first.operation)).rejects.toThrow("has changed since");
    await undo(written[0].operation);
    expect(text(note)).toBe("Mira");
    await undo(first.operation);
    expect(text(note)).toBe("Mara");
    const again = await rename("Mila");
    writeFileSync(path.join(root, note), "Mine");
    await expect(undo(again.operation)).rejects.toThrow("has changed since");
    expect(text(note)).toBe("Mine");
  });

  it("offers none for a text History doesn't keep, and still undoes a new file", async () => {
    const { turn } = fixture();
    saveGlobalConfig({ ...loadGlobalConfig(), keepHistory: false });
    const { written } = await turn("editing", async (invoke) => {
      await invoke(read(note));
      expect(await invoke(replace(note, "Mira"))).toMatchObject({ kind: "written", undo: false });
      expect(await invoke(create("Notes/New.md", "New"))).toMatchObject({ kind: "written", undo: true });
    });
    expect(written?.map(({ undo }) => undo)).toEqual([undefined, true]);
  });

  it("waits for the turn to end, and names no change of another thread", async () => {
    const { turn, undo, rename } = fixture();
    const { operation } = await rename();
    await turn("editing", async () => {
      await expect(undo(operation)).rejects.toMatchObject({ code: "busy" });
    });
    await turn("editing", async () => {}, B);
    await expect(undo(operation, B)).rejects.toMatchObject({ code: "unavailable" });
  });
});

describe("the folders a change makes", () => {
  const has = (root: string, name: string) => existsSync(path.join(root, name));

  it("come with a new file, and go with the last file taken out of them", async () => {
    const { root, turn, text, undo, log } = fixture();
    const { written } = await turn("editing", async (invoke) => {
      expect(await invoke(create("Notes/Film/Acts/One.md", "1"))).toMatchObject({ kind: "written" });
      expect(await invoke(create("Notes/Film/Acts/Two.md", "2"))).toMatchObject({ kind: "written" });
    });
    assert(written);
    expect([text("Notes/Film/Acts/One.md"), text("Notes/Film/Acts/Two.md")]).toEqual(["1", "2"]);
    const [first, second] = [...spaceWrites(await log()).values()];
    expect(first.folders).toEqual(["Notes/Film", "Notes/Film/Acts"]);
    expect(second.folders).toBeUndefined();
    // The one that brought the folders is undone first, with a file still in.
    await undo(written[0].operation);
    expect(has(root, "Notes/Film/Acts/Two.md")).toBe(true);
    await undo(written[1].operation);
    expect(has(root, "Notes/Film")).toBe(false);
  });

  it("stay when something else is in them", async () => {
    const { root, turn, undo } = fixture();
    const { written } = await turn(
      "editing",
      async (invoke) => void (await invoke(create("Notes/Film/Acts/One.md", "1"))),
    );
    assert(written);
    writeFileSync(path.join(root, "Notes/Film/Mine.md"), "Mine");
    await undo(written[0].operation);
    expect([has(root, "Notes/Film/Acts"), has(root, "Notes/Film/Mine.md")]).toEqual([false, true]);
  });

  it("can be a change of their own, undone only while empty", async () => {
    const { root, turn, undo, written: shown } = fixture();
    const { written } = await turn("editing", async (invoke) => {
      expect(await invoke(create("Notes/Film/Stills/"))).toEqual({
        kind: "written",
        path: "Notes/Film/Stills",
        undo: true,
      });
      expect(await invoke(create("Notes/Film/Stills/One.md", "1"))).toMatchObject({ kind: "written" });
    });
    assert(written);
    expect(written).toMatchObject([
      { path: "Notes/Film/Stills", folder: true, created: true, state: "made", undo: true },
      { path: "Notes/Film/Stills/One.md", created: true },
    ]);
    await expect(undo(written[0].operation)).rejects.toThrow("“Stills” isn't empty");
    await undo(written[1].operation);
    // Made for itself, it is no leftover of the file's.
    expect(has(root, "Notes/Film/Stills")).toBe(true);
    await undo(written[0].operation);
    expect(has(root, "Notes/Film")).toBe(false);
    expect(await shown()).toMatchObject([{ state: "undone" }, { state: "undone" }]);
    // Undone twice is undone once, with a folder of the user's own there since.
    mkdirSync(path.join(root, "Notes/Film/Stills"), { recursive: true });
    await undo(written[0].operation);
    expect(has(root, "Notes/Film/Stills")).toBe(true);
  });

  it("are told apart after a crash by whether they are there, and leave none for a file that never came", async () => {
    const { root, spaceId, turn, written } = fixture();
    await turn("editing", async () => {});
    const last = (await threadStore().read(spaceId, A))?.findLast((event) => event.type === "asked");
    assert(last?.type === "asked" && last.turn);
    const line = { type: "writing", at: Date.now(), turn: last.turn } as const;
    await threadStore().append(spaceId, A, [
      { ...line, operation: "made", path: "Notes/Made", folders: ["Notes/Made"] },
      { ...line, operation: "never", path: "Notes/Never", folders: ["Notes/Never"] },
      {
        ...line,
        operation: "file",
        path: "Notes/Film/Acts/One.md",
        after: revisionOf("1"),
        folders: ["Notes/Film", "Notes/Film/Acts"],
      },
    ]);
    for (const name of ["Notes/Made", "Notes/Film/Acts"]) mkdirSync(path.join(root, name), { recursive: true });
    expect(await written()).toMatchObject([{ operation: "made", folder: true, state: "made" }]);
    expect([has(root, "Notes/Made"), has(root, "Notes/Film")]).toEqual([true, false]);
  });
});

describe("a write a crash cut off", () => {
  // The thread as a crash leaves it: the line that goes in first, and the
  // file as it was at that moment.
  async function cutOff(now: string, undoes = false) {
    const space = fixture();
    const { root, spaceId, turn, log, rename } = space;
    const made = undoes ? await rename() : undefined;
    if (!made) await turn("editing", async () => {});
    const [from, to] = made ? ["Mira", "Mara"] : ["Mara", "Mira"];
    const last = (await log()).findLast((event) => event.type === "asked");
    assert(last?.type === "asked" && last.turn);
    const write: ThreadEvent = {
      type: "writing",
      at: Date.now(),
      operation: "cut",
      turn: last.turn,
      path: note,
      before: revisionOf(from),
      after: revisionOf(to),
      history: "version",
      ...(made && { undoes: made.operation }),
    };
    await threadStore().append(spaceId, A, [write]);
    writeFileSync(path.join(root, note), now);
    return { ...space, made };
  }

  it("was made when the file holds the new text", async () => {
    const { written, log } = await cutOff("Mira");
    expect(await written()).toMatchObject([{ operation: "cut", state: "made", undo: true }]);
    expect((await log()).at(-1)).toMatchObject({ type: "wrote", operation: "cut" });
  });

  it("never happened when the file holds the old text", async () => {
    const { written, log } = await cutOff("Mara");
    expect(await written()).toEqual([]);
    expect((await log()).at(-1)).toMatchObject({ type: "unwritten", operation: "cut" });
  });

  it("can't be told apart once something else wrote the file, and offers no Undo", async () => {
    const { written, undo } = await cutOff("Mine");
    expect(await written()).toEqual([{ operation: "cut", path: note, state: "unsure" }]);
    await expect(undo("cut")).rejects.toThrow("has changed since");
  });

  it("finishes an Undo that had put the text back, and offers one that hadn't again", async () => {
    const done = await cutOff("Mara", true);
    expect(await done.written()).toEqual([{ operation: done.made?.operation, path: note, state: "undone" }]);
    const not = await cutOff("Mira", true);
    assert(not.made);
    expect(await not.written()).toEqual([not.made]);
    await not.undo(not.made.operation);
    expect(not.text(note)).toBe("Mara");
  });

  it("isn't settled while the turn that is writing still runs", async () => {
    const { host, open, log } = await cutOff("Mira");
    await host.withAgentTurn(A, async () => {
      await open();
      expect(spaceWrites(await log()).get("cut")?.state).toBe("open");
    });
  });

  it.each([
    ["writing", "Mara", { kind: "refused", code: "storage" }, []],
    ["wrote", "Mira", { kind: "written", path: note, undo: true }, [{ path: note, state: "made", undo: true }]],
  ] as const)("says what the file holds when the %s line can't be kept", async (lost, holds, answer, changes) => {
    const { turn, text, written } = fixture();
    const store = threadStore();
    const append = store.append.bind(store);
    const spy = vi.spyOn(store, "append").mockImplementation(async (space, id, events) => {
      if (events.some(({ type }) => type === lost)) throw new Error("The disk is full");
      return append(space, id, events);
    });
    await turn("editing", async (invoke) => {
      await invoke(read(note));
      expect(await invoke(replace(note, "Mira"))).toEqual(answer);
    });
    spy.mockRestore();
    expect([text(note), await written()]).toMatchObject([holds, changes]);
  });
});
