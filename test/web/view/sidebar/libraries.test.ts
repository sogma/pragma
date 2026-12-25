// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  type LibraryEntry,
  type LibraryOffer,
  type LibraryRow,
  postCreateEntry,
  type SpaceTreeNode,
} from "../../../../web/core/apiClient.ts";
import { isWritableRoot } from "../../../../web/core/libraries.ts";
import { must } from "../../../../web/lib/dom.ts";
import type { ListItemTarget } from "../../../../web/lib/listItemMenu.ts";
import { type CommandContext, createCommands } from "../../../../web/services/commands.ts";
import type { DialogHandle, DialogOptions, DialogService, PromptOptions } from "../../../../web/services/dialog.ts";
import { setLocalSort } from "../../../../web/services/folderSorts.ts";
import { createKeybindings } from "../../../../web/services/keybindings.ts";
import { importDroppedFiles } from "../../../../web/services/mediaImport.ts";
import { createMenus, type MenuOpenOptions } from "../../../../web/services/menus.ts";
import * as settings from "../../../../web/services/settings.ts";
import { createTreeActions } from "../../../../web/services/treeActions.ts";
import type { TreeRenderContext } from "../../../../web/view/fileTreeView.ts";
import {
  createLibrariesView,
  createLibraryManager,
  type LibrariesViewDeps,
  type LibraryLocationBridge,
} from "../../../../web/view/sidebar/libraries.ts";
import { fakeDrag } from "../../support/drag.ts";

vi.mock("../../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../web/core/apiClient.ts")>()),
  postLocalSort: vi.fn(async () => undefined),
  postCreateEntry: vi.fn(async (parentPath: string, name: string, type: "file" | "directory") => ({
    path: `${parentPath}/${name}`,
    type,
  })),
}));

vi.mock("../../../../web/services/mediaImport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../web/services/mediaImport.ts")>()),
  importDroppedFiles: vi.fn(async (files: readonly File[], dir: string) => ({
    imported: files.map((file) => `${dir}/${file.name}`),
    refused: [],
    failed: [],
    cancelled: false,
  })),
}));

function library(id: string, missing = false, access: LibraryRow["access"] = "read-only"): LibraryRow {
  return { id, label: `Library ${id}`, path: `/media/${id}`, access, assistant: "none", missing };
}

const tree: SpaceTreeNode[] = [{ name: "a.png", path: "a.png", type: "file" } as SpaceTreeNode];

// The glyph before a dialog's title, from the options it was opened with.
const iconOf = (options: unknown) => (options as { icon?: { glyph?: string } }).icon?.glyph;

type DrawTree = (nodes: SpaceTreeNode[], listPath: string, ctx: TreeRenderContext) => void;
type MoveCall = (moves: readonly { from: string; to: string }[], refreshTree: () => Promise<unknown>) => Promise<[]>;
type TestDeps = LibrariesViewDeps & {
  renderTree: Mock<DrawTree>;
  // What the tree actions call: the move every write's rename or drop asks
  // for, the opens, and the registry their commands sit in.
  move: Mock<MoveCall>;
  open: Mock<(path: string) => Promise<void>>;
  openBeside: Mock<(path: string, edit?: boolean) => Promise<void>>;
  treeCommands: ReturnType<typeof createCommands>;
  drawn: Set<string>;
};

function deps(overrides: Partial<LibrariesViewDeps> = {}): TestDeps {
  // Every tree the panel creates draws through this one spy, so a test reads
  // what was drawn, and under which list path, without holding the tree.
  const renderTree = vi.fn<DrawTree>();
  const tabs = { openEntry: vi.fn(), openEntryBeside: vi.fn(), openFolder: vi.fn() };
  // The rows a test says the tree drew, by rooted path.
  const drawn = new Set<string>();
  const treeCommands = createCommands();
  const move = vi.fn<MoveCall>(async (_moves, refreshTree) => {
    await refreshTree();
    return [];
  });
  const open = vi.fn(async (_path: string) => undefined);
  const openBeside = vi.fn(async (_path: string, _edit?: boolean) => undefined);
  const treeActions = createTreeActions({
    commands: treeCommands,
    menus: createMenus(treeCommands),
    keybindings: createKeybindings(treeCommands),
    dialog: () => ({ confirm: vi.fn(async () => true) }) as unknown as DialogService,
    moveToTrash: { get: () => true },
    open,
    openBeside,
    showCanvasApp: vi.fn(),
    move,
    onDeleted: vi.fn(),
    announce: vi.fn(),
    templateSources: () => [],
    sizeSources: () => [],
    canvasMode: () => ({
      mode: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
      read: Promise.resolve(),
    }),
  });
  return {
    move,
    open,
    openBeside,
    treeCommands,
    drawn,
    treeActions,
    fetchLibraries: vi.fn(async () => ({ libraries: [library("one"), library("two")] })),
    // Every folder lists the same entries unless a test says otherwise.
    fetchLibraryFolder: vi.fn(async () => ({ entries: tree, changes: "1.0" })),
    fetchLibraryTree: vi.fn(async () => tree),
    forgetLibraryTree: vi.fn(),
    onChanged: vi.fn(),
    followLibrary: vi.fn(() => vi.fn()),
    onWritten: vi.fn(() => vi.fn()),
    writesNotified: () => 0,
    createTree: vi.fn((listPath: string) => {
      const element = document.createElement("ul");
      element.className = "rendered";
      const render = (nodes: SpaceTreeNode[], ctx: TreeRenderContext) => renderTree(nodes, listPath, ctx);
      return {
        element,
        render,
        hasRow: (path: string) => drawn.has(path),
        reveal: () => false,
        cursorEntry: () => undefined,
        dispose: vi.fn(),
      };
    }),
    renderTree,
    showExtensions: () => false,
    createMenuButton: vi.fn(() => document.createElement("button")),
    openTreeMenu: vi.fn(),
    notify: vi.fn(),
    tabs: () => tabs,
    show: vi.fn(),
    collapsed: { isCollapsed: vi.fn(() => true), setCollapsed: vi.fn(), expand: vi.fn(), reveal: vi.fn(() => false) },
    ...overrides,
  };
}

async function shown(d: LibrariesViewDeps) {
  const libraries = createLibrariesView(d);
  libraries.view.onShow?.();
  await vi.waitFor(() => expect(d.fetchLibraries).toHaveBeenCalled());
  await Promise.resolve();
  return libraries;
}

function headers(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(".list-item"));
}

function bodyOf(header: HTMLElement): HTMLElement {
  return header.nextElementSibling as HTMLElement;
}

beforeEach(() => {
  settings.sidebarLibrary.set("");
});

