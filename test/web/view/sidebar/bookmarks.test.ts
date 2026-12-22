// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  SpaceBookmark,
  SpaceBookmarkChangeRequestBody,
  SpaceBookmarkGroup,
  SpaceBookmarkItem,
  SpaceBookmarksResponse,
} from "../../../../src/protocol/api.ts";
import { DRAGGED_ENTRY_TYPE, draggedPathInFlight, SELECTION_DRAG_TYPE } from "../../../../web/core/paths.ts";
import { type Bookmarks, bookmarksIn, createBookmarkFolds } from "../../../../web/services/bookmarks.ts";
import { type CommandContext, createCommands } from "../../../../web/services/commands.ts";
import {
  COMMAND_PALETTE,
  type ContextMenuService,
  createMenus,
  type MenuPicks,
} from "../../../../web/services/menus.ts";
import { createBookmarksView, dropPlace } from "../../../../web/view/sidebar/bookmarks.ts";

// A list the test answers, as the server would, once it chooses to.
function list(initial: SpaceBookmarksResponse) {
  let answer: SpaceBookmarksResponse = { bookmarks: [] };
  let answered = false;
  const listeners = new Set<(answer: SpaceBookmarksResponse) => void>();
  const settle = (next: SpaceBookmarksResponse = initial) => {
    answer = next;
    answered = true;
    for (const listener of listeners) listener(answer);
  };
  const change = vi.fn(async (_request: SpaceBookmarkChangeRequestBody) => {});
  const bookmarks: Bookmarks = {
    list: () => answer.bookmarks,
    problem: () => answer.problem,
    has: (path) => bookmarksIn(answer.bookmarks).some((bookmark) => bookmark.path.toLowerCase() === path.toLowerCase()),
    loaded: () => answered,
    read: vi.fn(async () => {}),
    change,
    subscribe: (listener) => {
      listeners.add(listener);
      listener(answer);
      return () => listeners.delete(listener);
    },
  };
  return { bookmarks, change, settle };
}

// Settles once this install's folds are in, which the view waits for.
async function setup(initial: SpaceBookmarksResponse, folded: string[][] = []) {
  const { bookmarks, change, settle } = list(initial);
  const commands = createCommands();
  const menus = createMenus(commands);
  const pickedFrom = vi.fn<MenuPicks["pickedFrom"]>(() => undefined);
  const contextMenu: ContextMenuService & MenuPicks = {
    open: vi.fn(),
    close: vi.fn(),
    isOpen: () => false,
    pickedFrom,
  };
  const draggedEntries = vi.fn<(event: DragEvent) => { path: string }[] | undefined>(() => undefined);
  const confirm = vi.fn(async () => true);
  const saveFolds = vi.fn(async (_groups: string[][]) => undefined);
  const folds = createBookmarkFolds({ load: async () => folded, save: saveFolds });
  let moveHighlight: ((path: string | undefined) => void) | undefined;
  const open = vi.fn();
  const revealFolder = vi.fn();
  const openFolder = vi.fn();
  // As the sidebar does: showing the view reads the list again.
  const show = vi.fn(() => view.onShow?.());
  const view = createBookmarksView({
    bookmarks,
    folds,
    commands,
    menus,
    contextMenu,
    dialog: () => ({ confirm }),
    active: {
      subscribe: (listener) => {
        moveHighlight = listener;
        return () => undefined;
      },
    },
    tabs: () => ({ openEntry: open, openFolder }),
    revealFolder,
    show,
    context: () => none,
    draggedEntries,
    showExtensions: () => false,
  });
  document.body.append(view.panel);
  await folds.load();
  await Promise.resolve();
  const rows = () => [...view.panel.querySelectorAll<HTMLElement>(".bookmark-row .node-label")];
  const groups = () => [...view.panel.querySelectorAll<HTMLElement>(".bookmark-group .node-label")];
  const message = () => view.panel.querySelector(".sidebar-panel-empty") as HTMLElement;
  const field = () => view.panel.querySelector<HTMLInputElement>(".bookmarks-list .editing input");
  return {
    view,
    bookmarks,
    change,
    settle,
    commands,
    menus,
    contextMenu,
    draggedEntries,
    confirm,
    saveFolds,
    open,
    revealFolder,
    show,
    openFolder,
    rows,
    groups,
    field,
    message,
    highlight: (path?: string) => moveHighlight?.(path),
  };
}

const file = (path: string): SpaceBookmark => ({ path, type: "file" });
const folder = (path: string): SpaceBookmark => ({ path, type: "directory" });
const group = (name: string, ...bookmarks: SpaceBookmarkItem[]): SpaceBookmarkGroup => ({ group: name, bookmarks });
const none: CommandContext = { tab: { kind: "empty" }, pane: undefined };

