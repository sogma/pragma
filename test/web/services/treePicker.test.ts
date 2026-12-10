// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SpaceTreeNode } from "../../../src/protocol/api.ts";
import { createFolderField, openTreePicker, type TreePickerSpec } from "../../../web/services/treePicker.ts";

// The space's listing: its top folder's entries.
const listing = vi.hoisted(() => ({ top: [] as SpaceTreeNode[] }));

vi.mock("../../../web/core/spaceTree.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/spaceTree.ts")>()),
  findDirectoryChildren: (path: string) => (path === "" ? listing.top : undefined),
}));

const entry = (path: string, children?: SpaceTreeNode[]): SpaceTreeNode => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type: children ? "directory" : "file",
  children,
});

afterEach(() => document.body.replaceChildren());

const rows = () => [...document.querySelectorAll<HTMLElement>(".tree-picker .node-label")];
const names = () => rows().map((row) => row.querySelector(".node-name")?.textContent);
const row = (path: string) => rows().find((each) => each.dataset.path === path);
const search = () => document.querySelector<HTMLInputElement>(".tree-picker input") as HTMLInputElement;
const type = (text: string) => {
  search().value = text;
  search().dispatchEvent(new Event("input"));
};

function open(spec: Partial<TreePickerSpec> = {}) {
  const anchor = document.createElement("button");
  document.body.append(anchor);
  const onPick = vi.fn();
  openTreePicker({ anchor, alignTo: anchor, label: "Choose", onPick, ...spec });
  return onPick;
}

describe("the tree picker over the space's folders", () => {
  it("offers the space's top folders, every one closed", () => {
    listing.top = [
      entry("presets", [entry("presets/LUT", []), entry("presets/templates", [])]),
      entry("README.md"),
      entry("projects", []),
    ];
    const onPick = open({ openFolder: () => undefined });
    expect(names()).toEqual(["presets", "projects"]);
    expect(document.querySelector(".tree-picker [aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
    expect(search().placeholder).toBe("Search folders");
    rows()[1].click();
    expect(onPick).toHaveBeenCalledWith("projects");
  });

  it("starts a lone top folder open", () => {
    listing.top = [entry("presets", [entry("presets/LUT", [])])];
    open();
    expect(names()).toEqual(["presets", "LUT"]);
  });

  it("moves the keyboard's row with a moving pointer, as a menu does", () => {
    listing.top = [entry("a", []), entry("b", []), entry("c", [])];
    const onPick = open();
    const marked = () =>
      rows()
        .filter((each) => each.classList.contains("cursor"))
        .map((each) => each.dataset.path);
    const pointAt = (path: string, y: number) =>
      row(path)?.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, clientX: 5, clientY: y }));
    expect(marked()).toEqual(["a"]);
    const b = row("b");
    pointAt("b", 30);
    expect(marked()).toEqual(["b"]);
    expect(row("b")).toBe(b);
    // The keys move it on; the list scrolling under the still pointer doesn't take it back.
    search().dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    pointAt("a", 30);
    expect(marked()).toEqual(["c"]);
    search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onPick).toHaveBeenCalledWith("c");
  });

  it("draws no Open button on its rows where no gallery opens", () => {
    listing.top = [entry("projects", [])];
    open();
    expect(rows()).toHaveLength(1);
    expect(document.querySelector(".tree-picker .node-open")).toBeNull();
  });
});

describe("the tree picker over a library", () => {
  // The tree as the Presets section hands it over: the library's top over its
  // folders, every path rooted.
  function openLibrary(onPick?: (folder: string) => void) {
    const picked = open({
      tree: [
        entry("lib:film", [entry("lib:film/Print", [entry("lib:film/Print/2383", [])]), entry("lib:film/Bleach.cube")]),
      ],
      openFolder: () => undefined,
    });
    if (onPick) picked.mockImplementation(onPick);
    return rows();
  }

  it("lists the library's top first, open, with its glyph, over its folders", () => {
    expect(
      openLibrary().map((row) => [row.dataset.path, row.querySelector<HTMLElement>(".node-icon")?.dataset.entryIcon]),
    ).toEqual([
      ["lib:film", "library"],
      ["lib:film/Print", "folder"],
    ]);
  });

  it("picks the whole library or one of its folders by its rooted path", () => {
    const onPick = vi.fn();
    openLibrary(onPick)[0].click();
    openLibrary(onPick)[1].click();
    expect(onPick.mock.calls).toEqual([["lib:film"], ["lib:film/Print"]]);
  });
});

