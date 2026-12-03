import { describe, expect, it } from "vitest";
import {
  BookmarkChangeRefused,
  bookmarkName,
  bookmarkPath,
  bookmarksAfterDelete,
  bookmarksAfterMove,
  bookmarkTree,
  sameBookmark,
  serializeBookmarksFile,
  withBookmarkChange,
} from "../../src/protocol/bookmarks.ts";

const file = (...paths: string[]) => ({ bookmarks: paths.map((path) => ({ path })) });
const group = (name: string, ...bookmarks: unknown[]) => ({ group: name, bookmarks });
const at = (path: string) => ({ path });

describe("a bookmark's path", () => {
  it("is the rooted path in its one spelling", () => {
    expect(bookmarkPath("notes/a.md")).toBe("notes/a.md");
    expect(bookmarkPath("space:notes/a.md")).toBe("notes/a.md");
    expect(bookmarkPath("notes/")).toBe("notes");
    expect(bookmarkPath("lib:refs/moodboard.png")).toBe("lib:refs/moodboard.png");
  });

  // A root is no entry to keep at hand, and nothing under a dot is ever
  // named by a path.
  it("names no root, nothing hidden and nothing unparseable", () => {
    for (const input of ["", "lib:refs", "space:", ".trash/a.md", "notes/.git", "../a.md", "/a.md", "foo:bar"]) {
      expect(bookmarkPath(input), input).toBeUndefined();
    }
  });

  it("compares as entry names do", () => {
    expect(sameBookmark("Notes/Café.md", "notes/café.md")).toBe(true);
    expect(sameBookmark("notes/a.md", "notes/b.md")).toBe(false);
  });
});

describe("a group's name or a bookmark's label", () => {
  it("is trimmed, and shows something on one line", () => {
    expect(bookmarkName("  Refs ")).toBe("Refs");
    for (const input of ["", "   ", "a\nb", "tab\there"]) expect(bookmarkName(input), input).toBeUndefined();
  });
});

describe("reading the file", () => {
  it("lists each bookmark once, in file order, skipping entries with no path", () => {
    const parsed = {
      bookmarks: [{ path: "b.md" }, { title: "a note" }, { path: "a.md" }, { path: "B.md" }, { path: ".hidden" }, 7],
    };
    expect(bookmarkTree(parsed)).toEqual([at("b.md"), at("a.md")]);
  });

  // A bookmark is in the file once: a later entry naming it, in any group,
  // is skipped.
  it("reads groups at any depth, each bookmark once across them", () => {
    const parsed = {
      bookmarks: [at("a.md"), group("Refs", at("b.md"), group("Old", at("A.md"), at("c.md"))), group("  ", at("d.md"))],
    };
    expect(bookmarkTree(parsed)).toEqual([at("a.md"), group("Refs", at("b.md"), group("Old", at("c.md")))]);
  });

  it("reads a bookmark's label, and none that wouldn't show", () => {
    const parsed = {
      bookmarks: [
        { path: "a.md", label: " Snowman " },
        { path: "b.md", label: "" },
        { path: "c.md", label: 3 },
      ],
    };
    expect(bookmarkTree(parsed)).toEqual([{ path: "a.md", label: "Snowman" }, at("b.md"), at("c.md")]);
  });

  it("reads nothing from a file without a list", () => {
    expect(bookmarkTree(undefined)).toEqual([]);
    expect(bookmarkTree({ bookmarks: "a.md" })).toEqual([]);
  });
});

