// @vitest-environment jsdom
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { SaveConflictError } from "../../../web/core/apiClient.ts";
import { canvasFills } from "../../../web/services/canvasFills.ts";
import { createDocuments } from "../../../web/services/documents.ts";
import { type EntryMoveDeps, moveSpaceEntries, type TakenMove } from "../../../web/services/entryMove.ts";
import { createSaveQueue } from "../../../web/services/saveQueue.ts";

function deps(overrides: Partial<EntryMoveDeps> = {}): EntryMoveDeps {
  return {
    documents: { move: vi.fn(), reloadPaths: vi.fn(async () => []) },
    withMove: vi.fn(createSaveQueue({ putFile: vi.fn() }).withMove),
    activePath: () => undefined,
    onActivePathMoved: vi.fn(),
    tabs: { repath: vi.fn(() => false), followMove: vi.fn(async () => {}) },
    refreshTree: vi.fn(async () => {}),
    notify: vi.fn(),
    confirm: vi.fn(async () => true),
    modelConsole: { logEntry: vi.fn() },
    ...overrides,
  };
}

describe("a lone move", () => {
  it.each([
    { from: "notes/a.md", to: "notes/b.md", delay: 0, saved: "notes/b.md" },
    { from: "notes", to: "archive", delay: 1000, saved: "archive/a.md" },
    { from: "notes", to: "taken", delay: 1000, saved: "notes/a.md" },
  ])("saves edits made during the move to $to under $saved", async ({ from, to, delay, saved }) => {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const putFile = vi.fn(async () => ({ revision: "r2" }));
    const queue = createSaveQueue({ putFile });
    const documents = createDocuments({ queue, fetchFile: vi.fn() });
    const note = documents.adopt({
      kind: "text",
      path: "notes/a.md",
      revision: "r1",
      content: "before",
      documentType: "note",
      toolkits: [],
      classLinks: [],
      fields: [],
    });
    const sent = Promise.withResolvers<void>();
    const reply = Promise.withResolvers<Response>();
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(() => {
      sent.resolve();
      return reply.promise;
    });
    onTestFinished(() => fetchSpy.mockRestore());
    const moveDeps = deps({ documents, withMove: queue.withMove });
    const moving = moveSpaceEntries([{ from, to }], moveDeps);
    await sent.promise;
    note.setBody("typed during move");
    await vi.advanceTimersByTimeAsync(delay);
    expect(putFile).not.toHaveBeenCalled();
    reply.resolve(to === "taken" ? new Response("Already exists", { status: 409 }) : Response.json({ path: to }));
    await moving;
    await vi.advanceTimersByTimeAsync(1000);
    expect(note.path).toBe(saved);
    expect(putFile).toHaveBeenCalledExactlyOnceWith(saved, "typed during move", "r1", undefined);
  });

  it("asks before a canvas rename would leave a Flow or Applet pointing to its old path", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () =>
        Response.json({ files: ["index.md", "use.flow.html", "art.applet.html"], links: 3 }),
      );
    const moveDeps = deps({ confirm: vi.fn(async () => false) });
    const move = { from: "poster.canvas.html", to: "title.canvas.html" };
    expect(await moveSpaceEntries([move], moveDeps)).toEqual([undefined]);
    expect(moveDeps.confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        message: [
          expect.any(String),
          expect.objectContaining({ textContent: "use.flow.html" }),
          expect.objectContaining({ textContent: "art.applet.html" }),
        ],
      }),
    );
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0][0]).toContain("/api/space/linked-from");
    expect(moveDeps.documents.move).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("takes a canvas's fills to its new name", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ files: [], links: 0 }))
      .mockResolvedValueOnce(Response.json({ path: "art/title.canvas.html" }));
    const area = { kind: "rectangle" as const, x: 0, y: 0, width: 1, height: 1 };
    const ask = { prompt: "A sun", model: "", references: [], area, origin: { x: 0, y: 0 }, above: { at: [0] } };
    const id = canvasFills().start("poster.canvas.html", ask, () => new Promise(() => {}));
    await moveSpaceEntries([{ from: "poster.canvas.html", to: "art/title.canvas.html" }], deps());
    expect(canvasFills().of("poster.canvas.html")).toEqual([]);
    expect(canvasFills().get(id)?.path).toBe("art/title.canvas.html");
    canvasFills().cancel(id);
    fetchSpy.mockRestore();
  });

  it("keeps open tabs following a moved canvas's companion and reports skipped links", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(Response.json({ files: ["index.md"], links: 1 }))
      .mockResolvedValueOnce(
        Response.json({
          path: "title.canvas.html",
          companion: { from: "poster.canvas", to: "title.canvas" },
          warnings: ["Check index.md."],
        }),
      );
    const moveDeps = deps({ activePath: () => "poster.canvas/sun.png" });
    await moveSpaceEntries([{ from: "poster.canvas.html", to: "title.canvas.html" }], moveDeps);
    expect(moveDeps.confirm).not.toHaveBeenCalled();
    expect(moveDeps.tabs.repath).toHaveBeenCalledWith("poster.canvas", "title.canvas");
    expect(moveDeps.onActivePathMoved).toHaveBeenCalledWith("title.canvas/sun.png");
    expect(moveDeps.notify).toHaveBeenCalledWith("Check index.md.");
    fetchSpy.mockRestore();
  });

  // Any file's unsaved edit blocks a move, not just the moved one's, so the
  // refusal has to say which file — the one moved is usually not it.
  it("refuses while another file holds a save conflict, and names that file", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const queue = createSaveQueue({ putFile: vi.fn().mockRejectedValue(new SaveConflictError("changed", 409)) });
    queue.schedule("blog/post.md", "unsaved");
    const moveDeps = deps({ withMove: queue.withMove });

    expect(await moveSpaceEntries([{ from: "logo.svg", to: "logo-light.svg" }], moveDeps)).toEqual([undefined]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(moveDeps.notify).toHaveBeenCalledWith(
      'blog/post.md has a save conflict. Resolve it from "Save conflict" in the status bar before moving.',
    );
    fetchSpy.mockRestore();
  });

  it("re-points the tabs to where the server put the entry, and re-reads panes after the tree refresh", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ path: "flows-2", rewritten: [], warnings: [] }));
    const order: string[] = [];
    const moveDeps = deps({
      refreshTree: vi.fn(async () => void order.push("refresh")),
      tabs: {
        repath: vi.fn(() => {
          order.push("repath");
          return true;
        }),
        followMove: vi.fn(async () => void order.push("follow")),
      },
    });

    await moveSpaceEntries([{ from: "flows", to: "flows-2" }], moveDeps);
    expect(moveDeps.tabs.repath).toHaveBeenCalledWith("flows", "flows-2");
    expect(moveDeps.tabs.followMove).toHaveBeenCalledWith("flows-2");
    expect(order).toEqual(["repath", "refresh", "follow"]);
    fetchSpy.mockRestore();
  });

  it("re-reads no pane when no open tab moved", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockImplementation(async () => Response.json({ path: "b.flow.html", rewritten: [], warnings: [] }));
    const moveDeps = deps();

    await moveSpaceEntries([{ from: "other.flow.html", to: "b.flow.html" }], moveDeps);
    expect(moveDeps.tabs.followMove).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});

