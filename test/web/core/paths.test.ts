// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { FolderEntry } from "../../../src/protocol/api.ts";
import { basenameOf, dirnameOf } from "../../../src/protocol/rootedPath.ts";
import type { LibraryRow, SpaceTreeNode, Tab } from "../../../web/core/apiClient.ts";
import { noteDocumentLock } from "../../../web/core/documentLocks.ts";
import { setLibraryPermissions } from "../../../web/core/libraries.ts";
import {
  activeRowPath,
  CHAT_IMAGE_DRAG_TYPE,
  carriesChatImage,
  carriesDesktopFiles,
  DRAGGED_ENTRY_TYPE,
  desktopFiles,
  displayName,
  draggedPathInFlight,
  droppedChatImage,
  extensionOf,
  fileTypeClass,
  fileTypeLabel,
  fileTypeText,
  flattenTreeFilePaths,
  folderContentsLabel,
  folderTitle,
  isReadOnlyTab,
  mediaTabKind,
  nodeFileType,
  noteDragInFlight,
  opensFromTrash,
  pageKind,
  pathHint,
  pendingFileType,
  pragmaFileLabel,
  rawTabKind,
  readOnlyReason,
  stripExtension,
  tabLockReason,
  tableContentsLabel,
  treeDropEffect,
  treeTotalsLabel,
  wireEntryDrag,
  writeEntryDrag,
} from "../../../web/core/paths.ts";
import { fakeDrag, fireDrag } from "../support/drag.ts";

describe("stripExtension", () => {
  it("strips a plain extension", () => {
    expect(stripExtension("note.md")).toBe("note");
  });

  it.each([
    ["inventory.table.html", "inventory"],
    ["shots.class.html", "shots"],
    ["model-sheet.applet.html", "model-sheet"],
    ["outline.flow.html", "outline"],
  ])("strips %s's compound extension as one unit", (name, stem) => {
    expect(stripExtension(name)).toBe(stem);
  });

  it("leaves a dotfile's leading dot untouched", () => {
    expect(stripExtension(".gitignore")).toBe(".gitignore");
  });

  it("leaves a name with no extension untouched", () => {
    expect(stripExtension("README")).toBe("README");
  });
});

describe("extensionOf", () => {
  it("returns a plain extension with its leading dot", () => {
    expect(extensionOf("note.md")).toBe(".md");
  });

  it("returns the compound .table.html extension as one unit", () => {
    expect(extensionOf("inventory.table.html")).toBe(".table.html");
  });

  it("returns the compound .flow.html extension as one unit", () => {
    expect(extensionOf("outline.flow.html")).toBe(".flow.html");
  });

  it("returns the compound .class.html extension as one unit", () => {
    expect(extensionOf("shots.class.html")).toBe(".class.html");
  });

  it("returns empty string for a dotfile", () => {
    expect(extensionOf(".gitignore")).toBe("");
  });

  it("returns empty string for a name with no extension", () => {
    expect(extensionOf("README")).toBe("");
  });
});

describe("displayName", () => {
  const file: SpaceTreeNode = { name: "note.md", path: "note.md", type: "file" };
  const dir: SpaceTreeNode = { name: "projects", path: "projects", type: "directory" };

  it("shows the stripped name for a file when extensions are hidden", () => {
    expect(displayName(file, false)).toBe("note");
  });

  it("shows the full name for a file when extensions are shown", () => {
    expect(displayName(file, true)).toBe("note.md");
  });

  it("never strips a directory's name, extensions shown or not", () => {
    expect(displayName(dir, false)).toBe("projects");
    expect(displayName(dir, true)).toBe("projects");
  });
});

describe("dirnameOf / basenameOf", () => {
  it("splits a nested path", () => {
    expect(dirnameOf("projects/demo/note.md")).toBe("projects/demo");
    expect(basenameOf("projects/demo/note.md")).toBe("note.md");
  });

  it("handles a root-level path with no separator", () => {
    expect(dirnameOf("note.md")).toBe("");
    expect(basenameOf("note.md")).toBe("note.md");
  });
});