describe("one change", () => {
  it("adds a bookmark last, once", () => {
    expect(withBookmarkChange(file("a.md"), { add: "b.md" })).toEqual(file("a.md", "b.md"));
    expect(withBookmarkChange(file("a.md"), { add: "A.md" })).toEqual(file("a.md"));
    expect(withBookmarkChange(undefined, { add: "a.md" })).toEqual(file("a.md"));
  });

  it("adds a bookmark a group holds already nowhere else", () => {
    const held = { bookmarks: [group("Refs", at("a.md"))] };
    expect(withBookmarkChange(held, { add: "A.md" })).toEqual(held);
  });

  it("adds a bookmark into a group, last or before an item it holds", () => {
    const start = { bookmarks: [group("Refs", at("a.md"), group("Old"))] };
    expect(withBookmarkChange(start, { add: "b.md", to: { group: ["refs"] } })).toEqual({
      bookmarks: [group("Refs", at("a.md"), group("Old"), at("b.md"))],
    });
    expect(withBookmarkChange(start, { add: "b.md", to: { group: ["Refs", "Old"] } })).toEqual({
      bookmarks: [group("Refs", at("a.md"), group("Old", at("b.md")))],
    });
    expect(withBookmarkChange(start, { add: "b.md", to: { group: ["Refs"], before: at("A.md") } })).toEqual({
      bookmarks: [group("Refs", at("b.md"), at("a.md"), group("Old"))],
    });
    expect(withBookmarkChange(start, { add: "b.md", to: { group: [] } })).toEqual({
      bookmarks: [group("Refs", at("a.md"), group("Old")), at("b.md")],
    });
  });

  // One bookmarked already stays where it is; one into a group that's gone
  // is refused rather than lost.
  it("leaves a bookmark where it is, and refuses a group that isn't there", () => {
    const start = { bookmarks: [at("a.md"), group("Refs")] };
    expect(withBookmarkChange(start, { add: "A.md", to: { group: ["Refs"] } })).toEqual(start);
    expect(() => withBookmarkChange(start, { add: "b.md", to: { group: ["Gone"] } })).toThrow(
      new BookmarkChangeRefused("The group “Gone” is no longer there"),
    );
  });

  it("removes every entry naming the bookmark, in any group", () => {
    expect(withBookmarkChange(file("a.md", "b.md", "A.md"), { remove: "a.md" })).toEqual(file("b.md"));
    expect(withBookmarkChange({ bookmarks: [group("Refs", at("a.md"), at("b.md"))] }, { remove: "a.md" })).toEqual({
      bookmarks: [group("Refs", at("b.md"))],
    });
  });

  it("moves a bookmark before another, or last", () => {
    const top = { group: [] };
    expect(
      withBookmarkChange(file("a.md", "b.md", "c.md"), { move: at("c.md"), to: { ...top, before: at("a.md") } }),
    ).toEqual(file("c.md", "a.md", "b.md"));
    expect(withBookmarkChange(file("a.md", "b.md", "c.md"), { move: at("a.md"), to: top })).toEqual(
      file("b.md", "c.md", "a.md"),
    );
    expect(
      withBookmarkChange(file("a.md", "b.md"), { move: at("a.md"), to: { ...top, before: at("gone.md") } }),
    ).toEqual(file("b.md", "a.md"));
    expect(withBookmarkChange(file("a.md", "b.md"), { move: at("gone.md"), to: top })).toEqual(file("a.md", "b.md"));
  });

  it("moves a bookmark into a group, out of one, and before a group", () => {
    const start = { bookmarks: [at("a.md"), group("Refs", at("b.md")), at("c.md")] };
    expect(withBookmarkChange(start, { move: at("a.md"), to: { group: ["refs"] } })).toEqual({
      bookmarks: [group("Refs", at("b.md"), at("a.md")), at("c.md")],
    });
    expect(withBookmarkChange(start, { move: at("b.md"), to: { group: [] } })).toEqual({
      bookmarks: [at("a.md"), group("Refs"), at("c.md"), at("b.md")],
    });
    expect(withBookmarkChange(start, { move: at("c.md"), to: { group: [], before: { group: "Refs" } } })).toEqual({
      bookmarks: [at("a.md"), at("c.md"), group("Refs", at("b.md"))],
    });
    expect(withBookmarkChange(start, { move: at("a.md"), to: { group: ["Gone"] } })).toEqual(start);
  });

  it("moves a group with what it holds, never into itself", () => {
    const start = { bookmarks: [group("Refs", at("a.md"), group("Old")), group("Work")] };
    expect(withBookmarkChange(start, { move: { group: ["Refs"] }, to: { group: ["Work"] } })).toEqual({
      bookmarks: [group("Work", group("Refs", at("a.md"), group("Old")))],
    });
    expect(withBookmarkChange(start, { move: { group: ["Refs", "Old"] }, to: { group: [] } })).toEqual({
      bookmarks: [group("Refs", at("a.md")), group("Work"), group("Old")],
    });
    expect(withBookmarkChange(start, { move: { group: ["Refs"] }, to: { group: ["Refs"] } })).toEqual(start);
    expect(withBookmarkChange(start, { move: { group: ["Refs"] }, to: { group: ["Refs", "Old"] } })).toEqual(start);
  });

  it("adds, renames and removes a group, what it holds going with it", () => {
    const start = { bookmarks: [group("Refs", at("a.md"), group("Old", at("b.md"))), at("c.md")] };
    expect(withBookmarkChange(start, { addGroup: "New group", parent: ["Refs"] })).toEqual({
      bookmarks: [group("Refs", at("a.md"), group("Old", at("b.md")), group("New group")), at("c.md")],
    });
    expect(withBookmarkChange(start, { renameGroup: ["Refs", "Old"], name: "Archive" })).toEqual({
      bookmarks: [group("Refs", at("a.md"), group("Archive", at("b.md"))), at("c.md")],
    });
    expect(withBookmarkChange(start, { renameGroup: ["Refs"], name: "refs" })).toEqual({
      bookmarks: [group("refs", at("a.md"), group("Old", at("b.md"))), at("c.md")],
    });
    expect(withBookmarkChange(start, { removeGroup: ["Refs"] })).toEqual(file("c.md"));
  });

  // A change names a group by its names, so siblings never share one.
  it("refuses a group name its siblings hold, folded as entry names are", () => {
    const start = { bookmarks: [group("Refs"), group("Work", group("Old"))] };
    expect(() => withBookmarkChange(start, { addGroup: "REFS", parent: [] })).toThrow(BookmarkChangeRefused);
    expect(() => withBookmarkChange(start, { renameGroup: ["Work"], name: "refs" })).toThrow(BookmarkChangeRefused);
    expect(() => withBookmarkChange(start, { move: { group: ["Work", "Old"] }, to: { group: [] } })).not.toThrow();
    const clash = { bookmarks: [group("Old"), group("Work", group("old"))] };
    expect(() => withBookmarkChange(clash, { move: { group: ["Work", "old"] }, to: { group: [] } })).toThrow(
      BookmarkChangeRefused,
    );
  });

  // A writer keeps what it doesn't read, in the file and in each entry.
  it("keeps every other key and entry", () => {
    const before = {
      $comment: "mine",
      bookmarks: [
        { path: "a.md", title: "Start here" },
        { title: "a note", items: [] },
        { group: "Refs", color: "red", bookmarks: [{ path: "b.md" }] },
      ],
    };
    expect(withBookmarkChange(before, { move: at("a.md"), to: { group: ["Refs"] } })).toEqual({
      $comment: "mine",
      bookmarks: [
        { title: "a note", items: [] },
        { group: "Refs", color: "red", bookmarks: [{ path: "b.md" }, { path: "a.md", title: "Start here" }] },
      ],
    });
  });
});