const names = (labels: HTMLElement[]) => labels.map((label) => label.querySelector(".node-name")?.textContent);
const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("the Bookmarks view", () => {
  it("is a rail view, titled and hidden until shown", async () => {
    const { view, bookmarks } = await setup({ bookmarks: [] });
    expect([view.id, view.label]).toEqual(["bookmarks", "Bookmarks"]);
    expect(view.panel.hidden).toBe(true);
    expect(view.panel.querySelector(".sidebar-title")?.textContent).toBe("Bookmarks");
    view.onShow?.();
    expect(bookmarks.read).toHaveBeenCalledOnce();
  });

  it("shows nothing until the list's first answer, then says it is empty", async () => {
    const { message, settle } = await setup({ bookmarks: [] });
    expect(message().hidden).toBe(true);
    settle();
    expect(message().hidden).toBe(false);
    expect(message().textContent).toBe("No bookmarks in this space yet.");
  });

  it("draws a row per bookmark as the tree names its entry", async () => {
    const { rows, settle } = await setup({
      bookmarks: [file("notes/Plan.md"), folder("projects"), { path: "notes/gone.md" }, file("refs/archive.zip")],
    });
    settle();
    expect(names(rows())).toEqual(["Plan", "projects", "gone", "archive.zip"]);
    expect(rows()[0].dataset.tooltip).toBe("notes/Plan.md");
    expect(rows()[2].dataset.tooltip).toBe("Not found: notes/gone.md");
    expect(rows()[2].parentElement?.classList.contains("missing")).toBe(true);
  });

  it("names the folder of two bookmarks that share a name, in any group", async () => {
    const { rows, settle } = await setup({
      bookmarks: [
        file("projects/one/README.md"),
        group("Refs", file("projects/two/readme.md"), file("lib:refs/README.md")),
        file("a.md"),
      ],
    });
    settle();
    expect(rows().map((row) => row.querySelector(".bookmark-folder")?.textContent ?? "")).toEqual([
      "one",
      "two",
      "refs",
      "",
    ]);
  });

  it("says why when the file doesn't read, and offers no new group", async () => {
    const { view, rows, message, settle } = await setup({
      bookmarks: [],
      problem: ".pragma/bookmarks.json doesn't parse",
    });
    settle();
    expect(message().textContent).toBe(".pragma/bookmarks.json doesn't parse");
    expect(rows()).toEqual([]);
    expect(view.panel.querySelector<HTMLElement>(".bookmarks-new-group")?.hidden).toBe(true);
  });

  it("opens a file, reveals a folder and leaves a missing entry be", async () => {
    const { rows, settle, open, revealFolder } = await setup({
      bookmarks: [file("notes/a.md"), folder("projects"), { path: "gone.md" }],
    });
    settle();
    rows()[0].click();
    expect(open).toHaveBeenCalledWith("notes/a.md", { from: { anchor: rows()[0] }, place: undefined });
    press(rows()[1], "Enter");
    expect(revealFolder).toHaveBeenCalledWith("projects");
    rows()[2].click();
    expect(open).toHaveBeenCalledTimes(1);
    expect(revealFolder).toHaveBeenCalledTimes(1);
  });

  it("zooms the tree into a folder on Alt+click, revealing one it can't zoom and opening a file", async () => {
    const { rows, settle, open, revealFolder, commands } = await setup({
      bookmarks: [file("notes/a.md"), folder("projects"), folder("lib:refs/stills")],
    });
    settle();
    const zoomIn = vi.fn();
    commands.register({
      id: "tree.zoomIn",
      label: "Zoom in",
      when: (_, arg) => !String((arg as { folder: string }).folder).startsWith("lib:"),
      run: zoomIn,
    });
    const altClick = (row: HTMLElement) => row.dispatchEvent(new MouseEvent("click", { bubbles: true, altKey: true }));
    altClick(rows()[1]);
    altClick(rows()[0]);
    altClick(rows()[2]);
    expect(zoomIn.mock.calls).toEqual([[none, { folder: "projects" }]]);
    expect(revealFolder.mock.calls).toEqual([["lib:refs/stills"]]);
    expect(open).toHaveBeenCalledWith("notes/a.md", expect.anything());
  });

  it("marks the open file's row, as the tree does", async () => {
    const { rows, highlight, settle } = await setup({ bookmarks: [file("a.md"), file("b.md")] });
    highlight("b.md");
    settle();
    expect(rows().map((row) => row.classList.contains("active"))).toEqual([false, true]);
  });

  it("hands its menu the entry to open and the bookmark to remove", async () => {
    const { rows, settle, contextMenu } = await setup({
      bookmarks: [file("a.md"), folder("projects"), { path: "gone.md" }],
    });
    settle();
    for (const row of rows()) {
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    }
    expect(vi.mocked(contextMenu.open).mock.calls.map(([options]) => [options.menu, options.arg])).toEqual([
      ["bookmark", { bookmark: "a.md", file: "a.md" }],
      ["bookmark", { bookmark: "projects", folder: "projects" }],
      ["bookmark", { bookmark: "gone.md" }],
    ]);
  });

  it("offers Reveal in space or in library for an entry that is there", async () => {
    const { settle, commands, menus } = await setup({ bookmarks: [file("a.md")] });
    settle();
    const named = (arg: unknown, key: string) =>
      typeof arg === "object" &&
      arg !== null &&
      key in arg &&
      typeof (arg as Record<string, unknown>)[key] === "string";
    const inLibrary = (arg: unknown) => named(arg, "file") && String((arg as { file: string }).file).startsWith("lib:");
    commands.register({
      id: "space.reveal",
      label: "Reveal in space",
      when: (_, arg) => named(arg, "file") && !inLibrary(arg),
      run: vi.fn(),
    });
    commands.register({
      id: "library.reveal",
      label: "Reveal in library",
      when: (_, arg) => inLibrary(arg),
      run: vi.fn(),
    });
    const labels = (arg: unknown) => menus.resolve("bookmark", none, arg).map((item) => item.label);
    expect(labels({ bookmark: "a.md", file: "a.md" })).toEqual([
      "Rename bookmark…",
      "Reveal in space",
      "Remove bookmark",
    ]);
    expect(labels({ bookmark: "lib:refs/b.png", file: "lib:refs/b.png" })).toContain("Reveal in library");
    expect(labels({ bookmark: "a.md" })).toEqual(["Rename bookmark…", "Remove bookmark"]);
  });

  it("offers Zoom in for a folder, naming its Alt+click", async () => {
    const { settle, commands, menus } = await setup({ bookmarks: [folder("projects")] });
    settle();
    commands.register({
      id: "tree.zoomIn",
      label: "Zoom in",
      when: (_, arg) => typeof arg === "object" && arg !== null && "folder" in arg,
      run: vi.fn(),
    });
    const items = menus.resolve("bookmark", none, { bookmark: "projects", folder: "projects" });
    expect(items.map((item) => item.label)).toEqual(["Rename bookmark…", "Zoom in", "Remove bookmark"]);
    expect(items.find((item) => item.label === "Zoom in")?.clicks).toEqual(["Alt+Click"]);
    expect(items.filter((item) => !item.icon)).toEqual([]);
  });
});