describe("folderTitle", () => {
  it("names a folder whole, dots and all", () => {
    expect(folderTitle("projects/v1.2")).toBe("v1.2");
    expect(folderTitle("lib:footage/day 1")).toBe("day 1");
  });

  it("names a root as the status bar does: a library by its name once read, the space as Space", () => {
    expect(folderTitle("lib:footage")).toBe("footage");
    setLibraryPermissions([{ id: "footage", label: "Footage" } as LibraryRow]);
    expect(folderTitle("lib:footage")).toBe("Footage");
    expect(folderTitle("")).toBe("Space");
  });
});

describe("tabLockReason", () => {
  it("shows a lock reported by any file reader until a later read lifts it", () => {
    noteDocumentLock("old.table.html", "newer-format");
    noteDocumentLock("broken.table.html", "unreadable");
    noteDocumentLock("old.flow.html", "newer-format");
    noteDocumentLock("broken.class.html", "unreadable");
    noteDocumentLock("poster.canvas.html", "unsupported-content");
    noteDocumentLock("old.md", "newer-format");
    expect(tabLockReason({ kind: "table", path: "old.table.html" })).toBe("Read only: saved in a newer format");
    expect(tabLockReason({ kind: "table", path: "broken.table.html" })).toBe("Read only: its markup couldn't be read");
    expect(tabLockReason({ kind: "table", path: "fine.table.html" })).toBeUndefined();
    expect(tabLockReason({ kind: "flow", path: "old.flow.html" })).toBe("Read only: saved in a newer format");
    expect(tabLockReason({ kind: "class", path: "broken.class.html" })).toBe("Read only: its markup couldn't be read");
    expect(tabLockReason({ kind: "canvas", path: "poster.canvas.html" })).toBe(
      "Read only: this version of Pragma can't read all its content",
    );
    expect(tabLockReason({ kind: "document", path: "old.md", documentType: "note" })).toBe(
      "Read only: saved in a newer format",
    );
    expect(tabLockReason({ kind: "trash", name: "a.md" })).toBe("Read only: in the trash");
    noteDocumentLock("old.table.html", undefined);
    expect(tabLockReason({ kind: "table", path: "old.table.html" })).toBeUndefined();
  });

  it("keeps a file's lock off its versions and a folder at the same path", () => {
    const path = "art.canvas.html";
    noteDocumentLock(path, "unsupported-content");
    const version = { id: "v1", time: Date.now(), source: "edit" } as const;
    expect(tabLockReason({ kind: "version", path, version })).toBeUndefined();
    expect(tabLockReason({ kind: "gallery", path })).toBeUndefined();
    noteDocumentLock(path, undefined);
  });
});

describe("activeRowPath", () => {
  it("names a file's row, a trashed file's Trash row, a skill file's Skills row, and none for a folder's views", () => {
    expect(activeRowPath({ kind: "document", path: "notes/a.md", documentType: "note" })).toBe("notes/a.md");
    expect(activeRowPath({ kind: "trash", name: "a.md" })).toBe(".trash/a.md");
    expect(activeRowPath({ kind: "skill", address: ".agents/skills/review/SKILL.md" })).toBe(
      ".agents/skills/review/SKILL.md",
    );
    expect(activeRowPath({ kind: "gallery", path: "notes" })).toBeUndefined();
    expect(activeRowPath({ kind: "empty" })).toBeUndefined();
  });
});

describe("opensFromTrash", () => {
  it("opens a page's kinds and media from the trash, never a Flow, an Applet, a Class or a LUT", () => {
    for (const name of ["a.md", "b.table.html", "c.fountain", "d.png", "e.svg", "f.mp4", "g.pdf"]) {
      expect(opensFromTrash(name), name).toBe(true);
    }
    for (const name of ["a.flow.html", "b.applet.html", "c.class.html", "d.cube", "e.zip"]) {
      expect(opensFromTrash(name), name).toBe(false);
    }
  });
});

