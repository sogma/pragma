// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isLibraryRoot } from "../../../src/protocol/rootedPath.ts";
import { CLASS_EXTENSION, FLOW_EXTENSION, TABLE_EXTENSION } from "../../../src/protocol/types.ts";
import {
  fetchLinkedFrom,
  type LibraryRow,
  postCreateEntry,
  postDeleteEntry,
  postDuplicateEntry,
  postSaveChatImage,
  type SpaceTreeNode,
  type Tab,
} from "../../../web/core/apiClient.ts";
import { setLibraryPermissions } from "../../../web/core/libraries.ts";
import { CHAT_IMAGE_DRAG_TYPE, DRAGGED_ENTRY_TYPE, noteDragInFlight } from "../../../web/core/paths.ts";
import { COPY_PATH, COPY_SYSTEM_PATH } from "../../../web/lib/copyPath.ts";
import { readPictureSize } from "../../../web/lib/pictureSize.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import {
  type ChooseOptions,
  type ConfirmOptions,
  createDialogService,
  type DialogService,
} from "../../../web/services/dialog.ts";
import type { MoveOptions, TakenMove } from "../../../web/services/entryMove.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { importDroppedFiles } from "../../../web/services/mediaImport.ts";
import { createMenus, type ResolvedMenuItem } from "../../../web/services/menus.ts";
import { lastCanvasSize } from "../../../web/services/settings.ts";
import { createTreeActions, type TreeHost, type TreeTarget } from "../../../web/services/treeActions.ts";
import { flatTags } from "../../support/canvasLayout.ts";
import { fakeDrag } from "../support/drag.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/apiClient.ts")>()),
  postCreateEntry: vi.fn(async (parentPath: string, name: string, type: "file" | "directory") => ({
    path: parentPath ? `${parentPath}/${name}` : name,
    type,
  })),
  postDeleteEntry: vi.fn(async () => ({ pendingUnpublish: 0 })),
  postDuplicateEntry: vi.fn(async () => ({ path: "notes/a 2.md", type: "file" })),
  fetchFolderRows: vi.fn(async () => []),
  fetchLinkedFrom: vi.fn(async () => ({ files: [], links: 0 })),
  postSaveChatImage: vi.fn(async ({ folder, image }: { folder: string; image: string }) => ({
    path: `${folder}/${image}`,
  })),
}));

// What the New Canvas dialog's folder picker lists.
vi.mock("../../../web/core/spaceTree.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/spaceTree.ts")>()),
  getTree: () => listing,
}));

vi.mock("../../../web/lib/pictureSize.ts", () => ({ readPictureSize: vi.fn() }));

vi.mock("../../../web/services/mediaImport.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/services/mediaImport.ts")>()),
  importDroppedFiles: vi.fn(async (files: readonly File[], dir: string) => ({
    imported: files.map((file) => `${dir}/${file.name}`),
    refused: [],
    failed: [],
    cancelled: false,
  })),
}));

const file = (path: string): SpaceTreeNode => ({ name: path.split("/").at(-1) ?? path, path, type: "file" });
const folder = (path: string, children: SpaceTreeNode[] = []): SpaceTreeNode => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type: "directory",
  children,
});

const note = file("notes/a.md");
const notes = folder("notes", [note, file("notes/b.md")]);
const other = folder("other", [file("other/c.md")]);
const listing = [notes, other];
// A library's tree lists a folder at a time, and answers in rooted paths.
const libraryNote = file("lib:one/notes/a.md");
const libraryNotes = folder("lib:one/notes", [libraryNote]);
const libraryListing = [libraryNotes, folder("lib:one/batch")];
const one = { library: "one" };

function find(nodes: readonly SpaceTreeNode[], path: string): SpaceTreeNode | undefined {
  for (const node of nodes) {
    if (node.path === path) return node;
    const inside = node.children && find(node.children, path);
    if (inside) return inside;
  }
  return undefined;
}

const emptyContext: CommandContext = { tab: { kind: "empty" }, pane: undefined };
const tabOn = (path: string): CommandContext => ({
  tab: { kind: "document", path, documentType: "note" } as Tab,
  pane: undefined,
});

// A dialog that answers the way the real one does: a confirm with an action
// runs it, stays open on a throw (then cancelled here), and resolves true once
// it succeeds. `confirmed` answers a confirm without one.
function harness(host: Partial<TreeHost> = {}, { confirmed = true, library = {} as Partial<TreeHost> } = {}) {
  const commands = createCommands();
  const menus = createMenus(commands);
  const keybindings = createKeybindings(commands);
  const thrown: unknown[] = [];
  const confirm = vi.fn(async (options: ConfirmOptions) => {
    if (!options.action) return confirmed;
    try {
      await options.action();
      return true;
    } catch (error) {
      thrown.push(error);
      return false;
    }
  });
  // Answers Cancel unless a test says which button.
  const choose = vi.fn(async (_options: ChooseOptions): Promise<string | null> => null);
  const trash = { on: true };
  const tree: TreeHost = {
    findEntry: (path) => find(listing, path),
    children: (path) => find(listing, path)?.children,
    hasRow: vi.fn(() => true),
    render: vi.fn(),
    refresh: vi.fn(async () => undefined),
    bringIntoView: vi.fn(),
    expand: vi.fn(),
    listsWhole: true,
    trashName: "the Trash",
    ...host,
  };
  const libraryTree: TreeHost = {
    findEntry: (path) => find(libraryListing, path),
    children: (path) => find(libraryListing, path)?.children,
    hasRow: vi.fn(() => true),
    render: vi.fn(),
    refresh: vi.fn(async () => undefined),
    bringIntoView: vi.fn(),
    expand: vi.fn(),
    listsWhole: false,
    trashName: "the .trash folder inside this library",
    ...library,
  };
  const deps = {
    commands,
    menus,
    keybindings,
    dialog: () => ({ confirm, choose }) as unknown as DialogService,
    moveToTrash: { get: () => trash.on },
    open: vi.fn(async () => undefined),
    openBeside: vi.fn(async () => undefined),
    showCanvasApp: vi.fn(),
    move: vi.fn(
      async (moves: readonly { from: string; to: string }[], refreshTree: () => Promise<unknown>, _?: MoveOptions) => {
        await refreshTree();
        return moves.map(({ to }) => ({ path: to }));
      },
    ),
    onDeleted: vi.fn(),
    announce: vi.fn(),
    templateSources: () => [],
    sizeSources: () => [],
    canvasMode: () => ({
      mode: { get: () => undefined, set: vi.fn(), subscribe: () => () => undefined },
      read: Promise.resolve(),
    }),
  };
  const actions = createTreeActions(deps);
  actions.attach((root) => root === "space", tree);
  actions.attach(isLibraryRoot, libraryTree);
  return { actions, tree, libraryTree, deps, commands, menus, confirm, choose, thrown, trash };
}

