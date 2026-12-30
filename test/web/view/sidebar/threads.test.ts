// @vitest-environment jsdom
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { SpaceTreeNode, ThreadSummary } from "../../../../src/protocol/api.ts";
import { basenameOf } from "../../../../src/protocol/rootedPath.ts";
import { type CommandContext, createCommands } from "../../../../web/services/commands.ts";
import type { RailStatus } from "../../../../web/services/sidebarViews.ts";
import { spaceChanges } from "../../../../web/services/spaceChanges.ts";
import { createThreadList, THREAD_ROW_MENU } from "../../../../web/services/threadList.ts";
import { createThreadsView } from "../../../../web/view/sidebar/threads.ts";
import { listSpace, unlistSpace } from "../../support/spaceListing.ts";

const HOUR = 60 * 60 * 1000;

function summary(id: string, title: string, scope: string, hoursAgo = 0): ThreadSummary {
  const updated = Date.now() - hoursAgo * HOUR;
  return { id, scope, title, created: updated, updated };
}

function shown(threads: ThreadSummary[]) {
  const list = createThreadList();
  list.setThreads(threads);
  const chat = {
    open: vi.fn(async () => {}),
    start: vi.fn(),
    refresh: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
  };
  const contextMenu = { open: vi.fn() };
  const commands = createCommands();
  // As the sidebar does: showing the view runs its onShow.
  const show = vi.fn(() => view.onShow?.());
  const view = createThreadsView({ list, chat: () => chat, contextMenu, commands, show });
  view.panel.hidden = false;
  document.body.replaceChildren(view.panel);
  return { list, chat, contextMenu, commands, show, view };
}

afterEach(() => document.body.replaceChildren());

const groups = () =>
  [...document.querySelectorAll(".threads-group")].map((group) => [
    group.querySelector(".section-title")?.textContent,
    [...group.querySelectorAll(".threads-row-title")].map((title) => title.textContent),
  ]);
const group = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".threads-group")].find(
    (each) => each.querySelector(".section-title")?.textContent === name,
  ) as HTMLElement;
const toggle = (name: string) => group(name).querySelector(".section-toggle") as HTMLButtonElement;
const body = (name: string) => group(name).querySelector(".threads-group-body") as HTMLElement;
const row = (title: string) =>
  [...document.querySelectorAll<HTMLElement>(".threads-row")].find(
    (each) => each.querySelector(".threads-row-title")?.textContent === title,
  ) as HTMLElement;
const opener = (title: string) => row(title).querySelector(".threads-row-open") as HTMLButtonElement;
const action = (title: string) => row(title).querySelector(".threads-row-action") as HTMLButtonElement;
const closedTitles = () =>
  [...document.querySelectorAll(".threads-closed .threads-row-title")].map((title) => title.textContent);
const closedSection = () => document.querySelector(".sidebar-section.stack") as HTMLElement;
const button = (label: string) => document.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;
const search = () => document.querySelector(".threads-search") as HTMLInputElement;

function type(text: string): void {
  search().value = text;
  search().dispatchEvent(new Event("input"));
}