describe("isReadOnlyTab", () => {
  it("locks a user skill's file, a read-only library's and a trashed one, never a space skill's or a space file", () => {
    setLibraryPermissions([
      { id: "footage", label: "Footage", access: "read-only", missing: false, assistant: "none" },
      { id: "drafts", label: "Drafts", access: "read-write", missing: false, assistant: "none" },
    ]);
    expect(isReadOnlyTab({ kind: "skill", address: "user:.agents/skills/outline/SKILL.md" })).toBe(true);
    expect(isReadOnlyTab({ kind: "skill", address: ".agents/skills/outline/SKILL.md" })).toBe(false);
    expect(isReadOnlyTab({ kind: "document", path: "lib:footage/a.md" })).toBe(true);
    expect(isReadOnlyTab({ kind: "document", path: "lib:drafts/a.md" })).toBe(false);
    expect(isReadOnlyTab({ kind: "document", path: "notes/a.md" })).toBe(false);
    expect(isReadOnlyTab({ kind: "empty" })).toBe(false);
    const trashed: Tab = { kind: "trash", name: "a.md" };
    expect(isReadOnlyTab(trashed)).toBe(true);
    expect(readOnlyReason(trashed)).toBe("Read only: in the trash");
    expect(readOnlyReason({ kind: "skill", address: "user:.agents/skills/outline/SKILL.md" })).toBe(
      "Read only: a user skill",
    );
    expect(readOnlyReason({ kind: "document", path: "lib:footage/a.md" })).toBe("Read only: in a read-only library");
    expect(readOnlyReason({ kind: "document", path: "notes/a.md" })).toBeUndefined();
  });
});

describe("folderContentsLabel", () => {
  const entries = (folders: number, files: number) => [
    ...Array.from({ length: folders }, () => ({ type: "directory" as const })),
    ...Array.from({ length: files }, () => ({ type: "file" as const })),
  ];

  it("counts folders and files, singular for one, leaving out a part with none", () => {
    expect(folderContentsLabel(entries(2, 7))).toBe("2 folders · 7 files");
    expect(folderContentsLabel(entries(1, 1))).toBe("1 folder · 1 file");
    expect(folderContentsLabel(entries(0, 7))).toBe("7 files");
    expect(folderContentsLabel(entries(3, 0))).toBe("3 folders");
  });

  // The view says it is empty itself.
  it("says nothing of an empty folder", () => {
    expect(folderContentsLabel([])).toBe("");
  });
});

// An empty Table's "0 rows" is the useful answer, so no part is left out.
describe("tableContentsLabel", () => {
  it("counts columns, then rows, singular for one", () => {
    expect(tableContentsLabel(3, 12)).toBe("3 columns · 12 rows");
    expect(tableContentsLabel(1, 1)).toBe("1 column · 1 row");
    expect(tableContentsLabel(2, 0)).toBe("2 columns · 0 rows");
  });
});

describe("treeTotalsLabel", () => {
  const file = (path: string): SpaceTreeNode => ({ name: basenameOf(path), path, type: "file" });
  const folder = (path: string, children: SpaceTreeNode[]): SpaceTreeNode => ({
    name: basenameOf(path),
    path,
    type: "directory",
    children,
  });

  it("totals every file and folder under a listing, all the way down", () => {
    const listing = [
      file("README.md"),
      folder("projects", [file("projects/a.md"), folder("projects/drafts", [file("projects/drafts/b.md")])]),
      folder("empty", []),
    ];
    expect(treeTotalsLabel(listing)).toBe("3 files, 3 folders");
    expect(treeTotalsLabel([file("only.md")])).toBe("1 file, 0 folders");
    expect(treeTotalsLabel([])).toBe("0 files, 0 folders");
  });
});