const alert = vi.fn();
beforeEach(() => {
  vi.stubGlobal("alert", alert);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("creating", () => {
  it("opens the folder it is typed in, then draws the name field there", () => {
    const { actions, tree } = harness();
    actions.startCreate("notes", "file", "note");
    expect(tree.expand).toHaveBeenCalledWith("notes");
    expect(tree.render).toHaveBeenCalled();
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "notes", type: "file", kind: "note" });
  });

  it("titles a note by a typed name no file can carry, and names the file from it", async () => {
    const { actions } = harness();
    actions.startCreate("notes", "file", "note");
    const { pendingCreate, onCreateSubmit } = actions.editing();
    if (!pendingCreate) throw new Error("no name field");
    onCreateSubmit(pendingCreate, "Part 1: Intro");
    await vi.waitFor(() =>
      expect(postCreateEntry).toHaveBeenCalledWith("notes", "Part 1 - Intro.md", "file", "# Part 1: Intro\n"),
    );
    expect(actions.editing().pendingCreate).toBeUndefined();
  });

  it("makes a note with a legal name as typed, trimmed, and nothing for an empty one", async () => {
    const { actions } = harness();
    actions.startCreate("notes", "file", "note");
    const { pendingCreate, onCreateSubmit } = actions.editing();
    if (!pendingCreate) throw new Error("no name field");
    onCreateSubmit(pendingCreate, "   ");
    onCreateSubmit(pendingCreate, "  Plain  ");
    await vi.waitFor(() => expect(postCreateEntry).toHaveBeenCalledWith("notes", "Plain", "file", undefined));
    expect(postCreateEntry).toHaveBeenCalledTimes(1);
  });

  it("gives a Table, a Flow and a Class their extensions", async () => {
    const { commands, actions } = harness();
    for (const [command, name] of [
      ["tree.newTable", "Shots"],
      ["tree.newFlow", "Run"],
      ["tree.newClass", "People"],
    ]) {
      commands.run(command, emptyContext, { node: notes } satisfies TreeTarget);
      const { pendingCreate, onCreateSubmit } = actions.editing();
      if (!pendingCreate) throw new Error("no name field");
      onCreateSubmit(pendingCreate, name);
    }
    await vi.waitFor(() => expect(postCreateEntry).toHaveBeenCalledTimes(3));
    const names = vi.mocked(postCreateEntry).mock.calls.map(([, name]) => name);
    expect(names).toEqual([`Shots${TABLE_EXTENSION}`, `Run${FLOW_EXTENSION}`, `People${CLASS_EXTENSION}`]);
  });

  it("opens the new file beside, but only once its tree drew a row for it", async () => {
    const drawn = harness();
    drawn.actions.startCreate("notes", "file", "note");
    const field = drawn.actions.editing();
    if (!field.pendingCreate) throw new Error("no name field");
    field.onCreateSubmit(field.pendingCreate, "New");
    await vi.waitFor(() => expect(drawn.deps.openBeside).toHaveBeenCalledWith("notes/New", true));
    expect(drawn.tree.refresh).toHaveBeenCalled();
    expect(drawn.deps.showCanvasApp).not.toHaveBeenCalled();

    const hidden = harness({ hasRow: () => false });
    hidden.actions.startCreate("notes", "file", "note");
    const unseen = hidden.actions.editing();
    if (!unseen.pendingCreate) throw new Error("no name field");
    unseen.onCreateSubmit(unseen.pendingCreate, "New");
    await vi.waitFor(() => expect(hidden.tree.refresh).toHaveBeenCalled());
    expect(hidden.deps.openBeside).not.toHaveBeenCalled();
  });

  it("opens a file the assistant made without taking it to Edit mode", async () => {
    const { actions, deps } = harness();
    await actions.revealCreated({ path: "notes/Made.md", type: "file" });
    expect(deps.openBeside).toHaveBeenCalledWith("notes/Made.md", false);
  });

  it("leaves the rail where it was for a canvas the assistant made", async () => {
    const { actions, deps } = harness();
    await actions.revealCreated({ path: "notes/Made.canvas.html", type: "file" });
    expect(deps.openBeside).toHaveBeenCalledWith("notes/Made.canvas.html", false);
    expect(deps.showCanvasApp).not.toHaveBeenCalled();
  });

  it("creates from a zoomed tree's empty space in the folder it lists at its top", () => {
    const { commands, actions, tree } = harness();
    commands.run("tree.newNote", emptyContext, { node: null, top: "notes" } satisfies TreeTarget);
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "notes", type: "file", kind: "note" });
    commands.run("tree.newFolder", emptyContext, { node: other, top: "notes" } satisfies TreeTarget);
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "other", type: "directory" });
    commands.run("tree.newFolder", emptyContext, { node: null } satisfies TreeTarget);
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "", type: "directory" });
    expect(tree.bringIntoView).not.toHaveBeenCalled();
  });

  // A gallery's ⋮ holds these rows with its own target, which no menu
  // argument carries: the flyout's rows need it as much as New Note does.
  it("offers the tree's creates for a folder another surface shows, each made there", async () => {
    const { actions, commands, menus } = harness();
    const naming = { rename: vi.fn(), create: vi.fn() };
    const shown: TreeTarget = { node: null, top: "notes", naming };
    const items = menus.resolveItems(actions.createItems({ arg: shown }), emptyContext);
    expect(items.map((item) => item.label)).toEqual(["New Note", "New Folder", "New"]);
    expect(items[2].submenu?.map((item) => item.label)).toEqual(["Table", "Flow", "Canvas", "Class"]);
    const rows = [...items, ...(items[2].submenu ?? [])];
    for (const item of rows.filter((row) => row.command)) expect(item.arg).toBe(shown);
    // Bare among a menu's rows that wear none.
    expect(rows.filter((row) => row.icon)).toEqual([]);

    await commands.run("tree.newTable", emptyContext, items[2].submenu?.[0].arg);
    expect(naming.create).toHaveBeenCalledWith(
      { parentPath: "notes", type: "file", kind: "table" },
      expect.any(Function),
    );
    expect(actions.editing().pendingCreate).toBeUndefined();
  });

  it("makes a canvas through New Canvas, written with the size picked, and opens it with the rail on Canvas", async () => {
    const made = file("notes/Poster.canvas.html");
    const { commands, deps } = harness({
      findEntry: (path) =>
        path === made.path && vi.mocked(postCreateEntry).mock.calls.length ? made : find(listing, path),
    });
    deps.dialog = () => createDialogService(document.body);
    await commands.run("tree.newCanvas", emptyContext, { node: notes } satisfies TreeTarget);
    await vi.waitFor(() => expect(document.querySelector(".size-dialog-panel")).not.toBeNull());
    expect(document.querySelector(".size-dialog-panel .folder-field")?.textContent).toBe("notes");
    const name = document.querySelector<HTMLInputElement>(".size-dialog-name") as HTMLInputElement;
    name.value = "Poster";
    const width = document.querySelector<HTMLInputElement>('input[aria-label="Width"]') as HTMLInputElement;
    width.value = "800";
    width.dispatchEvent(new Event("input"));
    [...document.querySelectorAll("button")].find((button) => button.textContent === "Create")?.click();

    await vi.waitFor(() => expect(deps.showCanvasApp).toHaveBeenCalledTimes(1));
    expect(deps.openBeside).toHaveBeenCalledWith("notes/Poster.canvas.html", true);
    const [parent, fileName, type, content] = vi.mocked(postCreateEntry).mock.calls[0];
    expect([parent, fileName, type]).toEqual(["notes", "Poster.canvas.html", "file"]);
    expect(flatTags(String(content))).toContain('data-width="800" data-height="1080"');
    expect(content).not.toContain("data-extent");
    expect(lastCanvasSize.get()).toEqual({ width: 800, height: 1080 });
    expect(document.querySelector(".size-dialog-panel")).toBeNull();
    lastCanvasSize.set(undefined);
  });

  it("makes a canvas in the folder picked, which then keeps the mode it was made in", async () => {
    const { commands, deps } = harness();
    deps.dialog = () => createDialogService(document.body);
    const kept = { notes: vi.fn(), other: vi.fn() };
    deps.canvasMode = ((path: "notes" | "other") => ({
      mode: { get: () => undefined, set: kept[path], subscribe: () => () => undefined },
      read: Promise.resolve(),
    })) as typeof deps.canvasMode;
    await commands.run("tree.newCanvas", emptyContext, { node: notes } satisfies TreeTarget);
    const press = (label: string) =>
      [...document.querySelectorAll("button")].find((button) => button.textContent === label)?.click();
    const name = await vi.waitFor(() => {
      const found = document.querySelector<HTMLInputElement>(".size-dialog-name");
      if (!found) throw new Error("The dialog isn't open.");
      return found;
    });
    name.value = "Board";
    press("Infinite");
    document.querySelector<HTMLButtonElement>(".folder-field")?.click();
    await vi.waitFor(() => expect(document.querySelector(".tree-picker")).not.toBeNull());
    document.querySelector<HTMLElement>('.tree-picker [data-path="other"]')?.click();
    press("Create");
    await vi.waitFor(() => expect(kept.other).toHaveBeenCalledWith("infinite"));
    expect(vi.mocked(postCreateEntry).mock.calls[0].slice(0, 2)).toEqual(["other", "Board.canvas.html"]);
    expect(kept.notes).not.toHaveBeenCalled();
  });

  describe("New Canvas for images", () => {
    const openFor = async (images: string[], context = emptyContext) => {
      const at = (path: string) =>
        ["art/poster.canvas.html"].includes(path) || vi.mocked(postCreateEntry).mock.calls.length
          ? file(path)
          : find(listing, path);
      const { actions, deps } = harness({ findEntry: at });
      deps.dialog = () => createDialogService(document.body);
      const opened = vi.fn();
      void actions.newCanvas(context, { images, opened });
      await vi.waitFor(() => expect(document.querySelector(".size-dialog-panel")).not.toBeNull());
      const field = (selector: string) => document.querySelector<HTMLInputElement>(selector) as HTMLInputElement;
      const shown = () => [
        document.querySelector(".size-dialog-panel .folder-field")?.textContent,
        ...[".size-dialog-name", '[aria-label="Width"]', '[aria-label="Height"]'].map((each) => field(each).value),
      ];
      const press = (label: string) =>
        [...document.querySelectorAll("button")].find((button) => button.textContent === label)?.click();
      return { deps, opened, field, shown, press };
    };

    afterEach(() => {
      document.body.replaceChildren();
      lastCanvasSize.set(undefined);
    });

    it("starts on the first one's name, size and folder, and tells once the canvas has opened", async () => {
      vi.mocked(readPictureSize).mockResolvedValue({ width: 640, height: 9 });
      const { deps, opened, shown, press } = await openFor(["art/sunset.jpg", "b.png"]);
      expect(readPictureSize).toHaveBeenCalledWith("art/sunset.jpg");
      expect(shown()).toEqual(["art", "sunset", "640", "16"]);
      press("Create");
      await vi.waitFor(() => expect(opened).toHaveBeenCalledWith("art/sunset.canvas.html"));
      expect(deps.openBeside).toHaveBeenCalledWith("art/sunset.canvas.html", true);
      expect(lastCanvasSize.get()).toBeUndefined();
    });

    it("remembers a size typed over the image's, and makes nothing when cancelled", async () => {
      vi.mocked(readPictureSize).mockResolvedValue({ width: 640, height: 480 });
      const first = await openFor(["art/sunset.jpg"]);
      first.press("Cancel");
      expect(postCreateEntry).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(document.querySelector(".size-dialog-panel")).toBeNull());
      const { field, press } = await openFor(["art/sunset.jpg"]);
      field('[aria-label="Width"]').value = "800";
      field('[aria-label="Width"]').dispatchEvent(new Event("input"));
      press("Create");
      await vi.waitFor(() => expect(lastCanvasSize.get()).toEqual({ width: 800, height: 480 }));
      expect(first.opened).not.toHaveBeenCalled();
    });

    it("keeps out of a folder a canvas owns, and out of a library", async () => {
      vi.mocked(readPictureSize).mockResolvedValue(undefined);
      const owned = await openFor(["art/poster.canvas/6a8c.jpg"]);
      expect(owned.shown()).toEqual(["art", "6a8c", "1920", "1080"]);
      document.body.replaceChildren();
      const linked = await openFor(["lib:one/shots/a.png"], tabOn("notes/a.md"));
      expect(linked.shown()[0]).toBe("notes");
    });
  });

  it("creates in the focused file's folder when no row is named, bringing that folder into view", () => {
    const { commands, actions, tree } = harness();
    commands.run("tree.newNote", tabOn("notes/a.md"));
    expect(tree.bringIntoView).toHaveBeenCalledWith("notes");
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "notes", type: "file", kind: "note" });
  });
});