describe("a bookmark's label", () => {
  const renameRow = (menus: ReturnType<typeof createMenus>, path: string) =>
    menus.resolve("bookmark", none, { bookmark: path }).find((item) => item.label === "Rename bookmark…");

  it("shows in place of its entry's name, the path still in its tooltip", async () => {
    const { rows, settle } = await setup({ bookmarks: [{ ...file("notes/a.md"), label: "Act one" }, file("b.md")] });
    settle();
    expect(names(rows())).toEqual(["Act one", "b"]);
    expect(rows()[0].dataset.tooltip).toBe("notes/a.md");
  });

  it("sits on the bookmark's menu beside Remove bookmark", async () => {
    const { settle, menus } = await setup({ bookmarks: [file("a.md")] });
    settle();
    expect(menus.resolve("bookmark", none, { bookmark: "a.md" }).map((item) => item.label)).toEqual([
      "Rename bookmark…",
      "Remove bookmark",
    ]);
  });

  it("is typed in place, the entry's own name taking it off and an unchanged one writing nothing", async () => {
    const { settle, menus, change, field } = await setup({
      bookmarks: [{ ...file("a.md"), label: "First" }, file("b.md")],
    });
    settle();
    const type = async (path: string, value: string) => {
      await renameRow(menus, path)?.run?.(none, { bookmark: path });
      (field() as HTMLInputElement).value = value;
      field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    };
    await renameRow(menus, "a.md")?.run?.(none, { bookmark: "a.md" });
    expect([field()?.value, field()?.placeholder, field()?.getAttribute("aria-label")]).toEqual([
      "First",
      "a",
      "Bookmark name",
    ]);
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(change).not.toHaveBeenCalled();
    await type("b.md", " Second ");
    await type("a.md", "a");
    expect(change.mock.calls).toEqual([[{ relabel: "b.md", label: "Second" }], [{ relabel: "a.md" }]]);
  });

  it("comes off when the field is emptied, which writes nothing for a bookmark with none", async () => {
    const { settle, menus, change, field } = await setup({
      bookmarks: [{ ...file("a.md"), label: "First" }, file("b.md")],
    });
    settle();
    const empty = async (path: string, value: string) => {
      await renameRow(menus, path)?.run?.(none, { bookmark: path });
      (field() as HTMLInputElement).value = value;
      field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    };
    await empty("b.md", "");
    await empty("a.md", "  ");
    expect(change.mock.calls).toEqual([[{ relabel: "a.md" }]]);
    expect(field()).toBeNull();
  });
});