describe("flattenTreeFilePaths", () => {
  it("collects every file path, skipping directory nodes themselves", () => {
    const tree: SpaceTreeNode[] = [
      {
        name: "projects",
        path: "projects",
        type: "directory",
        children: [
          { name: "a.md", path: "projects/a.md", type: "file" },
          {
            name: "nested",
            path: "projects/nested",
            type: "directory",
            children: [{ name: "b.md", path: "projects/nested/b.md", type: "file" }],
          },
        ],
      },
      { name: "root.md", path: "root.md", type: "file" },
    ];
    expect(flattenTreeFilePaths(tree)).toEqual(["projects/a.md", "projects/nested/b.md", "root.md"]);
  });

  it("returns an empty array for an empty tree", () => {
    expect(flattenTreeFilePaths([])).toEqual([]);
  });
});

// The tab kind and the tree's icon come from one lookup, so a PDF opens in
// the pane its row's glyph promises.
describe("mediaTabKind / fileTypeClass", () => {
  it("names each media kind for both, and nothing else", () => {
    for (const [path, kind] of [
      ["art/cover.PNG", "image"],
      ["takes/a.mov", "video"],
      ["refs/paper.pdf", "pdf"],
    ] as const) {
      expect(mediaTabKind(path), path).toBe(kind);
      expect(fileTypeClass(path), path).toBe(kind);
    }
    expect(mediaTabKind("notes/paper.pdf.md")).toBeUndefined();
  });

  it("opens a vector image as an image, under an icon of its own", () => {
    expect(mediaTabKind("art/Logo.SVG")).toBe("image");
    expect(fileTypeClass("art/Logo.SVG")).toBe("vector-image");
    expect(fileTypeLabel("vector-image")).toBe("Vector image");
    expect(fileTypeLabel("image")).toBe("Image");
  });

  it("types a file by its kind, then its media type, and a plain file by its media type alone", () => {
    const typeOf = (path: string) => fileTypeText(fileTypeClass(path), path);
    expect(typeOf("art/Logo.PNG")).toBe("Image (image/png)");
    expect(typeOf("art/Logo.svg")).toBe("Vector image (image/svg+xml)");
    expect(typeOf("takes/a.mov")).toBe("Video (video/quicktime)");
    expect(typeOf("looks/Print.cube")).toBe("LUT (text/plain)");
    expect(typeOf("notes/a.md")).toBe("Note (text/markdown)");
    expect(typeOf("AGENTS.md")).toBe("Agent instructions (text/markdown)");
    expect(typeOf("shots.table.html")).toBe("Table (text/html)");
    expect(typeOf("make.flow.html")).toBe("Flow (text/html)");
    expect(typeOf("act1.fountain")).toBe("Script (text/plain)");
    expect(typeOf("data/a.json")).toBe("JSON (application/json)");
    expect(typeOf("fonts/Display.WOFF2")).toBe("Font (font/woff2)");
    expect(typeOf("notes/a.txt")).toBe("text/plain");
    expect(typeOf("notes/a.CSV")).toBe("text/csv");
    expect(typeOf("bin/blob.xyz")).toBeUndefined();
    expect(typeOf("shots.v2/take")).toBeUndefined();
  });

  it("opens a LUT as a tab of its own, which no media kind names", () => {
    expect(rawTabKind("looks/Print.CUBE")).toBe("lut");
    expect(fileTypeClass("looks/Print.CUBE")).toBe("lut");
    expect(fileTypeLabel("lut")).toBe("LUT");
    expect(mediaTabKind("looks/Print.CUBE")).toBeUndefined();
    expect(rawTabKind("models/Chair.GLB")).toBeUndefined();
    expect(fileTypeLabel(fileTypeClass("models/Chair.GLB"))).toBe("3D model");
    expect(rawTabKind("refs/paper.pdf")).toBe("pdf");
    expect(rawTabKind("notes/print.cube.md")).toBeUndefined();
  });

  it("names Pragma's own formats for their icons", () => {
    expect(fileTypeClass("shots/shots.class.html")).toBe("class");
    expect(fileTypeClass("data/takes.table.html")).toBe("table");
    expect(mediaTabKind("shots/shots.class.html")).toBeUndefined();
  });

  it("knows a README by its name in any case, and any other note as Markdown", () => {
    expect(fileTypeClass("film/README.md")).toBe("readme");
    expect(fileTypeClass("Readme.MD")).toBe("readme");
    expect(fileTypeClass("film/README.txt")).toBeUndefined();
    expect(fileTypeClass("film/notes.md")).toBe("markdown");
    expect(fileTypeLabel("readme")).toBe("Readme");
  });
});