describe("moveSpaceEntries", () => {
  // The server refuses a taken name with its own words, as it does a lone move.
  function serverMoving(refused: string[]) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { from, to } = JSON.parse(String(init?.body)) as { from: string; to: string };
      if (refused.includes(from)) return new Response("Already exists", { status: 409 });
      return Response.json({ path: to, rewritten: [], warnings: [] });
    });
  }

  it("moves each entry, saves and refreshes once, and names every entry that stayed in one message", async () => {
    const fetchSpy = serverMoving(["notes/b.md"]);
    const moveDeps = deps();

    const results = await moveSpaceEntries(
      [
        { from: "notes/a.md", to: "archive/a.md" },
        { from: "notes/b.md", to: "archive/b.md" },
        { from: "notes/c.md", to: "archive/c.md" },
      ],
      moveDeps,
    );
    expect(results.map((moved) => moved?.path)).toEqual(["archive/a.md", undefined, "archive/c.md"]);
    expect(moveDeps.withMove).toHaveBeenCalledExactlyOnceWith(
      ["notes/a.md", "notes/b.md", "notes/c.md"],
      expect.any(Function),
    );
    expect(moveDeps.refreshTree).toHaveBeenCalledTimes(1);
    expect(moveDeps.notify).toHaveBeenCalledTimes(1);
    expect(moveDeps.notify).toHaveBeenCalledWith("Couldn't move everything.\n\nb.md: Already exists");
    fetchSpy.mockRestore();
  });

  it("gives a lone move's refusal in the server's own words", async () => {
    const fetchSpy = serverMoving(["notes/b.md"]);
    const moveDeps = deps();

    expect(await moveSpaceEntries([{ from: "notes/b.md", to: "archive/b.md" }], moveDeps)).toEqual([undefined]);
    expect(moveDeps.notify).toHaveBeenCalledWith("Already exists");
    expect(moveDeps.refreshTree).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("heads even a lone refusal with the caller's lead, naming the entry", async () => {
    const fetchSpy = serverMoving(["archive/b.md"]);
    const moveDeps = deps();

    await moveSpaceEntries([{ from: "archive/b.md", to: "notes/b.md" }], moveDeps, {
      failed: "Couldn't undo the move.",
    });
    expect(moveDeps.notify).toHaveBeenCalledWith("Couldn't undo the move.\n\nb.md: Already exists");
    fetchSpy.mockRestore();
  });

  it("sends a move that takes another back its place and paths, and only those it has", async () => {
    const fetchSpy = serverMoving([]);
    const restore = { "index.md": [{ was: "notes/b.md", now: "archive/b.md" }] };

    await moveSpaceEntries(
      [
        { from: "archive/b.md", to: "notes/b.md", after: null, restore },
        { from: "archive/c.md", to: "notes/c.md" },
      ],
      deps(),
    );
    expect(fetchSpy.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))).toEqual([
      { from: "archive/b.md", to: "notes/b.md", after: null, restore },
      { from: "archive/c.md", to: "notes/c.md" },
    ]);
    fetchSpy.mockRestore();
  });

  it("follows every moved tab after the one refresh", async () => {
    const fetchSpy = serverMoving([]);
    const order: string[] = [];
    const moveDeps = deps({
      refreshTree: vi.fn(async () => void order.push("refresh")),
      tabs: { repath: vi.fn(() => true), followMove: vi.fn(async (path: string) => void order.push(path)) },
    });

    await moveSpaceEntries(
      [
        { from: "a.md", to: "archive/a.md" },
        { from: "b.md", to: "archive/b.md" },
      ],
      moveDeps,
    );
    expect(order).toEqual(["refresh", "archive/a.md", "archive/b.md"]);
    fetchSpy.mockRestore();
  });

  // As the server answers a name the folder already has: what is in the way,
  // and the next name free beside it.
  function serverTaking(taken: Record<string, string>) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      const { to } = JSON.parse(String(init?.body)) as { to: string };
      const name = to.slice(to.lastIndexOf("/") + 1);
      const free = taken[to];
      if (free)
        return Response.json({ message: "Already exists", taken: { name, type: "file" }, free }, { status: 409 });
      return Response.json({ path: to, rewritten: [], warnings: [] });
    });
  }

  it("asks once about every taken name after the rest land, and posts the answers in their place", async () => {
    const fetchSpy = serverTaking({ "archive/b.md": "b 2.md", "archive/c.md": "c 2.md" });
    const order: string[] = [];
    const moveDeps = deps({ refreshTree: vi.fn(async () => void order.push("refresh")) });
    const settleTaken = vi.fn(async (refused: readonly TakenMove[]) => {
      order.push("asked");
      return [{ move: { ...refused[0].move, to: `archive/${refused[0].free}` } }, undefined];
    });

    const results = await moveSpaceEntries(
      [
        { from: "notes/a.md", to: "archive/a.md" },
        { from: "notes/b.md", to: "archive/b.md" },
        { from: "notes/c.md", to: "archive/c.md" },
      ],
      moveDeps,
      { settleTaken },
    );
    expect(settleTaken).toHaveBeenCalledWith(
      [
        { move: { from: "notes/b.md", to: "archive/b.md" }, taken: { name: "b.md", type: "file" }, free: "b 2.md" },
        { move: { from: "notes/c.md", to: "archive/c.md" }, taken: { name: "c.md", type: "file" }, free: "c 2.md" },
      ],
      1,
    );
    expect(results.map((moved) => moved?.path)).toEqual(["archive/a.md", "archive/b 2.md", undefined]);
    expect(order).toEqual(["refresh", "asked", "refresh"]);
    // The one left where it was is what the answer said, so nothing reports it.
    expect(moveDeps.notify).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("runs an answer's step before its move, a failed step keeping the move from happening", async () => {
    const fetchSpy = serverTaking({ "archive/b.md": "b 2.md", "archive/c.md": "c 2.md" });
    const moveDeps = deps();
    const steps: string[] = [];
    const settleTaken = async (refused: readonly TakenMove[]) =>
      refused.map(({ move }) => ({
        move: { ...move, to: `${move.to}.kept` },
        before: async () => {
          steps.push(move.from);
          if (move.from === "notes/c.md") throw new Error("Couldn't remove it");
          return "Queued for later.";
        },
      }));

    const results = await moveSpaceEntries(
      [
        { from: "notes/b.md", to: "archive/b.md" },
        { from: "notes/c.md", to: "archive/c.md" },
      ],
      moveDeps,
      { settleTaken },
    );
    expect(steps).toEqual(["notes/b.md", "notes/c.md"]);
    expect(results.map((moved) => moved?.path)).toEqual(["archive/b.md.kept", undefined]);
    expect(moveDeps.notify).toHaveBeenCalledWith(
      "Couldn't move everything.\n\nc.md: Couldn't remove it\n\nQueued for later.",
    );
    fetchSpy.mockRestore();
  });

  it("leaves taken names where they were, unreported, when the question is cancelled", async () => {
    const fetchSpy = serverTaking({ "archive/b.md": "b 2.md" });
    const moveDeps = deps();

    const moves = [{ from: "notes/b.md", to: "archive/b.md" }];
    expect(await moveSpaceEntries(moves, moveDeps, { settleTaken: async () => undefined })).toEqual([undefined]);
    expect(moveDeps.notify).not.toHaveBeenCalled();
    expect(moveDeps.refreshTree).not.toHaveBeenCalled();

    // With no one to ask, the refusal is reported in the server's words.
    await moveSpaceEntries(moves, moveDeps);
    expect(moveDeps.notify).toHaveBeenCalledWith("Already exists");
    fetchSpy.mockRestore();
  });

  it("asks nothing of the server, nor saves, when nothing moves", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const moveDeps = deps();

    expect(await moveSpaceEntries([], moveDeps)).toEqual([]);
    expect(moveDeps.withMove).not.toHaveBeenCalled();
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });
});
