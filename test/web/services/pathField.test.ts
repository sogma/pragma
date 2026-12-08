// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpaceTreeNode } from "../../../src/protocol/api.ts";
import type { PathForm } from "../../../src/protocol/relativeReference.ts";
import type { RootedPath } from "../../../src/protocol/rootedPath.ts";
import { DRAGGED_ENTRY_TYPE } from "../../../web/core/paths.ts";
import type { WritePathOptions } from "../../../web/core/spaceTree.ts";
import { createPathField, type PathFieldSpec } from "../../../web/services/pathField.ts";
import { showExtensions } from "../../../web/services/settings.ts";

// The entries the space's listing holds, by rooted path, and the folders its
// scopes open over.
const listing = vi.hoisted(() => ({
  entries: new Map<string, "file" | "directory">(),
  scopes: new Set<string>(),
  folders: new Map<string, SpaceTreeNode>(),
  // A library's tree, each path within the library.
  library: [] as SpaceTreeNode[],
}));

vi.mock("../../../web/core/spaceTree.ts", async (importOriginal) => {
  const { formatWrittenPath, readWrittenPath } = await import("../../../src/protocol/relativeReference.ts");
  const { formatRootedPath } = await import("../../../src/protocol/rootedPath.ts");
  const { dirnameOf } = await import("../../../src/protocol/rootedPath.ts");
  const kept = (type: "file" | "directory") =>
    [...listing.entries].filter(([, each]) => each === type).map(([path]) => path);
  return {
    ...(await importOriginal<typeof import("../../../web/core/spaceTree.ts")>()),
    resolvePathFrom: (docPath: string, written: string, form: PathForm) => {
      const read = readWrittenPath(dirnameOf(docPath), written, form);
      const path = read && formatRootedPath(read.target);
      const type = path === undefined ? undefined : listing.entries.get(path);
      return path !== undefined && type ? { path, type } : undefined;
    },
    scopesOf: () => listing.scopes,
    writePathFrom: (docDir: string, target: RootedPath, options: WritePathOptions = {}) =>
      formatWrittenPath(docDir, target, {
        form: options.form ?? "markdown",
        folder: options.folder,
        scopes: options.scopes ?? listing.scopes,
      }),
    linkScope: (docPath: string) => ({
      docPath,
      files: kept("file"),
      folders: kept("directory"),
      scopes: listing.scopes,
    }),
    libraryFiles: async () => [],
    findDirectoryNode: (path: string) => listing.folders.get(path),
    findDirectoryChildren: (path: string) => listing.folders.get(path)?.children,
    folderListed: (path: string) => listing.folders.has(path),
    loadLibraryTree: async () => listing.library,
    // The listing as the tree draws it, folders first, each by name.
    getTree: () => {
      const top: SpaceTreeNode[] = [];
      const folders = new Map<string, SpaceTreeNode>();
      const under = (path: string): SpaceTreeNode[] => (path === "" ? top : (folderAt(path).children ?? []));
      const folderAt = (path: string): SpaceTreeNode => {
        let folder = folders.get(path);
        if (!folder) {
          folder = { name: path.slice(path.lastIndexOf("/") + 1), path, type: "directory", children: [] };
          folders.set(path, folder);
          under(dirnameOf(path)).push(folder);
        }
        return folder;
      };
      for (const [path, type] of listing.entries) {
        if (type === "directory") folderAt(path);
        else under(dirnameOf(path)).push({ name: path.slice(path.lastIndexOf("/") + 1), path, type: "file" });
      }
      const sorted = (nodes: SpaceTreeNode[]): SpaceTreeNode[] =>
        nodes
          .sort(
            (a, b) => Number(b.type === "directory") - Number(a.type === "directory") || a.name.localeCompare(b.name),
          )
          .map((node) => (node.children ? { ...node, children: sorted(node.children) } : node));
      return sorted(top);
    },
  };
});

vi.mock("../../../web/core/libraries.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/libraries.ts")>()),
  ensureLibraryPermissions: async () => undefined,
}));

