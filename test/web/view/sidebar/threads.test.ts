// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatSummary, SpaceTreeNode } from "../../../../src/protocol/api.ts";
import { basenameOf } from "../../../../src/protocol/rootedPath.ts";
import { CHAT_ROW_MENU, createChatList } from "../../../../web/services/chatList.ts";
import { type CommandContext, createCommands } from "../../../../web/services/commands.ts";
import type { RailStatus } from "../../../../web/services/sidebarViews.ts";
import { createThreadsView } from "../../../../web/view/sidebar/threads.ts";
import { listSpace, unlistSpace } from "../../support/spaceListing.ts";

const HOUR = 60 * 60 * 1000;

function summary(id: string, title: string, scope: string, hoursAgo = 0): ChatSummary {
  const updated = Date.now() - hoursAgo * HOUR;
  return { id, scope, title, created: updated, updated };
}

function shown(chats: ChatSummary[]) {
  const list = createChatList();
  list.setChats(chats);
  const chat = { open: vi.fn(async () => {}), start: vi.fn(), refresh: vi.fn(async () => {}) };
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
    group.querySelector(".threads-group-name")?.textContent,
    [...group.querySelectorAll(".threads-row-title")].map((title) => title.textContent),
  ]);
const group = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".threads-group")].find(
    (each) => each.querySelector(".threads-group-name")?.textContent === name,
  ) as HTMLElement;
const toggle = (name: string) => group(name).querySelector(".threads-group-toggle") as HTMLButtonElement;
const body = (name: string) => group(name).querySelector(".threads-group-body") as HTMLElement;
const row = (title: string) =>
  [...document.querySelectorAll<HTMLElement>(".threads-row")].find(
    (each) => each.querySelector(".threads-row-title")?.textContent === title,
  ) as HTMLElement;
const button = (label: string) => document.querySelector(`[aria-label="${label}"]`) as HTMLButtonElement;
const search = () => document.querySelector(".threads-search") as HTMLInputElement;

function type(text: string): void {
  search().value = text;
  search().dispatchEvent(new Event("input"));
}

describe("the Threads view", () => {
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
    expect(group("a").querySelector(".threads-group-count")?.textContent).toBe("2");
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
    expect(body("a").inert).toBe(false);
    toggle("a").click();
    expect(toggle("a").getAttribute("aria-expanded")).toBe("false");
    expect(group("a").classList.contains("open")).toBe(false);
    // Folded, its rows stay for the body to slide shut over, out of reach.
    expect(body("a").inert).toBe(true);
    // In place, or there would be nothing to slide.
    expect(group("a")).toBe(drawn);

    (group("a").querySelector(".threads-group-count") as HTMLElement).click();
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(body("a").inert).toBe(false);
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
    expect(row("Cold open").getAttribute("aria-current")).toBe("true");
    expect(row("Loglines").querySelector(".threads-row-unread")?.getAttribute("aria-label")).toBe("Unread reply");
    expect(statuses.at(-1)).toEqual({ badge: { text: "1", tone: "count" }, detail: "1 unread thread" });

    list.setShowing("a2");
    expect(row("Loglines").querySelector(".threads-row-unread")).toBeNull();
    expect(statuses.at(-1)).toEqual({});
  });

  it("lists a thread a turn was just sent from, a spinner where its time would be", () => {
    const { list } = shown([summary("a1", "Cold open", "projects/a", 1)]);
    expect(row("Cold open").querySelector(".threads-row-time")).not.toBeNull();

    list.setWorking({ chat: "fresh", scope: "projects/b" });
    expect(groups()).toEqual([
      ["b", ["New thread"]],
      ["a", ["Cold open"]],
    ]);
    expect(row("New thread").querySelector(".threads-row-working")?.getAttribute("aria-label")).toBe("Working");
    expect(row("New thread").querySelector(".threads-row-time")).toBeNull();
  });

  it("shows a row's thread in the assistant, and opens the Threads list's row menu on a right-click", () => {
    const kept = summary("a1", "Cold open", "projects/a");
    const { chat, contextMenu } = shown([kept]);
    row("Cold open").click();
    expect(chat.open).toHaveBeenCalledWith({ id: "a1", scope: "projects/a" });

    row("Cold open").dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5 }));
    expect(contextMenu.open).toHaveBeenCalledWith(
      expect.objectContaining({ menu: CHAT_ROW_MENU, arg: kept, ariaLabel: "Cold open" }),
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

  it("collapses every context, and starts a thread where the assistant's New thread would", () => {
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
    expect(document.querySelector(".threads-list")?.hasAttribute("hidden")).toBe(true);
    expect(document.querySelector(".sidebar-panel-empty")?.textContent).toBe("No threads yet");
  });

  it("keeps the keys on a row as the list redraws", () => {
    const { list } = shown([summary("a1", "Cold open", "projects/a", 1), summary("a2", "Loglines", "projects/a", 2)]);
    row("Loglines").focus();
    list.markUnread("a1");
    expect(document.activeElement).toBe(row("Loglines"));
  });

  it("reads the threads again each time it shows", () => {
    const { chat, view } = shown([]);
    view.onShow?.();
    expect(chat.refresh).toHaveBeenCalledTimes(1);
  });
});

describe("Show Threads, on a tree row", () => {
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

  it("brings the view up on the context, unfolded and its header flashed once the read is in", async () => {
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
    list.setChats([summary("a1", "Cold open", "projects/a", 1), summary("b1", "Post", "projects/b", 2)]);
    read();
    await ran;
    expect(search().value).toBe("");
    expect(toggle("a").getAttribute("aria-expanded")).toBe("true");
    expect(header("a").classList.contains("flash")).toBe(true);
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