describe("what a link to a file shows while the pointer rests on it", () => {
  it("shows a page of a note, a Table or a screenplay", () => {
    expect(pageKind("film/notes.md")).toBe("note");
    expect(pageKind("data/takes.table.html")).toBe("table");
    expect(pageKind("film/act.fountain")).toBe("editor");
    for (const path of ["film/notes.md", "data/takes.table.html", "film/act.fountain"]) {
      expect(pathHint(path, "a link"), path).toBeUndefined();
    }
  });

  it("names any other file or a folder by its path, unless the link's text is that path", () => {
    for (const path of ["art/cover.png", "story.flow.html", "lib:footage/a.mov", "projects/film/"]) {
      expect(pageKind(path), path).toBeUndefined();
      expect(pathHint(path, "a link"), path).toBe(path);
    }
    expect(pathHint("art/cover.png", "art/cover.png")).toBeUndefined();
  });
});

// The extension can't say an AGENTS.md opens a scope; only its tree node can.
describe("nodeFileType", () => {
  it("gives an AGENTS.md that opens a scope Pragma's mark, and any other node its name's or extension's class", () => {
    const agents = { name: "AGENTS.md", path: "film/AGENTS.md", type: "file" } as const;
    expect(nodeFileType({ ...agents, opensScope: true })).toBe("scope");
    expect(nodeFileType(agents)).toBe("agents");
    expect(nodeFileType({ name: "README.md", path: "film/README.md", type: "file" })).toBe("readme");
    expect(nodeFileType({ name: "a.flow.html", path: "film/a.flow.html", type: "file" })).toBe("flow");
    expect(nodeFileType({ name: "todo.txt", path: "film/todo.txt", type: "file" })).toBeUndefined();
    expect(fileTypeLabel("scope")).toBe("Pragma scope");
    expect(fileTypeLabel("markdown")).toBe("Note");
  });

  it("gives a JSON file Pragma reads its colours, and any other JSON file the plain braces", () => {
    const tags = { name: "_tags.json", path: "_tags.json", type: "file" } as const;
    expect(nodeFileType({ ...tags, pragmaFile: "tags" })).toBe("pragma-file");
    expect(nodeFileType(tags)).toBe("json");
    expect(fileTypeClass("data/Export.JSON")).toBe("json");
    expect(fileTypeLabel("json")).toBe("JSON");
    expect(pragmaFileLabel("order")).toBe("Pragma order");
  });
});

// A note is created without an extension, and the server gives it .md.
describe("pendingFileType", () => {
  it("gives a note being made Markdown's class, a template its own, and any other kind its name", () => {
    expect(pendingFileType({ parentPath: "film", type: "file" })).toBe("markdown");
    expect(pendingFileType({ parentPath: "film", type: "file", kind: "note" })).toBe("markdown");
    expect(pendingFileType({ parentPath: "film", type: "file", kind: "table" })).toBe("table");
    const template = (path: string) => ({
      parentPath: "film",
      type: "file" as const,
      template: { path, label: "Shots" },
    });
    expect(pendingFileType(template("_templates/Shots.table.html"))).toBe("table");
    expect(pendingFileType(template("_templates/Shots.txt"))).toBeUndefined();
  });
});