describe("the tree picker offering files", () => {
  // Folders a file it offers sits in, one holding only what it doesn't offer,
  // and folders holding nothing.
  const space = () => [
    entry("help", [entry("help/guide.md")]),
    entry("ideas", [entry("ideas/movies", [])]),
    entry("projects", [
      entry("projects/forbidden", [
        entry("projects/forbidden/exports", []),
        entry("projects/forbidden/shots.table.html"),
        entry("projects/forbidden/story.md"),
      ]),
      entry("projects/notes.md"),
    ]),
  ];
  const notTables = (path: string) => !path.endsWith(".table.html");

  it("shows the files it offers under the folders holding them, and opens a folder on a click", () => {
    listing.top = space();
    const onPick = open({ picks: "files", offers: notTables });
    expect(names()).toEqual(["help", "projects"]);
    expect(search().placeholder).toBe("Search files");
    row("projects")?.click();
    row("projects/forbidden")?.click();
    expect(names()).toEqual(["help", "projects", "forbidden", "story", "notes"]);
    expect(onPick).not.toHaveBeenCalled();
    row("projects/forbidden/story.md")?.click();
    expect(onPick).toHaveBeenCalledWith("projects/forbidden/story.md");
    expect(document.querySelector(".tree-picker")).toBeNull();
  });

  it("starts open on the folder it reveals, with what is chosen marked", () => {
    listing.top = space();
    open({
      picks: "files",
      offers: notTables,
      chosen: (path) => path === "projects/forbidden/story.md",
      reveal: "projects/forbidden",
    });
    expect(names()).toEqual(["help", "projects", "forbidden", "story", "notes"]);
    expect(row("projects/forbidden/story.md")?.classList.contains("active")).toBe(true);
    expect(row("projects/forbidden")?.classList.contains("cursor")).toBe(true);
  });

  it("finds only what it offers by name, keeping the folders above each find", () => {
    listing.top = space();
    const onPick = open({ picks: "files", offers: notTables });
    type("forbidden");
    expect(document.querySelector(".tree-picker-empty")?.textContent).toBe("No matching files");
    type("stor");
    expect(names()).toEqual(["projects", "forbidden", "story"]);
    search().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(onPick).toHaveBeenCalledWith("projects/forbidden/story.md");
  });

  it("picks a folder too where it offers both, and opens one only from its chevron", () => {
    listing.top = space();
    const onPick = open({ picks: "both" });
    expect(search().placeholder).toBe("Search files and folders");
    const label = row("projects") as HTMLElement;
    label.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: -1 }));
    expect(names()).toEqual(["help", "ideas", "projects", "forbidden", "notes"]);
    row("projects")?.click();
    expect(onPick).toHaveBeenCalledWith("projects");
  });

  it("opens the space's own row when it starts there, beside a library's", () => {
    open({
      tree: [
        { ...entry("", [entry("a", [entry("a/x.md")])]), name: "Space" },
        entry("lib:renders", [entry("lib:renders/day1.md")]),
      ],
      picks: "files",
      reveal: "",
    });
    expect(
      rows().map((each) => [each.dataset.path, each.querySelector<HTMLElement>(".node-icon")?.dataset.entryIcon]),
    ).toEqual([
      ["", "space"],
      ["a", "folder"],
      ["lib:renders", "library"],
    ]);
  });
});