describe("groups", () => {
  const start = () => ({
    bookmarks: [file("a.md"), group("Refs", file("b.md"), group("Old", file("c.md"))), group("Work")],
  });

  it("draw a row each, what they hold a step in under them", async () => {
    const { view, rows, groups, settle } = await setup(start());
    settle();
    expect(names(groups())).toEqual(["Refs", "Old", "Work"]);
    expect(names(rows())).toEqual(["a", "b", "c"]);
    const order = [...view.panel.querySelectorAll<HTMLElement>(".bookmarks-list .node-label")];
    expect(order.map((label) => [label.textContent, label.style.getPropertyValue("--depth")])).toEqual([
      ["a", "0"],
      ["Refs", "0"],
      ["b", "1"],
      ["Old", "1"],
      ["c", "2"],
      ["Work", "0"],
    ]);
    expect(groups()[0].querySelector(".node-icon")).toBeNull();
    expect(groups()[0].dataset.tooltip).toBe("2 bookmarks");
    expect(order[4].parentElement?.querySelectorAll(".tree-guides > span")).toHaveLength(2);
  });

  it("fold on a click or Enter, as this install saved them", async () => {
    const { rows, groups, settle, saveFolds } = await setup(start(), [["Refs", "Old"]]);
    settle();
    expect(names(rows())).toEqual(["a", "b"]);
    expect(groups()[1].parentElement?.classList.contains("collapsed")).toBe(true);
    groups()[0].click();
    expect(names(rows())).toEqual(["a"]);
    expect(saveFolds).toHaveBeenLastCalledWith([["Refs", "Old"], ["Refs"]]);
    press(groups()[0], "Enter");
    expect(names(rows())).toEqual(["a", "b"]);
  });

  it("start with a name typed where the new group goes, never two of one name", async () => {
    const { view, field, change, settle } = await setup({ bookmarks: [group("New group")] });
    settle();
    view.panel.querySelector<HTMLButtonElement>(".bookmarks-new-group")?.click();
    expect(field()?.value).toBe("New group 2");
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(field()).toBeNull();
    expect(change).not.toHaveBeenCalled();
    view.panel.querySelector<HTMLButtonElement>(".bookmarks-new-group")?.click();
    const input = field() as HTMLInputElement;
    input.value = "  Refs  ";
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(change).toHaveBeenCalledWith({ addGroup: "Refs", parent: [] });
  });

  it("show the name field in an empty list too", async () => {
    const { view, field, message, settle } = await setup({ bookmarks: [] });
    settle();
    view.panel.querySelector<HTMLButtonElement>(".bookmarks-new-group")?.click();
    expect(message().hidden).toBe(true);
    expect(field()?.value).toBe("New group");
  });

  // A redraw would blur the field, which commits it.
  it("redraw only once the name is in", async () => {
    const { view, field, rows, settle } = await setup({ bookmarks: [file("a.md")] });
    settle();
    view.panel.querySelector<HTMLButtonElement>(".bookmarks-new-group")?.click();
    const input = field();
    settle({ bookmarks: [file("a.md"), file("b.md")] });
    expect(field()).toBe(input);
    input?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(rows()).toHaveLength(2);
  });

  it("hand their menu the group by its names", async () => {
    const { groups, settle, contextMenu, menus } = await setup(start());
    settle();
    groups()[1].dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 5, clientY: 5 }));
    const [options] = vi.mocked(contextMenu.open).mock.calls[0];
    expect([options.menu, options.arg]).toEqual(["bookmark-group", { bookmarkGroup: ["Refs", "Old"] }]);
    const labels = (arg: unknown) => menus.resolve("bookmark-group", none, arg).map((item) => item.label);
    expect(labels(options.arg)).toEqual(["New Group", "Rename…", "Remove Group…"]);
    expect(labels({ bookmarkGroup: ["Work"] })).toEqual(["New Group", "Rename…", "Remove Group"]);
    expect(menus.resolve("bookmark-group", none, options.arg).filter((item) => !item.icon)).toEqual([]);
  });

  it("rename in place, a name left as it was writing nothing", async () => {
    const { field, settle, menus, change } = await setup(start(), [["Refs", "Old"]]);
    settle();
    const rename = menus.resolve("bookmark-group", none, { bookmarkGroup: ["Refs", "Old"] })[1];
    await rename.run?.(none, { bookmarkGroup: ["Refs", "Old"] });
    expect(field()?.value).toBe("Old");
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(change).not.toHaveBeenCalled();
    await rename.run?.(none, { bookmarkGroup: ["Refs", "Old"] });
    (field() as HTMLInputElement).value = "Archive";
    field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(change).toHaveBeenCalledWith({ renameGroup: ["Refs", "Old"], name: "Archive" });
  });

  it("ask before a group goes with what it holds", async () => {
    const { settle, menus, change, confirm } = await setup(start());
    settle();
    const remove = (names: string[]) =>
      menus.resolve("bookmark-group", none, { bookmarkGroup: names }).at(-1)?.run?.(none, { bookmarkGroup: names });
    confirm.mockResolvedValueOnce(false);
    await remove(["Refs"]);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Remove “Refs”?",
        message: "Its 2 bookmarks and 1 group go with it. The files stay where they are.",
      }),
    );
    expect(change).not.toHaveBeenCalled();
    await remove(["Refs"]);
    await vi.waitFor(() => expect(change).toHaveBeenCalledWith({ removeGroup: ["Refs"] }));
    await remove(["Work"]);
    await vi.waitFor(() => expect(change).toHaveBeenCalledWith({ removeGroup: ["Work"] }));
    expect(confirm).toHaveBeenCalledTimes(2);
  });
});

