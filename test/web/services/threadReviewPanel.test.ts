// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PutFileResponse, ThreadReviewResponse, ThreadReviewSummary } from "../../../src/protocol/api.ts";
import type { ConfirmOptions } from "../../../web/services/dialog.ts";
import type { SaveQueueState } from "../../../web/services/saveQueue.ts";
import { createThreadList } from "../../../web/services/threadList.ts";
import { createThreadReviewPanel } from "../../../web/services/threadReviewPanel.ts";
import { createThreadReviews } from "../../../web/services/threadReviews.ts";

const summary: ThreadReviewSummary = {
  id: "one",
  setId: "set",
  version: 5,
  changes: [{ path: "Plan.md", kind: "edit" }],
  jobs: 0,
  recoveries: 0,
};
const detail: ThreadReviewResponse = {
  ...summary,
  changes: [{ path: "Plan.md", actors: ["assistant", "user"], kind: "edit", before: "Draft", after: "Final" }],
  pendingJobs: [],
  recovered: [],
};
const fetch = vi.fn<typeof globalThis.fetch>();
const reply = (data: unknown) => new Response(JSON.stringify(data));

function setup() {
  vi.stubGlobal("fetch", fetch.mockReset());
  const refresh = vi.fn();
  const reviews = createThreadReviews(refresh);
  const list = createThreadList();
  list.setShowing("one");
  const openThread = vi.fn(async (id: string) => list.setShowing(id));
  const flushPendingSave = vi.fn<() => Promise<SaveQueueState | undefined>>().mockResolvedValue(undefined);
  const confirm = vi.fn(async (options: ConfirmOptions) => {
    await options.action?.();
    return true;
  });
  const allow = vi.fn(async (_folder: string) => undefined);
  let onlyItsFolders = false;
  const { element: panel, reload } = createThreadReviewPanel({
    list,
    reviews,
    agentName: () => "Assistant",
    openThread,
    dialog: { confirm },
    flushPendingSave,
    allow,
    readsOnlyItsFolders: () => onlyItsFolders,
  });
  document.body.replaceChildren(panel);
  const button = (name: string) => [...panel.querySelectorAll("button")].find((item) => item.textContent === name);
  const readOnlyItsFolders = () => {
    onlyItsFolders = true;
  };
  return {
    reviews,
    list,
    openThread,
    flushPendingSave,
    panel,
    button,
    refresh,
    confirm,
    allow,
    reload,
    readOnlyItsFolders,
  };
}

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe("the showing thread's review", () => {
  it("opens the owning thread's diff and keeps only the displayed set and version", async () => {
    const { list, openThread, reviews, flushPendingSave, panel, button, refresh } = setup();
    list.setShowing("other");
    reviews.update([summary]);
    expect(panel.hidden).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(new Response(null, { status: 204 }));
    reviews.mark("Plan.md", "edit").click();
    await vi.waitFor(() => expect(panel.querySelector(".thread-review-add")?.textContent).toContain("Final"));
    expect(openThread).toHaveBeenCalledWith("one");
    expect(fetch.mock.calls[0][0]).toBe("/api/threads/review?id=one");
    expect(panel.textContent).toContain("Assistant · You");
    expect(panel.querySelector(".thread-review-remove")?.textContent).toContain("Draft");
    const keep = button("Keep");
    keep?.click();
    keep?.click();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(flushPendingSave).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]).toMatchObject([
      "/api/threads/review",
      {
        method: "POST",
        body: JSON.stringify({ id: "one", setId: "set", version: 5, action: "keep", outside: [] }),
      },
    ]);
    reviews.update([]);
    expect(panel.hidden).toBe(true);
  });

  it("waits for jobs before Keep, confirms Discard and offers only recovery after the decision", async () => {
    const { reviews, panel, button, confirm } = setup();
    fetch.mockResolvedValueOnce(reply({ ...detail, jobs: 1, pendingJobs: ["Image.png"] }));
    reviews.update([{ ...summary, jobs: 1 }]);
    await vi.waitFor(() => expect(button("Keep")?.disabled).toBe(true));
    expect(panel.textContent).toContain("Image.png");
    expect(panel.textContent).toContain("All staged edits");
    confirm.mockResolvedValueOnce(false);
    button("Discard")?.click();
    await vi.waitFor(() => expect(button("Discard")?.disabled).toBe(false));
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Discard all staged changes in this thread?" }),
    );
    expect(fetch).toHaveBeenCalledOnce();
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Discard")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Changes discarded"));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      id: "one",
      setId: "set",
      version: 5,
      action: "discard",
      outside: [],
    });
    const retained = { id: "one", changes: [], jobs: 0, recoveries: 2, version: 0 };
    fetch.mockResolvedValueOnce(
      reply({
        ...retained,
        changes: [],
        pendingJobs: [],
        recovered: [
          { path: "Plan.md", revision: "r1", text: "My draft" },
          { path: "Plan.md", revision: "r&2" },
        ],
      }),
    );
    reviews.update([retained]);
    await vi.waitFor(() => expect(panel.textContent).toContain("My draft"));
    expect(panel.querySelectorAll("a[download]")[1]?.getAttribute("href")).toBe(
      "/api/threads/recovery?id=one&revision=r%262",
    );
    expect(panel.querySelectorAll('[aria-label="Copy to clipboard"]')).toHaveLength(1);
    expect(button("Keep")).toBeUndefined();
    expect(button("Discard")).toBeUndefined();
  });

  it("refuses an unsaved decision and ignores a decision overtaken by another version while flushing", async () => {
    const { reviews, flushPendingSave, panel, button } = setup();
    fetch.mockResolvedValueOnce(reply(detail)).mockResolvedValueOnce(reply({ ...detail, version: 6 }));
    reviews.update([summary]);
    await vi.waitFor(() => expect(button("Keep")).toBeDefined());
    flushPendingSave.mockResolvedValueOnce({ failedPaths: [], conflictPaths: ["Plan.md"] });
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Plan.md has a save conflict"));
    expect(fetch).toHaveBeenCalledOnce();
    flushPendingSave.mockImplementationOnce(async () => {
      reviews.update([{ ...summary, version: 6 }]);
      return undefined;
    });
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("This thread changed. Review its latest edits."));
    await vi.waitFor(() => expect(button("Keep")?.disabled).toBe(false));
    expect(panel.textContent).not.toContain("save conflict");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  });

  // What the save queue's writes answer with, one for each step.
  async function save(reviews: ReturnType<typeof setup>["reviews"], ...steps: [number, number][]) {
    for (const [previous, version] of steps) {
      const reply: PutFileResponse = { revision: "r", review: { setId: "set", previous, version } };
      await reviews.follow(async () => reply)("Plan.md", "Typed");
    }
  }

  it("decides the version the user's own saves made, whether or not the panel has caught up", async () => {
    for (const caughtUp of [false, true]) {
      const { reviews, flushPendingSave, button } = setup();
      fetch.mockResolvedValueOnce(reply(detail));
      reviews.update([summary]);
      await vi.waitFor(() => expect(button("Keep")).toBeDefined());
      // One autosave landed before the press, and pressing sends another.
      await save(reviews, [5, 7]);
      flushPendingSave.mockImplementationOnce(async () => {
        await save(reviews, [7, 9]);
        if (caughtUp) {
          fetch.mockResolvedValueOnce(reply({ ...detail, version: 9 }));
          reviews.update([{ ...summary, version: 9 }]);
        }
        fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
        return undefined;
      });
      button("Keep")?.click();
      const posted = () => fetch.mock.calls.find(([, options]) => options?.method === "POST");
      await vi.waitFor(() => expect(posted()).toBeDefined());
      expect(JSON.parse(String(posted()?.[1]?.body))).toMatchObject({ setId: "set", version: 9, action: "keep" });
    }
  });

  it("never steps over a change the user didn't make", async () => {
    const { reviews, flushPendingSave, panel, button } = setup();
    fetch
      .mockResolvedValueOnce(reply(detail))
      .mockResolvedValueOnce(new Response("Refresh it", { status: 409 }))
      .mockResolvedValueOnce(reply(detail));
    reviews.update([summary]);
    await vi.waitFor(() => expect(button("Keep")).toBeDefined());
    // Something else made version 6, which this page hasn't heard of.
    flushPendingSave.mockImplementationOnce(async () => {
      await save(reviews, [6, 7]);
      return undefined;
    });
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Refresh it"));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toMatchObject({ version: 5 });
  });

  it("keeps what the reader has open, focused and typed next to as new versions arrive", async () => {
    const { reviews, panel, button, refresh } = setup();
    const names = ["Cast.md", "Plan.md", "Shots.md"];
    const at = (version: number, texts: Record<string, string>) => {
      const changes = Object.entries(texts).map(([path, after]) => ({ ...detail.changes[0], path, after }));
      return {
        next: { ...summary, version, changes: changes.map(({ path }) => ({ path, kind: "edit" as const })) },
        changes,
      };
    };
    const show = async (version: number, texts: Record<string, string>) => {
      const { next, changes } = at(version, texts);
      fetch.mockResolvedValueOnce(reply({ ...detail, version, changes }));
      reviews.update([next]);
      await vi.waitFor(() =>
        expect(panel.querySelectorAll(".thread-review-row")).toHaveLength(Object.keys(texts).length),
      );
    };
    await show(5, Object.fromEntries(names.map((name) => [name, "One"])));
    const row = (name: string) =>
      [...panel.querySelectorAll<HTMLDetailsElement>(".thread-review-row")].find((item) =>
        item.firstElementChild?.textContent?.startsWith(name),
      );
    const [cast, plan, shots] = names.map(row);
    for (const item of [cast, plan]) if (item) item.open = true;
    await vi.waitFor(() => expect(panel.querySelectorAll(".thread-review-add")).toHaveLength(2));
    const untouched = cast?.querySelector(".thread-review-text");
    button("Keep")?.focus();

    // A version the reply is already past leaves the rows alone and asks again.
    await save(reviews, [5, 6], [6, 7], [7, 8]);
    const passed = at(6, { "Cast.md": "One", "Plan.md": "Two", "Shots.md": "Two" });
    fetch.mockResolvedValueOnce(reply({ ...detail, version: 7, changes: passed.changes }));
    reviews.update([passed.next]);
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(plan?.textContent).toContain("One");
    expect(panel.textContent).not.toContain("Loading");

    await show(7, { "Cast.md": "One", "Plan.md": "Two", "Shots.md": "Two" });
    await vi.waitFor(() => expect(plan?.querySelector(".thread-review-add")?.textContent).toContain("Two"));
    expect(names.map(row)).toEqual([cast, plan, shots]);
    expect([cast, plan, shots].map((item) => item?.open)).toEqual([true, true, false]);
    expect(cast?.querySelector(".thread-review-text")).toBe(untouched);
    expect(document.activeElement).toBe(button("Keep"));
    if (shots) shots.open = true;
    await vi.waitFor(() => expect(shots?.querySelector(".thread-review-add")?.textContent).toContain("Two"));

    await show(8, { "Plan.md": "Two" });
    expect(row("Cast.md")).toBeUndefined();
    expect(plan?.open).toBe(true);
    expect(document.activeElement).toBe(button("Keep"));
  });

  it("deletes one recovered edit, or all of them, only once confirmed", async () => {
    const { reviews, panel, button, confirm, refresh } = setup();
    const show = async (...revisions: string[]) => {
      const none = { id: "one", version: 0, changes: [], jobs: 0, recoveries: revisions.length };
      const recovered = revisions.map((revision) => ({ path: "Notes/Plan.md", revision, text: `Text ${revision}` }));
      fetch.mockResolvedValueOnce(reply({ ...none, pendingJobs: [], recovered }));
      reviews.update([none]);
      const group = panel.querySelector("details");
      if (group) group.open = true;
      await vi.waitFor(() => expect(panel.querySelectorAll(".thread-review-row")).toHaveLength(revisions.length));
    };
    await show("r3", "r2", "r1");
    confirm.mockResolvedValueOnce(false);
    button("Delete")?.click();
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: "Delete this recovered edit?",
      message: 'This permanently deletes your edit of "Plan.md". This cannot be undone.',
      danger: true,
    });
    expect(fetch).toHaveBeenCalledOnce();
    const sent = () => fetch.mock.calls.filter(([url]) => url === "/api/threads/recovery/delete");
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Delete")?.click();
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledOnce());
    expect(JSON.parse(String(sent()[0][1]?.body))).toEqual({ id: "one", revisions: ["r3"] });
    await show("r2", "r1");
    expect(panel.textContent).not.toContain("Text r3");
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Delete all")?.click();
    await vi.waitFor(() => expect(sent()).toHaveLength(2));
    expect(JSON.parse(String(sent()[1][1]?.body))).toEqual({ id: "one", revisions: ["r2", "r1"] });
    await show("r1");
    expect(button("Delete all")?.hidden).toBe(true);
  });

  it("keeps a stale read and a late response for a hidden thread from enabling decisions", async () => {
    const { reviews, list, panel, button } = setup();
    fetch.mockResolvedValueOnce(reply({ ...detail, version: 6 }));
    reviews.update([summary]);
    await vi.waitFor(() => expect(panel.textContent).toContain("thread changed"));
    expect(button("Keep")).toBeUndefined();
    fetch.mockResolvedValueOnce(reply(detail));
    button("Retry")?.click();
    list.setShowing("other");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(panel.hidden).toBe(true);
    expect(button("Keep")).toBeUndefined();
  });

  it("surfaces a host conflict without resubmitting the decision", async () => {
    const { reviews, panel, button, refresh } = setup();
    fetch
      .mockResolvedValueOnce(reply(detail))
      .mockResolvedValueOnce(new Response("Plan.md changed outside Pragma", { status: 409 }))
      .mockResolvedValueOnce(reply(detail));
    reviews.update([summary]);
    await vi.waitFor(() => expect(button("Keep")).toBeDefined());
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Plan.md changed"));
    expect(refresh).toHaveBeenCalledOnce();
    // Read again, never decided again.
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls.filter(([, options]) => options?.method === "POST")).toHaveLength(1);
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Plan.md changed");
  });

  const [change] = detail.changes;
  const waiting = [
    change,
    { ...change, path: "World/Map.md", outside: "Story/World" },
    { ...change, path: "Loose.md", outside: "" },
    { ...change, path: "World/AGENTS.md", outside: "Story/World" },
    { ...change, path: ".agents/skills/review/SKILL.md" },
  ];
  async function showWaiting(changes: ThreadReviewResponse["changes"] = waiting) {
    const at = setup();
    fetch.mockResolvedValueOnce(reply({ ...detail, changes }));
    at.reviews.update([{ ...summary, changes: changes.map(({ path, kind }) => ({ path, kind })) }]);
    const rows = () => at.panel.querySelectorAll(".thread-review-row");
    await vi.waitFor(() => expect(rows()).toHaveLength(changes.length));
    /** What is said under each row, by its path. */
    const notes = () =>
      Object.fromEntries(
        [...rows()].map((row, index) => [
          changes[index].path,
          [...(row.nextElementSibling?.querySelectorAll(".chat-change-note") ?? [])].map((note) => note.textContent),
        ]),
      );
    return { ...at, notes };
  }
  const outside = "Outside this thread's context.";

  it("says which changes are outside the thread's folders, and which are the assistant's rules", async () => {
    const { notes, button } = await showWaiting();
    const rules = "Instructions for the assistant. They apply once you keep them.";
    expect(notes()).toEqual({
      "Plan.md": [],
      "World/Map.md": [`${outside}Let this thread change World`],
      "Loose.md": [`${outside}Let this thread change the whole space`],
      "World/AGENTS.md": [`${outside}Let this thread change World`, rules],
      ".agents/skills/review/SKILL.md": ["One of the assistant's skills. It applies once you keep it."],
    });
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Keep")?.click();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
      id: "one",
      setId: "set",
      version: 5,
      action: "keep",
      outside: ["World/Map.md", "Loose.md", "World/AGENTS.md"],
    });
  });

  it("lets the thread change a folder without deciding anything, and says why it can't", async () => {
    const { notes, button, allow, reload, panel } = await showWaiting(waiting.slice(0, 2));
    allow.mockRejectedValueOnce(new Error("The folder is gone"));
    button("Let this thread change World")?.click();
    await vi.waitFor(() => expect(panel.querySelector('[role="alert"]')?.textContent).toBe("The folder is gone"));
    button("Let this thread change World")?.focus();
    allow.mockImplementationOnce(async () => {
      fetch.mockResolvedValueOnce(
        reply({ ...detail, changes: waiting.slice(0, 2).map(({ outside, ...rest }) => rest) }),
      );
      reload();
    });
    button("Let this thread change World")?.click();
    await vi.waitFor(() => expect(notes()["World/Map.md"]).toEqual([]));
    expect(allow.mock.calls).toEqual([["Story/World"], ["Story/World"]]);
    expect(panel.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement?.textContent).toContain("World/Map.md");
    expect(button("Keep")?.disabled).toBe(false);
    expect(fetch.mock.calls.every(([, options]) => options?.method !== "POST")).toBe(true);
  });

  it("says an outside agent would read the folder too", async () => {
    const { notes, readOnlyItsFolders, reload } = await showWaiting(waiting.slice(1, 2));
    readOnlyItsFolders();
    fetch.mockResolvedValueOnce(reply({ ...detail, changes: waiting.slice(1, 2) }));
    reload();
    await vi.waitFor(() =>
      expect(notes()["World/Map.md"]).toEqual([`${outside}Let this thread read and change World`]),
    );
  });

  it("shows a change as outside once Keep is refused over a folder taken back elsewhere", async () => {
    const { notes, button, panel } = await showWaiting([{ ...change, path: "World/Map.md" }]);
    expect(notes()).toEqual({ "World/Map.md": [] });
    fetch
      .mockResolvedValueOnce(new Response("Review its changes again.", { status: 409 }))
      .mockResolvedValueOnce(reply({ ...detail, changes: [waiting[1]] }));
    button("Keep")?.click();
    await vi.waitFor(() => expect(notes()["World/Map.md"]).toHaveLength(1));
    expect(panel.querySelector('[role="alert"]')?.textContent).toContain("Review its changes again.");
    fetch.mockResolvedValueOnce(new Response(null, { status: 204 }));
    button("Keep")?.click();
    await vi.waitFor(() => expect(panel.textContent).toContain("Changes kept"));
    const [, second] = fetch.mock.calls.filter(([, options]) => options?.method === "POST");
    expect(JSON.parse(String(second[1]?.body)).outside).toEqual(["World/Map.md"]);
  });
});