function setup(value: string, overrides: Partial<PathFieldSpec> = {}, entries: [string, "file" | "directory"][] = []) {
  listing.entries = new Map([
    ["notes/a.md", "file"],
    ["refs", "directory"],
    ["shots/log.table.html", "file"],
    ...entries,
  ]);
  listing.scopes = new Set();
  const spec: PathFieldSpec = {
    docPath: "shots/log.table.html",
    value,
    readOnly: false,
    onChange: vi.fn(),
    openPath: vi.fn(),
    notify: vi.fn(),
    ...overrides,
  };
  const field = createPathField(spec);
  document.body.append(field);
  const part = (name: string) => field.querySelector(`.path-field-${name}`) as HTMLElement;
  return { spec, field, part };
}

afterEach(() => document.body.replaceChildren());

const picker = () => document.body.querySelector(".tree-picker");
const pickerRows = () => [...(picker()?.querySelectorAll<HTMLElement>(".node-label") ?? [])];
const pickerRow = (path: string) => pickerRows().find((row) => row.dataset.path === path);
const pickerNames = () => pickerRows().map((row) => row.querySelector(".node-name")?.textContent);

function drop(target: HTMLElement, path: string, type = "file"): void {
  const event = new Event("drop", { bubbles: true, cancelable: true }) as DragEvent;
  const data: Record<string, string> = { "text/plain": path, [DRAGGED_ENTRY_TYPE]: type };
  Object.defineProperty(event, "dataTransfer", { value: { getData: (key: string) => data[key] ?? "", files: [] } });
  target.dispatchEvent(event);
}