describe("Bookmark, Edit bookmark and Remove bookmark", () => {
  it("offers whichever applies to the row a menu was opened on", async () => {
    const { settle, menus } = await setup({ bookmarks: [group("Refs", file("notes/a.md"))] });
    settle();
    menus.register("tree", [
      { command: "bookmarks.add", group: "bookmark" },
      { command: "bookmarks.edit", group: "bookmark" },
    ]);
    const labels = (arg: unknown) => menus.resolve("tree", none, arg).map((item) => item.label);
    expect(labels({ node: { type: "file", path: "notes/a.md" } })).toEqual(["Edit bookmark"]);
    expect(labels({ node: { type: "file", path: "notes/b.md" } })).toEqual(["Bookmark…"]);
    expect(labels({ node: null })).toEqual([]);
  });

  it("asks the list for the change", async () => {
    const { settle, commands, change } = await setup({ bookmarks: [file("notes/a.md")] });
    settle();
    await commands.run("bookmarks.add", none, {
      root: { library: "refs" },
      node: { type: "directory", path: "lib:refs/stills" },
    });
    await commands.run("bookmarks.remove", none, { bookmark: "notes/a.md", file: "notes/a.md" });
    expect(change.mock.calls).toEqual([[{ add: "lib:refs/stills" }], [{ remove: "notes/a.md" }]]);
  });

  it("adds nothing while the file doesn't read", async () => {
    const { settle, commands } = await setup({ bookmarks: [], problem: "broken" });
    settle();
    expect(commands.isEnabled("bookmarks.add", none, { node: { type: "file", path: "a.md" } })).toBe(false);
  });

  it("acts on the focused tab from the palette, Shortcuts listing it under fixed names", async () => {
    const { menus } = await setup({ bookmarks: [] });
    expect(menus.commandsIn(COMMAND_PALETTE, none)).toEqual([
      { command: "bookmarks.add", label: "Bookmark" },
      { command: "bookmarks.edit", label: "Edit bookmark" },
      { command: "bookmarks.remove", label: "Remove bookmark" },
    ]);
  });

  it("brings the view up on the bookmark: its groups opened and its row flashed once the list is read", async () => {
    const { settle, commands, show, bookmarks, rows, saveFolds } = await setup(
      { bookmarks: [file("b.md"), group("Refs", group("Stills", file("notes/a.md")))] },
      [["Refs"], ["Refs", "Stills"]],
    );
    settle();
    // The read redraws every row, as the server's answer does.
    vi.mocked(bookmarks.read).mockImplementation(async () => settle());
    expect(rows().map((row) => row.dataset.path)).toEqual(["b.md"]);
    await commands.run("bookmarks.edit", none, { node: { type: "file", path: "Notes/A.md" } });
    await turn();
    expect(show).toHaveBeenCalledTimes(1);
    expect(rows().map((row) => [row.dataset.path, row.classList.contains("flash")])).toEqual([
      ["b.md", false],
      ["notes/a.md", true],
    ]);
    expect(saveFolds).toHaveBeenLastCalledWith([]);
  });
});