// A dragged picture of an entry carries the browser's copy of its bytes too.
describe("the files a drag brings from the desktop", () => {
  const png = new File([new Uint8Array(8)], "shot.png", { type: "image/png" });
  const entry = { "text/plain": "stills/a.png", [DRAGGED_ENTRY_TYPE]: "file" };
  const desktop = () => fakeDrag("drop", { files: [png] }).event;
  const picture = () => fakeDrag("drop", { data: entry, files: [png] }).event;

  it("are a desktop drop's files, and never a dragged entry's", () => {
    expect([carriesDesktopFiles(desktop()), desktopFiles(desktop())]).toEqual([true, [png]]);
    expect([carriesDesktopFiles(picture()), desktopFiles(picture())]).toEqual([false, []]);
  });

  it("are never a thread's image, which a tree takes as a copy of the thread's own", () => {
    const ref = { thread: "c".repeat(32), name: "fox 1.png" };
    const image = () => fakeDrag("drop", { data: { [CHAT_IMAGE_DRAG_TYPE]: JSON.stringify(ref) }, files: [png] }).event;
    expect([carriesDesktopFiles(image()), desktopFiles(image()), carriesChatImage(image())]).toEqual([false, [], true]);
    expect(droppedChatImage(image())).toEqual(ref);
    expect([treeDropEffect(image()), treeDropEffect(desktop()), treeDropEffect(picture())]).toEqual([
      "copy",
      "copy",
      "move",
    ]);

    const garbled = (text: string) => fakeDrag("drop", { data: { [CHAT_IMAGE_DRAG_TYPE]: text } }).event;
    expect([droppedChatImage(garbled("{")), droppedChatImage(garbled('{"chat":1,"name":"a.png"}'))]).toEqual([
      undefined,
      undefined,
    ]);
    expect(droppedChatImage(desktop())).toBeUndefined();
  });
});

const absolute = (url: string) => new URL(url, document.baseURI).href;

// What a drop outside the window, on the desktop or in another app, saves.
describe("an entry's drag out of the window", () => {
  const written = (path: string, type: "file" | "directory") => {
    const { event, written } = fakeDrag("dragstart");
    const outside = writeEntryDrag(event.dataTransfer as DataTransfer, path, type);
    return { outside, download: written.get("DownloadURL") };
  };

  it("carries any file, named and typed as it is, wherever its root", () => {
    expect(written("notes/plan.md", "file")).toEqual({
      outside: true,
      download: `text/markdown:plan.md:${absolute("/api/file/download?path=notes%2Fplan.md")}`,
    });
    expect(written("lib:refs/pack/model.blend", "file")).toEqual({
      outside: true,
      download: `application/octet-stream:model.blend:${absolute("/api/file/download?path=lib%3Arefs%2Fpack%2Fmodel.blend")}`,
    });
  });

  it("keeps a colon out of the name, where it would end the name early", () => {
    expect(written("takes/12:30 take.mp4", "file").download).toBe(
      `video/mp4:12-30 take.mp4:${absolute("/api/file/download?path=takes%2F12%3A30%20take.mp4")}`,
    );
  });

  it("carries no folder, and no file the file routes can't name", () => {
    expect(written("notes", "directory")).toEqual({ outside: false, download: undefined });
    expect(written("user:.agents/skills/tidy/SKILL.md", "file")).toEqual({ outside: false, download: undefined });
    noteDragInFlight(undefined);
  });
});

describe("wireEntryDrag", () => {
  // Only its listeners are under test, so any event target stands in.
  const wired = (entry: Pick<FolderEntry, "path" | "type"> | undefined) => {
    const source = new EventTarget() as HTMLElement;
    wireEntryDrag(source, () => entry);
    return source;
  };

  it("writes the entry it finds, and clears it from the drag in flight once the drag ends", () => {
    const source = wired({ path: "stills/a.png", type: "file" });
    expect([...fireDrag(source, "dragstart")]).toEqual([
      ["text/plain", "stills/a.png"],
      [DRAGGED_ENTRY_TYPE, "file"],
      ["DownloadURL", `image/png:a.png:${absolute("/api/file/download?path=stills%2Fa.png")}`],
    ]);
    expect(draggedPathInFlight()?.path).toBe("stills/a.png");
    fireDrag(source, "dragend");
    expect(draggedPathInFlight()).toBeUndefined();
  });

  it("leaves a drag claimed before it, or one it finds no entry for, unwritten", () => {
    expect(fireDrag(wired({ path: "stills/a.png", type: "file" }), "dragstart", true).size).toBe(0);
    expect(fireDrag(wired(undefined), "dragstart").size).toBe(0);
  });
});