describe("createLibrariesView", () => {
  it("renders one row per library, name over path", async () => {
    const { view } = await shown(deps());
    const rows = headers(view.panel);
    expect(rows.map((r) => r.querySelector(".list-item-title")?.textContent)).toEqual(["Library one", "Library two"]);
    expect(rows.map((r) => r.querySelector(".list-item-subtitle")?.textContent)).toEqual(["/media/one", "/media/two"]);
    expect(view.id).toBe("library");
    expect(view.label).toBe("Libraries");
  });

  // Properties stops typing at 80 characters; one written by hand past that
  // is cut in the tooltip alone, never in the file.
  it("shows a library's description as its row's tooltip, cut at 80 characters", async () => {
    const long = `${"word ".repeat(20)}end`;
    const d = deps({
      fetchLibraries: vi.fn(async () => ({
        libraries: [
          { ...library("one"), description: "Frames from the shoot" },
          { ...library("two"), description: long },
          library("three"),
        ],
      })),
    });
    const { view } = await shown(d);
    const [described, cut, plain] = headers(view.panel);

    expect(described.dataset.tooltip).toBe("Frames from the shoot");
    expect(cut.dataset.tooltip).toBe(`${long.slice(0, 79).trimEnd()}…`);
    expect(Array.from(cut.dataset.tooltip ?? "").length).toBeLessThanOrEqual(80);
    expect(plain.dataset.tooltip).toBeUndefined();
    expect(vi.mocked(d.createMenuButton).mock.calls[0][1]).toMatchObject({ description: "Frames from the shoot" });
  });

  // A library root lives outside the space, so it can vanish while the space
  // is perfectly intact — an unmounted drive, a moved folder, or a space
  // synced to a second machine where none of the paths exist. The row has to
  // degrade into something fixable rather than something mysterious.
  it("marks a library whose folder is gone, and refuses to expand it", async () => {
    const d = deps({ fetchLibraries: vi.fn(async () => ({ libraries: [library("one", true), library("two")] })) });
    const { view } = await shown(d);
    const [gone, fine] = headers(view.panel);

    expect(gone.classList.contains("is-unavailable")).toBe(true);
    expect(gone.querySelector(".list-item-subtitle")?.textContent).toBe("Folder not found: /media/one");
    expect(fine.classList.contains("is-unavailable")).toBe(false);

    // Nothing to walk, so the click is inert — the row stays collapsed and
    // no request goes out for a tree that cannot exist.
    gone.click();
    await Promise.resolve();
    expect(d.fetchLibraryFolder).not.toHaveBeenCalled();
    expect(gone.getAttribute("aria-expanded")).toBe("false");
  });

  // The space travels and its folders don't: on a computer that has never
  // located a library, the row says so, with no path to show and nothing to
  // expand, and its ⋮ keeps Locate.
  it("marks a library this computer hasn't located", async () => {
    const unlocated: LibraryRow = {
      id: "one",
      label: "Library one",
      access: "read-only",
      assistant: "none",
      missing: true,
    };
    const d = deps({ fetchLibraries: vi.fn(async () => ({ libraries: [unlocated] })) });
    const { view } = await shown(d);
    const [row] = headers(view.panel);

    expect(row.classList.contains("is-unavailable")).toBe(true);
    expect(row.querySelector(".list-item-subtitle")?.textContent).toBe("Not located on this computer");
    expect(vi.mocked(d.createMenuButton).mock.calls[0][1]).toEqual({
      kind: "library",
      id: "one",
      label: "Library one",
      path: undefined,
      access: "read-only",
      assistant: "none",
      missing: true,
    });
    row.click();
    await Promise.resolve();
    expect(d.fetchLibraryFolder).not.toHaveBeenCalled();
  });

  // Locate is the only way back for a missing library, and it lives on the
  // row's own ⋮ menu — so the row has to say which library it is, and that
  // it is missing, for the command's `when` to gate on.
  it("passes each row's identity and state to its menu button", async () => {
    const d = deps({ fetchLibraries: vi.fn(async () => ({ libraries: [library("one", true), library("two")] })) });
    await shown(d);

    expect(vi.mocked(d.createMenuButton).mock.calls.map(([, target]) => target)).toEqual([
      {
        kind: "library",
        id: "one",
        label: "Library one",
        path: "/media/one",
        access: "read-only",
        assistant: "none",
        missing: true,
      },
      {
        kind: "library",
        id: "two",
        label: "Library two",
        path: "/media/two",
        access: "read-only",
        assistant: "none",
        missing: false,
      },
    ]);
  });

  it("offers the add button only when a way to add one was supplied", async () => {
    const withAdd = await shown(deps({ addLibrary: vi.fn(async () => undefined) }));
    expect(withAdd.view.panel.querySelector(".sidebar-title-action")).not.toBeNull();

    const without = await shown(deps());
    expect(without.view.panel.querySelector(".sidebar-title-action")).toBeNull();
  });

  // Handed the button, which the add menu opens under.
  it("the add button runs the supplied add", async () => {
    const addLibrary = vi.fn(async () => undefined);
    const { view } = await shown(deps({ addLibrary }));
    const button = view.panel.querySelector<HTMLButtonElement>(".sidebar-title-action");
    button?.click();
    expect(addLibrary).toHaveBeenCalledWith(button);
  });

  it("shows the empty and failure states", async () => {
    const emptyView = await shown(deps({ fetchLibraries: vi.fn(async () => ({ libraries: [] })) }));
    expect(emptyView.view.panel.querySelector(".sidebar-panel-empty")?.textContent).toBe(
      "No libraries in this space yet.",
    );

    // A `_libraries.json` that doesn't read says why, where the list would be.
    const problem = "_libraries.json doesn't parse: Unexpected token";
    const broken = await shown(deps({ fetchLibraries: vi.fn(async () => ({ libraries: [], problem })) }));
    expect(broken.view.panel.querySelector(".sidebar-panel-empty")?.textContent).toBe(problem);

    const failed = await shown(deps({ fetchLibraries: vi.fn(async () => Promise.reject(new Error("x"))) }));
    expect(failed.view.panel.querySelector(".sidebar-panel-empty")?.textContent).toBe("Failed to load libraries.");
  });

  it("expanding a row fetches its tree and renders it read-only", async () => {
    const d = deps();
    const { view } = await shown(d);
    const [one] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(bodyOf(one).querySelector(".rendered")).not.toBeNull());

    expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", "");
    // The list's own rooted path, not "": a library's top level is
    // `lib:<id>`, which is what a create row under it has to match.
    expect(d.renderTree).toHaveBeenCalledWith(tree, "lib:one", expect.objectContaining({ readOnly: true }));
    expect(one.getAttribute("aria-expanded")).toBe("true");
  });

  // The panel names the root once instead of re-rooting each path on the way
  // out; composing the rooted form per row is the tree's job.
  it("tells the tree which library it is rendering", async () => {
    const d = deps();
    const { view } = await shown(d);
    headers(view.panel)[1].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());

    expect(vi.mocked(d.renderTree).mock.calls[0][2].root).toEqual({ library: "two" });
  });

  // Opening is a read, so the read-only tree still reports clicks; what a
  // click may open is this panel's rule. The walk already narrowed the tree
  // to kinds that render read-only, so the panel opens whatever it was given
  // rather than filtering twice.
  it("opens every kind the tree listed, at the path the tree reported", async () => {
    const d = deps();
    const { view } = await shown(d);
    headers(view.panel)[0].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());
    const ctx = vi.mocked(d.renderTree).mock.calls[0][2];

    for (const path of ["lib:one/notes.md", "lib:one/shots.table.html", "lib:one/looks.class.html"]) {
      ctx.onOpen(path, document.createElement("div"));
    }
    expect(vi.mocked(d.tabs().openEntry).mock.calls.map(([p]) => p)).toEqual([
      "lib:one/notes.md",
      "lib:one/shots.table.html",
      "lib:one/looks.class.html",
    ]);
  });

  // A read-only library's folder opens too: its gallery only reads.
  it("opens a folder's gallery at the path the tree reported", async () => {
    const d = deps();
    const { view } = await shown(d);
    headers(view.panel)[0].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());
    const ctx = vi.mocked(d.renderTree).mock.calls[0][2];
    expect(ctx.readOnly).toBe(true);

    ctx.onOpenDirectory?.("lib:one/shots");
    expect(d.tabs().openFolder).toHaveBeenCalledWith("lib:one/shots", undefined);
  });

  // A library's tree lists by name, so a sort picked for one of its folders
  // re-lists what shows it, the galleries, and leaves the tree as it is.
  it("re-lists the galleries, not its tree, when a library folder's sort changes", async () => {
    const d = deps();
    const { view } = await shown(d);
    headers(view.panel)[0].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());
    const listed = vi.mocked(d.fetchLibraryFolder).mock.calls.length;
    vi.mocked(d.onChanged).mockClear();

    await setLocalSort("lib:one/shots", { by: "name", order: "desc" });
    expect(d.onChanged).toHaveBeenCalledTimes(1);
    expect(d.fetchLibraryFolder).toHaveBeenCalledTimes(listed);
    await setLocalSort("shots", null);
    expect(d.onChanged).toHaveBeenCalledTimes(1);
  });

  // Collapse state is shared with the space tree, so it has to survive the
  // panel being switched away from and back.
  it("shares one collapse store with the rest of the app and never clears it", async () => {
    const collapsed = {
      isCollapsed: vi.fn(() => true),
      setCollapsed: vi.fn(),
      expand: vi.fn(),
      reveal: vi.fn(() => false),
    };
    const d = deps({ collapsed });
    const { view } = await shown(d);
    const [one, two] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());
    const ctx = vi.mocked(d.renderTree).mock.calls[0][2];
    expect(ctx.isCollapsed).toBe(collapsed.isCollapsed);

    two.click();
    await vi.waitFor(() => expect(bodyOf(two).querySelector(".rendered")).not.toBeNull());
    expect(collapsed.setCollapsed).not.toHaveBeenCalled();
  });

  // Where the user was survives a reload and a trip to another panel: the
  // open library is remembered per browser, and collapsing it is remembered
  // as "open nothing".
  it("re-opens the library it last had open, and forgets it once collapsed", async () => {
    settings.sidebarLibrary.set("two");
    const d = deps();
    const libraries = await shown(d);
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("two", ""));
    expect(headers(libraries.view.panel)[1].getAttribute("aria-expanded")).toBe("true");

    headers(libraries.view.panel)[1].click(); // collapse it
    expect(settings.sidebarLibrary.get()).toBe("");
    headers(libraries.view.panel)[0].click();
    await vi.waitFor(() => expect(settings.sidebarLibrary.get()).toBe("one"));

    // A remembered library that is no longer registered opens nothing.
    settings.sidebarLibrary.set("gone");
    const again = await shown(deps());
    await Promise.resolve();
    expect(headers(again.view.panel).every((row) => row.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  // An explicit reveal wins over the memory, once.
  it("reveal() opens the asked-for library over the remembered one", async () => {
    settings.sidebarLibrary.set("one");
    const d = deps();
    const libraries = await shown(d);
    libraries.reveal("two");
    libraries.view.onShow?.();
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("two", ""));
  });

  // A library's name shown elsewhere (the status bar's path root) navigates
  // here: the panel comes to the front with that library already open.
  it("reveal shows the panel and expands that library", async () => {
    const d = deps();
    const libraries = await shown(d);

    libraries.reveal("two");
    expect(d.show).toHaveBeenCalled();
    // Showing the panel re-lists the libraries, so the expansion has to
    // survive that refresh rather than being applied before it.
    libraries.view.onShow?.();
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("two", ""));
    await vi.waitFor(() => expect(headers(libraries.view.panel)[1].getAttribute("aria-expanded")).toBe("true"));
  });

  // A folder bookmark comes up here as a space one does in the Space view.
  // Its row waits for every open folder to list: "a", above it, listing
  // after it would push the row back out of view.
  it("revealFolder opens a folder in its library, then centres and flashes its row once", async () => {
    const listed: Record<string, SpaceTreeNode[]> = {
      "": [
        { name: "a", path: "a", type: "directory" },
        { name: "shots", path: "shots", type: "directory" },
      ],
      shots: [{ name: "day1", path: "shots/day1", type: "directory" }],
      "shots/day1": [{ name: "b.png", path: "shots/day1/b.png", type: "file" }],
    };
    let listA: (value: { entries: SpaceTreeNode[] }) => void = () => {};
    const fetchLibraryFolder = vi.fn((_id: string, dir: string) =>
      dir === "a"
        ? new Promise<{ entries: SpaceTreeNode[] }>((resolve) => {
            listA = resolve;
          })
        : Promise.resolve({ entries: listed[dir] }),
    );
    const collapsed = { isCollapsed: vi.fn(() => false), setCollapsed: vi.fn(), expand: vi.fn(), reveal: vi.fn() };
    const label = document.createElement("span");
    label.className = "node-label";
    label.dataset.path = "lib:two/shots/day1";
    const render = vi.fn<(nodes: SpaceTreeNode[], ctx: TreeRenderContext) => void>();
    const reveal = vi.fn(() => true);
    const createTree = vi.fn(() => {
      const element = document.createElement("ul");
      element.append(label);
      return { element, render, hasRow: () => true, reveal, cursorEntry: () => undefined, dispose: vi.fn() };
    });
    const d = deps({ fetchLibraryFolder, collapsed, createTree });
    const libraries = await shown(d);

    libraries.revealFolder("lib:two/shots/day1");
    expect(collapsed.reveal).toHaveBeenCalledWith("lib:two/shots/day1");
    expect(collapsed.expand).toHaveBeenCalledWith("lib:two/shots/day1");
    expect(d.show).toHaveBeenCalled();
    libraries.view.onShow?.();
    await vi.waitFor(() =>
      expect(render).toHaveBeenLastCalledWith(
        [listed[""][0], { ...listed[""][1], children: [{ ...listed.shots[0], children: listed["shots/day1"] }] }],
        expect.anything(),
      ),
    );
    expect(headers(libraries.view.panel)[1].getAttribute("aria-expanded")).toBe("true");
    expect(reveal).not.toHaveBeenCalled();

    listA({ entries: [] });
    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("lib:two/shots/day1"));
    expect(label.classList.contains("flash")).toBe(true);

    // A folder opened afterwards lists without pulling the view back.
    render.mock.calls[0][1].onToggleCollapse("lib:two/shots/day1", false);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  // A tab's file comes up the same way, with only the folders above it opened.
  it("revealFile opens the folders above a library's file, then centres and flashes its row", async () => {
    const listed: Record<string, SpaceTreeNode[]> = {
      "": [{ name: "shots", path: "shots", type: "directory" }],
      shots: [{ name: "b.png", path: "shots/b.png", type: "file" }],
    };
    const fetchLibraryFolder = vi.fn((_id: string, dir: string) => Promise.resolve({ entries: listed[dir] }));
    const collapsed = { isCollapsed: vi.fn(() => false), setCollapsed: vi.fn(), expand: vi.fn(), reveal: vi.fn() };
    const label = document.createElement("span");
    label.className = "node-label";
    label.dataset.path = "lib:two/shots/b.png";
    const reveal = vi.fn(() => true);
    const createTree = vi.fn(() => {
      const element = document.createElement("ul");
      element.append(label);
      return { element, render: vi.fn(), hasRow: () => true, reveal, cursorEntry: () => undefined, dispose: vi.fn() };
    });
    const d = deps({ fetchLibraryFolder, collapsed, createTree });
    const libraries = await shown(d);

    libraries.revealFile("lib:two/shots/b.png");
    expect(collapsed.reveal).toHaveBeenCalledWith("lib:two/shots/b.png");
    expect(collapsed.expand).not.toHaveBeenCalledWith("lib:two/shots/b.png");
    expect(d.show).toHaveBeenCalled();
    libraries.view.onShow?.();
    await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("lib:two/shots/b.png"));
    expect(label.classList.contains("flash")).toBe(true);
  });

  it("collapsing or switching clears the previous body", async () => {
    const d = deps();
    const { view } = await shown(d);
    const [one, two] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(bodyOf(one).querySelector(".rendered")).not.toBeNull());

    two.click();
    expect(bodyOf(one).childElementCount).toBe(0);
    expect(bodyOf(one).hidden).toBe(true);
    await vi.waitFor(() => expect(bodyOf(two).querySelector(".rendered")).not.toBeNull());

    two.click();
    expect(bodyOf(two).childElementCount).toBe(0);
    expect(two.getAttribute("aria-expanded")).toBe("false");
  });

  it("ignores a tree that arrives after the row was switched away from", async () => {
    type Listing = { entries: SpaceTreeNode[] };
    let resolveOne: (value: Listing) => void = () => {};
    const fetchLibraryFolder = vi.fn((id: string) =>
      id === "one"
        ? new Promise<Listing>((resolve) => {
            resolveOne = resolve;
          })
        : Promise.resolve({ entries: tree }),
    );
    const d = deps({ fetchLibraryFolder });
    const { view } = await shown(d);
    const [one, two] = headers(view.panel);

    one.click();
    two.click();
    resolveOne({ entries: tree });
    await vi.waitFor(() => expect(bodyOf(two).querySelector(".rendered")).not.toBeNull());

    expect(bodyOf(one).childElementCount).toBe(0);
    expect(d.renderTree).toHaveBeenCalledTimes(1);
  });

  it("reports a failed tree fetch inside the row, naming what went wrong", async () => {
    const d = deps({ fetchLibraryFolder: vi.fn(async () => Promise.reject(new Error("Unknown library"))) });
    const { view } = await shown(d);
    const [one] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(bodyOf(one).textContent).toBe("Unknown library"));
  });

  // A library lists a folder at a time: only its top level until a folder
  // opens, so how big it is never decides how fast it opens.
  it("lists a folder when it opens, and draws its entries under it", async () => {
    const top: SpaceTreeNode[] = [{ name: "shots", path: "shots", type: "directory" }];
    const shots: SpaceTreeNode[] = [{ name: "a.png", path: "shots/a.png", type: "file" }];
    const fetchLibraryFolder = vi.fn(async (_id: string, dir: string) => ({ entries: dir === "" ? top : shots }));
    const collapsed = {
      isCollapsed: vi.fn(() => true),
      setCollapsed: vi.fn(),
      expand: vi.fn(),
      reveal: vi.fn(() => false),
    };
    const d = deps({ fetchLibraryFolder, collapsed });
    const { view } = await shown(d);

    headers(view.panel)[0].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalledWith(top, "lib:one", expect.anything()));
    expect(fetchLibraryFolder).toHaveBeenCalledTimes(1);

    const ctx = d.renderTree.mock.calls[0][2];
    collapsed.isCollapsed.mockReturnValue(false);
    ctx.onToggleCollapse("lib:one/shots", false);
    expect(collapsed.setCollapsed).toHaveBeenCalledWith("lib:one/shots", false);
    await vi.waitFor(() => expect(fetchLibraryFolder).toHaveBeenCalledWith("one", "shots"));
    await vi.waitFor(() =>
      expect(d.renderTree).toHaveBeenLastCalledWith([{ ...top[0], children: shots }], "lib:one", expect.anything()),
    );
  });

  const nested: Record<string, SpaceTreeNode[]> = {
    "": [{ name: "shots", path: "shots", type: "directory" }],
    shots: [{ name: "day1", path: "shots/day1", type: "directory" }],
    "shots/day1": [{ name: "a.png", path: "shots/day1/a.png", type: "file" }],
  };

  it("lists the folders it remembers open, as soon as their parents list", async () => {
    const fetchLibraryFolder = vi.fn(async (_id: string, dir: string) => ({ entries: nested[dir] }));
    const collapsed = {
      isCollapsed: vi.fn(() => false),
      setCollapsed: vi.fn(),
      expand: vi.fn(),
      reveal: vi.fn(() => false),
    };
    const d = deps({ fetchLibraryFolder, collapsed });
    const { view } = await shown(d);

    headers(view.panel)[0].click();
    await vi.waitFor(() =>
      expect(d.renderTree).toHaveBeenLastCalledWith(
        [{ ...nested[""][0], children: [{ ...nested.shots[0], children: nested["shots/day1"] }] }],
        "lib:one",
        expect.anything(),
      ),
    );
  });

  // A change made outside this window lands the way a write here does.
  it("follows the open library for outside changes, and re-lists it when one comes", async () => {
    const stops: ReturnType<typeof vi.fn>[] = [];
    let changed = () => {};
    let read = () => undefined as string | undefined;
    const followLibrary = vi.fn((_id: string, readAt: () => string | undefined, onChanged: () => void) => {
      read = readAt;
      changed = onChanged;
      const stop = vi.fn();
      stops.push(stop);
      return stop;
    });
    const d = deps({ followLibrary });
    const { view } = await shown(d);
    const [one, two] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", ""));
    expect(followLibrary).toHaveBeenLastCalledWith("one", expect.any(Function), expect.any(Function));
    // Followed from the version its listing was read at.
    expect(read()).toBe("1.0");

    vi.mocked(d.fetchLibraryFolder).mockClear();
    changed();
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", ""));

    two.click();
    expect(stops[0]).toHaveBeenCalled();
    expect(followLibrary).toHaveBeenLastCalledWith("two", expect.any(Function), expect.any(Function));
  });

  // A write this window made, a Flow's result say, shows without waiting for
  // the feed: the open library lists again, unless a listing since will hold
  // it; another library's cached tree goes and whatever lists it is told.
  it("re-lists the open library when this window writes into it, and tells for another", async () => {
    let written: (paths: readonly string[], through: number) => void = () => {};
    let count = 0;
    const onWritten = vi.fn((listener: (paths: readonly string[], through: number) => void) => {
      written = listener;
      return vi.fn();
    });
    const d = deps({ onWritten, writesNotified: () => count });
    const { view } = await shown(d);
    headers(view.panel)[0].click();
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", ""));

    vi.mocked(d.fetchLibraryFolder).mockClear();
    vi.mocked(d.onChanged).mockClear();
    count = 1;
    written(["notes"], 1);
    expect(d.fetchLibraryFolder).not.toHaveBeenCalled();
    expect(d.onChanged).not.toHaveBeenCalled();

    count = 2;
    written(["lib:one/Tests"], 2);
    await vi.waitFor(() => expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", ""));
    expect(d.forgetLibraryTree).toHaveBeenCalledWith("one");

    // The listing just made started after write 2, so it holds it.
    vi.mocked(d.fetchLibraryFolder).mockClear();
    written(["lib:one/Tests"], 2);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(d.fetchLibraryFolder).not.toHaveBeenCalled();

    vi.mocked(d.forgetLibraryTree).mockClear();
    vi.mocked(d.onChanged).mockClear();
    count = 3;
    written(["lib:two/still.png"], 3);
    expect(d.forgetLibraryTree).toHaveBeenCalledWith("two");
    expect(d.onChanged).toHaveBeenCalledTimes(1);
    expect(d.fetchLibraryFolder).not.toHaveBeenCalled();
  });

  it("re-lists every listed folder after a write, and forgets the tree its links resolve against", async () => {
    const fetchLibraryFolder = vi.fn(async (_id: string, dir: string) => ({ entries: nested[dir] }));
    const collapsed = {
      isCollapsed: vi.fn(() => false),
      setCollapsed: vi.fn(),
      expand: vi.fn(),
      reveal: vi.fn(() => false),
    };
    const d = deps({ fetchLibraryFolder, collapsed });
    // The tree actions re-read a library through the host it registered.
    const attach = vi.spyOn(d.treeActions, "attach");
    const libraries = await shown(d);
    headers(libraries.view.panel)[0].click();
    await vi.waitFor(() => expect(fetchLibraryFolder).toHaveBeenCalledWith("one", "shots/day1"));
    await Promise.resolve();

    fetchLibraryFolder.mockClear();
    await attach.mock.calls[0][1].refresh();
    expect(fetchLibraryFolder.mock.calls.map(([, dir]) => dir).sort()).toEqual(["", "shots", "shots/day1"]);
    expect(d.forgetLibraryTree).toHaveBeenCalledWith("one");
  });

  // A gallery can show a library folder this panel never opened, so the
  // count asks for the folder's whole subtree, not the listings.
  it("counts a folder's files for its delete confirmation from the folder's whole subtree", async () => {
    const fetchLibraryTree = vi.fn(
      async () =>
        [
          { name: "a.png", path: "shots/a.png", type: "file" },
          {
            name: "day1",
            path: "shots/day1",
            type: "directory",
            children: [{ name: "b.png", path: "shots/day1/b.png", type: "file" }],
          },
        ] as SpaceTreeNode[],
    );
    const d = deps({ fetchLibraryTree });
    const attach = vi.spyOn(d.treeActions, "attach");
    await shown(d);
    const host = attach.mock.calls[0][1];
    expect(await host.countFiles?.("lib:two/shots")).toBe(2);
    expect(fetchLibraryTree).toHaveBeenCalledWith("two", "shots");
    expect(d.fetchLibraryFolder).not.toHaveBeenCalledWith("two", "shots");
  });

  it("says it is loading while a slow library has listed nothing yet", async () => {
    vi.useFakeTimers();
    try {
      let resolveFull: (value: { entries: SpaceTreeNode[] }) => void = () => {};
      const d = deps({
        fetchLibraryFolder: vi.fn(
          () =>
            new Promise<{ entries: SpaceTreeNode[] }>((resolve) => {
              resolveFull = resolve;
            }),
        ),
      });
      const { view } = await shown(d);
      const [one] = headers(view.panel);

      one.click();
      expect(bodyOf(one).querySelector(".tree-loading")).toBeNull();
      await vi.advanceTimersByTimeAsync(200);
      expect(bodyOf(one).querySelector(".tree-loading")?.textContent).toBe("Loading…");

      resolveFull({ entries: tree });
      await vi.advanceTimersByTimeAsync(0);
      expect(bodyOf(one).querySelector(".tree-loading")).toBeNull();
      expect(bodyOf(one).querySelector(".rendered")).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("falls back to a generic message when the failure carries none", async () => {
    const d = deps({ fetchLibraryFolder: vi.fn(async () => Promise.reject("nope")) });
    const { view } = await shown(d);
    const [one] = headers(view.panel);

    one.click();
    await vi.waitFor(() => expect(bodyOf(one).textContent).toBe("Failed to load library contents."));
  });
});

// The row actions live on commands rather than in the panel, so they are
// exercised through the registries the app wires them into.
describe("createLibraryManager", () => {
  const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

  function target(overrides: Partial<Extract<ListItemTarget, { kind: "library" }>> = {}): ListItemTarget {
    return {
      kind: "library",
      id: "one",
      label: "Library one",
      path: "/media/one",
      access: "read-only",
      assistant: "none",
      missing: false,
      ...overrides,
    };
  }

  // A dialog that answers the way the real one does: confirm resolves
  // `confirmed`, and `renameTo` is what the Rename prompt is answered with:
  // null cancels it, and undefined submits the name it opened with. A panel
  // opens into the document, and closes as its close button would.
  function manager({ withBridge = true, confirmed = true, renameTo = undefined as string | null | undefined } = {}) {
    const commands = createCommands();
    const menus = createMenus(commands);
    const open = vi.fn((options: DialogOptions): DialogHandle => {
      const panel = document.createElement("div");
      panel.append(options.content);
      document.body.append(panel);
      let resolve = () => {};
      const closed = new Promise<void>((done) => {
        resolve = done;
      });
      return {
        panel,
        closed,
        close: () => {
          panel.remove();
          resolve();
        },
      };
    });
    const confirm = vi.fn(async () => confirmed);
    const prompt = vi.fn(async (options: PromptOptions) => {
      if (renameTo === null) return null;
      const value = renameTo ?? options.value ?? "";
      await options.submit?.(value);
      return value;
    });
    const setLibraryLabel = vi.fn(async () => undefined);
    const setLibraryDescription = vi.fn(async () => undefined);
    const bridge: LibraryLocationBridge = {
      addLibrary: vi.fn(async () => undefined),
      relocateLibrary: vi.fn(async () => undefined),
    };
    const libraryOffers = vi.fn(async (): Promise<LibraryOffer[]> => []);
    const addOfferedLibrary = vi.fn(
      async (offer: Pick<LibraryOffer, "space" | "id">): Promise<LibraryEntry> => ({
        id: offer.id,
        label: offer.id,
        path: `/media/${offer.id}`,
        access: "read-only",
        assistant: "none",
      }),
    );
    const contextMenu = { open: vi.fn(), close: vi.fn(), isOpen: vi.fn(() => false) };
    const setLibraryAccess = vi.fn(async (_id: string, _access: string) => undefined);
    const setLibraryAssistant = vi.fn(async (_id: string, _assistant: string) => undefined);
    const removeLibrary = vi.fn(async () => undefined);
    const refresh = vi.fn(async () => undefined);
    const newFolder = vi.fn(async () => undefined);
    const reveal = vi.fn();
    const revealFolder = vi.fn();
    const revealFile = vi.fn();
    const { addLibrary } = createLibraryManager({
      commands,
      menus,
      dialog: () => ({ open, confirm, prompt }) as unknown as DialogService,
      bridge: withBridge ? bridge : undefined,
      contextMenu,
      libraryOffers,
      addOfferedLibrary,
      setLibraryAccess,
      setLibraryAssistant,
      setLibraryLabel,
      setLibraryDescription,
      removeLibrary,
      newFolder,
      refresh,
      reveal,
      revealFolder,
      revealFile,
    });
    return {
      revealFolder,
      revealFile,
      commands,
      menus,
      open,
      confirm,
      prompt,
      setLibraryAccess,
      setLibraryAssistant,
      setLibraryLabel,
      setLibraryDescription,
      removeLibrary,
      refresh,
      newFolder,
      reveal,
      bridge,
      contextMenu,
      libraryOffers,
      addOfferedLibrary,
      addLibrary,
    };
  }

  // A folder this computer offers is one click away; a menu holding only
  // Choose folder… would stand between the button and the picker.
  describe("adding from the button", () => {
    const button = () => document.createElement("button");
    const offer = (space: string | undefined, id: string, label: string): LibraryOffer => ({
      ...(space === undefined ? {} : { space }),
      id,
      label,
      path: `/media/${id}`,
    });

    it("opens the picker straight away when nothing is on offer", async () => {
      const { bridge, contextMenu, libraryOffers, addLibrary } = manager();
      await addLibrary(button());
      expect(libraryOffers).toHaveBeenCalledOnce();
      expect(contextMenu.open).not.toHaveBeenCalled();
      expect(bridge.addLibrary).toHaveBeenCalledWith();
    });

    it("offers this computer's folders above Choose folder…, adding a pick by its space and id", async () => {
      const { bridge, contextMenu, addOfferedLibrary, libraryOffers, addLibrary, reveal } = manager();
      libraryOffers.mockResolvedValueOnce([offer("spc_a", "personas", "Personas"), offer(undefined, "art", "Art")]);
      const anchor = button();
      await addLibrary(anchor);

      expect(bridge.addLibrary).not.toHaveBeenCalled();
      const options = contextMenu.open.mock.calls[0][0] as MenuOpenOptions;
      expect(options).toMatchObject({ anchor, ariaLabel: "Add library" });
      const items = options.items ?? [];
      expect(items.map((item) => [item.label, item.description, item.group])).toEqual([
        ["Personas", "/media/personas", "offers"],
        ["Art", "/media/art", "offers"],
        ["Choose folder…", undefined, "picker"],
      ]);

      await items[0].run?.(context, undefined);
      expect(addOfferedLibrary).toHaveBeenLastCalledWith({ space: "spc_a", id: "personas" });
      expect(reveal).toHaveBeenCalledWith("personas");
      await items[1].run?.(context, undefined);
      expect(addOfferedLibrary).toHaveBeenLastCalledWith({ space: undefined, id: "art" });
      expect(bridge.addLibrary).not.toHaveBeenCalled();
      await items[2].run?.(context, undefined);
      expect(bridge.addLibrary).toHaveBeenLastCalledWith();
    });

    // A browser has no picker: the menu offers what this computer knows,
    // and with nothing says how to put a folder on offer.
    it("offers only this computer's folders with no bridge, and says how to add one when there are none", async () => {
      const withOffers = manager({ withBridge: false });
      withOffers.libraryOffers.mockResolvedValueOnce([offer(undefined, "art", "Art")]);
      await withOffers.addLibrary(button());
      const offered = (withOffers.contextMenu.open.mock.calls[0][0] as MenuOpenOptions).items ?? [];
      expect(offered.map((item) => item.label)).toEqual(["Art"]);

      const none = manager({ withBridge: false });
      await none.addLibrary(button());
      const hint = (none.contextMenu.open.mock.calls[0][0] as MenuOpenOptions).items ?? [];
      expect(hint).toEqual([
        { label: "No folders to add yet", description: "Add one with pragma library add <folder>" },
      ]);
      expect(none.bridge.addLibrary).not.toHaveBeenCalled();
    });

    it("closes its menu when the button is clicked again, asking for nothing", async () => {
      const { bridge, contextMenu, libraryOffers, addLibrary } = manager();
      contextMenu.isOpen.mockReturnValueOnce(true);
      await addLibrary(button());
      expect(contextMenu.close).toHaveBeenCalledOnce();
      expect(libraryOffers).not.toHaveBeenCalled();
      expect(bridge.addLibrary).not.toHaveBeenCalled();
    });

    it("says why an offer couldn't be added", async () => {
      const { contextMenu, libraryOffers, addOfferedLibrary, addLibrary, confirm } = manager();
      libraryOffers.mockResolvedValueOnce([offer("spc_a", "art", "Art")]);
      addOfferedLibrary.mockRejectedValueOnce(new Error("This computer has no such library to add"));
      await addLibrary(button());
      await (contextMenu.open.mock.calls[0][0] as MenuOpenOptions).items?.[0].run?.(context, undefined);
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Add library", message: "This computer has no such library to add" }),
      );
    });
  });

  // A plain re-read would open the library the panel last had open, leaving
  // the one just picked shut at the bottom of the list.
  it("opens a library once it is added, and nothing when the picker is cancelled", async () => {
    const added = manager();
    vi.mocked(added.bridge.addLibrary).mockResolvedValueOnce({
      id: "new",
      label: "new",
      path: "/media/new",
      access: "read-only",
      assistant: "none",
    });
    await added.addLibrary();
    expect(added.reveal).toHaveBeenCalledWith("new");

    const cancelled = manager();
    await cancelled.addLibrary();
    expect(cancelled.reveal).not.toHaveBeenCalled();
    expect(cancelled.refresh).not.toHaveBeenCalled();
  });

  // A tab's file or folder, a status bar path's folder or a preset folder
  // names a library's entry: its top shows the library, a folder inside opens
  // down to it, and a file comes up with the folders above it open.
  it("offers Reveal in library on a library's files and folders, the top showing the library", async () => {
    const { commands, reveal, revealFolder, revealFile } = manager();
    expect(commands.get("library.reveal")?.label).toBe("Reveal in library");
    expect(commands.isEnabled("library.reveal", context, { folder: "lib:one", ownView: true })).toBe(true);
    expect(commands.isEnabled("library.reveal", context, { folder: "lib:one/batch", ownView: true })).toBe(true);
    expect(commands.isEnabled("library.reveal", context, { file: "lib:one/batch/a.png" })).toBe(true);
    expect(commands.isEnabled("library.reveal", context, { folder: "notes", ownView: true })).toBe(false);
    expect(commands.isEnabled("library.reveal", context, { file: "notes/a.md" })).toBe(false);
    expect(commands.isEnabled("library.reveal", context, target())).toBe(false);
    // A gallery tile names its entry as a tree row does.
    const tile = (path: string, type: "file" | "directory") => ({
      root: { library: "one" },
      node: { name: path.slice(path.lastIndexOf("/") + 1), path, type },
      naming: {},
    });
    expect(commands.isEnabled("library.reveal", context, tile("lib:one/batch/b.png", "file"))).toBe(true);
    expect(
      commands.isEnabled("library.reveal", context, { node: { name: "a.md", path: "notes/a.md", type: "file" } }),
    ).toBe(false);
    await commands.run("library.reveal", context, tile("lib:one/batch/b.png", "file"));
    await commands.run("library.reveal", context, tile("lib:one/shots", "directory"));
    expect(revealFile).toHaveBeenCalledWith("lib:one/batch/b.png");
    expect(revealFolder).toHaveBeenCalledWith("lib:one/shots");
    await commands.run("library.reveal", context, { folder: "lib:one", ownView: true });
    await commands.run("library.reveal", context, { folder: "lib:one/batch", ownView: true });
    await commands.run("library.reveal", context, { file: "lib:one/batch/a.png" });
    expect(reveal).toHaveBeenCalledWith("one");
    expect(revealFolder).toHaveBeenCalledWith("lib:one/batch");
    expect(revealFile).toHaveBeenCalledWith("lib:one/batch/a.png");
  });

  // Rename, Properties and Remove name no path, so they are offered on every
  // target; only Locate needs the native picker.
  it("offers Rename, Properties and Remove on a library row, with or without the bridge", () => {
    const { commands, menus } = manager();
    expect(commands.isEnabled("library.properties", context, target())).toBe(true);
    expect(commands.isEnabled("library.properties", context, { kind: "site", path: "x" })).toBe(false);
    expect(commands.isEnabled("library.properties", context, undefined)).toBe(false);
    // The description is the space's, so even a library never located here
    // has Properties to edit it in.
    expect(commands.isEnabled("library.properties", context, target({ missing: true }))).toBe(true);
    expect(commands.isEnabled("library.properties", context, target({ missing: true, path: undefined }))).toBe(true);
    expect(
      menus.resolve("listItem", context, target({ missing: true, path: undefined })).map((item) => item.label),
    ).toEqual(["Rename…", "Locate…", "Properties…", "Remove from list"]);
    expect(menus.resolve("listItem", context, target()).map((item) => item.label)).toEqual([
      "Rename…",
      "Properties…",
      "Remove from list",
    ]);
    expect(menus.resolve("listItem", context, target({ missing: true })).map((item) => item.label)).toEqual([
      "Rename…",
      "Locate…",
      "Properties…",
      "Remove from list",
    ]);

    const { menus: withoutBridge } = manager({ withBridge: false });
    expect(withoutBridge.resolve("listItem", context, target({ missing: true })).map((item) => item.label)).toEqual([
      "Rename…",
      "Properties…",
      "Remove from list",
    ]);
  });

  // Only the label changes: the id every `lib:<id>/…` path was written with
  // stays, and the folder keeps its name.
  it("renames a library through a prompt, a missing one too, then re-reads the panel", async () => {
    const { commands, prompt, setLibraryLabel, refresh } = manager({ renameTo: "Archive" });
    expect(commands.isEnabled("library.rename", context, target({ missing: true }))).toBe(true);
    expect(commands.isEnabled("library.rename", context, { kind: "site", path: "x" })).toBe(false);
    await commands.run("library.rename", context, target());
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ title: "Rename library", value: "Library one" }));
    expect(iconOf(prompt.mock.calls[0][0])).toBe("library");
    expect(setLibraryLabel).toHaveBeenCalledWith("one", "Archive");
    expect(refresh).toHaveBeenCalled();
  });

  it("writes nothing for a cancelled or unchanged name", async () => {
    const cancelled = manager({ renameTo: null });
    await cancelled.commands.run("library.rename", context, target());
    expect(cancelled.setLibraryLabel).not.toHaveBeenCalled();
    expect(cancelled.refresh).not.toHaveBeenCalled();

    const unchanged = manager();
    await unchanged.commands.run("library.rename", context, target());
    expect(unchanged.setLibraryLabel).not.toHaveBeenCalled();
  });

  it("offers New Folder at a writable library's root only", async () => {
    const { commands, menus, newFolder } = manager();
    const writable = target({ access: "read-write" });
    expect(commands.isEnabled("library.newFolder", context, target())).toBe(false);
    expect(commands.isEnabled("library.newFolder", context, target({ access: "read-write", missing: true }))).toBe(
      false,
    );
    expect(menus.resolve("listItem", context, writable).map((item) => item.label)).toEqual([
      "New Folder",
      "Rename…",
      "Properties…",
      "Remove from list",
    ]);
    expect(menus.resolve("listItem", context, writable).filter((item) => !item.icon)).toEqual([]);

    await commands.run("library.newFolder", context, writable);
    expect(newFolder).toHaveBeenCalledWith("one");
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  // Opens Properties on `row` and hands back its parts: each text field by
  // its label, each picker by its name, a pick from a picker's menu, and a
  // close that waits for the saves closing starts.
  function properties(m: ReturnType<typeof manager>, row: ListItemTarget, command = "library.properties") {
    const running = m.commands.run(command, context, row);
    const options = m.open.mock.calls.at(-1)?.[0] as DialogOptions;
    const handle = m.open.mock.results.at(-1)?.value as DialogHandle;
    const { content } = options;
    const field = (label: string) => {
      const named = [...content.querySelectorAll("label")].find((each) => each.textContent === label);
      return must<HTMLInputElement>(`#${named?.htmlFor}`, content);
    };
    const picker = (name: string) => content.querySelector<HTMLButtonElement>(`button[aria-label^="${name}:"]`);
    const menuOf = (name: string) => {
      picker(name)?.click();
      const [opened] = m.contextMenu.open.mock.calls.at(-1) ?? [];
      return (opened as MenuOpenOptions | undefined)?.items ?? [];
    };
    const pick = async (name: string, label: string) => {
      const item = menuOf(name).find((each) => each.label === label);
      await item?.run?.(context, undefined);
      await settle();
    };
    const type = async (label: string, value: string, end: "Enter" | "blur") => {
      const input = field(label);
      input.value = value;
      input.dispatchEvent(end === "Enter" ? new KeyboardEvent("keydown", { key: "Enter" }) : new FocusEvent("blur"));
      await settle();
    };
    const close = async () => {
      handle.close();
      await running;
    };
    return { options, content, field, picker, menuOf, pick, type, close };
  }

  it("opens on the library's folder, name and description, then what Pragma and the assistant may do", async () => {
    const m = manager();
    const shown = properties(m, target({ access: "read-write", assistant: "read-only", description: "Frames" }));

    expect((shown.options.title as Node).textContent).toBe("Properties: Library one");
    expect(iconOf(shown.options)).toBe("library");
    expect(shown.field("Name").value).toBe("Library one");
    expect(shown.field("Description").value).toBe("Frames");
    expect(shown.field("Description").maxLength).toBe(80);
    const [first, computer] = shown.content.querySelectorAll(".settings-card");
    const labels = [...first.children].map((row) => row.querySelector(".field-row-title, label")?.textContent);
    expect(labels).toEqual(["Folder", "Name", "Description"]);
    expect(shown.content.querySelector(".settings-group-note")).toBeNull();
    expect(computer.parentElement?.querySelector(".settings-group-title")?.textContent).toBe("Access");
    const rows = [...shown.content.querySelectorAll(".field-row")].map((row) => row.textContent);
    expect(rows).toEqual([
      "Folder/media/one",
      expect.stringMatching(/^YouYou and the Flows you run\. This computer only\./),
      expect.stringMatching(
        /^AssistantWhat the chat model can see or change in this library\. Never more than your access\./,
      ),
    ]);
    expect(shown.picker("You")?.getAttribute("aria-label")).toBe("You: Read & write");
    expect(shown.picker("Assistant")?.getAttribute("aria-label")).toBe("Assistant: Read only");
    expect(shown.menuOf("You").map((item) => item.label)).toEqual(["Read only", "Read & write"]);
    expect(shown.menuOf("Assistant").map((item) => item.label)).toEqual(["None", "Read only", "Read & write"]);
    // Saved as each change is made, so nothing waits on a button.
    expect(shown.content.querySelectorAll("button")).toHaveLength(2);
    await shown.close();
    expect(m.refresh).not.toHaveBeenCalled();
  });

  it("lands on the assistant's access from a line saying the assistant can't see the library", async () => {
    const m = manager();
    const plain = properties(m, target());
    expect(plain.options.initialFocus).toBeUndefined();
    await plain.close();

    const shown = properties(m, target(), "library.assistant");
    const assistant = shown.picker("Assistant");
    expect(shown.options.initialFocus).toBe(assistant);
    expect(assistant?.closest(".field-row")?.classList.contains("flash")).toBe(true);
    await shown.close();

    const unlocated = properties(m, target({ missing: true, path: undefined }), "library.assistant");
    expect(unlocated.options.initialFocus).toBeUndefined();
    await unlocated.close();
  });

  it("shows no access or assistant for a library it hasn't located", async () => {
    const m = manager();
    const shown = properties(m, target({ missing: true, path: undefined }));

    const rows = [...shown.content.querySelectorAll(".field-row")].map((row) => row.textContent);
    expect(rows).toEqual(["FolderNot located on this computer"]);
    expect(shown.content.querySelector(".settings-group-title")).toBeNull();
    expect(shown.picker("You")).toBeNull();
    expect(shown.picker("Assistant")).toBeNull();
    expect(shown.field("Name").value).toBe("Library one");
    await shown.close();
  });

  it("saves a changed name on Enter, a blank one as the folder's name, and follows it in the title", async () => {
    const m = manager();
    const shown = properties(m, target());

    await shown.type("Name", "  Reels  ", "Enter");
    expect(m.setLibraryLabel).toHaveBeenLastCalledWith("one", "Reels");
    expect(shown.field("Name").value).toBe("Reels");
    expect((shown.options.title as Node).textContent).toBe("Properties: Reels");

    await shown.type("Name", " ", "blur");
    expect(m.setLibraryLabel).toHaveBeenLastCalledWith("one", "");
    expect(shown.field("Name").value).toBe("one");
    expect((shown.options.title as Node).textContent).toBe("Properties: one");

    await shown.close();
    expect(m.setLibraryLabel).toHaveBeenCalledTimes(2);
    // The rows carry the name into the next open, so the panel is read again.
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });

  it("saves a description when it loses focus, trimmed, and nothing for one left as it was", async () => {
    const m = manager();
    const shown = properties(m, target({ description: "Frames" }));

    await shown.type("Description", "Frames", "blur");
    expect(m.setLibraryDescription).not.toHaveBeenCalled();
    await shown.type("Description", "  Frames from the shoot  ", "blur");
    expect(m.setLibraryDescription).toHaveBeenLastCalledWith("one", "Frames from the shoot");
    await shown.type("Description", "", "Enter");
    expect(m.setLibraryDescription).toHaveBeenLastCalledWith("one", "");
    await shown.close();
    expect(m.setLibraryDescription).toHaveBeenCalledTimes(2);
  });

  it("saves the access and the assistant's as each is picked", async () => {
    const m = manager();
    const shown = properties(m, target());

    await shown.pick("You", "Read & write");
    expect(m.setLibraryAccess).toHaveBeenCalledWith("one", "read-write");
    await shown.pick("Assistant", "Read only");
    expect(m.setLibraryAssistant).toHaveBeenCalledWith("one", "read-only");
    await shown.pick("Assistant", "Read only");
    expect(m.setLibraryAssistant).toHaveBeenCalledTimes(1);
    await shown.close();
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });

  it("offers the assistant Read & write only under Read & write access, and lowers it with the access", async () => {
    const m = manager();
    const shown = properties(m, target());
    const readWrite = () => shown.menuOf("Assistant").find((item) => item.label === "Read & write");

    expect(readWrite()?.disabled?.(context, undefined)).toBe(true);
    await shown.pick("You", "Read & write");
    expect(readWrite()?.disabled?.(context, undefined)).toBe(false);
    await shown.pick("Assistant", "Read & write");
    expect(m.setLibraryAssistant).toHaveBeenLastCalledWith("one", "read-write");

    // The server holds a Read & write assistant to Read only with the access.
    await shown.pick("You", "Read only");
    expect(m.setLibraryAccess).toHaveBeenLastCalledWith("one", "read-only");
    expect(shown.picker("Assistant")?.getAttribute("aria-label")).toBe("Assistant: Read only");
    expect(m.setLibraryAssistant).toHaveBeenCalledTimes(1);
    await shown.close();
  });

  it("shows a failed save under its card and puts the control back", async () => {
    const m = manager();
    m.setLibraryAccess.mockRejectedValueOnce(new Error("The library is gone"));
    m.setLibraryLabel.mockRejectedValueOnce(new Error("Couldn't write _libraries.json"));
    const shown = properties(m, target());
    const [spaceGroup, computerGroup] = shown.content.querySelectorAll(".settings-group");

    await shown.pick("You", "Read & write");
    expect(shown.picker("You")?.getAttribute("aria-label")).toBe("You: Read only");
    expect(computerGroup.querySelector(".settings-group-note.inline-error")?.textContent).toBe("The library is gone");

    await shown.type("Name", "Reels", "Enter");
    expect(shown.field("Name").value).toBe("Library one");
    expect(spaceGroup.querySelector(".inline-error")?.textContent).toBe("Couldn't write _libraries.json");

    // The next save that lands takes the message away.
    await shown.pick("You", "Read & write");
    expect(computerGroup.querySelector(".inline-error")).toBeNull();
    await shown.close();
  });

  it("saves what a field still holds when the dialog closes, then re-reads the panel", async () => {
    const m = manager();
    const shown = properties(m, target());
    shown.field("Name").value = "Archive";
    shown.field("Description").value = "Old reels";

    await shown.close();
    expect(m.setLibraryLabel).toHaveBeenCalledWith("one", "Archive");
    expect(m.setLibraryDescription).toHaveBeenCalledWith("one", "Old reels");
    expect(m.refresh).toHaveBeenCalledTimes(1);
  });

  it("says why a save failed once the dialog has closed", async () => {
    const m = manager();
    m.setLibraryLabel.mockRejectedValueOnce(new Error("Couldn't write _libraries.json"));
    const shown = properties(m, target());
    shown.field("Name").value = "Archive";

    await shown.close();
    expect(m.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Properties: Library one", message: "Couldn't write _libraries.json" }),
    );
    expect(m.refresh).not.toHaveBeenCalled();
  });

  it("takes back a field's unsaved text on Escape before closing", async () => {
    const m = manager();
    const shown = properties(m, target());
    const name = shown.field("Name");
    name.focus();
    name.value = "Half typed";

    expect(shown.options.onEscape?.()).toBe(true);
    expect(name.value).toBe("Library one");
    expect(shown.options.onEscape?.()).toBe(false);
    await shown.close();
    expect(m.setLibraryLabel).not.toHaveBeenCalled();
  });

  it("removes a library after confirmation, then re-reads the panel", async () => {
    const { commands, confirm, removeLibrary, refresh } = manager();
    await commands.run("library.remove", context, target());

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true }));
    expect(iconOf((confirm.mock.calls[0] as unknown[])[0])).toBe("library");
    expect(removeLibrary).toHaveBeenCalledWith("one");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("removes nothing when the confirmation is declined", async () => {
    const { commands, removeLibrary, refresh } = manager({ confirmed: false });
    await commands.run("library.remove", context, target());

    expect(removeLibrary).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });
});