const picker = () => document.querySelector<HTMLElement>(".tree-picker");
const pickerRows = () => [...document.querySelectorAll<HTMLElement>(".tree-picker .node-label")];
const pickerSearch = () => picker()?.querySelector("input") as HTMLInputElement;
const treeRow = (path: string) => ({ node: { type: "file", path } });
// A picker closed without a pick says so a turn later; a flyout hears
// presses a tick after it opens.
const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("Bookmark into a group", () => {
  it("reads Bookmark… only with groups to pick from", async () => {
    const { settle, menus } = await setup({ bookmarks: [file("a.md")] });
    settle();
    menus.register("tree", [{ command: "bookmarks.add" }]);
    expect(menus.resolve("tree", none, treeRow("b.md")).map((item) => item.label)).toEqual(["Bookmark"]);
    settle({ bookmarks: [group("Refs")] });
    expect(menus.resolve("tree", none, treeRow("b.md")).map((item) => item.label)).toEqual(["Bookmark…"]);
  });

  it("opens the picker where the menu stood: Bookmarks first and open, its groups closed", async () => {
    const { settle, commands, contextMenu } = await setup({
      bookmarks: [group("Refs", group("Archive")), group("Looks")],
    });
    settle();
    vi.mocked(contextMenu.pickedFrom).mockReturnValue({ at: { x: 40, y: 60 } });
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    expect(pickerSearch().placeholder).toBe("Bookmark in…");
    expect(names(pickerRows())).toEqual(["Bookmarks", "Refs", "Looks"]);
    expect(pickerRows()[0].querySelector(".node-icon")?.getAttribute("data-entry-icon")).toBe("bookmarks");
    expect(pickerRows()[1].querySelector(".node-icon")).toBeNull();
    expect([picker()?.style.left, picker()?.style.top]).toEqual(["40px", "60px"]);
  });

  // The button opens its menu again, never this picker.
  it("closes the picker opened under a menu's button for a click on that button", async () => {
    const { settle, commands, contextMenu, change } = await setup({ bookmarks: [group("Refs")] });
    settle();
    const button = document.body.appendChild(document.createElement("button"));
    vi.mocked(contextMenu.pickedFrom).mockReturnValue({ at: { x: 0, y: 0 }, under: button });
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    await turn();
    button.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await turn();
    expect(picker()).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });

  it("opens where the palette does when no menu stood anywhere", async () => {
    const { settle, commands } = await setup({ bookmarks: [group("Refs")] });
    settle();
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    expect([picker()?.style.left, picker()?.style.top]).toEqual([
      `${window.innerWidth / 2}px`,
      `${Math.round(window.innerHeight * 0.12)}px`,
    ]);
  });

  it("adds last in the group picked, and opens the groups around it", async () => {
    const { settle, commands, change, groups } = await setup({ bookmarks: [group("Refs", group("Archive"))] }, [
      ["Refs"],
    ]);
    settle();
    expect(names(groups())).toEqual(["Refs"]);
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    pickerSearch().value = "arch";
    pickerSearch().dispatchEvent(new Event("input"));
    press(pickerSearch(), "Enter");
    await turn();
    expect(picker()).toBeNull();
    expect(change.mock.calls).toEqual([[{ add: "notes/a.md", to: { group: ["Refs", "Archive"] } }]]);
    expect(names(groups())).toEqual(["Refs", "Archive"]);
  });

  it("adds at the top level from Enter on Bookmarks, where it starts", async () => {
    const { settle, commands, change } = await setup({ bookmarks: [group("Refs")] });
    settle();
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    press(pickerSearch(), "Enter");
    await turn();
    expect(change.mock.calls).toEqual([[{ add: "notes/a.md" }]]);
  });

  it("adds nothing when the picker closes without a pick", async () => {
    const { settle, commands, change } = await setup({ bookmarks: [group("Refs")] });
    settle();
    await commands.run("bookmarks.add", none, treeRow("notes/a.md"));
    await turn();
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await turn();
    expect(picker()).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });
});

