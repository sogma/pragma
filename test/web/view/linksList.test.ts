// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLibraryPermissions } from "../../../web/core/libraries.ts";
import { createLinksList, type LinksListDeps } from "../../../web/view/linksList.ts";
import { listSpace } from "../support/spaceListing.ts";

// jsdom lays nothing out, so there is nothing to scroll.
Element.prototype.scrollIntoView ??= () => {};

// Each group as its heading followed by its rows' names.
function groups(element: HTMLElement): string[][] {
  return [...element.querySelectorAll(".inspector-section")].map((section) => [
    section.querySelector(".inspector-section-title")?.textContent ?? "",
    ...[...section.querySelectorAll(".inspector-link-name")].map((name) => name.textContent ?? ""),
  ]);
}

// Each row's folder line, as it reads.
const places = (element: HTMLElement) =>
  [...element.querySelectorAll(".inspector-link-item")].map((item) => [
    item.querySelector(".inspector-link-name")?.textContent,
    item.querySelector(".inspector-link-place")?.textContent,
  ]);

function setup(document?: string, note?: ReturnType<LinksListDeps["note"]>) {
  const deps = {
    open: vi.fn(),
    showMenu: vi.fn(),
    showLinkingMenu: vi.fn(),
    openMention: vi.fn(),
    openPassage: vi.fn(),
    document: () => document,
    note: () => note,
    describe: vi.fn(async (_path: string) => undefined as string | undefined),
    treeOrder: vi.fn((paths: readonly string[]) => [...paths]),
  };
  return { list: createLinksList(deps), deps };
}