describe("the tree picker drawing a caller's own rows", () => {
  // Rows that aren't entries, as Bookmarks draws its groups: the caller
  // names the glyphs, and gives most rows none.
  const groups = () => [entry("top", [entry("Refs", [entry("Archive", [])]), entry("Looks", [])])];

  it("says the caller's words, and draws its glyph or none", () => {
    open({
      tree: groups(),
      wording: { search: "Put it in…", none: "Nothing", unmatched: "No matching groups" },
      icon: (node) => (node.path === "top" ? { glyph: "bookmarks" } : undefined),
    });
    expect(search().placeholder).toBe("Put it in…");
    expect(rows().map((each) => each.querySelector<HTMLElement>(".node-icon")?.dataset.entryIcon)).toEqual([
      "bookmarks",
      undefined,
      undefined,
    ]);
    type("zz");
    expect(document.querySelector(".tree-picker-empty")?.textContent).toBe("No matching groups");
  });

  // The chevron sits before the name on a row with no glyph.
  it("opens a row without a glyph from its chevron, and picks it from its name", () => {
    const onPick = open({ tree: groups(), icon: () => undefined });
    // Its name starts 20px in; a toggle draws the rows anew.
    const click = (clientX: number) => {
      const name = row("Refs")?.querySelector(".node-name") as HTMLElement;
      name.getBoundingClientRect = () => ({ left: 20 }) as DOMRect;
      name.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX }));
    };
    click(10);
    expect(names()).toEqual(["top", "Refs", "Archive", "Looks"]);
    expect(onPick).not.toHaveBeenCalled();
    click(30);
    expect(onPick).toHaveBeenCalledWith("Refs");
  });

  it("opens with its corner at a point, kept inside the window", () => {
    open({ tree: groups(), at: { x: 40, y: 60 } });
    const picker = document.querySelector<HTMLElement>(".tree-picker") as HTMLElement;
    expect([picker.style.left, picker.style.top]).toEqual(["40px", "60px"]);
    document.body.replaceChildren();
    open({ tree: groups(), at: { x: window.innerWidth + 50, y: -10 } });
    const kept = document.querySelector<HTMLElement>(".tree-picker") as HTMLElement;
    expect([kept.style.left, kept.style.top]).toEqual([`${window.innerWidth - 4}px`, "4px"]);
  });
});

describe("a form's folder field", () => {
  // The space's top and a library, each a row over its folders.
  const roots = () =>
    Promise.resolve([
      { ...entry("", [entry("a", [entry("a/stills", [])]), entry("b", [])]), name: "Space" },
      entry("lib:renders", [entry("lib:renders/day1", [])]),
    ]);
  const shown = (field: { element: HTMLElement }) =>
    field.element.querySelector<HTMLElement>(".path-label")?.dataset.path;

  function openField(value: string) {
    const field = createFolderField({ value, roots, label: "Choose a folder" });
    document.body.append(field.element);
    field.element.click();
    return field;
  }

  it("shows its folder, and opens the picker on it, the rows above it open", async () => {
    const field = openField("a/stills");
    expect(shown(field)).toBe("a/stills");
    expect(field.element.getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(
      rows().map((each) => [each.dataset.path, each.querySelector<HTMLElement>(".node-icon")?.dataset.entryIcon]),
    ).toEqual([
      ["", "space"],
      ["a", "folder"],
      ["a/stills", "folder"],
      ["b", "folder"],
      ["lib:renders", "library"],
    ]);
    expect(document.querySelector(".tree-picker .node-label.active")?.getAttribute("data-path")).toBe("a/stills");
    expect(document.querySelector(".tree-picker .node-open")).toBeNull();
  });

  it("opens every root closed when it holds the space's top", async () => {
    openField("");
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    expect(rows().map((each) => each.dataset.path)).toEqual(["", "lib:renders"]);
  });

  it("takes the folder picked, the space's top or a library's included", async () => {
    const field = openField("a/stills");
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    rows()[0].click();
    expect([field.value(), shown(field), field.element.getAttribute("aria-expanded")]).toEqual(["", "", "false"]);
    expect(document.activeElement).toBe(field.element);
    field.element.click();
    await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
    rows().at(-1)?.click();
    expect(field.value()).toBe("lib:renders");
  });

  it("opens again after its folders couldn't be read", async () => {
    const failing = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([entry("", [])]);
    const field = createFolderField({ value: "", roots: failing, label: "Choose" });
    document.body.append(field.element);
    field.element.click();
    await vi.waitFor(() => expect(field.element.getAttribute("aria-expanded")).toBe("false"));
    field.element.click();
    await vi.waitFor(() => expect(rows()).toHaveLength(1));
  });
});