describe("a drop on the rail button", () => {
  const dropped = (types: string[]) => {
    const event = new Event("drop");
    Object.defineProperty(event, "dataTransfer", { value: { types } });
    return event as DragEvent;
  };

  it("takes a drag of entries, but not a bookmark row's or one carrying none", async () => {
    const { view, settle } = await setup({ bookmarks: [] });
    settle();
    const takes = (types: string[]) => view.drop?.takes(dropped(types));
    expect(takes([DRAGGED_ENTRY_TYPE, "text/plain"])).toBe(true);
    expect(takes([SELECTION_DRAG_TYPE])).toBe(true);
    expect(takes(["application/x-pragma-bookmark", DRAGGED_ENTRY_TYPE, "text/plain"])).toBe(false);
    expect(takes(["Files"])).toBe(false);
    expect(takes(["text/plain"])).toBe(false);
  });

  it("bookmarks what it carries at once with no groups, past what is bookmarked already", async () => {
    const { view, settle, change, draggedEntries } = await setup({ bookmarks: [file("b.md")] });
    settle();
    draggedEntries.mockReturnValue([{ path: "a.md" }, { path: "b.md" }, { path: "c.md" }]);
    const button = document.body.appendChild(document.createElement("button"));
    expect(await view.drop?.run(dropped([SELECTION_DRAG_TYPE]), button)).toBe(true);
    expect(change.mock.calls).toEqual([[{ add: "a.md" }], [{ add: "c.md" }]]);
    expect(picker()).toBeNull();
  });

  it("asks where with groups, beside the button, and adds in the group picked", async () => {
    const { view, settle, change, draggedEntries } = await setup({ bookmarks: [group("Refs")] });
    settle();
    draggedEntries.mockReturnValue([{ path: "a.md" }]);
    const button = document.body.appendChild(document.createElement("button"));
    button.getBoundingClientRect = () => ({ top: 100, right: 48 }) as DOMRect;
    const took = view.drop?.run(dropped([DRAGGED_ENTRY_TYPE]), button);
    expect([picker()?.style.left, picker()?.style.top]).toEqual(["52px", "100px"]);
    pickerRows()[1].click();
    expect(await took).toBe(true);
    expect(change.mock.calls).toEqual([[{ add: "a.md", to: { group: ["Refs"] } }]]);
  });

  it("takes nothing, and asks nothing, when all it carries is bookmarked already", async () => {
    const { view, settle, change, draggedEntries } = await setup({ bookmarks: [group("Refs", file("a.md"))] });
    settle();
    draggedEntries.mockReturnValue([{ path: "a.md" }]);
    const button = document.body.appendChild(document.createElement("button"));
    expect(await view.drop?.run(dropped([DRAGGED_ENTRY_TYPE]), button)).toBe(false);
    expect(picker()).toBeNull();
    expect(change).not.toHaveBeenCalled();
  });
});

describe("where a dragged item lands", () => {
  const items = [file("a"), group("G", file("b"), group("H", file("c"))), file("d")];
  const at = (path: string) => ({ path });

  it("before the row under it, after it, into a group or at the end", () => {
    expect(dropPlace(items, at("d"), at("a"), "before")).toEqual({ group: [], before: at("a") });
    expect(dropPlace(items, at("a"), at("b"), "after")).toEqual({ group: ["G"], before: { group: "H" } });
    expect(dropPlace(items, at("a"), { group: ["G"] }, "into")).toEqual({ group: ["G"] });
    expect(dropPlace(items, at("c"), at("d"), "after")).toEqual({ group: [] });
    expect(dropPlace(items, at("b"), undefined, "after")).toEqual({ group: [] });
  });

  it("nowhere when it would stay where it is", () => {
    expect(dropPlace(items, at("a"), at("a"), "after")).toBeUndefined();
    expect(dropPlace(items, at("d"), { group: ["G"] }, "after")).toBeUndefined();
    expect(dropPlace(items, at("c"), { group: ["G", "H"] }, "into")).toBeUndefined();
    expect(dropPlace(items, at("d"), undefined, "after")).toBeUndefined();
  });

  it("nowhere inside a dragged group", () => {
    expect(dropPlace(items, { group: ["G"] }, { group: ["G"] }, "into")).toBeUndefined();
    expect(dropPlace(items, { group: ["G"] }, at("c"), "before")).toBeUndefined();
    expect(dropPlace(items, { group: ["G", "H"] }, at("a"), "before")).toEqual({ group: [], before: at("a") });
  });
});