describe("a label", () => {
  it("is set on the bookmark wherever it sits, written after its path", () => {
    const labelled = withBookmarkChange(
      { bookmarks: [group("Refs", at("a.md"))] },
      { relabel: "A.md", label: "First" },
    );
    expect(labelled).toEqual({ bookmarks: [group("Refs", { path: "a.md", label: "First" })] });
    expect(serializeBookmarksFile(labelled)).toContain('{ "path": "a.md", "label": "First" }');
  });

  it("goes with no label given, showing the entry's name again", () => {
    expect(withBookmarkChange({ bookmarks: [{ path: "a.md", label: "First" }] }, { relabel: "a.md" })).toEqual(
      file("a.md"),
    );
    expect(withBookmarkChange(file("a.md"), { relabel: "b.md", label: "B" })).toEqual(file("a.md"));
  });

  it("follows its bookmark through a move of the entry", () => {
    expect(bookmarksAfterMove({ bookmarks: [{ path: "a.md", label: "First" }] }, "a.md", "b.md")).toEqual({
      bookmarks: [{ path: "b.md", label: "First" }],
    });
  });
});

describe("following the entries", () => {
  it("follows a move of the entry, or of a folder holding it", () => {
    const moved = bookmarksAfterMove(
      { bookmarks: [{ path: "notes/a.md", title: "A" }, { path: "notes" }, { path: "notes-2/b.md" }] },
      "notes",
      "archive/notes",
    );
    expect(moved).toEqual({
      bookmarks: [{ path: "archive/notes/a.md", title: "A" }, { path: "archive/notes" }, { path: "notes-2/b.md" }],
    });
    expect(bookmarksAfterMove(file("lib:refs/a.png"), "lib:refs/a.png", "lib:refs/b.png")).toEqual(
      file("lib:refs/b.png"),
    );
  });

  it("goes with an entry deleted, or a folder holding it", () => {
    expect(bookmarksAfterDelete(file("notes/a.md", "notes", "notes-2/b.md"), "notes")).toEqual(file("notes-2/b.md"));
  });

  it("follows and goes inside groups, the groups staying", () => {
    const held = { bookmarks: [group("Refs", at("notes/a.md"), group("Old", at("notes/b.md"), at("c.md")))] };
    expect(bookmarksAfterMove(held, "notes", "archive")).toEqual({
      bookmarks: [group("Refs", at("archive/a.md"), group("Old", at("archive/b.md"), at("c.md")))],
    });
    expect(bookmarksAfterDelete(held, "notes")).toEqual({ bookmarks: [group("Refs", group("Old", at("c.md")))] });
  });

  it("says when nothing changed", () => {
    expect(bookmarksAfterMove(file("a.md"), "b.md", "c.md")).toBeUndefined();
    expect(bookmarksAfterDelete(file("a.md"), "b.md")).toBeUndefined();
  });
});