// Permission drives what the tree offers. A read-only library renders
// locked; a read-write one takes the shared tree actions on its own root,
// and every path it names is rooted.
describe("a writable library's tree", () => {
  const writableDeps = (overrides: Partial<LibrariesViewDeps> = {}) =>
    deps({ fetchLibraries: vi.fn(async () => ({ libraries: [library("one", false, "read-write")] })), ...overrides });

  async function expanded(d: TestDeps) {
    const libraries = await shown(d);
    headers(libraries.view.panel)[0].click();
    await vi.waitFor(() => expect(d.renderTree).toHaveBeenCalled());
    return libraries;
  }

  const contextOf = (d: TestDeps) =>
    vi.mocked(d.renderTree).mock.calls[vi.mocked(d.renderTree).mock.calls.length - 1][2];
  const one = { library: "one" };
  // As the tree hands its rows over: each path rooted.
  const node = { name: "a.md", path: "lib:one/notes/a.md", type: "file" } as SpaceTreeNode;
  const folder = { name: "batch", path: "lib:one/batch", type: "directory", children: [] } as SpaceTreeNode;
  const run = (d: TestDeps, command: string, arg: unknown) => d.treeCommands.run(command, context, arg);
  const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

  const alert = vi.fn();
  beforeEach(() => vi.stubGlobal("alert", alert));
  afterEach(() => {
    vi.unstubAllGlobals();
    alert.mockClear();
    vi.mocked(postCreateEntry).mockClear();
    vi.mocked(importDroppedFiles).mockClear();
  });

  it("renders unlocked, and a read-only one stays locked", async () => {
    const writable = writableDeps();
    await expanded(writable);
    expect(contextOf(writable).readOnly).toBe(false);

    const readOnly = deps();
    await expanded(readOnly);
    expect(contextOf(readOnly).readOnly).toBe(true);
  });

  // The tab lock reads the same listing this panel draws from, so a library
  // opened in the editor is editable exactly when its rows are.
  it("publishes the permissions it listed, so the tab lock agrees", async () => {
    await shown(writableDeps());
    expect(isWritableRoot({ library: "one" })).toBe(true);

    await shown(deps());
    expect(isWritableRoot({ library: "one" })).toBe(false);
    // The space is always writable; nothing about a library changes that.
    expect(isWritableRoot("space")).toBe(true);
  });

  // A read-only library's folders still open as a gallery from the menu; its
  // files have nothing to offer, so they open none.
  it("opens the tree menu on its root with the row, and a read-only one on folders only", async () => {
    const writable = writableDeps();
    await expanded(writable);
    contextOf(writable).onContextMenu(new MouseEvent("contextmenu"), node);
    expect(writable.openTreeMenu).toHaveBeenCalledWith(expect.any(MouseEvent), { root: one, node });

    const readOnly = deps();
    await expanded(readOnly);
    contextOf(readOnly).onContextMenu(new MouseEvent("contextmenu"), node);
    expect(readOnly.openTreeMenu).not.toHaveBeenCalled();
    contextOf(readOnly).onContextMenu(new MouseEvent("contextmenu"), folder);
    expect(readOnly.openTreeMenu).toHaveBeenCalledWith(expect.any(MouseEvent), { root: one, node: folder });
  });

  it("picks several rows and takes the Delete key where it writes, one at a time where it can't", async () => {
    const writable = writableDeps();
    await expanded(writable);
    expect(contextOf(writable).selectsMany).toBe(true);
    expect(contextOf(writable).onDelete).toBeTypeOf("function");

    const readOnly = deps();
    await expanded(readOnly);
    expect(contextOf(readOnly).selectsMany).toBe(false);
    expect(contextOf(readOnly).onDelete).toBeUndefined();
  });

  it("opens the menu of a right-clicked selection with every row", async () => {
    const d = writableDeps();
    await expanded(d);
    const other = { name: "b.md", path: "lib:one/b.md", type: "file" } as SpaceTreeNode;
    contextOf(d).onContextMenu(new MouseEvent("contextmenu"), node, [node, other]);
    expect(d.openTreeMenu).toHaveBeenCalledWith(expect.any(MouseEvent), { root: one, node, selection: [node, other] });
  });

  // The gesture the feature exists for: a take dragged off the desktop
  // lands in the folder it was dropped on, or beside the file it was dropped
  // on, in that library's own root; the tree is re-read and the last file
  // opened once its row is there.
  it("copies dropped desktop files into the dropped-on folder and opens the last", async () => {
    const d = writableDeps();
    await expanded(d);
    d.drawn.add("lib:one/batch/still.png");
    const files = [new File(["x"], "take.mp4"), new File(["x"], "still.png")];
    contextOf(d).onDrop(fakeDrag("drop", { files }).event, folder, "into");
    await vi.waitFor(() => expect(d.open).toHaveBeenCalledWith("lib:one/batch/still.png"));
    expect(vi.mocked(importDroppedFiles).mock.calls[0][1]).toBe("lib:one/batch");
    expect(d.fetchLibraryFolder).toHaveBeenCalledTimes(2);

    contextOf(d).onDrop(fakeDrag("drop", { files: [new File(["x"], "b.mp4")] }).event, node, "before");
    await vi.waitFor(() => expect(importDroppedFiles).toHaveBeenCalledTimes(2));
    expect(vi.mocked(importDroppedFiles).mock.calls[1][1]).toBe("lib:one/notes");
  });

  it("moves a row dragged into another folder of the same library", async () => {
    const d = writableDeps();
    await expanded(d);
    contextOf(d).onDragStart([node]);
    contextOf(d).onDrop(fakeDrag("drop").event, folder, "into");
    expect(d.move).toHaveBeenCalledWith(
      [{ from: "lib:one/notes/a.md", to: "lib:one/batch/a.md" }],
      expect.any(Function),
      { settleTaken: expect.any(Function) },
    );

    contextOf(d).onDragStart([node]);
    const top = { name: "b.md", path: "lib:one/b.md", type: "file" } as SpaceTreeNode;
    contextOf(d).onDrop(fakeDrag("drop").event, top, "after");
    expect(d.move).toHaveBeenLastCalledWith(
      [{ from: "lib:one/notes/a.md", to: "lib:one/a.md" }],
      expect.any(Function),
      { settleTaken: expect.any(Function) },
    );
    expect(importDroppedFiles).not.toHaveBeenCalled();
  });

  // Between roots a move is a copy, which the move route refuses; a library
  // keeps no binder order, so a drop beside a sibling changes nothing.
  it("ignores a row from another root, beside its own folder's rows, or into itself", async () => {
    const d = writableDeps();
    await expanded(d);
    const nested = { name: "inner", path: "lib:one/batch/inner", type: "directory", children: [] } as SpaceTreeNode;
    const sibling = { name: "b.md", path: "lib:one/notes/b.md", type: "file" } as SpaceTreeNode;
    d.treeActions.editing().onDragStart([{ name: "a.md", path: "notes/a.md", type: "file" } as SpaceTreeNode]);
    contextOf(d).onDrop(fakeDrag("drop").event, folder, "into");
    d.treeActions.editing({ library: "two" }).onDragStart([{ ...node, path: "lib:two/a.md" }]);
    contextOf(d).onDrop(fakeDrag("drop").event, folder, "into");
    contextOf(d).onDragStart([node]);
    contextOf(d).onDrop(fakeDrag("drop").event, sibling, "before");
    contextOf(d).onDragStart([folder]);
    contextOf(d).onDrop(fakeDrag("drop").event, nested, "into");
    contextOf(d).onDragStart([folder]);
    contextOf(d).onDrop(fakeDrag("drop").event, folder, "into");
    expect(d.move).not.toHaveBeenCalled();
  });

  it("a row dropped on the panel outside the rows moves to the library's root", async () => {
    const d = writableDeps();
    const libraries = await expanded(d);
    contextOf(d).onDragStart([node]);
    libraries.view.panel.dispatchEvent(fakeDrag("drop").event);
    expect(d.move).toHaveBeenCalledWith([{ from: "lib:one/notes/a.md", to: "lib:one/a.md" }], expect.any(Function), {
      settleTaken: expect.any(Function),
    });
  });

  it("tells the user what did not land", async () => {
    vi.mocked(importDroppedFiles).mockResolvedValueOnce({
      imported: [],
      refused: ["x.zip"],
      failed: [],
      cancelled: false,
    });
    const d = writableDeps();
    await expanded(d);
    contextOf(d).onDrop(fakeDrag("drop", { files: [new File(["x"], "x.zip")] }).event, node, "into");
    await vi.waitFor(() => expect(alert).toHaveBeenCalledWith(expect.stringContaining("x.zip")));
  });

  // A drop that misses every writable row must not fall through to the
  // browser, which would open the file in place of the app.
  it("catches a drop on a read-only library's panel and says why", async () => {
    const d = deps();
    const libraries = await expanded(d);
    libraries.view.panel.dispatchEvent(fakeDrag("drop", { files: [new File(["x"], "take.mp4")] }).event);
    expect(importDroppedFiles).not.toHaveBeenCalled();
    expect(d.notify).toHaveBeenCalledWith(expect.stringContaining("read-only"));
  });

  it("a drop on the panel outside the rows lands in the open writable library's root", async () => {
    const d = writableDeps();
    const libraries = await expanded(d);
    libraries.view.panel.dispatchEvent(fakeDrag("drop", { files: [new File(["x"], "take.mp4")] }).event);
    await vi.waitFor(() => expect(importDroppedFiles).toHaveBeenCalled());
    expect(vi.mocked(importDroppedFiles).mock.calls[0][1]).toBe("lib:one");
  });

  it("creates under the clicked folder, in that library's root, then opens the file once drawn", async () => {
    const d = writableDeps();
    await expanded(d);
    d.drawn.add("lib:one/notes/take");
    await run(d, "tree.newNote", { root: one, node: { name: "notes", path: "lib:one/notes", type: "directory" } });
    const { pendingCreate } = contextOf(d);
    expect(pendingCreate).toEqual({ parentPath: "lib:one/notes", type: "file", kind: "note" });
    if (!pendingCreate) throw new Error("no name field");

    contextOf(d).onCreateSubmit(pendingCreate, "  take  ");
    await vi.waitFor(() => expect(d.openBeside).toHaveBeenCalledWith("lib:one/notes/take", true));
    expect(postCreateEntry).toHaveBeenCalledWith("lib:one/notes", "take", "file", undefined);
    // The tree is re-read rather than patched, so what shows is what the
    // filesystem answered.
    expect(d.fetchLibraryFolder).toHaveBeenCalledTimes(2);
  });

  // A file holds no children, so the creates give way to Rename on one.
  it("creates at the library root for the empty area, and nothing on a file", async () => {
    const d = writableDeps();
    await expanded(d);
    const onFile = { root: one, node };
    expect(d.treeCommands.isEnabled("tree.newFolder", context, onFile)).toBe(false);

    await run(d, "tree.newNote", { root: one, node: null });
    expect(contextOf(d).pendingCreate).toEqual({ parentPath: "lib:one", type: "file", kind: "note" });
  });

  // Started from a collapsed row's ⋮, the input row needs a tree to sit in.
  it("opens the library first when a new folder starts on a collapsed one", async () => {
    const d = writableDeps();
    const libraries = await shown(d);
    expect(d.renderTree).not.toHaveBeenCalled();

    await libraries.newFolder("one");
    expect(d.fetchLibraryFolder).toHaveBeenCalledWith("one", "");
    expect(headers(libraries.view.panel)[0].getAttribute("aria-expanded")).toBe("true");
    expect(contextOf(d).pendingCreate).toEqual({ parentPath: "lib:one", type: "directory" });
  });

  it("renames in place, naming both ends rooted", async () => {
    const d = writableDeps();
    await expanded(d);
    await run(d, "tree.rename", { root: one, node });
    expect(contextOf(d).editingPath).toBe("lib:one/notes/a.md");

    contextOf(d).onRenameSubmit(node, "b.md");
    await vi.waitFor(() =>
      expect(d.move).toHaveBeenCalledWith(
        [{ from: "lib:one/notes/a.md", to: "lib:one/notes/b.md" }],
        expect.any(Function),
      ),
    );
    expect(contextOf(d).editingPath).toBeUndefined();
  });

  it("writes nothing when a rename is emptied or unchanged", async () => {
    const d = writableDeps();
    await expanded(d);
    contextOf(d).onRenameSubmit(node, "   ");
    contextOf(d).onRenameSubmit(node, "a.md");
    await Promise.resolve();
    expect(d.move).not.toHaveBeenCalled();
  });

  it("cancelling clears the inline input without writing", async () => {
    const d = writableDeps();
    await expanded(d);
    await run(d, "tree.newNote", { root: one, node: null });
    contextOf(d).onCreateCancel();
    expect(contextOf(d).pendingCreate).toBeUndefined();

    await run(d, "tree.rename", { root: one, node });
    contextOf(d).onRenameCancel();
    expect(contextOf(d).editingPath).toBeUndefined();
    expect(postCreateEntry).not.toHaveBeenCalled();
    expect(d.move).not.toHaveBeenCalled();
  });

  // A gallery tile's name is typed on the tile, so the library needn't be
  // open here; a gallery lists from disk too, and is told the library changed.
  it("writes a name typed elsewhere, and says the library changed", async () => {
    const d = writableDeps();
    await shown(d);
    const naming = { rename: vi.fn(), create: vi.fn() };
    await run(d, "tree.newNote", {
      root: one,
      node: { name: "notes", path: "lib:one/notes", type: "directory" },
      naming,
    });
    naming.create.mock.calls[0][1]("take");
    await vi.waitFor(() => expect(d.openBeside).toHaveBeenCalledWith("lib:one/notes/take", true));
    expect(postCreateEntry).toHaveBeenCalledWith("lib:one/notes", "take", "file", undefined);
    expect(d.onChanged).toHaveBeenCalledTimes(1);
  });
});