describe("dragging a row", () => {
  // jsdom draws no boxes, so each row is given one 24px tall at the top:
  // 2 is its upper quarter, 12 its middle and 22 its lower quarter.
  function drag(type: string, target: HTMLElement, clientY = 2, types = ["application/x-pragma-bookmark"]) {
    target.getBoundingClientRect = () => ({ top: 0, height: 24 }) as DOMRect;
    const event = new Event(type, { bubbles: true, cancelable: true });
    const data = new Map<string, string>();
    const setData = (format: string, value: string) => data.set(format, value);
    Object.defineProperty(event, "clientY", { value: clientY });
    Object.defineProperty(event, "dataTransfer", { value: { types, setData, effectAllowed: "" } });
    target.dispatchEvent(event);
    return Object.assign(event, { data });
  }

  it("moves the row it carries to where it is dropped", async () => {
    const { rows, settle, change } = await setup({ bookmarks: [file("a.md"), file("b.md"), file("c.md")] });
    settle();
    drag("dragstart", rows()[2]);
    expect(drag("dragover", rows()[0]).defaultPrevented).toBe(true);
    expect(rows()[0].classList.contains("drag-over-top")).toBe(true);
    drag("drop", rows()[0]);
    expect(change).toHaveBeenCalledWith({ move: { path: "c.md" }, to: { group: [], before: { path: "a.md" } } });
    expect(rows()[0].classList.contains("drag-over-top")).toBe(false);
  });

  it("drops into a group from its middle", async () => {
    const { rows, groups, settle, change } = await setup({ bookmarks: [file("a.md"), group("Refs")] });
    settle();
    drag("dragstart", rows()[0]);
    expect(drag("dragover", groups()[0], 12).defaultPrevented).toBe(true);
    expect(groups()[0].classList.contains("drag-over")).toBe(true);
    drag("drop", groups()[0], 12);
    expect(change).toHaveBeenCalledWith({ move: { path: "a.md" }, to: { group: ["Refs"] } });
  });

  it("takes no drop where a row would stay put, or a group would go into itself", async () => {
    const { rows, groups, settle } = await setup({ bookmarks: [group("Refs", file("a.md")), file("b.md")] });
    settle();
    drag("dragstart", rows()[1]);
    expect(drag("dragover", rows()[1]).defaultPrevented).toBe(false);
    document.dispatchEvent(new Event("dragend"));
    drag("dragstart", groups()[0]);
    expect(drag("dragover", rows()[0], 2).defaultPrevented).toBe(false);
    expect(rows()[0].classList.contains("drag-over-top")).toBe(false);
    expect(drag("dragover", rows()[1], 22).defaultPrevented).toBe(true);
    document.dispatchEvent(new Event("dragend"));
  });

  it("moves a row dropped on the room under the last to the end", async () => {
    const { view, rows, settle, change } = await setup({ bookmarks: [file("a.md"), file("b.md"), file("c.md")] });
    settle();
    drag("dragstart", rows()[0]);
    drag("drop", view.panel.querySelector(".bookmarks-list") as HTMLElement);
    expect(change).toHaveBeenCalledWith({ move: { path: "a.md" }, to: { group: [] } });
  });

  it("takes no drag that isn't a bookmark's", async () => {
    const { rows, settle, change } = await setup({ bookmarks: [file("a.md"), file("b.md")] });
    settle();
    expect(drag("dragover", rows()[0], 2, ["text/plain"]).defaultPrevented).toBe(false);
    drag("drop", rows()[0], 2, ["text/plain"]);
    expect(change).not.toHaveBeenCalled();
  });

  // A redraw would detach the row the browser is carrying.
  it("redraws only once the drop lands", async () => {
    const { rows, settle } = await setup({ bookmarks: [file("a.md"), file("b.md")] });
    settle();
    const carried = rows()[1];
    drag("dragstart", carried);
    settle({ bookmarks: [file("a.md"), file("b.md"), file("c.md")] });
    expect(rows()).toHaveLength(2);
    expect(carried.isConnected).toBe(true);
    document.dispatchEvent(new Event("dragend"));
    expect(rows()).toHaveLength(3);
  });

  // What a note, a Flow or a field reads off a tree row's drag, and what a
  // drop outside the window saves.
  it("carries its entry as the tree row's drag does", async () => {
    const { rows, settle } = await setup({ bookmarks: [file("lib:refs/cat.png"), folder("projects")] });
    settle();
    const allowed = (event: Event) => (event as DragEvent).dataTransfer?.effectAllowed;
    const carried = drag("dragstart", rows()[0]);
    expect(allowed(carried)).toBe("copyMove");
    expect(Object.fromEntries(carried.data)).toEqual({
      "application/x-pragma-bookmark": "lib:refs/cat.png",
      "text/plain": "lib:refs/cat.png",
      [DRAGGED_ENTRY_TYPE]: "file",
      DownloadURL: `image/png:cat.png:${new URL("/api/file/download?path=lib%3Arefs%2Fcat.png", document.baseURI).href}`,
    });
    expect(draggedPathInFlight()).toEqual({ root: { library: "refs" }, path: "cat.png" });
    document.dispatchEvent(new Event("dragend"));
    expect(draggedPathInFlight()).toBeUndefined();
    const folderDrag = drag("dragstart", rows()[1]);
    expect([folderDrag.data.get(DRAGGED_ENTRY_TYPE), allowed(folderDrag)]).toEqual(["directory", "move"]);
    document.dispatchEvent(new Event("dragend"));
  });

  it("carries only its place in the list when its entry is missing, or it is a group", async () => {
    const { rows, groups, settle } = await setup({ bookmarks: [{ path: "gone.md" }, group("Refs")] });
    settle();
    expect([...drag("dragstart", rows()[0]).data.keys()]).toEqual(["application/x-pragma-bookmark"]);
    expect(draggedPathInFlight()).toBeUndefined();
    document.dispatchEvent(new Event("dragend"));
    expect([...drag("dragstart", groups()[0]).data.keys()]).toEqual(["application/x-pragma-bookmark"]);
    document.dispatchEvent(new Event("dragend"));
  });
});