describe("the Links tab's list", () => {
  it("lists files folder by folder, the folders by name and the files by the tree's order", () => {
    const { list, deps } = setup();
    const tree = [
      "world/characters/The Thing.md",
      "world/characters/Lina.md",
      "world/locations/Vostok Station.md",
      "world/props/Box.table.html",
    ];
    deps.treeOrder.mockImplementation((paths) => [...paths].sort((a, b) => tree.indexOf(a) - tree.indexOf(b)));
    list.render({
      found: [
        { path: "world/props/Box.table.html", count: 1 },
        { path: "world/characters/Lina.md", count: 4 },
        { path: "world/locations/Vostok Station.md", count: 1 },
        { path: "world/characters/The Thing.md", count: 2 },
      ],
      missing: [],
    });
    expect(groups(list.element)).toEqual([["Links to", "The Thing", "Lina", "Vostok Station", "Box"]]);
    const counts = [...list.element.querySelectorAll(".inspector-link-count")].map((count) => count.textContent);
    expect(counts).toEqual(["2", "4", "1", "1"]);
  });

  it("puts missing targets last, by name", () => {
    const { list } = setup();
    list.render({ found: [{ path: "top.md" }], missing: ["Ghost", "apparition"] });
    expect(groups(list.element)).toEqual([
      ["Links to", "top"],
      ["Not found", "apparition", "Ghost"],
    ]);
  });

  describe("a row's folder", () => {
    afterEach(async () => {
      setLibraryPermissions([]);
      await listSpace({ files: [], folders: [], scopes: [] });
    });

    it("reads from the document's context there, and from the space's root elsewhere, its own context first", async () => {
      const files = ["top.md", "luts/warm.cube", "projects/film/plan.md", "projects/film/world/people/Lina.md"];
      await listSpace({
        files,
        folders: ["luts", "projects", "projects/film", "projects/film/world", "projects/film/world/people"],
        scopes: ["projects/film"],
      });
      const { list } = setup("projects/film/scene.fountain");
      list.render({ found: files.map((path) => ({ path })), missing: [] });
      expect(places(list.element)).toEqual([
        ["plan", "…/film/"],
        ["Lina", "…/world/people/"],
        ["top", "Space"],
        ["warm", "/luts/"],
      ]);
    });

    it("starts at the context's own name for a file in another context", async () => {
      const files = ["ideas/later.md", "projects/log/logo.svg", "projects/log/site/assets/mark.svg"];
      await listSpace({
        files,
        folders: [
          "ideas",
          "projects",
          "projects/film",
          "projects/log",
          "projects/log/site",
          "projects/log/site/assets",
        ],
        scopes: ["ideas", "projects/film", "projects/log"],
      });
      for (const document of ["projects/film/scene.fountain", "top.md"]) {
        const { list } = setup(document);
        list.render({ found: files.map((path) => ({ path })), missing: [] });
        expect(places(list.element)).toEqual([
          ["later", "/ideas/"],
          ["logo", "…/log/"],
          ["mark", "…/log/site/assets/"],
        ]);
      }
    });

    it("reads whole from a document in the space's own context", () => {
      const { list } = setup("notes/song.md");
      list.render({ found: [{ path: "notes/a.md" }], missing: [] });
      expect(places(list.element)).toEqual([["a", "/notes/"]]);
    });

    it("starts at a library's name, once the libraries have been read, after the space's own files", () => {
      const { list } = setup("notes/song.md");
      list.render({
        found: [{ path: "lib:refs/luts/warm.cube" }, { path: "lib:refs/cold.cube" }, { path: "z.md" }],
        missing: [],
      });
      setLibraryPermissions([
        { id: "refs", label: "Reference shelf", access: "read-only", assistant: "none", missing: false },
      ]);
      expect(places(list.element)).toEqual([
        ["z", "Space"],
        ["cold", "Reference shelf"],
        ["warm", "Reference shelf/luts/"],
      ]);
      list.dispose();
    });
  });

  it("opens a row on click and offers its menu on right-click", () => {
    const { list, deps } = setup();
    list.render({ found: [{ path: "world/Lina.md" }], missing: [] });
    const row = list.element.querySelector<HTMLElement>("button.inspector-link");
    row?.click();
    expect(deps.open).toHaveBeenCalledWith("world/Lina.md", { anchor: expect.any(HTMLElement) }, undefined);
    row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 3, clientY: 4 }));
    expect(deps.showMenu).toHaveBeenCalledWith("world/Lina.md", { x: 3, y: 4 });
  });

  it("lists what a Class links its rows to after the note's own links, under the Class, even with none of its own", () => {
    const { list, deps } = setup();
    const lyrics = {
      classPath: "songs/tools/lyrics.class.html",
      name: "Lyrics",
      paths: ["songs/voice.md", "songs/rhymes.table.html"],
    };
    list.render({ found: [{ path: "songs/chico/lyrics/moon.md" }], missing: [] }, [lyrics]);
    expect(groups(list.element)).toEqual([
      ["Links to", "moon"],
      ["From the Lyrics Class", "voice", "rhymes"],
    ]);

    list.render({ found: [], missing: [] }, [lyrics]);
    expect(list.element.hasAttribute("data-empty")).toBe(false);
    expect(groups(list.element)).toEqual([["From the Lyrics Class", "voice", "rhymes"]]);
    (list.element.querySelector(".inspector-link") as HTMLElement).click();
    expect(deps.open).toHaveBeenCalledWith("songs/voice.md", expect.anything(), undefined);
  });

  it("says so when there is nothing to list, and marks itself empty until there is", () => {
    const { list } = setup();
    list.render({ found: [], missing: [] });
    expect(list.element.textContent).toBe("No links in this file.");
    expect(list.element.hasAttribute("data-empty")).toBe(true);
    list.render({ found: [], missing: ["Ghost"] });
    expect(list.element.hasAttribute("data-empty")).toBe(false);
  });

  it("lists a link whose root's listing is still to land nowhere, yet never says the file has no links", () => {
    const { list } = setup();
    list.render({ found: [{ path: "notes/a.md" }], missing: [], pending: ["lib:footage/cover"] });
    expect(groups(list.element)).toEqual([["Links to", "a"]]);
    list.render({ found: [], missing: [], pending: ["cover"] });
    expect(list.element.textContent).toBe("");
    expect(list.element.hasAttribute("data-empty")).toBe(false);
  });

  it("has a file's whole path in its tooltip, and its description once the pointer has asked for it", async () => {
    const { list, deps } = setup();
    deps.describe.mockImplementation(async (path: string) =>
      path === "world/Lina.md" ? "The investigator." : undefined,
    );
    list.render({ found: [{ path: "world/Box.md" }, { path: "world/Lina.md" }], missing: [] });
    const [box, lina] = [...list.element.querySelectorAll<HTMLElement>(".inspector-link")];
    expect(lina.dataset.tooltip).toBe("world/Lina.md");
    expect(deps.describe).not.toHaveBeenCalled();

    lina.dispatchEvent(new Event("pointerenter"));
    box.dispatchEvent(new Event("pointerenter"));
    await vi.waitFor(() => expect(lina.dataset.tooltip).toBe("world/Lina.md\nThe investigator."));
    expect(box.dataset.tooltip).toBe("world/Box.md");
    // The folder line's own tooltip would hide the row's.
    expect(list.element.querySelector(".inspector-link-place [data-tooltip]")).toBeNull();
  });

  it("gives a linked file and a missing target no chevron", () => {
    const { list } = setup();
    list.render({ found: [{ path: "world/Lina.md" }], missing: ["Ghost"] });
    expect(list.element.querySelector(".inspector-link-toggle")).toBeNull();
  });

  it("reveals a row: scrolls it into view and flashes it", () => {
    const { list } = setup();
    list.render({
      found: [{ path: "world/Box.md" }, { path: "world/Lina.md" }],
      missing: [],
    });
    const scrolled = vi.spyOn(Element.prototype, "scrollIntoView");

    list.reveal("world/Lina.md");

    const item = list.element.querySelector<HTMLElement>('.inspector-link-item[data-path="world/Lina.md"]');
    expect(scrolled.mock.contexts.at(-1)).toBe(item);
    expect(item?.querySelector(".inspector-link")?.classList.contains("flash")).toBe(true);
    scrolled.mockRestore();
  });
});