describe("renaming", () => {
  it("draws the name field on the row, and moves the entry to the trimmed name", async () => {
    const { actions, deps } = harness();
    actions.startRename(note);
    expect(actions.editing().editingPath).toBe("notes/a.md");
    actions.editing().onRenameSubmit(note, "  b2.md ");
    expect(actions.editing().editingPath).toBeUndefined();
    await vi.waitFor(() =>
      expect(deps.move).toHaveBeenCalledWith([{ from: "notes/a.md", to: "notes/b2.md" }], expect.any(Function)),
    );
  });

  it("writes nothing for an emptied or unchanged name", async () => {
    const { actions, deps } = harness();
    actions.editing().onRenameSubmit(note, "   ");
    actions.editing().onRenameSubmit(note, "a.md");
    await Promise.resolve();
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("refuses a note name no file can carry, pointing at the heading", async () => {
    const { actions, deps } = harness();
    actions.editing().onRenameSubmit(note, "Part 1: Intro");
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(alert.mock.calls[0][0]).toMatch(/A note's title can hold any text: edit its heading instead\.$/);
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("leaves a folder's name to the server's rule", async () => {
    const { actions, deps } = harness();
    actions.editing().onRenameSubmit(notes, "Part 1: Intro");
    await vi.waitFor(() =>
      expect(deps.move).toHaveBeenCalledWith([{ from: "notes", to: "Part 1: Intro" }], expect.any(Function)),
    );
    expect(alert).not.toHaveBeenCalled();
  });

  it("renames the focused file from a key, bringing its row into view", () => {
    const { commands, actions, tree } = harness();
    expect(commands.get("tree.rename")?.when?.(tabOn("notes/a.md"), undefined)).toBe(true);
    expect(commands.get("tree.rename")?.when?.(tabOn("elsewhere.md"), undefined)).toBe(false);
    commands.run("tree.rename", tabOn("notes/a.md"));
    expect(tree.bringIntoView).toHaveBeenCalledWith("notes/a.md");
    expect(actions.editing().editingPath).toBe("notes/a.md");
  });
});

describe("duplicating", () => {
  it("opens the copy beside, then names it in place", async () => {
    const copy = file("notes/a 2.md");
    const { commands, actions, deps, tree } = harness({
      children: (path) => (path === "notes" ? [...(notes.children ?? []), copy] : undefined),
    });
    commands.run("tree.duplicate", emptyContext, { node: note } satisfies TreeTarget);
    await vi.waitFor(() => expect(actions.editing().editingPath).toBe("notes/a 2.md"));
    expect(postDuplicateEntry).toHaveBeenCalledWith("notes/a.md");
    expect(tree.refresh).toHaveBeenCalled();
    expect(deps.openBeside).toHaveBeenCalledWith("notes/a 2.md");
  });
});

describe("dropping", () => {
  const drop = (files: File[] = []) => fakeDrag("drop", { files }).event;

  it("imports desktop files into the folder, opening the last once its row is drawn", async () => {
    const { actions, deps, tree } = harness();
    const photo = new File(["x"], "photo.png");
    actions.editing().onDrop(drop([photo]), notes, "into");
    await vi.waitFor(() => expect(deps.open).toHaveBeenCalledWith("notes/photo.png"));
    expect(tree.expand).toHaveBeenCalledWith("notes");
    expect(vi.mocked(importDroppedFiles).mock.calls[0][1]).toBe("notes");
  });

  // A picture dragged out of a thread carries the browser's copy of its bytes
  // too, which is never what lands.
  const chatImage = { thread: "c".repeat(32), name: "red fox 1.png" };
  const imageDrop = (type = "drop") =>
    fakeDrag(type, {
      data: { [CHAT_IMAGE_DRAG_TYPE]: JSON.stringify(chatImage) },
      files: [new File(["x"], "images.png")],
    }).event;

  it("saves a thread's image dropped on a folder as a copy there", async () => {
    const { actions, tree } = harness();
    actions.editing().onDrop(imageDrop(), note, "before");
    await vi.waitFor(() => expect(tree.refresh).toHaveBeenCalled());
    expect(postSaveChatImage).toHaveBeenCalledWith({ id: chatImage.thread, image: chatImage.name, folder: "notes" });
    expect(tree.expand).toHaveBeenCalledWith("notes");
    expect(importDroppedFiles).not.toHaveBeenCalled();
  });

  it("takes a thread's image as a copy on a tree's open space and on a library's", async () => {
    const { actions, libraryTree } = harness();
    const over = imageDrop("dragover");
    actions.acceptDrag(over);
    expect([over.defaultPrevented, over.dataTransfer?.dropEffect]).toEqual([true, "copy"]);

    actions.dropInto(imageDrop(), "lib:one/batch");
    await vi.waitFor(() => expect(libraryTree.refresh).toHaveBeenCalled());
    expect(postSaveChatImage).toHaveBeenCalledWith({
      id: chatImage.thread,
      image: chatImage.name,
      folder: "lib:one/batch",
    });
  });

  it("says why a thread's image wasn't saved", async () => {
    vi.mocked(postSaveChatImage).mockRejectedValueOnce(new Error("No such image"));
    const { actions, tree } = harness();
    actions.dropInto(imageDrop(), "notes");
    await vi.waitFor(() => expect(tree.refresh).toHaveBeenCalled());
    expect(alert).toHaveBeenCalledWith("No such image");
  });

  it("lets the tree's owner take a drop of its own before the rows' drag", () => {
    const takeDrop = vi.fn(() => true);
    const { actions, deps } = harness({ takeDrop });
    actions.editing().onDragStart([note]);
    actions.editing().onDrop(drop(), other, "into");
    expect(takeDrop).toHaveBeenCalledWith(expect.anything(), "other");
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("moves only the entries not already in the folder dropped into", () => {
    const { actions, deps } = harness();
    actions.editing().onDragStart([note, file("other/c.md")]);
    actions.editing().onDrop(drop(), other, "into");
    expect(deps.move).toHaveBeenCalledWith([{ from: "notes/a.md", to: "other/a.md" }], expect.any(Function), {
      settleTaken: expect.any(Function),
    });
  });

  it("refuses a folder dropped into itself or below it, the whole drop", () => {
    const inner = folder("notes/inner");
    const { actions, deps } = harness();
    actions.editing().onDragStart([notes, file("other/c.md")]);
    actions.editing().onDrop(drop(), inner, "into");
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("hands a before or after drop in the rows' own folder to the owner's reorder", () => {
    const reorder = vi.fn();
    const { actions, deps } = harness({ reorder });
    const b = file("notes/b.md");
    actions.editing().onDragStart([note]);
    actions.editing().onDrop(drop(), b, "after");
    expect(reorder).toHaveBeenCalledWith([note], b, "after");
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("moves a drop on the empty area into the tree's top folder", () => {
    const { actions, deps } = harness();
    actions.editing().onDragStart([note]);
    actions.dropInto(drop(), "");
    expect(deps.move).toHaveBeenCalledWith([{ from: "notes/a.md", to: "a.md" }], expect.any(Function), {
      settleTaken: expect.any(Function),
    });
  });

  // The move service's question, as the drop that made the moves answers it.
  async function askedAbout(
    nodes: SpaceTreeNode[],
    folder: string,
    refused: TakenMove[],
    moved: number,
    harnessed = harness(),
  ) {
    const { actions, deps } = harnessed;
    actions.editing().onDragStart(nodes);
    await actions.dropInto(drop(), folder);
    const settleTaken = deps.move.mock.calls[0][2]?.settleTaken;
    if (!settleTaken) throw new Error("the drop asks nothing");
    return settleTaken(refused, moved);
  }
  const taken = (from: string, to: string, name: string, free: string, type: "file" | "directory" = "file") => ({
    move: { from, to },
    taken: { name, type },
    free,
  });

  it("asks about a name the folder already has, and keeps both under the free name", async () => {
    const harnessed = harness();
    harnessed.choose.mockResolvedValueOnce("keep");
    const answers = await askedAbout(
      [note],
      "other",
      [taken("notes/a.md", "other/a.md", "A.md", "a 2.md")],
      0,
      harnessed,
    );
    expect(harnessed.choose).toHaveBeenCalledWith({
      title: '"other" already has "A.md"',
      message: 'Keep both, moving yours in as "a 2.md", or replace the one already there, which goes to the Trash.',
      buttons: [
        { id: "keep", label: "Keep both", primary: true },
        { id: "replace", label: "Replace", danger: true },
      ],
    });
    expect(answers).toEqual([{ move: { from: "notes/a.md", to: "other/a 2.md" } }]);
  });

  it("replaces what is in the way as Delete would, by the Move to trash setting", async () => {
    const harnessed = harness();
    harnessed.trash.on = false;
    harnessed.choose.mockResolvedValueOnce("replace");
    vi.mocked(postDeleteEntry).mockResolvedValueOnce({ path: "other/A.md", pendingUnpublish: 1 });
    const answers = await askedAbout(
      [note],
      "other",
      [taken("notes/a.md", "other/a.md", "A.md", "a 2.md")],
      0,
      harnessed,
    );
    expect(harnessed.choose.mock.calls[0][0].message).toBe(
      'Keep both, moving yours in as "a 2.md", or replace the one already there, which is deleted. This cannot be undone.',
    );
    const [answer] = answers ?? [];
    expect(answer?.move).toEqual({ from: "notes/a.md", to: "other/a.md" });
    expect(await answer?.before?.()).toBe(
      "1 published document couldn't be unpublished from its site yet. It remains queued for later.",
    );
    expect(postDeleteEntry).toHaveBeenCalledWith("other/A.md", false);
    expect(harnessed.deps.onDeleted).toHaveBeenCalledWith("other/A.md");
  });

  it("asks once about several, offering no Replace with a folder on either side", async () => {
    const harnessed = harness();
    const reels = folder("reels");
    const answers = await askedAbout(
      [note, reels],
      "other",
      [
        taken("notes/a.md", "other/a.md", "a.md", "a 2.md"),
        taken("reels", "other/reels", "reels", "reels 2", "directory"),
      ],
      2,
      harnessed,
    );
    expect(harnessed.choose).toHaveBeenCalledWith({
      title: '"other" already has 2 of these names',
      message:
        '"a.md" and "reels" will be moved in as "a 2.md" and "reels 2", keeping both. The other 2 items have moved.',
      buttons: [{ id: "keep", label: "Keep both", primary: true }],
    });
    // Cancel leaves them all where they were.
    expect(answers).toBeUndefined();
  });

  it("names a library's own trash, and several replaced at once", async () => {
    const harnessed = harness();
    const b = file("lib:one/notes/b.md");
    await askedAbout(
      [libraryNote, b],
      "lib:one/batch",
      [
        taken("lib:one/notes/a.md", "lib:one/batch/a.md", "a.md", "a 2.md"),
        taken("lib:one/notes/b.md", "lib:one/batch/b.md", "b.md", "b 2.md"),
      ],
      0,
      harnessed,
    );
    expect(harnessed.choose.mock.calls[0][0]).toMatchObject({
      title: '"batch" already has 2 of these names',
      message:
        'Keep both, moving "a.md" and "b.md" in as "a 2.md" and "b 2.md", or replace the ones already there, which go to the .trash folder inside this library.',
    });
  });

  // Another surface's drop into a folder, a gallery's, waits on the move.
  it("resolves a drop into a folder once the move and the tree's refresh are done", async () => {
    const { actions, tree } = harness();
    actions.editing().onDragStart([note]);
    await actions.dropInto(drop(), "other");
    expect(tree.refresh).toHaveBeenCalled();
  });

  it("refuses a folder dropped into itself or below it there too, the whole drop", async () => {
    const { actions, deps } = harness();
    actions.editing().onDragStart([notes, file("other/c.md")]);
    await actions.dropInto(drop(), "notes/inner");
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("reads the paths a drag carries without taking them from the drop", () => {
    const { actions, deps } = harness();
    expect(actions.draggedPaths()).toBeUndefined();
    actions.editing().onDragStart([note, file("other/c.md")]);
    expect(actions.draggedPaths()).toEqual(["notes/a.md", "other/c.md"]);
    actions.dropInto(drop(), "");
    expect(deps.move).toHaveBeenCalledWith(
      [
        { from: "notes/a.md", to: "a.md" },
        { from: "other/c.md", to: "c.md" },
      ],
      expect.any(Function),
      { settleTaken: expect.any(Function) },
    );
    // A tile's drag, which no tree holds, is the entry in flight.
    noteDragInFlight("lib:one/notes/a.md");
    expect(actions.draggedPaths()).toEqual(["lib:one/notes/a.md"]);
    noteDragInFlight(undefined);
  });

  it("forgets a drag that ended without a drop", () => {
    const { actions, deps } = harness();
    actions.editing().onDragStart([note]);
    document.dispatchEvent(new Event("dragend"));
    actions.editing().onDrop(drop(), other, "into");
    expect(deps.move).not.toHaveBeenCalled();
  });
});

// The tree's own moves and renames, taken back through the same move path.
describe("undoing a move", () => {
  const drop = () => fakeDrag("drop").event;
  const labelOf = (commands: ReturnType<typeof harness>["commands"], id: string) =>
    commands.isEnabled(id, emptyContext) ? commands.get(id)?.menuLabel?.(emptyContext, undefined) : undefined;

  it("moves a dropped entry back, refreshing its tree, and offers Redo after", async () => {
    const { actions, deps, tree, commands } = harness();
    const changed = vi.fn();
    commands.onChange(changed);
    expect(commands.isEnabled("tree.undoMove", emptyContext)).toBe(false);

    actions.editing().onDragStart([note]);
    actions.editing().onDrop(drop(), other, "into");
    await vi.waitFor(() => expect(deps.announce).toHaveBeenCalledWith("Moved a.md to other."));
    expect(labelOf(commands, "tree.undoMove")).toBe("Undo Move");
    expect(changed).toHaveBeenCalledTimes(1);

    vi.mocked(tree.refresh).mockClear();
    await commands.run("tree.undoMove", emptyContext);

    expect(deps.move).toHaveBeenLastCalledWith([{ from: "other/a.md", to: "notes/a.md" }], expect.any(Function), {
      failed: "Couldn't undo the move.",
    });
    expect(tree.refresh).toHaveBeenCalled();
    expect(deps.announce).toHaveBeenLastCalledWith("Moved a.md back to notes.");
    expect(labelOf(commands, "tree.undoMove")).toBeUndefined();
    expect(labelOf(commands, "tree.redoMove")).toBe("Redo Move");
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("names a rename as one, in the menu bar and the palette", async () => {
    const { actions, deps, commands } = harness();
    actions.editing().onRenameSubmit(note, "b.md");
    await vi.waitFor(() => expect(deps.announce).toHaveBeenCalledWith("Renamed a.md to b.md."));

    expect(labelOf(commands, "tree.undoMove")).toBe("Undo Rename");
    expect(commands.get("tree.undoMove")?.label).toBe("Undo Move or Rename");
    await commands.run("tree.undoMove", emptyContext);
    expect(deps.move).toHaveBeenLastCalledWith([{ from: "notes/b.md", to: "notes/a.md" }], expect.any(Function), {
      failed: "Couldn't undo the rename.",
    });
  });

  // They act on the last step anywhere, never on the row right-clicked.
  it("leaves Undo and Redo out of a row's menu", async () => {
    const { actions, deps, commands, menus } = harness();
    actions.editing().onRenameSubmit(note, "b.md");
    await vi.waitFor(() => expect(deps.announce).toHaveBeenCalledTimes(1));
    actions.editing().onRenameSubmit(note, "c.md");
    await vi.waitFor(() => expect(deps.announce).toHaveBeenCalledTimes(2));
    await commands.run("tree.undoMove", emptyContext);
    expect(commands.isEnabled("tree.undoMove", emptyContext)).toBe(true);
    expect(commands.isEnabled("tree.redoMove", emptyContext)).toBe(true);

    const offered = (menu: string, target: TreeTarget) =>
      menus.resolve(menu, emptyContext, target).map((item) => item.command);
    const rows: [string, TreeTarget][] = [
      ["tree", { node: other }],
      ["tree", { node: null }],
      ["tree-selection", { node: note, selection: [note, other] }],
    ];
    for (const [menu, target] of rows) {
      expect(offered(menu, target)).not.toContain("tree.undoMove");
      expect(offered(menu, target)).not.toContain("tree.redoMove");
    }
  });

  it("takes Mod+Z only while a tree's list or a gallery itself has focus", async () => {
    const { actions, deps } = harness();
    const { keybindings } = deps;
    actions.editing().onRenameSubmit(note, "b.md");
    await vi.waitFor(() => expect(deps.announce).toHaveBeenCalled());
    const list = document.createElement("ul");
    list.className = "tree-list";
    list.tabIndex = 0;
    const field = document.createElement("input");
    list.append(field);
    const gallery = document.createElement("div");
    gallery.className = "editor-gallery";
    gallery.tabIndex = 0;
    const editor = document.createElement("div");
    editor.tabIndex = 0;
    document.body.append(list, gallery, editor);
    const undoKey = () => keybindings.resolve(new KeyboardEvent("keydown", { key: "z", ctrlKey: true }), emptyContext);

    try {
      list.focus();
      expect(undoKey()?.command).toBe("tree.undoMove");
      gallery.focus();
      expect(undoKey()?.command).toBe("tree.undoMove");
      field.focus();
      expect(undoKey()).toBeUndefined();
      editor.focus();
      expect(undoKey()).toBeUndefined();
    } finally {
      list.remove();
      gallery.remove();
      editor.remove();
    }
  });
});

describe("a canvas's assets", () => {
  const node = { ...file("notes/poster.canvas.html"), canvasAssets: "notes/poster.canvas" };
  it("opens the verified folder from a tree row, a gallery tile and the canvas's menu", async () => {
    const { menus, commands } = harness({ findEntry: () => node });
    const open = vi.fn();
    commands.register({ id: "gallery.openFolderInNewTab", label: "Open in new tab", run: open });
    const context: CommandContext = { tab: { kind: "canvas", path: node.path }, pane: undefined };
    for (const items of [
      menus.resolve("tree", context, { node }),
      menus.resolve("tree", context, { node, naming: {} }),
      menus.resolve("editor.toolbar", context),
    ]) {
      const item = items.find((each) => each.label === "Show assets");
      expect(item).toMatchObject({ command: "gallery.openFolderInNewTab", arg: { folder: node.canvasAssets } });
      if (item?.command) await commands.run(item.command, context, item.arg);
    }
    expect(open).toHaveBeenCalledTimes(3);
    expect(menus.resolve("tree", context, { node: file("other.canvas.html") }).map((row) => row.label)).not.toContain(
      "Show assets",
    );
  });

  it("names assets in both removal prompts and closes tabs under the removed folder", async () => {
    const { actions, confirm, trash, deps } = harness();
    vi.mocked(postDeleteEntry).mockResolvedValueOnce({
      path: node.path,
      pendingUnpublish: 0,
      companion: node.canvasAssets,
    });
    await actions.confirmDelete([node]);
    expect(deps.onDeleted.mock.calls).toEqual([[node.path], [node.canvasAssets]]);
    expect(confirm.mock.calls[0][0].warning).toContain("Images stored with the canvas will be moved to the Trash");
    trash.on = false;
    await actions.confirmDelete([node]);
    expect(confirm.mock.calls[1][0].warning).toContain("Images stored with the canvas will be deleted");
  });
});

describe("deleting", () => {
  // A tile's, a tab's or a card's menu, in an editor group: the ask sits over it.
  it("asks over the editor group the menu was opened in, else over the window", async () => {
    const { commands, confirm } = harness({}, { confirmed: false });
    const group = document.createElement("div");
    await commands.run("tree.delete", emptyContext, { node: note, dialogHost: group } satisfies TreeTarget);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(confirm.mock.calls[0][0].host).toBe(group);
    await commands.run("tree.delete", emptyContext, { node: note } satisfies TreeTarget);
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[1][0].host).toBeUndefined();
  });

  it("names a file and where it goes, after the trash setting", async () => {
    const { actions, confirm, trash } = harness();
    await actions.confirmDelete([note]);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Move "a.md" to trash',
      message: "This file will be moved to the Trash.",
      confirmLabel: "Move to trash",
      danger: true,
    });
    trash.on = false;
    await actions.confirmDelete([note]);
    expect(confirm.mock.calls[1][0]).toMatchObject({
      title: 'Delete "a.md"',
      message: "This permanently deletes the file. This cannot be undone.",
      confirmLabel: "Delete",
    });
  });

  it("warns what a folder holds, with the owner's own line after", async () => {
    const { actions, confirm } = harness({ removalWarning: async () => "It is published." });
    await actions.confirmDelete([notes]);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Move "notes" folder to trash',
      warning:
        "This folder is not empty. If you continue, the 2 files inside this folder will be moved to the Trash too. It is published.",
    });
  });

  it("names the files linking to what goes, before the owner's own line", async () => {
    vi.mocked(fetchLinkedFrom).mockResolvedValueOnce({
      files: ["projects/threads.class.html", "lib:one/x.md"],
      links: 3,
    });
    const { actions, confirm } = harness({ removalWarning: async () => "It is published." });
    await actions.confirmDelete([note]);
    expect(fetchLinkedFrom).toHaveBeenLastCalledWith(["notes/a.md"]);
    expect(confirm.mock.calls[0][0].warning).toBe(
      'Linked from 2 files: "projects/threads.class.html" and "one: x.md". Those links will break. It is published.',
    );

    vi.mocked(fetchLinkedFrom).mockResolvedValueOnce({ files: ["projects/threads.class.html"], links: 1 });
    await actions.confirmDelete([notes]);
    expect(fetchLinkedFrom).toHaveBeenLastCalledWith(["notes"]);
    expect(confirm.mock.calls[1][0].warning).toBe(
      "This folder is not empty. If you continue, the 2 files inside this folder will be moved to the Trash too. " +
        'Linked from 1 file: "projects/threads.class.html". That link will break. It is published.',
    );
  });

  it("warns of no links when the check fails, and still asks", async () => {
    vi.mocked(fetchLinkedFrom).mockRejectedValueOnce(new Error("offline"));
    const { actions, confirm } = harness();
    await actions.confirmDelete([note]);
    expect(confirm.mock.calls[0][0].warning).toBeUndefined();
    expect(postDeleteEntry).toHaveBeenCalledWith("notes/a.md", true);
  });

  it("names the first ten of several, then how many more", async () => {
    const many = Array.from({ length: 12 }, (_, index) => file(`notes/${index}.md`));
    const { actions, confirm } = harness();
    await actions.confirmDelete(many);
    const { title, message } = confirm.mock.calls[0][0];
    expect(title).toBe("Move 12 Items to trash");
    expect(message).toBe(
      `These 12 items will be moved to the Trash: ${many
        .slice(0, 10)
        .map((node) => `"${node.name}"`)
        .join(", ")} and 2 more.`,
    );
  });

  it("deletes the way the dialog said, re-lists, then lets go of each path", async () => {
    const { actions, tree, deps, trash } = harness();
    trash.on = false;
    await actions.confirmDelete([note]);
    expect(postDeleteEntry).toHaveBeenCalledWith("notes/a.md", false);
    expect(tree.refresh).toHaveBeenCalled();
    expect(deps.onDeleted).toHaveBeenCalledWith("notes/a.md");
  });

  it("closes once some are gone and reports the rest", async () => {
    vi.mocked(postDeleteEntry)
      .mockResolvedValueOnce({ path: "notes/a.md", pendingUnpublish: 0 })
      .mockRejectedValueOnce(new Error("nope"));
    const { actions, deps } = harness();
    await actions.confirmDelete([note, file("notes/b.md")]);
    expect(deps.onDeleted).toHaveBeenCalledWith("notes/a.md");
    expect(deps.onDeleted).not.toHaveBeenCalledWith("notes/b.md");
    expect(alert).toHaveBeenCalledWith("Couldn't move everything to the Trash.\n\nb.md: nope");
  });

  it("stays open on why when nothing went", async () => {
    vi.mocked(postDeleteEntry).mockRejectedValueOnce(new Error("locked")).mockRejectedValueOnce(new Error("locked"));
    const { actions, deps, thrown } = harness();
    await actions.confirmDelete([note, file("notes/b.md")]);
    expect(thrown).toHaveLength(1);
    expect(deps.onDeleted).not.toHaveBeenCalled();
    expect(alert).not.toHaveBeenCalled();
  });

  it("counts a selection in its menu's one item", () => {
    const { menus } = harness();
    const selection = [note, file("notes/b.md"), file("other/c.md")];
    const [item] = menus.resolve("tree-selection", emptyContext, { node: note, selection } satisfies TreeTarget);
    expect(item.label).toBe("Move 3 Items to trash");
  });

  it("moves to the Trash for thread's Undo, asking only when the owner warns or links break", async () => {
    const plain = harness();
    expect(await plain.actions.trash("notes/a.md")).toEqual({ unpublishNote: undefined });
    expect(plain.confirm).not.toHaveBeenCalled();
    expect(postDeleteEntry).toHaveBeenCalledWith("notes/a.md", true);
    expect(plain.deps.onDeleted).toHaveBeenCalledWith("notes/a.md");

    vi.mocked(postDeleteEntry).mockClear();
    const warned = harness({ removalWarning: async () => "It is published." }, { confirmed: false });
    expect(await warned.actions.trash("notes/a.md")).toBeUndefined();
    expect(warned.confirm).toHaveBeenCalled();
    expect(postDeleteEntry).not.toHaveBeenCalled();

    vi.mocked(fetchLinkedFrom).mockResolvedValueOnce({ files: ["notes/b.md"], links: 1 });
    const linked = harness({}, { confirmed: false });
    expect(await linked.actions.trash("notes/a.md")).toBeUndefined();
    expect(linked.confirm.mock.calls[0][0].warning).toBe('Linked from 1 file: "notes/b.md". That link will break.');
    expect(postDeleteEntry).not.toHaveBeenCalled();
  });
});

// A library's tree runs the same actions on its own root: a writable one
// takes what the space does, less what only the space keeps.
describe("a library's tree", () => {
  const writable = { id: "one", label: "One", path: "/media/one", access: "read-write", missing: false };
  beforeEach(() => setLibraryPermissions([writable as LibraryRow]));
  afterEach(() => setLibraryPermissions([]));
  const onRow = (node: SpaceTreeNode | null, naming?: TreeTarget["naming"]): TreeTarget => ({
    root: one,
    node,
    naming,
  });

  it("offers the writes a writable library takes, and none on a read-only one", () => {
    const { commands, menus } = harness();
    const labels = (target: TreeTarget) => menus.resolve("tree", emptyContext, target).map((item) => item.label);
    expect(labels(onRow(libraryNotes))).toEqual(["New Note", "New Folder", "Rename…", "Move to trash"]);
    expect(labels(onRow(libraryNote))).toEqual(["Duplicate", "Rename…", "Move to trash"]);
    for (const id of ["tree.newTable", "tree.newFlow", "tree.newClass"]) {
      expect(commands.isEnabled(id, emptyContext, onRow(libraryNotes)), id).toBe(false);
    }

    setLibraryPermissions([{ ...writable, access: "read-only" } as LibraryRow]);
    expect(labels(onRow(libraryNotes))).toEqual([]);
  });

  it("offers a library folder another surface shows only the creates its library takes", () => {
    const { actions, menus } = harness();
    const shown: TreeTarget = {
      root: one,
      node: null,
      top: "lib:one/batch",
      naming: { rename: vi.fn(), create: vi.fn() },
    };
    const labels = () =>
      menus.resolveItems(actions.createItems({ arg: shown }), emptyContext).map((item) => item.label);
    expect(labels()).toEqual(["New Note", "New Folder"]);

    setLibraryPermissions([{ ...writable, access: "read-only" } as LibraryRow]);
    expect(labels()).toEqual([]);
  });

  it("names the library's own trash, and what a folder holds without a count", async () => {
    const { actions, confirm, trash } = harness();
    await actions.confirmDelete([libraryNote]);
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: 'Move "a.md" to trash',
      message: "This file will be moved to the .trash folder inside this library.",
    });
    await actions.confirmDelete([libraryNotes]);
    expect(confirm.mock.calls[1][0]).toMatchObject({
      title: 'Move "notes" folder to trash',
      message: "This folder will be moved to the .trash folder inside this library.",
      warning: "Everything inside it will be moved too.",
    });
    trash.on = false;
    await actions.confirmDelete([libraryNotes]);
    expect(confirm.mock.calls[2][0]).toMatchObject({ warning: "Everything inside it will be deleted." });
  });

  it("counts what a library folder holds as the space's tree does", async () => {
    const held: Record<string, number> = { "lib:one/notes": 3, "lib:one/batch": 0 };
    const countFiles = vi.fn(async (folder: string) => held[folder]);
    const { actions, confirm, trash } = harness({}, { library: { countFiles } });
    await actions.confirmDelete([libraryNotes]);
    expect(countFiles).toHaveBeenCalledWith("lib:one/notes");
    expect(confirm.mock.calls[0][0]).toMatchObject({
      message: "This folder will be moved to the .trash folder inside this library.",
      warning:
        "This folder is not empty. If you continue, the 3 files inside this folder will be moved to the .trash folder inside this library too.",
    });

    await actions.confirmDelete([folder("lib:one/batch")]);
    expect(confirm.mock.calls[1][0].warning).toBeUndefined();

    await actions.confirmDelete([libraryNote, libraryNotes, folder("lib:one/batch")]);
    expect(confirm.mock.calls[2][0].warning).toBe(
      "The folders among them hold 3 files, which will be moved to the .trash folder inside this library too.",
    );

    trash.on = false;
    await actions.confirmDelete([libraryNotes]);
    expect(confirm.mock.calls[3][0].warning).toBe(
      "This folder is not empty. If you continue, the 3 files inside this folder will be deleted.",
    );
  });

  it("says what a library folder holds without a count when counting fails, and still asks", async () => {
    const countFiles = vi.fn(async () => Promise.reject(new Error("offline")));
    const { actions, confirm } = harness({}, { library: { countFiles } });
    await actions.confirmDelete([libraryNotes]);
    expect(confirm.mock.calls[0][0].warning).toBe("Everything inside it will be moved too.");
    expect(postDeleteEntry).toHaveBeenCalledWith("lib:one/notes", true);
  });

  it("deletes several from the Delete key, naming them and the library's trash", async () => {
    const { actions, confirm, deps } = harness();
    actions.editing(one).onDelete?.([file("lib:one/notes/a.md"), folder("lib:one/batch")]);
    await vi.waitFor(() => expect(deps.onDeleted).toHaveBeenCalledTimes(2));
    expect(confirm.mock.calls[0][0]).toMatchObject({
      title: "Move 2 Items to trash",
      message: 'These 2 items will be moved to the .trash folder inside this library: "a.md" and "batch".',
      warning: "Everything inside the folder among them will be moved too.",
    });
    expect(postDeleteEntry).toHaveBeenCalledWith("lib:one/batch", true);
  });

  it("picks one row at a time in a library that takes no writes", () => {
    const { actions } = harness();
    expect(actions.editing(one)).toMatchObject({ selectsMany: true });
    setLibraryPermissions([{ ...writable, access: "read-only" } as LibraryRow]);
    expect(actions.editing(one)).toMatchObject({ selectsMany: false, onDelete: undefined });
  });

  it("deletes into the library, re-lists its tree, then lets go of the path", async () => {
    const { actions, libraryTree, tree, deps } = harness();
    await actions.confirmDelete([libraryNote]);
    expect(postDeleteEntry).toHaveBeenCalledWith("lib:one/notes/a.md", true);
    expect(libraryTree.refresh).toHaveBeenCalled();
    expect(tree.refresh).not.toHaveBeenCalled();
    expect(deps.onDeleted).toHaveBeenCalledWith("lib:one/notes/a.md");
  });

  it("acts on the rooted nodes a library's tree hands over, for a rename and a drop", async () => {
    const { actions, libraryTree, deps } = harness();
    const editing = actions.editing(one);
    editing.onRenameSubmit(file("lib:one/notes/a.md"), "b.md");
    await vi.waitFor(() =>
      expect(deps.move).toHaveBeenCalledWith(
        [{ from: "lib:one/notes/a.md", to: "lib:one/notes/b.md" }],
        expect.any(Function),
      ),
    );
    expect(libraryTree.refresh).toHaveBeenCalled();

    editing.onDragStart([file("lib:one/notes/a.md")]);
    editing.onDrop(fakeDrag("drop").event, folder("lib:one/batch"), "into");
    expect(deps.move).toHaveBeenLastCalledWith(
      [{ from: "lib:one/notes/a.md", to: "lib:one/batch/a.md" }],
      expect.any(Function),
      { settleTaken: expect.any(Function) },
    );
  });

  it("draws the name field in the library's tree, and leaves the space's", () => {
    const { actions, tree, libraryTree } = harness();
    actions.startRename(note);
    expect(tree.render).toHaveBeenCalledTimes(1);
    actions.startCreate("lib:one/notes", "file", "note");
    expect(libraryTree.expand).toHaveBeenCalledWith("lib:one/notes");
    expect(tree.render).toHaveBeenCalledTimes(2);
    expect(libraryTree.render).toHaveBeenCalledTimes(1);
    expect(actions.editing(one)).toMatchObject({
      editingPath: undefined,
      pendingCreate: { parentPath: "lib:one/notes", type: "file", kind: "note" },
    });
  });

  it("titles a note typed in its tree by a name no file can carry, and opens it once drawn", async () => {
    const { actions, deps } = harness();
    actions.startCreate("lib:one/notes", "file", "note");
    const { pendingCreate, onCreateSubmit } = actions.editing(one);
    if (!pendingCreate) throw new Error("no name field");
    onCreateSubmit(pendingCreate, "Part 1: Intro");
    await vi.waitFor(() => expect(deps.openBeside).toHaveBeenCalledWith("lib:one/notes/Part 1 - Intro.md", true));
    expect(postCreateEntry).toHaveBeenCalledWith("lib:one/notes", "Part 1 - Intro.md", "file", "# Part 1: Intro\n");
  });

  it("refuses a note name no file can carry, pointing at the heading", async () => {
    const { actions, deps } = harness();
    actions.editing(one).onRenameSubmit(file("lib:one/notes/a.md"), "Part 1: Intro");
    await vi.waitFor(() => expect(alert).toHaveBeenCalled());
    expect(deps.move).not.toHaveBeenCalled();
  });

  // A tile's name is typed on the tile, and the library's tree may not list
  // that folder, so the file opens wherever it landed.
  it("types a rename or a create on the surface that opened the menu, and opens what it made", async () => {
    const { commands, deps } = harness();
    const naming = { rename: vi.fn(), create: vi.fn() };
    await commands.run("tree.rename", emptyContext, onRow(libraryNote, naming));
    expect(naming.rename).toHaveBeenCalledWith("lib:one/notes/a.md", expect.any(Function));
    naming.rename.mock.calls[0][1]("b.md");
    await vi.waitFor(() =>
      expect(deps.move).toHaveBeenCalledWith(
        [{ from: "lib:one/notes/a.md", to: "lib:one/notes/b.md" }],
        expect.any(Function),
      ),
    );

    await commands.run("tree.newNote", emptyContext, onRow(folder("lib:one/far"), naming));
    expect(naming.create).toHaveBeenCalledWith(
      { parentPath: "lib:one/far", type: "file", kind: "note" },
      expect.any(Function),
    );
    naming.create.mock.calls[0][1]("take");
    await vi.waitFor(() => expect(deps.openBeside).toHaveBeenCalledWith("lib:one/far/take", true));
  });

  // The setting is the server's and can change while a confirmation is open:
  // the delete does what that confirmation said.
  it("deletes the way the confirmation said, even if the setting changed meanwhile", async () => {
    const { actions, confirm, trash } = harness();
    confirm.mockImplementationOnce(async (options: ConfirmOptions) => {
      trash.on = false;
      await options.action?.();
      return true;
    });
    await actions.confirmDelete([libraryNote]);
    expect(postDeleteEntry).toHaveBeenCalledWith("lib:one/notes/a.md", true);
  });

  it("lets go of no path when the delete itself failed", async () => {
    vi.mocked(postDeleteEntry).mockRejectedValueOnce(new Error("Not found"));
    const { actions, deps, thrown } = harness();
    await actions.confirmDelete([libraryNote]);
    expect(thrown).toHaveLength(1);
    expect(deps.onDeleted).not.toHaveBeenCalled();
  });

  it("lists Duplicate, then Rename… directly above Bookmark, in one group", () => {
    const { commands, menus } = harness();
    commands.register({ id: "bookmarks.add", label: "Bookmark", run: vi.fn() });
    const items = menus.resolve("tree", emptyContext, onRow(libraryNote));
    expect(items.map((item) => [item.label, item.group])).toEqual([
      ["Duplicate", "bookmark"],
      ["Rename…", "bookmark"],
      ["Bookmark", "bookmark"],
      ["Move to trash", "delete"],
    ]);
  });

  it("duplicates a library's file, opens the copy beside, then names it in place", async () => {
    vi.mocked(postDuplicateEntry).mockResolvedValueOnce({ path: "lib:one/notes/a 2.md", type: "file" });
    const copy = file("lib:one/notes/a 2.md");
    const { commands, actions, deps, libraryTree } = harness(
      {},
      { library: { children: (path) => (path === "lib:one/notes" ? [libraryNote, copy] : undefined) } },
    );
    await commands.run("tree.duplicate", emptyContext, onRow(libraryNote));
    await vi.waitFor(() => expect(actions.editing(one).editingPath).toBe("lib:one/notes/a 2.md"));
    expect(postDuplicateEntry).toHaveBeenCalledWith("lib:one/notes/a.md");
    expect(libraryTree.refresh).toHaveBeenCalled();
    expect(deps.openBeside).toHaveBeenCalledWith("lib:one/notes/a 2.md");
  });

  // A tile's folder may be one the library's tree hasn't listed.
  it("names a copy on the surface that asked, listed or not", async () => {
    vi.mocked(postDuplicateEntry).mockResolvedValueOnce({ path: "lib:one/far/x 2.md", type: "file" });
    const { commands } = harness({}, { library: { findEntry: () => undefined } });
    const naming = { rename: vi.fn(), create: vi.fn() };
    await commands.run("tree.duplicate", emptyContext, onRow(file("lib:one/far/x.md"), naming));
    await vi.waitFor(() => expect(naming.rename).toHaveBeenCalledWith("lib:one/far/x 2.md", expect.any(Function)));
  });

  it("keeps a row dragged from one root out of another's tree", () => {
    const { actions, deps } = harness();
    actions.editing(one).onDragStart([file("lib:one/notes/a.md")]);
    actions.editing().onDrop(fakeDrag("drop").event, other, "into");
    actions.editing().onDragStart([note]);
    actions.editing(one).onDrop(fakeDrag("drop").event, folder("lib:one/batch"), "into");
    expect(deps.move).not.toHaveBeenCalled();
  });
});

describe("an entry another surface drags", () => {
  // A gallery tile writes its rooted path and kind, as a tree row does.
  function tileDrop(path: string, own = true): DragEvent {
    const { event } = fakeDrag("drop", { data: { "text/plain": path, [DRAGGED_ENTRY_TYPE]: "file" } });
    if (own) noteDragInFlight(path);
    return event;
  }
  afterEach(() => noteDragInFlight(undefined));

  it("moves into the folder of the space tree it is dropped on", () => {
    const { actions, deps } = harness();
    actions.editing().onDrop(tileDrop("notes/a.md"), other, "into");
    expect(deps.move).toHaveBeenCalledWith([{ from: "notes/a.md", to: "other/a.md" }], expect.any(Function), {
      settleTaken: expect.any(Function),
    });
  });

  it("never moves for text that only reads as a path", () => {
    const { actions, deps } = harness();
    actions.editing().onDrop(tileDrop("notes/a.md", false), other, "into");
    expect(deps.move).not.toHaveBeenCalled();
  });

  it("stays out of another root's tree", () => {
    const { actions, deps } = harness();
    actions.editing().onDrop(tileDrop("lib:one/notes/a.md"), other, "into");
    expect(deps.move).not.toHaveBeenCalled();
  });
});

// F2, the palette and the menu bar hand no row: the focused tab's file
// stands in, a library's as the space's, wherever its library can write.
describe("a key on a library's tab", () => {
  const writable = { id: "one", label: "One", path: "/media/one", access: "read-write", missing: false };
  beforeEach(() => setLibraryPermissions([writable as LibraryRow]));
  afterEach(() => setLibraryPermissions([]));
  const tabOf = (kind: "document" | "gallery", path: string): CommandContext => ({
    tab: (kind === "gallery" ? { kind, path } : { kind, path, documentType: "note" }) as Tab,
    pane: undefined,
  });

  it("renames the tab's file in its library's tree, bringing the row up", async () => {
    const { commands, actions, libraryTree } = harness();
    const context = tabOf("document", "lib:one/notes/a.md");
    expect(commands.get("tree.rename")?.when?.(context, undefined)).toBe(true);
    await commands.run("tree.rename", context);
    expect(libraryTree.bringIntoView).toHaveBeenCalledWith("lib:one/notes/a.md");
    expect(actions.editing(one).editingPath).toBe("lib:one/notes/a.md");
  });

  it("trashes the tab's file though the library's tree hasn't listed it", async () => {
    const { commands, confirm, deps } = harness({}, { library: { findEntry: () => undefined } });
    await commands.run("tree.delete", tabOf("document", "lib:one/far/x.md"));
    await vi.waitFor(() => expect(deps.onDeleted).toHaveBeenCalledWith("lib:one/far/x.md"));
    expect(confirm.mock.calls[0][0]).toMatchObject({ title: 'Move "x.md" to trash' });
    expect(postDeleteEntry).toHaveBeenCalledWith("lib:one/far/x.md", true);
  });

  it("offers neither for a read-only library's tab, nor for a folder's", () => {
    const { commands } = harness();
    for (const id of ["tree.rename", "tree.delete"]) {
      expect(commands.get(id)?.when?.(tabOf("gallery", "lib:one/notes"), undefined), id).toBe(false);
    }
    setLibraryPermissions([{ ...writable, access: "read-only" } as LibraryRow]);
    for (const id of ["tree.rename", "tree.delete"]) {
      expect(commands.get(id)?.when?.(tabOf("document", "lib:one/notes/a.md"), undefined), id).toBe(false);
    }
  });

  it("makes a key's new note at the space's top, as before", async () => {
    const { commands, actions, tree } = harness();
    await commands.run("tree.newNote", tabOf("document", "lib:one/notes/a.md"));
    expect(tree.bringIntoView).toHaveBeenCalledWith("");
    expect(actions.editing().pendingCreate).toEqual({ parentPath: "", type: "file", kind: "note" });
  });
});

describe("Reveal on a tile's menu", () => {
  // The Space and Libraries views register these; stand-ins here.
  it("offers Reveal in space and Reveal in library on a gallery tile, never on a tree row", () => {
    const { commands, menus } = harness();
    commands.register({ id: "space.reveal", label: "Reveal in space", run: () => undefined });
    commands.register({ id: "library.reveal", label: "Reveal in library", run: () => undefined });
    const reveals = (target: TreeTarget) =>
      menus
        .resolve("tree", emptyContext, target)
        .map((item) => item.command)
        .filter((command) => command === "space.reveal" || command === "library.reveal");
    const naming = {} as NonNullable<TreeTarget["naming"]>;
    expect(reveals({ node: file("notes/a.md"), naming })).toEqual(["space.reveal", "library.reveal"]);
    expect(reveals({ node: folder("notes"), naming })).toEqual(["space.reveal", "library.reveal"]);
    expect(reveals({ node: file("notes/a.md") })).toEqual([]);
    expect(reveals({ node: folder("notes") })).toEqual([]);

    // Last in the group of Rename… and Bookmark, a file's and a folder's.
    commands.register({ id: "bookmarks.add", label: "Bookmark", run: () => undefined });
    const group = (target: TreeTarget) => {
      const items = menus.resolve("tree", emptyContext, target);
      const bookmark = items.find((item) => item.command === "bookmarks.add")?.group;
      return items.filter((item) => item.group === bookmark).map((item) => item.command);
    };
    expect(group({ node: file("notes/a.md"), naming }).slice(-3)).toEqual([
      "bookmarks.add",
      "space.reveal",
      "library.reveal",
    ]);
    expect(group({ node: folder("notes"), naming }).slice(-3)).toEqual([
      "bookmarks.add",
      "space.reveal",
      "library.reveal",
    ]);
  });
});

describe("Open on a tile's menu", () => {
  // A click on a row opens its file; on a tile it previews or plays it.
  it("leads a gallery tile's menu with Open, and leaves it off a tree row's", () => {
    const { commands, menus } = harness();
    for (const id of ["editor.open", "editor.openInNewTab"]) commands.register({ id, label: id, run: () => undefined });
    const first = (target: TreeTarget) => menus.resolve("tree", emptyContext, target)[0]?.command;
    const naming = {} as NonNullable<TreeTarget["naming"]>;
    expect(first({ node: file("notes/a.md"), naming })).toBe("editor.open");
    expect(first({ node: file("notes/a.md") })).toBe("editor.openInNewTab");
  });
});

describe("Icons on the tree's menu", () => {
  // Other modules register these; stand-ins here, so every row resolves.
  const elsewhere = [
    "editor.open",
    "editor.openInNewTab",
    "editor.openToSide",
    "editor.editToSide",
    "bookmarks.add",
    "bookmarks.edit",
    "tree.newSite",
    "site.settings",
    "gallery.openFolder",
    "gallery.openFolderInNewTab",
    "gallery.openFolderToSide",
    "space.reveal",
    "library.reveal",
    "tree.zoomIn",
    "tree.context",
    "search.inFolder",
    COPY_PATH,
    COPY_SYSTEM_PATH,
  ];
  const rows = (items: ResolvedMenuItem[]): ResolvedMenuItem[] =>
    items.flatMap((item) => [item, ...rows(item.submenu ?? [])]);

  it("gives every row an icon, a folder's, a file's and a tile's, so the labels keep one column", () => {
    const { commands, menus } = harness();
    for (const id of elsewhere) commands.register({ id, label: id, run: () => undefined });
    const naming = {} as NonNullable<TreeTarget["naming"]>;
    for (const target of [
      { node: folder("notes") },
      { node: file("notes/a.md") },
      { node: file("notes/a.md"), naming },
    ]) {
      const all = rows(menus.resolve("tree", emptyContext, target));
      expect(all.length).toBeGreaterThan(8);
      expect(all.filter((item) => !item.icon || !(item.glyph || item.entryIcon)).map((item) => item.label)).toEqual([]);
    }
    const [trash] = menus.resolve("tree-selection", emptyContext, {
      node: file("notes/a.md"),
      selection: [file("notes/a.md")],
    });
    expect(trash.glyph).toBe("var(--icon-trash)");
  });
});

describe("New Site on a folder's menu", () => {
  // The Space view registers it, behind its own publisher gate; a stand-in here.
  it("sits last in New's flyout, set apart, and not on the menu itself", () => {
    const { commands, menus } = harness();
    commands.register({ id: "tree.newSite", label: "New Site…", run: () => undefined });
    const items = menus.resolve("tree", emptyContext, { node: folder("notes") });
    expect(items.map((item) => item.command)).not.toContain("tree.newSite");
    const flyout = items.find((item) => item.label === "New")?.submenu ?? [];
    const [before, site] = flyout.slice(-2);
    expect(site).toMatchObject({ command: "tree.newSite", label: "Site…", group: "site" });
    expect(before.group).not.toBe("site");
  });
});

describe("the clicks and keys a row's menu names", () => {
  it("names the middle button for a new tab on a tree row, Mod+click too on a tile, and Alt+click only on a row", () => {
    const { commands, menus } = harness();
    for (const id of ["editor.openInNewTab", "editor.openToSide", "gallery.openFolderInNewTab", "tree.zoomIn"]) {
      if (!commands.get(id)) commands.register({ id, label: id, run: () => undefined });
    }
    const clicks = (target: TreeTarget) =>
      Object.fromEntries(
        menus
          .resolve("tree", emptyContext, target)
          .filter((item) => item.clicks)
          .map((item) => [item.command, item.clicks]),
      );
    const naming = {} as NonNullable<TreeTarget["naming"]>;
    expect(clicks({ node: file("notes/a.md") })).toMatchObject({
      "editor.openInNewTab": ["Middle-click"],
      "editor.openToSide": ["Mod+Alt+Click"],
    });
    expect(clicks({ node: file("notes/a.md"), naming })).toMatchObject({
      "editor.openInNewTab": ["Mod+Click", "Middle-click"],
    });
    expect(clicks({ node: folder("notes") })["tree.zoomIn"]).toEqual(["Alt+Click"]);
    expect(clicks({ node: folder("notes"), naming })["tree.zoomIn"]).toBeUndefined();

    const keys = (target: TreeTarget) =>
      Object.fromEntries(menus.resolve("tree", emptyContext, target).map((item) => [item.command, item.keys]));
    expect(keys({ node: file("notes/a.md") })).toMatchObject({
      "editor.openInNewTab": ["Mod+Enter"],
      "editor.openToSide": ["Mod+Alt+Enter"],
    });
    // Zoom in's key is the one set now, on a tree row only.
    expect(keys({ node: folder("notes") })["tree.zoomIn"]).toEqual([]);
    expect(keys({ node: folder("notes"), naming })["tree.zoomIn"]).toBeUndefined();
  });
});