describe("writing the file", () => {
  it("writes one line per bookmark, keeping other keys", () => {
    expect(
      serializeBookmarksFile({ $comment: "mine", bookmarks: [{ path: "a.md" }, { path: "lib:refs/b.png" }] }),
    ).toBe(
      '{\n  "$comment": "mine",\n  "bookmarks": [\n    { "path": "a.md" },\n    { "path": "lib:refs/b.png" }\n  ]\n}\n',
    );
    expect(serializeBookmarksFile({ bookmarks: [] })).toBe('{\n  "bookmarks": []\n}\n');
  });

  it("spans a group over lines, its list a step in", () => {
    const written = serializeBookmarksFile({
      bookmarks: [at("a.md"), { group: "Refs", color: "red", bookmarks: [at("b.md"), group("Old")] }],
    });
    expect(written).toBe(
      [
        "{",
        '  "bookmarks": [',
        '    { "path": "a.md" },',
        '    { "group": "Refs", "color": "red", "bookmarks": [',
        '      { "path": "b.md" },',
        '      { "group": "Old", "bookmarks": [] }',
        "    ] }",
        "  ]",
        "}",
        "",
      ].join("\n"),
    );
    expect(JSON.parse(written)).toEqual({
      bookmarks: [at("a.md"), { group: "Refs", color: "red", bookmarks: [at("b.md"), group("Old")] }],
    });
  });
});