describe("a path field", () => {
  it("names a file as the tree does and opens it with a click, as a link opens", () => {
    const { spec, part } = setup("../notes/a.md");
    expect(part("name").textContent).toBe("a");
    expect(part("entry").dataset.tooltip).toBe("notes/a.md");
    part("entry").click();
    expect(spec.openPath).toHaveBeenCalledWith("notes/a.md", undefined);
  });

  it("shows a file's extension when the setting does, and always for a file of no kind", () => {
    expect(setup("../refs/data.csv", {}, [["refs/data.csv", "file"]]).part("name").textContent).toBe("data.csv");
    showExtensions.set(true);
    try {
      expect(setup("../notes/a.md").part("name").textContent).toBe("a.md");
    } finally {
      showExtensions.set(false);
    }
  });

  it("opens a folder as its folder", () => {
    const { spec, part } = setup("../refs/");
    expect(part("name").textContent).toBe("refs");
    part("entry").click();
    expect(spec.openPath).toHaveBeenCalledWith("refs/", undefined);
  });

  it("says when its entry is gone, or its path names nothing, and opens neither", () => {
    const gone = setup("../gone.md");
    expect(gone.field.classList.contains("is-missing")).toBe(true);
    expect(gone.part("name").textContent).toBe("Missing: gone");
    expect((gone.part("entry") as HTMLButtonElement).disabled).toBe(true);

    const above = setup("../../../x.md");
    expect(above.field.classList.contains("is-unreadable")).toBe(true);
    expect(above.part("name").textContent).toBe("Unreadable path");
    expect((above.part("entry") as HTMLButtonElement).disabled).toBe(true);

    const there = setup("../notes/a.md");
    expect(["is-empty", "is-missing", "is-unreadable"].some((state) => there.field.classList.contains(state))).toBe(
      false,
    );
  });

  it("starts no selection where its entry is pressed, which only opens it", () => {
    const { part } = setup("../notes/a.md");
    const press = new Event("selectstart", { bubbles: true, cancelable: true });
    part("name").firstChild?.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  // Firefox sends the click to the name a press started on, wherever it ends.
  it("opens on a click, not on a press dragged off its name", () => {
    const { spec, part } = setup("../notes/a.md");
    const press = (downX: number, upX: number) => {
      part("name").dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, clientX: downX, clientY: 5 }));
      part("name").dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1, clientX: upX, clientY: 5 }));
    };
    press(10, 40);
    expect(spec.openPath).not.toHaveBeenCalled();
    press(10, 12);
    expect(spec.openPath).toHaveBeenCalledTimes(1);
    // A keyboard's click has no press of its own to have travelled.
    part("entry").click();
    expect(spec.openPath).toHaveBeenCalledTimes(2);
  });

  it("takes a tree's drop by the scope rule, a folder with its slash", () => {
    const { spec, field } = setup("");
    drop(field, "notes/a.md");
    drop(field, "refs", "directory");
    listing.scopes = new Set(["shots"]);
    drop(field, "notes/a.md");
    expect(vi.mocked(spec.onChange).mock.calls).toEqual([["../notes/a.md"], ["../refs/"], ["/notes/a.md"]]);
  });

  it("offers what a link could name as a tree, the entry it holds marked, and takes a pick", async () => {
    const { spec, part } = setup("../refs/");
    part("choose").click();
    await vi.waitFor(() => expect(picker()).not.toBeNull());
    expect(pickerNames()).toEqual(["notes", "refs"]);
    expect(pickerRow("refs")?.classList.contains("active")).toBe(true);
    pickerRow("notes")?.click();
    pickerRow("notes/a.md")?.click();
    expect(spec.onChange).toHaveBeenCalledWith("../notes/a.md");
    expect(part("name").textContent).toBe("a");
    expect(picker()).toBeNull();
  });

  it("shuts its picker on a second press of what opened it", async () => {
    const { part } = setup("");
    part("choose").click();
    await vi.waitFor(() => expect(picker()).not.toBeNull());
    part("choose").click();
    expect(picker()).toBeNull();
  });

  it("opens the picker from an empty field's own slot, and clears a set one", async () => {
    const empty = setup("");
    expect(empty.part("name").textContent).toBe("None");
    empty.part("entry").click();
    await vi.waitFor(() => expect(picker()).not.toBeNull());
    picker()?.remove();

    const set = setup("../notes/a.md");
    set.part("clear").click();
    expect(set.spec.onChange).toHaveBeenCalledWith("");
    expect(set.part("name").textContent).toBe("None");
  });

  it("read-only, only opens", () => {
    const { spec, field, part } = setup("../notes/a.md", { readOnly: true });
    expect(part("choose")).toBeNull();
    expect(part("clear")).toBeNull();
    drop(field, "refs", "directory");
    expect(spec.onChange).not.toHaveBeenCalled();
    part("entry").click();
    expect(spec.openPath).toHaveBeenCalledWith("notes/a.md", undefined);
  });
});