describe("the Threads view", () => {
  it("marks both pending work and recovery-only threads, independent of unread replies", () => {
    const { list } = shown([summary("a", "Pending", ""), summary("b", "Recovered", "")]);
    list.markUnread("a");
    spaceChanges.reviews.update([
      { id: "a", setId: "set", version: 1, changes: [{ path: "a.md", kind: "edit" }], jobs: 0, recoveries: 0 },
      { id: "b", version: 0, changes: [], jobs: 0, recoveries: 1 },
    ]);
    expect(opener("Pending").querySelector('[aria-label="Pending changes"]')).toBeTruthy();
    expect(opener("Pending").querySelector('[aria-label="Unread reply"]')).toBeTruthy();
    expect(opener("Recovered").querySelector('[aria-label="Recovered edits"]')).toBeTruthy();
    spaceChanges.reviews.update(undefined);
    expect(document.querySelector(".thread-review-mark")).toBeNull();
  });

  it("lists each context's threads newest first under its name, the context with the latest thread first", () => {
    shown([
      summary("a1", "Tighten the cold open", "projects/a", 1),
      summary("b1", "Draft the post", "projects/b", 2),
      summary("a2", "Logline options", "projects/a", 3),
      summary("r1", "Tag cleanup", "", 4),
    ]);
    expect(groups()).toEqual([
      ["a", ["Tighten the cold open", "Logline options"]],
      ["b", ["Draft the post"]],
      ["Space", ["Tag cleanup"]],
    ]);
    expect(toggle("a").getAttribute("aria-label")).toBe("a, 2 threads");
    expect(toggle("a").dataset.tooltip).toBe("projects/a");
    const count = group("a").querySelector(".section-count");
    expect(count?.textContent).toBe("2");
    expect(count?.getAttribute("aria-hidden")).toBe("true");
  });

  it("hands a redrawn thread's row its focus back without scrolling the list to it", () => {
    const { list } = shown([summary("a", "Loglines", ""), summary("b", "Titles", "", 1)]);
    opener("Titles").focus();
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    onTestFinished(() => focus.mockRestore());

    list.setShowing("b");
    expect(document.activeElement).toBe(opener("Titles"));
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
  });

  it("shows five threads of a context, the rest a click away", () => {
    shown(Array.from({ length: 7 }, (_, at) => summary(`c${at}`, `Chat ${at}`, "projects/a", at)));
    expect(group("a").querySelectorAll(".threads-row")).toHaveLength(5);
    const more = group("a").querySelector(".threads-more") as HTMLButtonElement;
    expect(more.textContent).toBe("Show 2 more");

    more.click();
    expect(group("a").querySelectorAll(".threads-row")).toHaveLength(7);
    expect(group("a").querySelector(".threads-more")?.textContent).toBe("Show less");
  });

  it("folds a context from anywhere on its header but its New thread, which starts a thread there", () => {
    const { chat } = shown([summary("a1", "Cold open", "projects/a")]);
    const drawn = group("a");
    const actions = button("New thread in a").closest(".section-actions") as HTMLElement;
    expect(body("a").inert).toBe(false);
    toggle("a").click();
    expect(toggle("a").getAttribute("aria-expanded")).toBe("false");
    expect(group("a").classList.contains("open")).toBe(false);
    // Folded, its rows stay for the body to slide shut over, out of reach.
    expect(body("a").inert).toBe(true);
    expect(actions.hidden).toBe(true);
    // In place, or there would be nothing to slide.
    expect(group("a")).toBe(drawn);

    (group("a").querySelector(".section-count") as HTMLElement).click();
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(body("a").inert).toBe(false);
    expect(actions.hidden).toBe(false);
    expect(group("a")).toBe(drawn);

    button("New thread in a").click();
    expect(chat.start).toHaveBeenCalledWith("projects/a");
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
  });

  it("marks the thread showing and an unread reply, and counts the unread on the rail", () => {
    const { list, view } = shown([
      summary("a1", "Cold open", "projects/a", 1),
      summary("a2", "Loglines", "projects/a", 2),
    ]);
    const statuses: RailStatus[] = [];
    view.status?.subscribe((status) => statuses.push(status));
    list.setShowing("a1");
    list.markUnread("a2");

    expect(row("Cold open").classList.contains("is-showing")).toBe(true);
    expect(opener("Cold open").getAttribute("aria-current")).toBe("true");
    expect(row("Loglines").querySelector(".unread-dot")?.getAttribute("aria-label")).toBe("Unread reply");
    expect(statuses.at(-1)).toEqual({ badge: { text: "1", tone: "count" }, detail: "1 unread thread" });

    list.setShowing("a2");
    expect(row("Loglines").querySelector(".unread-dot")).toBeNull();
    expect(statuses.at(-1)).toEqual({});
  });

  it("lists a thread a turn was just sent from, a spinner where its time would be", () => {
    const { list } = shown([summary("a1", "Cold open", "projects/a", 1)]);
    expect(row("Cold open").querySelector(".threads-row-time")).not.toBeNull();

    list.setWorking({ thread: "fresh", scope: "projects/b" });
    expect(groups()).toEqual([
      ["b", ["New thread"]],
      ["a", ["Cold open"]],
    ]);
    expect(row("New thread").querySelector(".threads-row-working")?.getAttribute("aria-label")).toBe("Working");
    expect(row("New thread").querySelector(".threads-row-time")).toBeNull();
  });

  it("shows how long ago each thread's latest turn was in one unit, counting up while the view shows", () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 17, 12, 0, 0) });
    try {
      const { view } = shown([
        { ...summary("a1", "Cold open", "projects/a"), updated: Date.now() - 50 * 1000 },
        summary("a2", "Loglines", "projects/a", 2),
        summary("a3", "Treatment", "projects/a", 24 * 9),
      ]);
      view.onShow?.();
      const time = (title: string) => row(title).querySelector(".threads-row-time")?.textContent;
      expect([time("Cold open"), time("Loglines"), time("Treatment")]).toEqual(["50s", "2h", "1w"]);
      vi.advanceTimersByTime(9 * 1000);
      expect(time("Cold open")).toBe("59s");
      vi.advanceTimersByTime(1000);
      expect(time("Cold open")).toBe("1m");

      view.panel.hidden = true;
      vi.advanceTimersByTime(2 * 60 * 1000);
      expect(time("Cold open")).toBe("1m");
      view.panel.hidden = false;
      view.onShow?.();
      expect(time("Cold open")).toBe("3m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a row's thread in the right sidebar, and opens the Threads list's row menu on a right-click", () => {
    const kept = summary("a1", "Cold open", "projects/a");
    const { chat, contextMenu } = shown([kept]);
    opener("Cold open").click();
    expect(chat.open).toHaveBeenCalledWith({ id: "a1", scope: "projects/a" });

    row("Cold open").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5 }));
    expect(contextMenu.open).toHaveBeenCalledWith(
      expect.objectContaining({ menu: THREAD_ROW_MENU, arg: kept, ariaLabel: "Cold open" }),
    );
  });

  it("searches titles and context names, opening every context it lists in full", () => {
    shown([
      summary("a1", "Storm prompts", "projects/a", 1),
      summary("a2", "Loglines", "projects/a", 2),
      ...Array.from({ length: 6 }, (_, at) => summary(`b${at}`, `Post ${at}`, "projects/b", 3 + at)),
    ]);
    toggle("b").click();

    type("storm");
    expect(groups()).toEqual([["a", ["Storm prompts"]]]);

    type("B");
    expect(groups()).toEqual([["b", ["Post 0", "Post 1", "Post 2", "Post 3", "Post 4", "Post 5"]]]);
    expect(document.querySelector(".threads-more")).toBeNull();
    // A search's contexts stay open.
    toggle("b").click();
    expect(toggle("b").getAttribute("aria-expanded")).toBe("true");

    type("nothing like it");
    expect(document.querySelector(".sidebar-panel-empty")?.textContent).toBe("No threads match");

    search().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(search().value).toBe("");
    expect(toggle("b").getAttribute("aria-expanded")).toBe("false");
  });

  it("collapses every context, and starts a thread where the right sidebar's New thread would", () => {
    const { chat } = shown([summary("a1", "Cold open", "projects/a", 1), summary("b1", "Post", "projects/b", 2)]);
    const drawn = group("a");
    button("Collapse All").click();
    expect([body("a").inert, body("b").inert]).toEqual([true, true]);
    expect(toggle("b").getAttribute("aria-expanded")).toBe("false");
    expect(group("a")).toBe(drawn);
    expect(button("Collapse All").disabled).toBe(true);

    toggle("a").click();
    expect(button("Collapse All").disabled).toBe(false);

    button("New thread").click();
    expect(chat.start).toHaveBeenCalledWith();
  });

  it("says so while the space keeps no threads", () => {
    shown([]);
    expect(document.querySelector(".threads-list .sidebar-panel-empty")?.textContent).toBe("No threads yet");
    expect(document.querySelector(".threads-closed-empty")?.textContent).toBe("No closed threads");
  });

  it("keeps the keys on a row as the list redraws", () => {
    const { list } = shown([summary("a1", "Cold open", "projects/a", 1), summary("a2", "Loglines", "projects/a", 2)]);
    opener("Loglines").focus();
    list.markUnread("a1");
    expect(document.activeElement).toBe(opener("Loglines"));
  });

  it("lists a closed thread under Closed, out of its context, the most recently closed first", () => {
    shown([
      summary("a1", "Cold open", "projects/a", 1),
      { ...summary("a2", "Loglines", "projects/a", 2), closed: Date.now() - 3 * HOUR },
      { ...summary("b1", "Post", "projects/b", 5), closed: Date.now() - HOUR },
    ]);
    expect(groups()).toEqual([["a", ["Cold open"]]]);
    expect(closedTitles()).toEqual(["Post", "Loglines"]);
    expect(closedSection().querySelector(".section-count")?.textContent).toBe("2");
    // Out of its context, a closed row leads with that context's icon.
    const context = row("Post").querySelector<HTMLElement>(".threads-row-context");
    expect([context?.dataset.entryIcon, context?.dataset.tooltip]).toEqual(["folder", "b"]);
    expect(row("Cold open").querySelector(".threads-row-context")).toBeNull();
  });

  it("lists every pinned thread under Pinned, above the contexts, each led by its own context's icon", () => {
    const pinned = (id: string, title: string, scope: string, hoursAgo: number) => ({
      ...summary(id, title, scope, hoursAgo),
      pinned: true as const,
    });
    shown([
      summary("a1", "Cold open", "projects/a", 1),
      pinned("b1", "Post", "projects/b", 2),
      ...Array.from({ length: 6 }, (_, at) => pinned(`a${at + 2}`, `Pin ${at}`, "projects/a", 3 + at)),
      { ...pinned("a9", "Done", "projects/a", 20), closed: Date.now() },
    ]);
    // A closed one is under Closed alone, its pin kept for a reopen.
    expect(groups()).toEqual([
      ["Pinned", ["Post", "Pin 0", "Pin 1", "Pin 2", "Pin 3", "Pin 4", "Pin 5"]],
      ["a", ["Cold open"]],
    ]);
    expect(closedTitles()).toEqual(["Done"]);
    expect(row("Post").querySelector<HTMLElement>(".threads-row-context")?.dataset.tooltip).toBe("b");
    expect(row("Cold open").querySelector(".threads-row-context")).toBeNull();
    expect(button("New thread in Pinned")).toBeNull();

    type("post");
    expect(groups()).toEqual([["Pinned", ["Post"]]]);
  });

  it("folds Pinned as it does a context, alone or with Collapse All", () => {
    shown([{ ...summary("a1", "Cold open", "projects/a", 1), pinned: true }, summary("b1", "Post", "projects/b", 2)]);
    toggle("Pinned").click();
    expect([body("Pinned").inert, body("b").inert]).toEqual([true, false]);
    expect(button("Collapse All").disabled).toBe(false);
    toggle("Pinned").click();
    button("Collapse All").click();
    expect([body("Pinned").inert, body("b").inert]).toEqual([true, true]);
    expect(button("Collapse All").disabled).toBe(true);
  });

  it("closes a thread from its row's button, and reopens a closed one from its own", () => {
    const open = summary("a1", "Cold open", "projects/a", 1);
    const closed = { ...summary("a2", "Loglines", "projects/a", 2), closed: Date.now() };
    const { chat } = shown([open, closed]);
    expect(action("Cold open").getAttribute("aria-label")).toBe("Close thread");
    action("Cold open").click();
    expect(chat.close).toHaveBeenCalledWith(open, true);
    // Its own button, beside the row's, never a click on the row.
    expect(chat.open).not.toHaveBeenCalled();

    expect(action("Loglines").getAttribute("aria-label")).toBe("Reopen thread");
    action("Loglines").click();
    expect(chat.close).toHaveBeenLastCalledWith(closed, false);
  });

  it("closes a thread carried onto Closed, and reopens one carried back onto the list", () => {
    const open = summary("a1", "Cold open", "projects/a", 1);
    const closed = { ...summary("a2", "Loglines", "projects/a", 2), closed: Date.now() };
    const { chat } = shown([open, closed]);
    const list = document.querySelector(".threads-list") as HTMLElement;
    const over = (target: HTMLElement) => {
      const event = new Event("dragover", { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    opener("Cold open").dispatchEvent(new Event("dragstart", { bubbles: true }));
    // An open thread goes nowhere on the list it is already in.
    expect(over(list)).toBe(false);
    expect(over(closedSection())).toBe(true);
    expect(closedSection().classList.contains("drag-over")).toBe(true);
    closedSection().dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    expect(chat.close).toHaveBeenCalledWith(open, true);
    expect(closedSection().classList.contains("drag-over")).toBe(false);
    opener("Cold open").dispatchEvent(new Event("dragend", { bubbles: true }));

    opener("Loglines").dispatchEvent(new Event("dragstart", { bubbles: true }));
    expect(over(closedSection())).toBe(false);
    expect(over(list)).toBe(true);
    list.dispatchEvent(new Event("drop", { bubbles: true, cancelable: true }));
    expect(chat.close).toHaveBeenLastCalledWith(closed, false);
  });

  it("searches closed threads too, and says when only they match", () => {
    shown([
      summary("a1", "Cold open", "projects/a", 1),
      { ...summary("a2", "Storm prompts", "projects/a", 2), closed: Date.now() },
    ]);
    type("storm");
    expect(groups()).toEqual([]);
    expect(document.querySelector(".threads-list .sidebar-panel-empty")?.textContent).toBe("No open threads match");
    expect(closedTitles()).toEqual(["Storm prompts"]);

    type("cold");
    expect(groups()).toEqual([["a", ["Cold open"]]]);
    expect(document.querySelector(".threads-closed-empty")?.textContent).toBe("No closed threads match");
  });

  it("says when every thread is closed", () => {
    shown([{ ...summary("a1", "Cold open", "projects/a", 1), closed: Date.now() }]);
    expect(document.querySelector(".threads-list .sidebar-panel-empty")?.textContent).toBe("No open threads");
  });

  it("reads the threads again each time it shows", () => {
    const { chat, view } = shown([]);
    view.onShow?.();
    expect(chat.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("Show threads, on a tree row", () => {
  const context = { tab: { kind: "empty" }, pane: undefined } as unknown as CommandContext;
  const target = (path: string, type: SpaceTreeNode["type"] = "directory") => ({
    node: { name: basenameOf(path), path, type },
  });
  const header = (name: string) => group(name).querySelector(".threads-group-header") as HTMLElement;

  afterEach(() => unlistSpace());

  it("stands for a folder that opens a context with threads, and for its AGENTS.md, the space's included", async () => {
    await listSpace({
      files: ["AGENTS.md", "projects/a/AGENTS.md", "projects/a/notes.md", "projects/b/AGENTS.md"],
      folders: ["projects", "projects/a", "projects/b", "notes"],
      scopes: ["projects/a", "projects/b"],
    });
    const { commands } = shown([summary("a1", "Cold open", "projects/a"), summary("r1", "Tags", "")]);
    const offered = (path: string, type?: SpaceTreeNode["type"]) =>
      commands.isEnabled("threads.showContext", context, target(path, type));

    expect(offered("projects/a")).toBe(true);
    expect(offered("projects/a/AGENTS.md", "file")).toBe(true);
    expect(offered("AGENTS.md", "file")).toBe(true);
    // A file in a context, a folder that opens none, and a context with no
    // thread yet.
    expect(offered("projects/a/notes.md", "file")).toBe(false);
    expect(offered("notes")).toBe(false);
    expect(offered("projects/b")).toBe(false);
    expect(commands.isEnabled("threads.showContext", context, { node: null })).toBe(false);
  });

  it("brings the view up on the context, unfolded and highlighted once the read is in", async () => {
    await listSpace({ files: [], folders: ["projects", "projects/a", "projects/b"], scopes: ["projects/a"] });
    const { list, chat, commands, show } = shown([
      summary("a1", "Cold open", "projects/a", 1),
      summary("b1", "Post", "projects/b", 2),
    ]);
    toggle("a").click();
    type("post");
    let read = () => {};
    chat.refresh.mockImplementation(() => new Promise<void>((resolve) => (read = resolve)));

    const ran = commands.run("threads.showContext", context, target("projects/a"));
    await vi.waitFor(() => expect(chat.refresh).toHaveBeenCalled());
    expect(show).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".flash")).toBeNull();

    // The read redraws every group: the flash lands on the header drawn after.
    list.setThreads([summary("a1", "Cold open", "projects/a", 1), summary("b1", "Post", "projects/b", 2)]);
    read();
    await ran;
    expect(search().value).toBe("");
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(body("a").matches(".flash-heading.flash + .flash-body")).toBe(true);
    expect(header("b").classList.contains("flash")).toBe(false);
  });

  it("keeps a search that lists the context", async () => {
    await listSpace({ files: [], folders: ["projects", "projects/a"], scopes: ["projects/a"] });
    const { commands } = shown([summary("a1", "Cold open", "projects/a")]);
    type("cold");
    await commands.run("threads.showContext", context, target("projects/a"));
    expect(search().value).toBe("cold");
    expect(header("a").classList.contains("flash")).toBe(true);
  });
});

describe("All threads, from the right sidebar", () => {
  const context = { tab: { kind: "empty" }, pane: undefined } as unknown as CommandContext;

  it("brings the view up on the showing thread's context, unfolded and its header flashed", async () => {
    const { commands, show } = shown([summary("a1", "Cold open", "projects/a"), summary("b1", "Post", "projects/b")]);
    toggle("a").click();
    await commands.run("threads.show", context, { scope: "projects/a" });
    expect(show).toHaveBeenCalledTimes(1);
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(group("a").querySelector(".threads-group-header")?.classList.contains("flash")).toBe(true);
  });

  it("flashes only the Pinned heading for a context whose open threads are all pinned", async () => {
    const { commands } = shown([
      { ...summary("a1", "Cold open", "projects/a"), pinned: true },
      summary("b1", "Post", "projects/b"),
    ]);
    toggle("Pinned").click();
    await commands.run("threads.show", context, { scope: "projects/a" });
    expect(toggle("Pinned").getAttribute("aria-expanded")).toBe("true");
    expect(group("Pinned").querySelector(".threads-group-header")?.classList.contains("flash")).toBe(true);
    expect(body("Pinned").classList.contains("flash-body")).toBe(false);
  });

  it("brings the view up as it was left when that context has no open thread, a search kept", async () => {
    const { commands, show } = shown([summary("a1", "Cold open", "projects/a")]);
    type("post");
    await commands.run("threads.show", context, { scope: "projects/b" });
    expect(show).toHaveBeenCalledTimes(1);
    expect(search().value).toBe("post");
    expect(document.querySelector(".flash")).toBeNull();
  });
});