describe("Related passages", () => {
  it("names a hit's folder only where a hit from another folder shares its name", async () => {
    const hit = (path: string) => ({ path, line: 1, passage: "", score: 1 });
    const paths = ["projects/a/notes/Plan.md", "projects/b/notes/Plan.md", "readme.md", "notes/README.md", "Lina.md"];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ matches: paths.map(hit), references: [] })),
    );
    const { list } = setup("notes/song.md", { path: "notes/song.md", title: () => undefined, body: () => "a line" });
    list.render({ found: [], missing: [] });
    list.element.querySelector<HTMLElement>(".inspector-related-toggle")?.click();
    const rows = () =>
      [...list.element.querySelectorAll(".inspector-related-file")].map((file) => [
        file.querySelector(".inspector-link-name")?.textContent,
        file.querySelector(".inspector-link-folder")?.textContent,
      ]);
    await vi.waitFor(() =>
      expect(rows()).toEqual([
        ["Plan", "a/notes"],
        ["Plan", "b/notes"],
        ["readme", "Space"],
        ["README", "notes"],
        ["Lina", undefined],
      ]),
    );
    vi.unstubAllGlobals();
  });
});

describe("Backlinks", () => {
  const plan = "See [[plan]] and [[Plan]].";
  const backlinks = [
    {
      path: "drafts/a.md",
      mentions: [
        { line: 3, text: plan, at: 6, length: 4 },
        { line: 3, text: plan, at: 19, length: 4 },
        { line: 7, text: "Then [[plan]] again.", at: 7, length: 4 },
      ],
    },
    { path: "b.md", mentions: [{ line: 1, text: "[[plan]]", at: 2, length: 4 }] },
  ];

  it("lists the notes linking here after the links, under Backlinks", () => {
    const { list } = setup();
    list.render({ found: [{ path: "notes/x.md" }], missing: [] }, [], backlinks);
    expect(groups(list.element)).toEqual([
      ["Links to", "x"],
      ["Backlinks", "b", "a"],
    ]);
  });

  it("shows a note's lines on its chevron, each once with its mentions marked, and opens one at its first", () => {
    const { list, deps } = setup();
    list.render({ found: [], missing: [] }, [], backlinks);
    const item = list.element
      .querySelector('.inspector-link[data-tooltip="drafts/a.md"]')
      ?.closest(".inspector-link-item");
    const lines = item?.querySelector<HTMLElement>(".inspector-link-mentions");
    const toggle = item?.querySelector<HTMLElement>(".inspector-link-toggle");
    expect(toggle?.matches(".icon-button[aria-label='Mentions']")).toBe(true);
    expect(lines?.hidden).toBe(true);
    toggle?.click();
    expect(lines?.hidden).toBe(false);
    const buttons = [...(lines?.querySelectorAll<HTMLElement>(".inspector-link-mention") ?? [])];
    expect(buttons.map((button) => button.textContent)).toEqual([plan, "Then [[plan]] again."]);
    expect(buttons.map((button) => button.dataset.tooltip)).toEqual(["Line 3", "Line 7"]);
    expect([...buttons[0].querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["plan", "Plan"]);
    buttons[0].click();
    expect(deps.openMention).toHaveBeenCalledWith("drafts/a.md", backlinks[0].mentions[0]);
  });

  it("opens a linking note on click, and offers its own menu on right-click", () => {
    const { list, deps } = setup();
    list.render({ found: [], missing: [] }, [], backlinks);
    const row = list.element.querySelector<HTMLElement>('.inspector-link[data-tooltip="drafts/a.md"]');
    row?.click();
    expect(deps.open).toHaveBeenCalledWith("drafts/a.md", expect.objectContaining({ anchor: row }), undefined);
    row?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: 4, clientY: 8 }));
    expect(deps.showLinkingMenu).toHaveBeenCalledWith("drafts/a.md", { x: 4, y: 8 });
    expect(deps.showMenu).not.toHaveBeenCalled();
  });

  it("keeps the tab lit for a file with no links of its own but some linking to it", () => {
    const { list } = setup();
    list.render({ found: [], missing: [] }, [], backlinks);
    expect(list.element.querySelector(".inspector-empty")?.textContent).toBe("No links in this file.");
    expect(list.element.hasAttribute("data-empty")).toBe(false);
    list.render({ found: [], missing: [] }, [], []);
    expect(list.element.hasAttribute("data-empty")).toBe(true);
  });

  it("starts a long line a little before its first mention", () => {
    const { list } = setup();
    const text = `${"x".repeat(100)} [[plan]]`;
    list.render({ found: [], missing: [] }, [], [{ path: "c.md", mentions: [{ line: 1, text, at: 103, length: 4 }] }]);
    const snippet = list.element.querySelector(".inspector-link-mention")?.textContent ?? "";
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.endsWith("[[plan]]")).toBe(true);
    expect(snippet.length).toBeLessThan(text.length);
  });
});