describe("a setting's folder field", () => {
  const folder = (path: string, children: SpaceTreeNode[] = []): SpaceTreeNode => ({
    name: path.slice(path.lastIndexOf("/") + 1),
    path,
    type: "directory",
    children,
  });

  function folderSetup(value: string, inherited?: { path: string; scope: string; from: string }) {
    const world = folder("film/story/world");
    const story = folder("film/story", [folder("film/story/screenplay"), world]);
    listing.folders = new Map([
      ["film", folder("film", [folder("film/shots"), story])],
      ["film/story", story],
      ["film/story/world", world],
    ]);
    const openFolder = vi.fn();
    const result = setup(
      value,
      {
        docPath: "film/AGENTS.md",
        folders: { within: "film", openFolder, inherited },
      },
      [
        ["film", "directory"],
        ["film/story/world", "directory"],
      ],
    );
    return { ...result, openFolder };
  }

  const chooser = picker;
  const rowNames = () =>
    [...(chooser()?.querySelectorAll(".node-label") ?? [])].map((row) => row.querySelector(".node-name")?.textContent);
  // Its folders are read as it opens.
  async function choose(part: (name: string) => HTMLElement): Promise<void> {
    part("entry").click();
    await vi.waitFor(() => expect(chooser()).not.toBeNull());
  }

  it("opens a chooser over the context's own folders from its whole name, every one closed", async () => {
    const { part } = folderSetup("");
    await choose(part);
    expect(rowNames()).toEqual(["shots", "story"]);
    chooser()?.remove();
  });

  it("opens the folders above the one it holds", async () => {
    const { part } = folderSetup("story/world/");
    await choose(part);
    expect(rowNames()).toEqual(["shots", "story", "screenplay", "world"]);
    expect(chooser()?.querySelector(".node-label.active")?.getAttribute("data-path")).toBe("film/story/world");
    chooser()?.remove();
  });

  it("writes a picked folder from its AGENTS.md, by the scope rule", async () => {
    const { part, spec } = folderSetup("");
    await choose(part);
    const shots = [...(chooser()?.querySelectorAll<HTMLElement>(".node-label") ?? [])].find(
      (row) => row.dataset.path === "film/shots",
    );
    shots?.click();
    expect(spec.onChange).toHaveBeenCalledWith("shots/");
    expect(chooser()).toBeNull();
  });

  it("chooses among a library context's own folders, and writes the pick within the library", async () => {
    listing.library = [folder("film", [folder("film/shots"), folder("film/story")]), folder("notes")];
    const { part, spec } = setup("", {
      docPath: "lib:shelf/film/AGENTS.md",
      folders: { within: "lib:shelf/film", openFolder: vi.fn() },
    });
    await choose(part);
    expect(rowNames()).toEqual(["shots", "story"]);
    pickerRow("lib:shelf/film/shots")?.click();
    expect(spec.onChange).toHaveBeenCalledWith("shots/");
  });

  it("searches folder names, keeping the folders above a match", async () => {
    const { part } = folderSetup("");
    await choose(part);
    const search = chooser()?.querySelector("input") as HTMLInputElement;
    search.value = "wor";
    search.dispatchEvent(new Event("input"));
    expect(rowNames()).toEqual(["story", "world"]);
    chooser()?.remove();
  });

  const value = (field: HTMLElement) => field.querySelector(".context-setting-value");

  it("shows its folder as the path from its context, the context's own by its name", () => {
    expect(value(folderSetup("story/world/").field)?.textContent).toBe("story/world");
    expect(value(folderSetup("./").field)?.textContent).toBe("film");
  });

  it("says when its folder is gone, still from its context, and when it names none inside it", () => {
    const gone = value(folderSetup("story/drafts/").field);
    expect(gone?.classList.contains("is-missing")).toBe(true);
    expect(gone?.firstChild?.textContent).toBe("Missing:");
    expect(gone?.querySelector(".path-label")?.textContent).toBe("story/drafts");
    const { field } = folderSetup("../notes/");
    expect(value(field)?.textContent).toBe("Names no folder here");
    expect(field.classList.contains("is-empty")).toBe(false);
  });

  it("shows what an enclosing context gives while it holds nothing, from that context, with nothing to clear", () => {
    const { field } = folderSetup("", { path: "film/story/world", scope: "", from: "the space" });
    expect(value(field)?.classList.contains("is-inherited")).toBe(true);
    expect(value(field)?.querySelector(".path-label")?.textContent).toBe("film/story/world");
    expect(value(field)?.querySelector(".context-setting-from")?.textContent).toBe("from the space");
    expect(field.classList.contains("is-empty")).toBe(true);
  });

  it("goes back to None once cleared", () => {
    const { field, part } = folderSetup("story/world/");
    part("clear").click();
    expect(value(field)?.textContent).toBe("None");
    expect(field.classList.contains("is-empty")).toBe(true);
  });

  it("takes only a folder from inside its context when one is dropped on it", () => {
    const { field, spec } = folderSetup("");
    drop(field, "film/notes.md");
    drop(field, "elsewhere/", "directory");
    expect(spec.onChange).not.toHaveBeenCalled();
    expect(spec.notify).toHaveBeenCalledTimes(2);
    drop(field, "film/shots", "directory");
    expect(spec.onChange).toHaveBeenCalledWith("shots/");
  });
});
