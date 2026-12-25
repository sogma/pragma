// @vitest-environment jsdom
import { EditorView } from "@codemirror/view";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { GalleryLayout } from "../../../../src/protocol/api.ts";
import type {
  FileResponse,
  FolderEntry,
  FolderOrder,
  TableFileResponse,
  TextFileResponse,
} from "../../../../web/core/apiClient.ts";
import {
  CHAT_IMAGE_DRAG_TYPE,
  DRAGGED_ENTRY_TYPE,
  noteDragInFlight,
  SELECTION_DRAG_TYPE,
} from "../../../../web/core/paths.ts";
import { refresh as refreshSpaceTree } from "../../../../web/core/spaceTree.ts";
import { PREVIEW_PAGE_MENU } from "../../../../web/filePreview.ts";
import type { NamingSurface } from "../../../../web/lib/inlineEdit.ts";
import { PAGE_PREVIEW_SCALE, pageZoom } from "../../../../web/notePreview.ts";
import { type CommandContext, createCommands } from "../../../../web/services/commands.ts";
import type { ContextGalleryLayout } from "../../../../web/services/contextPicks.ts";
import { createDialogService } from "../../../../web/services/dialog.ts";
import { createFlowTiles } from "../../../../web/services/flowTiles.ts";
import { setLocalSort } from "../../../../web/services/folderSorts.ts";
import { createFormats } from "../../../../web/services/formats.ts";
import { createMenus } from "../../../../web/services/menus.ts";
import type { ThumbnailRenderer } from "../../../../web/services/thumbnails.ts";
import type { TreeTarget } from "../../../../web/services/treeActions.ts";
import { MEDIA_MENU } from "../../../../web/services/videoMenu.ts";
import {
  createGalleryPane,
  type GalleryPane,
  type GalleryPaneDeps,
  galleryFolderOf,
  galleryMenu,
  galleryPane,
  gridLayout,
  isGalleryPane,
  parentFolder,
  visibleRange,
} from "../../../../web/view/panes/galleryPane.ts";
import { polyfillRangeRects } from "../../support/codemirrorJsdom.ts";
import { fakeDrag } from "../../support/drag.ts";
import { memoryViews } from "../../support/editorLayout.ts";
import { testFormats } from "../../support/formats.ts";

polyfillRangeRects();

vi.mock("../../../../web/services/folderSorts.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../web/services/folderSorts.ts")>()),
  setLocalSort: vi.fn(async () => undefined),
}));

globalThis.ResizeObserver ??= class {
  observe() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;
// jsdom decodes nothing: a picture counts as decoded once it has loaded.
HTMLImageElement.prototype.decode ??= () => Promise.resolve();
// Nor plays anything: a clip's play answers as a browser's does, settled.
HTMLMediaElement.prototype.play = () => Promise.resolve();

function file(name: string, extra: Partial<FolderEntry> = {}): FolderEntry {
  return {
    name,
    path: `lib:footage/${name}`,
    type: "file",
    size: 100,
    modified: "2026-09-01T10:00:00.000Z",
    version: "1-100",
    thumbnail: false,
    ...extra,
  };
}

function folder(name: string): FolderEntry {
  return { ...file(name), type: "directory", size: 0 };
}

const BY_NAME: FolderOrder = { default: { by: "name", order: "asc" } };
const MANUAL: FolderOrder = { default: { by: "name", order: "asc" }, local: { by: "manual" } };

// A setting the test can change, firing on subscribe as the real ones do.
function setting<T>(initial: T) {
  let value = initial;
  const listeners = new Set<(value: T) => void>();
  return {
    get: () => value,
    set(next: T) {
      value = next;
      for (const listener of listeners) listener(next);
    },
    subscribe(listener: (value: T) => void) {
      listeners.add(listener);
      listener(value);
      return () => listeners.delete(listener);
    },
  };
}

// Each context's gallery layout, every one starting at `initial`, each read
// at once unless `read` says when.
function contextLayouts(
  initial?: GalleryLayout,
  read: Promise<void> = Promise.resolve(),
): (context: string) => ContextGalleryLayout {
  const kept = new Map<string, ContextGalleryLayout>();
  return (context) => {
    let picks = kept.get(context);
    if (!picks) {
      picks = { layout: setting<GalleryLayout | undefined>(initial), read };
      kept.set(context, picks);
    }
    return picks;
  };
}

function renderer(
  result = () =>
    Promise.resolve({ image: new Blob(["thumb"], { type: "image/webp" }), width: 4000, height: 3000, duration: 7 }),
) {
  const cancel = vi.fn<() => void>();
  const render = vi.fn<ThumbnailRenderer["render"]>(() => ({ result: result(), cancel }));
  return { cancel, render };
}

// A note as the document route sends it.
function textFile(path: string, content: string): TextFileResponse {
  return {
    kind: "text",
    path,
    revision: "r1",
    content,
    documentType: "note",
    toolkits: [],
    classLinks: [],
    fields: [],
  };
}

// A ProRes clip's header, as the host reads it for a clip no browser here decodes.
const proresDetails = {
  codec: "ProRes 4444 XQ",
  frameRate: 30_000 / 1001,
  variableFrameRate: false,
  bitDepth: 12,
  hdr: null,
  alpha: false,
  audio: null,
  startTimecode: "01:00:00:00",
};

// jsdom lays nothing out: the scroll region gets the box a real one would.
function setup(listing: FolderEntry[], overrides: Partial<GalleryPaneDeps> = {}) {
  const deps: GalleryPaneDeps = {
    listFolder: vi.fn(async () => ({ entries: listing, order: BY_NAME })),
    flowTiles: { watch: vi.fn(() => () => {}) },
    thumbnailUrl: (path) => `/thumb?path=${path}`,
    rawFileUrl: (path) => `/raw?path=${path}`,
    canvasPictureUrl: (path) => `/picture?path=${path}`,
    canvasCopyUrl: (path, copy, version) => `/${copy}?path=${path}&v=${version}`,
    heldCanvasTileUrl: (path, version) => `/tile?path=${path}&held=${version}`,
    canvasProblem: vi.fn(async () => "The canvas couldn't be drawn."),
    fetchFile: vi.fn(
      async () =>
        new Response('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2412 1137.4"><path d="M0 0h1v1z"/></svg>'),
    ),
    videoFormat: vi.fn(async () => ({
      ...proresDetails,
      codec: "H.264",
      frameRate: 24_000 / 1001,
      bitDepth: 8,
      startTimecode: null,
      width: null,
      height: null,
      duration: null,
    })),
    pixelFormat: vi.fn(async () => ({ colorModel: "rgb" as const, alpha: true, bitDepth: 8, sourceType: null })),
    audioFormat: vi.fn(async () => ({
      codec: "MP3",
      duration: 222.4,
      sampleRate: 44_100,
      bitDepth: null,
      channels: 2,
      bitrate: 320_000,
    })),
    waveforms: { peek: () => undefined, load: vi.fn(async () => undefined) },
    fileInfo: vi.fn(async (path: string) => ({
      kind: "file" as const,
      name: path,
      size: 1,
      modified: "",
      systemFolder: "/home/me/footage",
    })),
    folderTotals: vi.fn(() => undefined),
    clipFacts: vi.fn(async () => ({ width: 1188, height: 2112, duration: 26.8, clip: proresDetails })),
    loadFile: vi.fn(async (path: string) => textFile(path, "# A note\n\nIts text.\n")),
    readingResolvers: vi.fn(() => ({
      image: () => undefined,
      link: () => undefined,
      wikilink: () => undefined,
      wikilinkPending: () => false,
      hint: () => undefined,
    })),
    formats: createFormats(),
    renderer: renderer(),
    openEntry: vi.fn(),
    openPath: vi.fn(),
    openFolder: vi.fn(),
    openMenu: vi.fn(),
    contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
    dialog: createDialogService(),
    dialogHost: document.body,
    showExtensions: setting(false),
    interfaceFont: setting("sans-serif"),
    readableLineLength: setting(true),
    videoLoop: setting(false),
    videoVolume: setting({ level: 1, muted: false }),
    views: memoryViews().views,
    layouts: contextLayouts(),
    importFiles: vi.fn(async () => ({ imported: [], refused: [], failed: [], cancelled: false })),
    saveChatImage: vi.fn(async () => "lib:footage/copy.png"),
    draggedPaths: () => undefined,
    moveDropped: vi.fn(async () => undefined),
    writable: () => true,
    onRendered: vi.fn(),
    reportReadout: vi.fn(),
    ...overrides,
  };
  const pane = createGalleryPane(deps);
  document.body.append(pane.element);
  const scroller = pane.element.querySelector(".gallery-scroll") as HTMLElement;
  Object.defineProperty(scroller, "clientWidth", { value: 600, configurable: true });
  Object.defineProperty(scroller, "clientHeight", { value: 400, configurable: true });
  return { pane, deps, scroller };
}

const current = { isCurrent: () => true };
const open = (pane: GalleryPane, path = "lib:footage") => pane.setInput({ kind: "gallery", path }, current);
const tiles = (pane: GalleryPane) => [...pane.element.querySelectorAll<HTMLElement>(".gallery-tile")];
const tileNamed = (pane: GalleryPane, name: string) =>
  tiles(pane).find((tile) => tile.querySelector(".gallery-tile-name")?.textContent === name) as HTMLElement;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const fieldOf = (pane: GalleryPane) => pane.element.querySelector<HTMLInputElement>(".gallery-tile-field");
const press = (target: HTMLElement, key: string) =>
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));

// The surface a tile's menu hands the tree's commands, as a right-click on
// that tile passes it.
function namingOf(pane: GalleryPane, deps: GalleryPaneDeps, name: string): NamingSurface {
  tileNamed(pane, name).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const tile = vi.mocked(deps.openMenu).mock.lastCall?.[1];
  if (!tile) throw new Error(`no menu opened on ${name}`);
  return tile.naming;
}

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => "blob:made");
  URL.revokeObjectURL = vi.fn();
});

// A close or an open by click leaves the window taking the rest of its
// double-click until a press starts a new run, which the next test would
// otherwise start in.
afterEach(() => {
  window.dispatchEvent(new MouseEvent("mousedown", { detail: 1 }));
  document.body.replaceChildren();
});

describe("layout", () => {
  // The columns that fit at the narrowest tile are widened to fill the row.
  it("fits whole columns and widens them to the row", () => {
    const layout = gridLayout(600, 10, 168);
    expect(layout.columns).toBe(3);
    expect(layout.tile * 3 + 12 * 2).toBeLessThanOrEqual(568);
    expect(layout.tile).toBeGreaterThanOrEqual(168);
    expect(gridLayout(100, 10, 168).columns).toBe(1);
    expect(gridLayout(600, 0, 168).height).toBe(0);
  });

  it("draws the rows on screen and two more beyond each edge", () => {
    const layout = gridLayout(600, 300, 168);
    expect(visibleRange(layout, 0, 400, 300)).toEqual({ start: 0, end: 15 });
    // Scrolled so row 50's top meets the viewport's: rows 48 and 49 above it.
    const far = visibleRange(layout, 16 + layout.rowHeight * 50, 400, 300);
    expect(far.start).toBe(48 * 3);
    expect(visibleRange(layout, 0, 400, 4)).toEqual({ start: 0, end: 4 });
  });

  it("names the folder above, in the same root, up to the root itself", () => {
    expect(parentFolder("lib:footage/day 1/a")).toBe("lib:footage/day 1");
    expect(parentFolder("lib:footage/day 1")).toBe("lib:footage");
    expect(parentFolder("lib:footage")).toBeUndefined();
    expect(parentFolder("stills")).toBe("");
    expect(parentFolder("")).toBeUndefined();
  });
});

// Open as gallery is offered on a folder wherever one is listed or a Flow
// chip names one, and on a library's own row; never on a file, a missing
// library, or another list.
describe("what a menu opens as a gallery", () => {
  const directory = { type: "directory", path: "day 1" };
  it("reads a folder from each menu's argument", () => {
    expect(galleryFolderOf({ node: directory })).toBe("day 1");
    expect(galleryFolderOf({ node: null })).toBe("");
    expect(galleryFolderOf({ root: { library: "footage" }, node: { ...directory, path: "lib:footage/day 1" } })).toBe(
      "lib:footage/day 1",
    );
    expect(galleryFolderOf({ kind: "library", id: "footage", missing: false })).toBe("lib:footage");
    expect(galleryFolderOf({ folder: "day 1" })).toBe("day 1");
    expect(galleryFolderOf({ folder: "" })).toBe("");
  });

  it("names nothing for a file, a missing library or another row", () => {
    expect(galleryFolderOf({ node: { type: "file", path: "a.png" } })).toBeUndefined();
    expect(galleryFolderOf({ file: "a.png" })).toBeUndefined();
    expect(galleryFolderOf({ kind: "library", id: "footage", missing: true })).toBeUndefined();
    expect(galleryFolderOf({ kind: "site", path: "site" })).toBeUndefined();
    expect(galleryFolderOf({ root: { library: "footage" }, node: null })).toBeUndefined();
    expect(galleryFolderOf(undefined)).toBeUndefined();
  });
});

// A folder's Open is its row's Open button, in the focused tab's place; the
// other two carry a file row's labels.
describe("a folder's open commands", () => {
  function wired() {
    const commands = createCommands();
    const menus = createMenus(commands);
    const tabs = {
      openEntry: vi.fn(),
      openFolder: vi.fn(),
      openFolderToSide: vi.fn(),
      openSpacePath: vi.fn(),
    };
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: createFormats(),
    });
    menus.register("folder", [
      { command: "gallery.openFolder", group: "open" },
      { command: "gallery.openFolderInNewTab", group: "open" },
      { command: "gallery.openFolderToSide", group: "open" },
    ]);
    return { commands, menus, tabs };
  }
  const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };
  const target = { root: { library: "footage" }, node: { type: "directory", path: "lib:footage/day 1" } };

  it("opens a gallery in place, in a new tab or to the side", async () => {
    const { commands, menus, tabs } = wired();
    expect(menus.resolve("folder", context, target).map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
    ]);
    await commands.run("gallery.openFolder", context, target);
    expect(tabs.openFolder).toHaveBeenLastCalledWith("lib:footage/day 1");
    await commands.run("gallery.openFolderInNewTab", context, target);
    expect(tabs.openFolder).toHaveBeenLastCalledWith("lib:footage/day 1", "tab");
    await commands.run("gallery.openFolderToSide", context, { node: null });
    expect(tabs.openFolderToSide).toHaveBeenCalledWith("");
  });

  it("offers none on a file", () => {
    const { menus } = wired();
    expect(menus.resolve("folder", context, { node: { type: "file", path: "a.png" } })).toEqual([]);
  });
});

// The folder's own Sort by, the one its tree row opens.
describe("the toolbar's Sort by", () => {
  it("checks the sort the folder shows, marks its own, and offers no default in a library", async () => {
    const commands = createCommands();
    const menus = createMenus(commands);
    const tabs = {
      openEntry: vi.fn(),
      openFolder: vi.fn(),
      openFolderToSide: vi.fn(),
      openSpacePath: vi.fn(),
    };
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: createFormats(),
    });
    const order: FolderOrder = {
      default: { by: "name", order: "asc" },
      local: { by: "modified", order: "desc" },
    };
    const { pane } = setup([], { listFolder: vi.fn(async () => ({ entries: [file("a.png")], order })) });
    await open(pane);

    const context: CommandContext = { tab: { kind: "gallery", path: "lib:footage" }, pane };
    // Its layout and tile size are the chrome's Layout menu, from the pane.
    expect(menus.resolve("editor.toolbar", context).map((item) => item.label)).toEqual(["Sort by"]);
    const sortBy = menus.resolve("editor.toolbar", context).find((item) => item.label === "Sort by");
    expect(sortBy?.submenu?.map(({ label, checked, mark, direction }) => [label, checked, mark, direction])).toEqual([
      ["Name", false, "Default sort for this folder", undefined],
      ["Date created", false, undefined, undefined],
      ["Date modified", true, undefined, "descending"],
      ["Size", false, undefined, undefined],
      ["Manual order", false, undefined, undefined],
      ["Property…", false, undefined, undefined],
    ]);
  });
});

describe("the toolbar's creates", () => {
  it("leads with the tree's creates for the folder shown, before Sort by", async () => {
    const commands = createCommands();
    const menus = createMenus(commands);
    const createItems = vi.fn(({ arg }: { arg?: TreeTarget } = {}) => [{ label: "New Note", arg, run: vi.fn() }]);
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems },
      tabs: () => ({ openEntry: vi.fn(), openFolder: vi.fn(), openFolderToSide: vi.fn(), openSpacePath: vi.fn() }),
      dialog: vi.fn(),
      formats: createFormats(),
    });
    const { pane } = setup([file("a.png")]);
    await open(pane);

    const context: CommandContext = { tab: { kind: "gallery", path: "lib:footage" }, pane };
    const items = menus.resolve("editor.toolbar", context);
    expect(items.map((item) => item.label)).toEqual(["New Note", "Sort by"]);
    expect(createItems).toHaveBeenCalledWith({ arg: pane.createTarget(), icons: true });
    expect(items[0].arg).toMatchObject({ node: null, top: "lib:footage" });

    expect(menus.resolve("editor.toolbar", { tab: { kind: "empty" }, pane: undefined })).toEqual([]);
  });
});

// A tile's menu is the one its tree row opens, under the argument that row
// passes, so each item answers for the entry exactly as in the tree.
describe("what a right-click opens", () => {
  const naming: NamingSurface = { rename: vi.fn(), create: vi.fn() };

  it("opens the toolbar's menu around the tiles", () => {
    expect(galleryMenu()).toEqual({ menu: "editor.toolbar", ariaLabel: "More options" });
  });

  it("opens the tree menu on a library's tile, naming the library and the rooted entry", () => {
    const entry = file("a.png", { path: "lib:footage/day 1/a.png" });
    expect(galleryMenu({ entry, naming })).toEqual({
      menu: "tree",
      arg: {
        root: { library: "footage" },
        node: { name: "a.png", path: "lib:footage/day 1/a.png", type: "file" },
        naming,
      },
      ariaLabel: "Library actions",
    });
  });

  // Delete's ask sits over the gallery, as the tile is in its group.
  it("names the gallery's editor group in a tile's argument", () => {
    const group = document.createElement("div");
    const entry = folder("day 1");
    entry.path = "scenes/day 1";
    expect(galleryMenu({ entry, naming }, group).arg).toMatchObject({ dialogHost: group });
    expect(galleryMenu({ entry, naming }).arg).not.toHaveProperty("dialogHost");
  });

  it("opens a space row's menu on a space tile", () => {
    const entry = folder("day 1");
    entry.path = "scenes/day 1";
    expect(galleryMenu({ entry, naming })).toEqual({
      menu: "tree",
      arg: { node: { name: "day 1", path: "scenes/day 1", type: "directory" }, naming },
      ariaLabel: "Tree actions",
    });
  });
});

// A folder's cards: the same grid and the same tiles' handling, an index card
// in place of each square.
describe("cards", () => {
  const cardsOf = (entries: FolderEntry[]) => ({
    listFolder: vi.fn(async () => ({ entries, order: BY_NAME })),
    layouts: contextLayouts("cards"),
  });

  it("draws a folder that shows cards as cards, each name over its description", async () => {
    const listing = [file("a.png"), file("Cold Open.fountain", { description: "A squall tears the shutters off." })];
    const { pane, deps } = setup([], cardsOf(listing));
    await open(pane);
    expect(tiles(pane).map((tile) => tile.classList.contains("is-card"))).toEqual([true, true]);
    expect(tiles(pane).map((tile) => tile.querySelector(".gallery-card-description")?.textContent)).toEqual([
      undefined,
      "A squall tears the shutters off.",
    ]);
    expect(tileNamed(pane, "Cold Open").querySelector(".gallery-card-icon")?.getAttribute("data-entry-icon")).toBe(
      "fountain",
    );
    // A card is for what an entry says: no picture is made for it.
    expect(deps.renderer.render).not.toHaveBeenCalled();
  });

  it("shows a note's opening where it has no description, marked as an excerpt", async () => {
    const listing = [
      file("Cold Open.fountain", { description: "A squall tears the shutters off." }),
      file("Plan.md", { excerpt: "Open on the storm.\nThen the house." }),
    ];
    const { pane } = setup([], cardsOf(listing));
    await open(pane);
    const texts = tiles(pane).map((tile) => tile.querySelector(".gallery-card-description"));
    expect(texts.map((text) => text?.textContent)).toEqual([
      "A squall tears the shutters off.",
      "Open on the storm.\nThen the house.",
    ]);
    expect(texts.map((text) => text?.classList.contains("is-excerpt"))).toEqual([false, true]);
  });

  // A card with no description shows its opening, and one with a
  // description shows it on the card, its tooltip the name alone.
  it("shows a document's opening in the plain lines its format makes of it", async () => {
    const formats = createFormats();
    const cardText = vi.fn((opening: string) => opening.replace("@", ""));
    formats.register("screenplay", {
      extensions: () => [],
      links: () => ({ found: [], missing: [] }),
      embedsImages: false,
      cardText,
    });
    const listing = [
      file("110 Pier.fountain", { excerpt: "@LINA\nHello." }),
      file("Cold Open.fountain", { description: "A squall.", excerpt: "@ARLO" }),
      file("plan.md", { excerpt: "@ home." }),
    ];
    const { pane } = setup([], { ...cardsOf(listing), formats });
    await open(pane);
    expect(tiles(pane).map((tile) => tile.querySelector(".gallery-card-description")?.textContent)).toEqual([
      "LINA\nHello.",
      "A squall.",
      "@ home.",
    ]);
    expect(tileNamed(pane, "Cold Open").dataset.tooltip).toBe("Cold Open.fountain");
    expect(cardText).toHaveBeenCalledTimes(1);
  });

  it("measures distinct texts in batches and sizes every card to the tallest, even off screen", async () => {
    const listing = Array.from({ length: 150 }, (_, i) => file(`${i}.md`, { description: String(i) }));
    listing.unshift(file("Opening.md", { excerpt: "Long" }));
    listing.push(file("Copy.md", { description: "0" }), file("Last.md", { description: "Long" }));
    const { pane } = setup([], cardsOf(listing));
    // A DOM write since the previous height read starts a new layout.
    const mutations = new MutationObserver(() => {});
    mutations.observe(pane.element, { childList: true, attributes: true, subtree: true });
    let layouts = 0;
    let reads = 0;
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.classList.contains("is-card")) return 0;
      if (mutations.takeRecords().length) layouts++;
      reads++;
      const text = this.querySelector(".gallery-card-description:not(.is-excerpt)");
      return text?.textContent === "Long" ? 160 : 80;
    });
    onTestFinished(() => {
      height.mockRestore();
      mutations.disconnect();
    });
    await open(pane);
    expect(reads).toBe(listing.length - 1);
    expect(layouts).toBeGreaterThan(1);
    expect(layouts).toBeLessThan(10);
    expect(tiles(pane)[0].style.height).toBe("160px");
    expect(tiles(pane).every((tile) => tile.style.height === "160px" && tile.style.visibility !== "hidden")).toBe(true);
    expect(tileNamed(pane, "Last")).toBeUndefined();
  });

  it("reuses heights until the listing or font changes and keeps the first row in view", async () => {
    let resize = () => {};
    vi.stubGlobal(
      "ResizeObserver",
      class {
        private readonly resized: () => void;
        constructor(resized: () => void) {
          this.resized = resized;
        }
        observe(target: Element) {
          if (target.classList.contains("gallery-scroll")) resize = this.resized;
        }
        disconnect() {}
      },
    );
    const interfaceFont = setting("sans-serif");
    const widths: string[] = [];
    const height = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (!this.classList.contains("is-card")) return 0;
      widths.push(this.style.width);
      if (this.querySelector(".gallery-card-description")?.textContent === "New") return 160;
      if (interfaceFont.get() === "monospace") return 120;
      return this.style.width === "568px" ? 68 : 100;
    });
    onTestFinished(() => {
      height.mockRestore();
      vi.unstubAllGlobals();
    });
    const listing = Array.from({ length: 40 }, (_, i) => file(`${i}.md`, { description: "Same" }));
    const { pane, deps, scroller } = setup([], { ...cardsOf(listing), interfaceFont });
    await open(pane);
    scroller.scrollTop = 10 * gridLayout(600, listing.length, 286, 68).rowHeight;
    Object.defineProperty(scroller, "clientWidth", { value: 800 });
    resize();
    expect(scroller.scrollTop).toBe(5 * gridLayout(800, listing.length, 286, 100).rowHeight);
    Object.defineProperty(scroller, "clientWidth", { value: 600 });
    resize();
    expect(tiles(pane)[0].style.height).toBe("68px");
    expect(widths).toEqual(["568px", "378px"]);

    interfaceFont.set("monospace");
    expect(tiles(pane)[0].style.height).toBe("120px");
    expect(scroller.scrollTop).toBe(10 * gridLayout(600, listing.length, 286, 120).rowHeight);

    const entries = [file("0.md", { description: "New", version: "2" }), ...listing.slice(1)];
    vi.mocked(deps.listFolder).mockResolvedValue({ entries, order: BY_NAME });
    pane.refresh();
    await settle();
    expect(tiles(pane)[0].style.height).toBe("160px");
  });

  it("names a card on the card, in its head", async () => {
    const { pane, deps } = setup([], cardsOf([file("Cold Open.fountain")]));
    await open(pane);
    const submit = vi.fn();
    namingOf(pane, deps, "Cold Open").rename("lib:footage/Cold Open.fountain", submit);
    const field = fieldOf(pane);
    expect(field?.parentElement?.classList.contains("gallery-card-head")).toBe(true);
    press(field as HTMLElement, "Escape");
    expect(fieldOf(pane)).toBeNull();
    expect(tileNamed(pane, "Cold Open").querySelector(".gallery-card-head .gallery-tile-name")).not.toBeNull();
    expect(submit).not.toHaveBeenCalled();
  });

  it("offers each tile size and cards as its context's layout, checking the one it shows", async () => {
    const { pane } = setup([file("a.png")]);
    await open(pane);
    expect(pane.layout?.available().map(({ label, group }) => [label, group])).toEqual([
      ["Small tiles", "tiles"],
      ["Medium tiles", "tiles"],
      ["Large tiles", "tiles"],
      ["Cards", "cards"],
    ]);
    // A context never picked for shows medium tiles.
    expect(pane.layout?.current()).toBe("tiles-medium");

    const large = setup([file("a.png")], { layouts: contextLayouts("tiles-large") });
    await open(large.pane);
    expect(large.pane.layout?.current()).toBe("tiles-large");
    const canvas = large.pane.element.querySelector(".gallery-canvas") as HTMLElement;
    expect(Number.parseInt(canvas.style.height, 10)).toBe(gridLayout(600, 1, 248).height);

    const cards = setup([], cardsOf([file("a.png")]));
    await open(cards.pane);
    expect(cards.pane.layout?.current()).toBe("cards");
  });

  // One pick draws every gallery seen in the context, with no new listing;
  // a gallery seen in another context keeps its own.
  it("draws the layout picked in its context in every gallery seen there, and no other context's", async () => {
    const layouts = contextLayouts();
    const here = setup([file("a.png")], { layouts });
    const inside = setup([file("b.png")], { layouts });
    const elsewhere = setup([file("c.png")], { layouts });
    await open(here.pane, "lib:footage");
    await open(inside.pane, "lib:footage/day 1");
    await open(elsewhere.pane, "lib:stills");
    const isCards = (pane: GalleryPane) => tiles(pane).every((tile) => tile.classList.contains("is-card"));

    here.pane.layout?.set("cards");
    expect(layouts("lib:footage").layout.get()).toBe("cards");
    expect([isCards(here.pane), isCards(inside.pane), isCards(elsewhere.pane)]).toEqual([true, true, false]);
    expect(inside.pane.layout?.current()).toBe("cards");
    expect(elsewhere.pane.layout?.current()).toBe("tiles-medium");

    inside.pane.layout?.set("tiles-small");
    expect([isCards(here.pane), isCards(inside.pane)]).toEqual([false, false]);
    const canvas = here.pane.element.querySelector(".gallery-canvas") as HTMLElement;
    expect(Number.parseInt(canvas.style.height, 10)).toBe(gridLayout(600, 1, 112).height);
    expect(here.deps.listFolder).toHaveBeenCalledTimes(1);
    expect(inside.deps.listFolder).toHaveBeenCalledTimes(1);

    here.pane.layout?.set("rows");
    expect(here.pane.layout?.current()).toBe("tiles-small");
  });

  // Drawn in the default first, a context of cards would flash its tiles.
  it("draws nothing until its context's layout is read", async () => {
    let landed = () => {};
    const read = new Promise<void>((resolve) => {
      landed = resolve;
    });
    const layouts = contextLayouts(undefined, read);
    const { pane, deps } = setup([file("a.png")], { layouts });
    const opened = open(pane);
    await settle();
    expect(tiles(pane)).toHaveLength(0);

    layouts("lib:footage").layout.set("cards");
    landed();
    await opened;
    expect(tiles(pane).map((tile) => tile.classList.contains("is-card"))).toEqual([true]);
    expect(deps.renderer.render).not.toHaveBeenCalled();
  });

  it("switches between tiles and cards only once a name being typed is in", async () => {
    const layouts = contextLayouts();
    const { pane, deps } = setup([file("a.png")], { layouts });
    await open(pane);
    const submit = vi.fn();
    namingOf(pane, deps, "a").rename("lib:footage/a.png", submit);

    layouts("lib:footage").layout.set("cards");
    expect(fieldOf(pane)).not.toBeNull();
    expect(tiles(pane).some((tile) => tile.classList.contains("is-card"))).toBe(false);
    press(fieldOf(pane) as HTMLElement, "Escape");
    expect(tiles(pane).map((tile) => tile.classList.contains("is-card"))).toEqual([true]);
  });
});

describe("the gallery pane", () => {
  it("is a gallery pane", () => {
    expect(isGalleryPane(setup([]).pane)).toBe(true);
  });

  it("lists the folder and draws only the tiles near the screen", async () => {
    const listing = Array.from({ length: 300 }, (_, index) => file(`still ${index}.png`));
    const { pane, deps } = setup(listing);
    await open(pane);

    expect(deps.listFolder).toHaveBeenCalledWith("lib:footage");
    expect(tiles(pane)).toHaveLength(15);
    expect(deps.reportReadout).toHaveBeenLastCalledWith("300 files");
    const canvas = pane.element.querySelector(".gallery-canvas") as HTMLElement;
    expect(Number.parseInt(canvas.style.height, 10)).toBe(gridLayout(600, 300, 168).height);
  });

  it("requests Flow geometry only for mounted tiles and releases it on switching to cards", async () => {
    const listing = Array.from({ length: 300 }, (_, i) => file(`edit ${i}.flow.html`));
    const stop = vi.fn();
    const watch = vi.fn(() => stop);
    const { pane } = setup(listing, { flowTiles: { watch }, layouts: contextLayouts("cards") });
    await open(pane);
    expect(watch).not.toHaveBeenCalled();
    pane.layout?.set("tiles-medium");
    expect(watch).toHaveBeenCalledTimes(15);
    pane.layout?.set("cards");
    expect(stop).toHaveBeenCalledTimes(15);
  });

  it("shows a saved graph without opening the Flow and keeps the icon where there's no preview", async () => {
    const edit = file("edit.flow.html");
    const entries = [edit, file("empty.flow.html"), folder("folder.flow.html"), file("a.md")];
    const read = vi.fn(async (path: string, version: string) =>
      path === edit.path && version === edit.version ? { graph: { nodes: [{ x: 3, y: 5 }], edges: [] } } : {},
    );
    const { pane, deps } = setup(entries, { flowTiles: createFlowTiles(read) });
    await open(pane);
    await settle();
    expect(read).toHaveBeenCalledTimes(2);
    expect(deps.loadFile).not.toHaveBeenCalled();
    const [tile, empty] = tiles(pane);
    expect(tile.querySelector(".gallery-tile-frame > svg.flow-tile rect")).not.toBeNull();
    expect(tile.classList.contains("has-thumbnail")).toBe(true);
    expect(empty.classList.contains("has-thumbnail")).toBe(false);
    expect(empty.querySelector(".gallery-tile-icon")).not.toBeNull();
    tile.click();
    expect(pane.selectedFile?.()).toEqual({ path: edit.path, previewing: false });
    expect(deps.openEntry).not.toHaveBeenCalled();
    vi.mocked(deps.listFolder).mockResolvedValue({ entries: [{ ...edit, version: "2-101" }], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(read).toHaveBeenCalledTimes(3);
    expect(tiles(pane)[0].querySelector(".flow-tile")).toBeNull();
  });

  // The listing says which the host holds: those are asked for, the rest
  // made here at once, with no request that could only miss.
  it("asks the host for the thumbnails it holds and makes the rest", async () => {
    const { pane, deps } = setup([
      file("held.png", { version: "7-42", thumbnail: true }),
      file("new.png", { version: "8-1" }),
      file("take.mp4"),
      file("notes.md"),
    ]);
    await open(pane);
    await settle();

    const held = tileNamed(pane, "held").querySelector("img") as HTMLImageElement;
    expect(held.getAttribute("src")).toBe("/thumb?path=lib:footage/held.png&v=7-42");
    const made = tileNamed(pane, "new").querySelector("img") as HTMLImageElement;
    expect(made.getAttribute("src")).toBe("blob:made");
    expect(deps.renderer.render).toHaveBeenCalledWith({ path: "lib:footage/new.png", version: "8-1", kind: "image" });
    expect(deps.renderer.render).toHaveBeenCalledWith(expect.objectContaining({ kind: "video" }));
    expect(deps.renderer.render).not.toHaveBeenCalledWith(expect.objectContaining({ path: "lib:footage/held.png" }));

    // One the listing promised and the host has since lost is made too.
    held.dispatchEvent(new Event("error"));
    await settle();
    expect(deps.renderer.render).toHaveBeenCalledWith({ path: "lib:footage/held.png", version: "7-42", kind: "image" });
    expect(held.getAttribute("src")).toBe("blob:made");

    expect(tileNamed(pane, "take").querySelector(".gallery-tile-badge")).not.toBeNull();
    expect(tileNamed(pane, "notes").querySelector("img")).toBeNull();
    expect(tileNamed(pane, "notes").querySelector<HTMLElement>(".gallery-tile-icon")?.dataset.entryIcon).toBe(
      "markdown",
    );
  });

  describe("a sound's tile", () => {
    // jsdom plays nothing: a play and a pause flip the element's state and
    // say so, as a browser's do.
    let paused = true;
    const played: string[] = [];
    let spies: { mockRestore(): void }[] = [];
    beforeEach(() => {
      paused = true;
      played.length = 0;
      spies = [
        vi.spyOn(HTMLMediaElement.prototype, "paused", "get").mockImplementation(() => paused),
        vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
          played.push(this.getAttribute("src") ?? "");
          paused = false;
          this.dispatchEvent(new Event("play"));
        }),
        vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(function (this: HTMLMediaElement) {
          if (paused) return;
          paused = true;
          this.dispatchEvent(new Event("pause"));
        }),
        vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {}),
      ];
    });
    afterEach(() => {
      for (const spy of spies) spy.mockRestore();
    });

    const playing = (pane: GalleryPane, name: string) => tileNamed(pane, name).classList.contains("is-playing");

    it("plays its file on a click, one at a time, and previews nothing", async () => {
      const { pane } = setup([file("score.wav"), file("hum.wav"), file("take.mp4")]);
      await open(pane);
      expect(tileNamed(pane, "score").querySelector(".gallery-tile-play")).not.toBeNull();
      expect(tileNamed(pane, "take").querySelector(".gallery-tile-play")).toBeNull();

      tileNamed(pane, "score").click();
      expect(played).toEqual(["/raw?path=lib:footage/score.wav"]);
      expect(playing(pane, "score")).toBe(true);
      expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/score.wav", previewing: false });

      tileNamed(pane, "hum").click();
      expect(playing(pane, "score")).toBe(false);
      expect(playing(pane, "hum")).toBe(true);

      tileNamed(pane, "hum").click();
      expect(playing(pane, "hum")).toBe(false);
      expect(paused).toBe(true);
      expect(pane.hasTransient?.()).toBe(false);
    });

    it("pauses on a click beside the tiles, and plays on from there", async () => {
      const { pane } = setup([file("score.wav")]);
      await open(pane);
      tileNamed(pane, "score").click();
      pane.element.querySelector<HTMLElement>(".gallery-canvas")?.click();
      expect(paused).toBe(true);
      expect(playing(pane, "score")).toBe(false);
      tileNamed(pane, "score").click();
      expect(played).toEqual(["/raw?path=lib:footage/score.wav", "/raw?path=lib:footage/score.wav"]);
    });

    it("shows where it plays: a line across the waveform, and the time before the length", async () => {
      const { pane } = setup([file("score.wav", { duration: 14 })]);
      await open(pane);
      const tile = tileNamed(pane, "score");
      expect(tile.querySelector(".gallery-tile-wave .gallery-tile-wave-head")).not.toBeNull();
      expect(tile.querySelector(".gallery-tile-wave .gallery-tile-wave-played")).not.toBeNull();
      tile.click();
      const audio = vi.mocked(HTMLMediaElement.prototype.play).mock.contexts[0] as HTMLMediaElement;
      Object.defineProperty(audio, "currentTime", { value: 3.5, configurable: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(tile.style.getPropertyValue("--played")).toBe(String(3.5 / 14));
      expect(tile.querySelector(".thumbnail-hud-clip")?.textContent).toBe("0:03 - 0:14");

      tile.click();
      expect(tile.querySelector(".thumbnail-hud-clip")?.textContent).toBe("0:14");
    });

    it("plays and pauses the selected one on Space", async () => {
      const { pane } = setup([file("score.wav")]);
      await open(pane);
      tileNamed(pane, "score").click();
      press(pane.element, " ");
      expect(paused).toBe(true);
      press(pane.element, " ");
      expect(playing(pane, "score")).toBe(true);
      expect(pane.hasTransient?.()).toBe(false);
    });

    it("leaves a double-click's second click to its open, which stops the play", async () => {
      const { pane, deps } = setup([file("score.wav")]);
      await open(pane);
      const tile = tileNamed(pane, "score");
      tile.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
      tile.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
      expect(paused).toBe(false);
      tile.dispatchEvent(new MouseEvent("dblclick", { bubbles: true, detail: 2 }));
      expect(vi.mocked(deps.openEntry).mock.calls[0]?.[0]).toBe("lib:footage/score.wav");
      expect(paused).toBe(true);
    });

    it("keeps playing through a redraw, and stops once its file leaves the folder", async () => {
      const { pane, deps } = setup([file("score.wav"), file("hum.wav")]);
      await open(pane);
      tileNamed(pane, "score").click();

      vi.mocked(deps.listFolder).mockResolvedValue({ entries: [file("score.wav"), file("new.wav")], order: BY_NAME });
      pane.refresh();
      await settle();
      expect(tileNamed(pane, "new")).toBeDefined();
      expect(playing(pane, "score")).toBe(true);

      vi.mocked(deps.listFolder).mockResolvedValue({ entries: [file("new.wav")], order: BY_NAME });
      pane.refresh();
      await settle();
      expect(paused).toBe(true);
    });

    it("stops when the gallery previews a file or leaves the folder", async () => {
      const { pane } = setup([file("score.wav"), file("still.png", { thumbnail: true })]);
      await open(pane);
      tileNamed(pane, "score").click();
      tileNamed(pane, "still").click();
      expect(pane.hasTransient?.()).toBe(true);
      expect(paused).toBe(true);

      pane.dismissTransient?.();
      tileNamed(pane, "score").click();
      expect(paused).toBe(false);
      pane.clearInput();
      expect(paused).toBe(true);
    });
  });

  // A note draws as a page of its opening, with the first picture it embeds
  // across the top: the host's thumbnail where it holds one, else one made
  // here, an SVG as itself and a canvas as its flattened image. A note
  // with neither keeps its icon.
  it("draws a note as a page of its opening under its first picture", async () => {
    const picture = (path: string, version: string, thumbnail: boolean) => ({ path, version, thumbnail });
    const { pane, deps } = setup([
      file("plan.md", { excerpt: "Open on the storm.\nThen the house." }),
      file("cast.md", { excerpt: "The lead.", notePicture: picture("lib:footage/pics/lina.png", "3-9", true) }),
      file("board.md", { notePicture: picture("lib:footage/new.png", "4-1", false) }),
      file("logo.md", { notePicture: picture("lib:footage/mark.svg", "5-1", false) }),
      file("poster.md", { notePicture: picture("art/poster.canvas.html", "c0ffee", false) }),
      file("empty.md"),
    ]);
    await open(pane);
    await settle();

    const pageOf = (name: string) => tileNamed(pane, name).querySelector<HTMLElement>(".gallery-tile-page");
    const pictureOf = (name: string) => pageOf(name)?.querySelector<HTMLImageElement>(".gallery-tile-page-picture");
    const plan = tileNamed(pane, "plan");
    expect(plan.classList.contains("has-page")).toBe(true);
    expect([...plan.querySelectorAll(".gallery-tile-page-text p")].map((line) => line.textContent)).toEqual([
      "Open on the storm.",
      "Then the house.",
    ]);
    expect(pictureOf("plan")).toBeNull();

    expect(pictureOf("cast")?.getAttribute("src")).toBe("/thumb?path=lib:footage/pics/lina.png&v=3-9");
    expect(pageOf("cast")?.querySelector(".gallery-tile-page-text")?.textContent).toBe("The lead.");
    expect(deps.renderer.render).toHaveBeenCalledWith({ path: "lib:footage/new.png", version: "4-1", kind: "image" });
    expect(pictureOf("board")?.getAttribute("src")).toBe("blob:made");
    expect(pictureOf("board")?.draggable).toBe(false);
    expect(pictureOf("logo")?.getAttribute("src")).toBe("/raw?path=lib:footage/mark.svg");
    // A canvas shows the copy made for a tile, at the version listed.
    expect(pictureOf("poster")?.getAttribute("src")).toBe("/tile?path=art/poster.canvas.html&v=c0ffee");

    const empty = tileNamed(pane, "empty");
    expect(empty.classList.contains("has-page")).toBe(false);
    expect(empty.querySelector(".gallery-tile-page")).toBeNull();
  });

  // A document whose format lays out a page has its opening laid out so:
  // the format draws the text, the gallery the page around it.
  it("lays a document's opening out as its format draws a page", async () => {
    const formats = createFormats();
    formats.register("screenplay", {
      extensions: () => [],
      links: () => ({ found: [], missing: [] }),
      embedsImages: false,
      tileText(opening) {
        const text = document.createElement("div");
        text.className = "laid-out";
        text.textContent = opening.toUpperCase();
        return text;
      },
    });
    const { pane } = setup(
      [file("110 Pier.fountain", { excerpt: "ext. pier - dawn" }), file("plan.md", { excerpt: "Open." })],
      {
        formats,
      },
    );
    await open(pane);

    const scene = tileNamed(pane, "110 Pier");
    expect(scene.classList.contains("has-page")).toBe(true);
    expect(scene.querySelector(".gallery-tile-page-text .laid-out")?.textContent).toBe("EXT. PIER - DAWN");
    expect(tileNamed(pane, "plan").querySelector(".laid-out")).toBeNull();
    expect(tileNamed(pane, "plan").querySelector(".gallery-tile-page-text p")?.textContent).toBe("Open.");
  });

  it("puts an entry's description under its name in its tile's tooltip", async () => {
    const { pane } = setup([
      file("110 Pier.fountain", { description: "Lina waits." }),
      file("cues.txt"),
      file("plan.md"),
    ]);
    await open(pane);
    expect(tileNamed(pane, "110 Pier").dataset.tooltip).toBe("110 Pier.fountain\nLina waits.");
    expect(tileNamed(pane, "cues.txt").dataset.tooltip).toBe("cues.txt\nPragma can't open this file");
    expect(tileNamed(pane, "plan").dataset.tooltip).toBe("plan.md");
  });

  // A picture that can't be shown leaves the page its text, and a note with
  // no text its icon.
  it("drops a note's picture that can't be shown", async () => {
    const failing = renderer(() => Promise.reject(new Error("Can't decode this picture")));
    const notePicture = { path: "lib:footage/broken.png", version: "1-1", thumbnail: false };
    const { pane } = setup(
      [file("cast.md", { excerpt: "The lead.", notePicture }), file("board.md", { notePicture })],
      {
        renderer: failing,
      },
    );
    await open(pane);
    await settle();

    const cast = tileNamed(pane, "cast");
    expect(cast.querySelector(".gallery-tile-page-picture")).toBeNull();
    expect(cast.querySelector(".gallery-tile-page-text")?.textContent).toBe("The lead.");
    const board = tileNamed(pane, "board");
    expect(board.querySelector(".gallery-tile-page")).toBeNull();
    expect(board.classList.contains("has-page")).toBe(false);
  });

  // A clip the browser can't decode gets its facts from the host instead,
  // which fill its bars; a picture, or a clip listed with its facts, asks nothing.
  it("asks the host for a clip's header facts when its thumbnail can't be made", async () => {
    const failing = renderer(() => Promise.reject(new Error("This browser can't play this video's format")));
    const known = { clip: proresDetails, width: 1188, height: 2112, duration: 26.8 };
    const { pane, deps } = setup([file("take.mov"), file("still.png"), file("known.mov", known)], {
      renderer: failing,
    });
    await open(pane);
    await settle();

    expect(deps.clipFacts).toHaveBeenCalledOnce();
    expect(deps.clipFacts).toHaveBeenCalledWith("lib:footage/take.mov", "1-100");
    const take = tileNamed(pane, "take");
    expect(take.classList.contains("no-thumbnail")).toBe(true);
    await vi.waitFor(() => expect(take.textContent).toContain("1188 × 2112"));
    expect(take.textContent).toContain("29.97 fps");
    expect(tileNamed(pane, "still").textContent).not.toContain("×");
  });

  // The space tree is what knows a folder's site and scope, so it is listed
  // for real here, and emptied again after.
  it("draws a folder tile's icon as the tree does: a site's globe, a scope's folder", async () => {
    // The tree, and the path listing it comes with, whose scopes a tab's
    // context is read from.
    const listing = async (tree: unknown[]) => {
      const paths = { files: [], folders: [], scopes: [] };
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async (url: string) =>
            new Response(JSON.stringify(url.includes("/api/space/paths") ? paths : tree), { status: 200 }),
        ),
      );
      await refreshSpaceTree();
      vi.unstubAllGlobals();
    };
    await listing([
      { name: "blog", path: "blog", type: "directory", children: [], site: { name: "Blog" } },
      { name: "drafts", path: "drafts", type: "directory", children: [] },
      {
        name: "world",
        path: "world",
        type: "directory",
        children: [{ name: "README.md", path: "world/README.md", type: "file", opensScope: true }],
      },
    ]);
    try {
      const { pane } = setup(["blog", "drafts", "world"].map((name) => ({ ...folder(name), path: name })));
      await open(pane, "");
      await settle();

      const icons = tiles(pane).map((tile) => {
        const icon = tile.querySelector<HTMLElement>(".gallery-tile-icon");
        return [tile.dataset.tooltip, icon?.dataset.entryIcon, icon?.hasAttribute("data-scope")];
      });
      expect(icons).toEqual([
        ["blog", "site", false],
        ["drafts", "folder", false],
        ["world", "folder", true],
      ]);
    } finally {
      await listing([]);
    }
  });

  // The bars sit on the square's own edges; the top one waits for the
  // file's dimensions, which the host lists or this browser learns. The
  // scale waits for the pointer, as the square follows the pane.
  it("shows a file's dimensions, ratio, scale and size, and a clip's duration and frame rate", async () => {
    const { pane } = setup([
      file("held.png", { thumbnail: true, width: 3840, height: 2160, size: 4_404_019 }),
      file("take.mp4", { size: 2048 }),
      file("known.mov", {
        thumbnail: true,
        width: 1188,
        height: 2112,
        duration: 26.8,
        size: 2048,
        clip: proresDetails,
      }),
      file("notes.md"),
    ]);
    await open(pane);
    // Each bar's facts in order, a clip's length and frame rate from their box.
    const bars = (name: string) =>
      [...tileNamed(pane, name).querySelectorAll<HTMLElement>(".thumbnail-hud-bar")].map((bar) =>
        bar.hidden
          ? "(hidden)"
          : [...bar.querySelectorAll(":scope > :not(.thumbnail-hud-clip), :scope > .thumbnail-hud-clip > *")]
              .map((cell) => cell.textContent)
              .join(" | "),
      );

    expect(bars("held")).toEqual(["3840 × 2160 (16:9) |  | 16:9", " |  | 4.2 MB"]);
    // jsdom lays nothing out: the square gets the inside a 194px tile's has.
    for (const name of ["held", "known"]) {
      const square = tileNamed(pane, name).querySelector(".gallery-tile-frame") as HTMLElement;
      Object.defineProperties(square, { clientWidth: { value: 192 }, clientHeight: { value: 192 } });
      tileNamed(pane, name).dispatchEvent(new Event("pointerenter"));
    }
    expect(bars("held")[0]).toBe("3840 × 2160 (16:9) | 5% | 16:9");
    expect(bars("known")).toEqual(["1188 × 2112 (9:16) | 9% | 9:16", "0:26 | 29.97 fps | 2.0 KB"]);
    await settle();
    expect(bars("take")).toEqual(["4000 × 3000 (4:3) |  | 4:3", "0:07 |  | 2.0 KB"]);
    expect(tileNamed(pane, "notes").querySelector(".thumbnail-hud")).toBeNull();

    tileNamed(pane, "take").click();
    expect(pane.inspector?.textContent).toContain("4000 × 3000px (4:3)");
    expect(pane.inspector?.textContent).toContain("0:07");
  });

  // The Info section's rows, by label, in order.
  const infoRows = (pane: GalleryPane) =>
    Object.fromEntries(
      [...(pane.inspector?.querySelectorAll(".meta-row") ?? [])].map((row) => [
        row.querySelector(".meta-key")?.textContent,
        row.querySelector(".meta-value")?.textContent,
      ]),
    );

  // What the host read of the header, listed with the entry, goes in the Info
  // tab as the video and image tabs word it.
  it("lists a clip's and a picture's header details in the Info tab", async () => {
    const { pane, deps } = setup([
      file("take.mov", { thumbnail: false, width: 1188, height: 2112, duration: 26.8, clip: proresDetails }),
      file("still.png", {
        thumbnail: true,
        width: 1024,
        height: 1024,
        picture: { sourceType: "trainedAlgorithmicMedia", pixels: { colorModel: "rgb", alpha: true, bitDepth: 16 } },
      }),
    ]);
    await open(pane);
    await settle();

    const title = () => pane.inspector?.querySelector(".inspector-section-title")?.textContent;
    tileNamed(pane, "take").click();
    expect(title()).toBe("Selected Video");
    const take = pane.inspector?.textContent ?? "";
    for (const text of ["29.97 fps", "ProRes 4444 XQ", "12 bits per channel", "SDR", "None", "01:00:00:00"]) {
      expect(take).toContain(text);
    }
    pane.dismissTransient?.();
    tileNamed(pane, "still").click();
    expect(title()).toBe("Selected Image");
    await settle();
    // In the image tab's order and words, from what the listing holds. Only
    // the folder on disk, which no listing gives, is read.
    expect(infoRows(pane)).toEqual({
      Name: "still.png",
      Path: "/home/me/footage",
      Type: "Image (image/png)",
      Dimensions: "1024 × 1024px (1:1)",
      "Color mode": "RGBA",
      "Bit depth": "16 bits per channel",
      Source: "Made by AI",
      Size: "100 B",
      Modified: expect.any(String),
    });
    expect(Object.keys(infoRows(pane))).toEqual([
      "Name",
      "Path",
      "Type",
      "Dimensions",
      "Color mode",
      "Bit depth",
      "Source",
      "Size",
      "Modified",
    ]);
    expect(deps.pixelFormat).not.toHaveBeenCalled();
    expect(deps.fileInfo).toHaveBeenCalledWith("lib:footage/still.png");
  });

  // A thumbnail this browser made leaves the listing without the header's
  // facts, so a still's are read when it is first selected.
  it("reads a still's color mode and bit depth once when its listing has none, and says Unknown where it can't", async () => {
    const pixelFormat = vi.fn(async (path: string) => {
      if (path.endsWith("bad.png")) throw new Error("The image's header gives no pixel format");
      return { colorModel: "indexed" as const, alpha: false, bitDepth: 4, sourceType: "digitalCapture" };
    });
    const { pane } = setup(
      [file("new.png", { thumbnail: true, width: 64, height: 64 }), file("bad.png", { thumbnail: true })],
      { pixelFormat },
    );
    await open(pane);
    await settle();

    tileNamed(pane, "new").click();
    expect(infoRows(pane)).toMatchObject({ "Color mode": "…", "Bit depth": "…" });
    await settle();
    expect(infoRows(pane)).toMatchObject({
      "Color mode": "Indexed",
      "Bit depth": "4 bits per pixel",
      Source: "Camera",
    });

    pane.dismissTransient?.();
    tileNamed(pane, "bad").click();
    await settle();
    expect(infoRows(pane)).toMatchObject({ "Color mode": "Unknown", "Bit depth": "Unknown" });

    pane.dismissTransient?.();
    tileNamed(pane, "new").click();
    expect(infoRows(pane)).toMatchObject({ "Color mode": "Indexed", "Bit depth": "4 bits per pixel" });
    expect(pixelFormat).toHaveBeenCalledTimes(2);
  });

  // As in the image tab: a vector image has no pixels to have a color mode.
  it("gives a vector image no color rows", async () => {
    const { pane, deps } = setup([file("logo.svg")]);
    await open(pane);
    await settle();
    tileNamed(pane, "logo").click();
    expect(Object.keys(infoRows(pane))).not.toContain("Color mode");
    expect(deps.pixelFormat).not.toHaveBeenCalled();
  });

  // The section names what is selected, by the name the tree's icon gives its kind.
  it("titles the Info section by the selected entry's kind", async () => {
    const { pane } = setup([folder("takes"), file("scene.md"), file("cut.pdf")]);
    await open(pane);
    await settle();
    const title = () => pane.inspector?.querySelector(".inspector-section-title")?.textContent;
    for (const [name, expected] of [
      ["takes", "Selected Folder"],
      ["scene", "Selected Note"],
      ["cut", "Selected PDF"],
    ]) {
      tileNamed(pane, name).click();
      pane.dismissTransient?.();
      expect(title(), name).toBe(expected);
    }
  });

  // In Size's place, in the words of the folder's tree row.
  it("says what a selected folder holds, where the tree counts it", async () => {
    const folderTotals = vi.fn((path: string) => (path === "footage/takes" ? "5 files, 2 folders" : undefined));
    const { pane } = setup(
      [
        { ...folder("takes"), path: "footage/takes" },
        { ...folder("stills"), path: "footage/stills" },
        { ...file("scene.md"), path: "footage/scene.md" },
      ],
      { folderTotals },
    );
    await open(pane, "footage");
    await settle();
    tileNamed(pane, "takes").click();
    expect(Object.keys(infoRows(pane))).toEqual(["Name", "Path", "Contains", "Modified"]);
    expect(infoRows(pane).Contains).toBe("5 files, 2 folders");
    tileNamed(pane, "stills").click();
    expect(Object.keys(infoRows(pane))).toEqual(["Name", "Path", "Modified"]);
    tileNamed(pane, "scene").click();
    pane.dismissTransient?.();
    expect(folderTotals).not.toHaveBeenCalledWith("footage/scene.md");
  });

  it("keeps a picture's top bar empty until its dimensions are known", async () => {
    const pending = renderer(() => new Promise(() => undefined));
    const { pane } = setup([file("new.png", { size: 10 })], { renderer: pending });
    await open(pane);
    const [top, bottom] = tileNamed(pane, "new").querySelectorAll<HTMLElement>(".thumbnail-hud-bar");
    expect(top.hidden).toBe(true);
    expect(bottom.textContent).toBe("10 B");
  });

  // What the bars hold at each width is the stylesheet's, read from the
  // square they lie on, so a tile of any size follows it.
  it("lays a picture's bars last on its square, the box their size rule reads", async () => {
    const { pane } = setup([file("a.png"), file("take.mp4")]);
    await open(pane);
    for (const name of ["a", "take"]) {
      const frame = tileNamed(pane, name).querySelector(".gallery-tile-frame") as HTMLElement;
      expect(frame.classList.contains("thumbnail-box")).toBe(true);
      expect(frame.lastElementChild?.classList.contains("thumbnail-hud")).toBe(true);
    }
  });

  it("draws an SVG from its own bytes, with nothing to render", async () => {
    const { pane, deps } = setup([file("logo.svg")]);
    await open(pane);
    const img = tileNamed(pane, "logo").querySelector("img") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("/raw?path=lib:footage/logo.svg");
    img.dispatchEvent(new Event("error"));
    expect(deps.renderer.render).not.toHaveBeenCalled();
  });

  // As in the image view: with no size of its own, it would preview at nothing.
  it("previews an SVG that sets no size at its viewBox's extent", async () => {
    const { pane, deps } = setup([file("logo.svg")]);
    await open(pane);
    tileNamed(pane, "logo").click();
    await settle();
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const img = preview.querySelector("img") as HTMLImageElement;
    expect(deps.fetchFile).toHaveBeenCalledWith("lib:footage/logo.svg");
    expect(img.classList.contains("is-unsized")).toBe(true);

    Object.defineProperty(img, "naturalWidth", { value: 300 });
    Object.defineProperty(img, "naturalHeight", { value: 141 });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 651.5, height: 307.25 }) as DOMRect;
    img.dispatchEvent(new Event("load"));
    await settle();
    const top = preview.querySelector(".media-hud-bar") as HTMLElement;
    // No LOOK, with no pixels to grade: the middle cell holds the guides
    // switch alone. The scale is against that extent.
    expect([...top.children].map((cell) => cell.textContent)).toEqual(["2412 × 1137 (2.12:1)", "", "27%"]);
  });

  // Drawn sooner, the board would flash in the picture's box before its
  // pixels.
  it("previews a decoded SVG or PNG on the checkerboard, and no other picture", async () => {
    const { pane } = setup([file("frame.png"), file("logo.svg"), file("still.jpg")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    for (const [name, checkered] of Object.entries({ frame: true, logo: true, still: false })) {
      tileNamed(pane, name).click();
      const img = preview.querySelector("img") as HTMLImageElement;
      expect(img.classList.contains("shows-transparency"), `${name} before it loads`).toBe(false);
      img.dispatchEvent(new Event("load"));
      await settle();
      expect(img.classList.contains("shows-transparency"), name).toBe(checkered);
      pane.dismissTransient?.();
    }
  });

  it("previews a canvas as its preview copy, at the size its tile says", async () => {
    const poster = { canvasPicture: "c0ffee", width: 1080, height: 1350 };
    const { pane, deps } = setup([file("poster.canvas.html", poster), file("frame.png")]);
    await open(pane);
    const tile = tileNamed(pane, "poster");
    expect(tile.querySelector(".thumbnail-hud-dimensions")?.textContent).toContain("1080 × 1350");

    tile.click();
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const img = preview.querySelector("img") as HTMLImageElement;
    expect(preview.hidden).toBe(false);
    expect(img.getAttribute("src")).toBe("/preview?path=lib:footage/poster.canvas.html&v=c0ffee");
    expect(pane.inspector?.textContent).toContain("1080 × 1350");
    img.dispatchEvent(new Event("load"));
    await settle();
    expect(img.classList.contains("shows-transparency")).toBe(true);

    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/frame.png");
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(deps.openEntry).toHaveBeenCalledWith("lib:footage/poster.canvas.html", expect.anything(), undefined);
  });

  it("shows a canvas's outdated copy on its tile and opens its preview with it", async () => {
    const size = { width: 1080, height: 1350 };
    const poster = { canvasPicture: "new", ...size, canvasTile: { version: "old", ...size } };
    const { pane } = setup([file("poster.canvas.html", poster)]);
    await open(pane);
    const tile = tileNamed(pane, "poster");
    const held = "/tile?path=lib:footage/poster.canvas.html&held=old";
    expect(tile.querySelector("img")?.getAttribute("src")).toBe(held);
    tile.click();
    const frame = pane.element.querySelector(".file-preview-frame") as HTMLElement;
    expect(frame.querySelector("img")?.getAttribute("src")).toBe(held);
    expect(frame.querySelector(".picture-soft")).not.toBeNull();
  });

  // Drawing the tile's copy changes what a listing says the host holds. A
  // refresh that finds only that must not draw every tile again.
  it("keeps a canvas's tile on a refresh that lists the copy the tile itself had made", async () => {
    const poster = { canvasPicture: "new", width: 1080, height: 1350 };
    const canvas = (held = {}) => file("poster.canvas.html", { ...poster, ...held });
    const listFolder = vi.fn(async () => ({ entries: [canvas()], order: BY_NAME }));
    const { pane } = setup([], { listFolder });
    await open(pane);
    const before = tileNamed(pane, "poster");
    before.querySelector("img")?.dispatchEvent(new Event("load"));
    const canvasTile = { version: "new", width: 1080, height: 1350 };
    listFolder.mockResolvedValueOnce({ entries: [canvas({ canvasTile })], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(tileNamed(pane, "poster")).toBe(before);
  });

  it("cancels a thumbnail still being made when its tile goes", async () => {
    const pending = renderer(() => new Promise(() => undefined));
    const { pane } = setup([file("frame.png")], { renderer: pending });
    await open(pane);
    pane.clearInput();
    expect(pending.cancel).toHaveBeenCalled();
  });

  it("previews a picture or video on a click, and selects anything else", async () => {
    const { pane, deps } = setup([folder("day 2"), file("frame.png"), file("take.mp4"), file("cues.txt")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;

    tileNamed(pane, "frame").click();
    expect(preview.hidden).toBe(false);
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/frame.png");
    expect(preview.querySelector(".media-hud-name")?.textContent).toBe("frame.png");
    expect(pane.inspector?.textContent).toContain("frame.png");
    pane.dismissTransient?.();

    tileNamed(pane, "take").click();
    expect(preview.querySelector("video")?.getAttribute("src")).toBe("/raw?path=lib:footage/take.mp4");
    pane.dismissTransient?.();

    // A file Pragma can't open keeps its extension, with extensions hidden.
    for (const name of ["cues.txt", "day 2"]) {
      tileNamed(pane, name).click();
      expect(preview.hidden, name).toBe(true);
      expect(tileNamed(pane, name).classList.contains("is-selected"), name).toBe(true);
    }
    expect(deps.openEntry).not.toHaveBeenCalled();
    expect(deps.openFolder).not.toHaveBeenCalled();
  });

  it("opens a tile in a new tab or to the side on Ctrl+click, Ctrl+Alt+click, the middle button or Ctrl+Enter", async () => {
    const { pane, deps } = setup([folder("day 2"), file("notes.md")]);
    await open(pane);
    const mouse = (name: string, type: string, init: MouseEventInit) =>
      tileNamed(pane, name).dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, ...init }));
    mouse("notes", "click", { ctrlKey: true });
    expect(deps.openEntry).toHaveBeenLastCalledWith("lib:footage/notes.md", expect.anything(), "tab");
    mouse("day 2", "click", { ctrlKey: true, altKey: true });
    expect(deps.openFolder).toHaveBeenLastCalledWith("lib:footage/day 2", "side");
    mouse("notes", "auxclick", { button: 1 });
    expect(deps.openEntry).toHaveBeenCalledTimes(2);
    // The tile a placed click opened is the one selected, which Enter opens.
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
    expect(deps.openFolder).toHaveBeenLastCalledWith("lib:footage/day 2", "tab");
  });

  it("opens a folder or a file on a double-click", async () => {
    const { pane, deps } = setup([folder("day 2"), file("notes.md")]);
    await open(pane);
    tileNamed(pane, "day 2").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(deps.openFolder).toHaveBeenCalledWith("lib:footage/day 2", undefined);
    tileNamed(pane, "notes").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(deps.openEntry).toHaveBeenCalledWith(
      "lib:footage/notes.md",
      { anchor: expect.any(HTMLElement), marked: true },
      undefined,
    );
  });

  // A click opens the preview, so the preview is where a picture is opened
  // from: Enter, or a double-click whose second click landed on it — which
  // must not have closed it first.
  it("opens the previewed picture, and survives a double-click's second click", async () => {
    const { pane, deps } = setup([file("frame.png")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;

    tileNamed(pane, "frame").click();
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(deps.openEntry).toHaveBeenLastCalledWith(
      "lib:footage/frame.png",
      { anchor: expect.any(HTMLElement), marked: true },
      undefined,
    );

    preview.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    expect(preview.hidden).toBe(false);
    preview.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(deps.openEntry).toHaveBeenCalledTimes(2);

    // A single click on the backdrop is a close.
    preview.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(preview.hidden).toBe(true);
  });

  // A double-click on a previewed still at full size closes it with its first
  // click; the rest lands on the grid beneath and must not preview or open
  // the tile there.
  it("closes on a click on a still at full size, never on a player", async () => {
    const { pane, deps } = setup([file("frame.png"), file("take.mp4")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const press = (target: Element, type: string, detail: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));

    tileNamed(pane, "take").click();
    press(preview.querySelector("video") as HTMLVideoElement, "click", 1);
    expect(preview.hidden).toBe(false);
    pane.dismissTransient?.();

    tileNamed(pane, "frame").click();
    const img = preview.querySelector("img") as HTMLImageElement;
    press(img, "mousedown", 1);
    press(img, "click", 1);
    expect(preview.hidden).toBe(true);

    const beneath = tileNamed(pane, "take");
    press(beneath, "mousedown", 2);
    press(beneath, "click", 2);
    press(beneath, "dblclick", 2);
    expect(preview.hidden).toBe(true);
    expect(deps.openEntry).not.toHaveBeenCalled();

    press(beneath, "mousedown", 1);
    press(beneath, "click", 1);
    expect(preview.querySelector("video")?.getAttribute("src")).toBe("/raw?path=lib:footage/take.mp4");
  });

  describe("a still shrunk to fit", () => {
    const press = (target: Element, type: string, detail: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
    const pointer = (type: string, target: EventTarget, x: number, y: number) =>
      target.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          pointerId: 1,
          pointerType: "mouse",
          clientX: x,
          clientY: y,
        }),
      );

    // Previews `name`, decoded at `full` and laid out at a quarter of it.
    function previewStill(pane: GalleryPane, name: string, full: [number, number] = [2400, 1600]) {
      tileNamed(pane, name).click();
      const preview = pane.element.querySelector(".file-preview") as HTMLElement;
      const img = preview.querySelector("img") as HTMLImageElement;
      const frame = img.parentElement as HTMLElement;
      Object.defineProperty(img, "naturalWidth", { value: full[0] });
      Object.defineProperty(img, "naturalHeight", { value: full[1] });
      img.getBoundingClientRect = () =>
        frame.classList.contains("is-zoomed")
          ? ({ left: 108, top: 58, width: full[0], height: full[1] } as DOMRect)
          : ({ left: 208, top: 158, width: Math.min(600, full[0]), height: Math.min(400, full[1]) } as DOMRect);
      img.dispatchEvent(new Event("load"));
      return { preview, img, frame };
    }

    it("zooms on a click, fits on the next, and hides its overlay while zoomed", async () => {
      const { pane } = setup([file("frame.png")]);
      await open(pane);
      const { preview, img, frame } = previewStill(pane, "frame");
      expect(frame.classList.contains("is-zoomable")).toBe(true);

      press(img, "mousedown", 1);
      press(img, "click", 1);
      expect(frame.classList.contains("is-zoomed")).toBe(true);
      expect(frame.classList.contains("is-zoomable")).toBe(false);
      // At full size it is the frame that takes the click, mat and all.
      press(frame, "mousedown", 1);
      press(frame, "click", 1);
      expect(frame.classList.contains("is-zoomed")).toBe(false);
      expect(frame.classList.contains("is-zoomable")).toBe(true);
      expect(preview.hidden).toBe(false);

      press(preview, "mousedown", 1);
      press(preview, "click", 1);
      expect(preview.hidden).toBe(true);
    });

    // Enter and a double-click on the tile open it in the gallery's place.
    it("opens the file's menu from its ⋮, without zooming", async () => {
      const { pane, deps } = setup([file("frame.png")]);
      await open(pane);
      const { preview, frame } = previewStill(pane, "frame");
      const button = preview.querySelector(".media-hud-more") as HTMLButtonElement;
      press(button, "mousedown", 1);
      press(button, "click", 1);
      expect(deps.contextMenu.open).toHaveBeenCalledWith(expect.objectContaining({ menu: MEDIA_MENU }));
      expect(deps.openEntry).not.toHaveBeenCalled();
      expect(frame.classList.contains("is-zoomed")).toBe(false);
      expect(preview.hidden).toBe(false);
    });

    it("leaves one already at full size closing on a click", async () => {
      const { pane } = setup([file("icon.png")]);
      await open(pane);
      const { preview, img, frame } = previewStill(pane, "icon", [300, 200]);
      expect(frame.classList.contains("is-zoomable")).toBe(false);
      press(img, "mousedown", 1);
      press(img, "click", 1);
      expect(preview.hidden).toBe(true);
    });

    // Released over the backdrop, the drag's click would close the preview.
    it("pans when zoomed by a drag, whose release closes nothing", async () => {
      const { pane } = setup([file("frame.png")]);
      await open(pane);
      const { preview, img, frame } = previewStill(pane, "frame");
      press(img, "mousedown", 1);
      press(img, "click", 1);
      frame.scrollLeft = 500;
      frame.scrollTop = 300;

      pointer("pointerdown", img, 400, 300);
      pointer("pointermove", window, 300, 250);
      pointer("pointerup", window, 300, 250);
      press(preview, "click", 1);
      expect([frame.scrollLeft, frame.scrollTop]).toEqual([600, 350]);
      expect(frame.classList.contains("is-zoomed")).toBe(true);
      expect(preview.hidden).toBe(false);

      // Only the release's own clicks: a click after it zooms out.
      await settle();
      press(img, "mousedown", 1);
      press(img, "click", 1);
      expect(frame.classList.contains("is-zoomed")).toBe(false);
    });

    it("zooms in and out on a double-click begun on it, and opens nothing", async () => {
      const { pane, deps } = setup([file("frame.png")]);
      await open(pane);
      const { preview, img, frame } = previewStill(pane, "frame");
      press(img, "mousedown", 1);
      press(img, "click", 1);
      press(img, "mousedown", 2);
      press(img, "click", 2);
      press(img, "dblclick", 2);
      expect(frame.classList.contains("is-zoomed")).toBe(false);
      expect(preview.hidden).toBe(false);
      expect(deps.openEntry).not.toHaveBeenCalled();
    });

    // The first click of a double-click on its tile opens the preview, and
    // the second lands on the picture.
    it("opens unzoomed on a double-click begun on its tile", async () => {
      const { pane, deps } = setup([file("frame.png")]);
      await open(pane);
      const tile = tileNamed(pane, "frame");
      press(tile, "mousedown", 1);
      const { img, frame } = previewStill(pane, "frame");
      press(img, "mousedown", 2);
      press(img, "click", 2);
      press(img, "dblclick", 2);
      expect(frame.classList.contains("is-zoomed")).toBe(false);
      expect(deps.openEntry).toHaveBeenCalledWith("lib:footage/frame.png", expect.anything(), undefined);
    });

    it("steps to the next picture fitted", async () => {
      const { pane } = setup([file("a.png"), file("b.png")]);
      await open(pane);
      const { img } = previewStill(pane, "a");
      press(img, "mousedown", 1);
      press(img, "click", 1);
      pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      const next = pane.element.querySelector(".file-preview-frame") as HTMLElement;
      expect(next.querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/b.png");
      expect(next.classList.contains("is-zoomed")).toBe(false);
    });
  });

  // The status bar names the folders above; the pane names its own.
  it("titles the folder above the tiles, counts it in the status bar, and goes up on Backspace", async () => {
    const { pane, deps, scroller } = setup([folder("x"), folder("y"), file("z.png")]);
    await open(pane, "lib:footage/day 1/a");
    expect(pane.title()).toBe("a");
    expect(pane.titleHost?.()).toBe(scroller);
    expect(deps.onRendered).toHaveBeenCalled();
    expect(deps.reportReadout).toHaveBeenLastCalledWith("2 folders · 1 file");
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace" }));
    expect(deps.openFolder).toHaveBeenCalledWith("lib:footage/day 1");
  });

  it("says a folder is empty in the grid, leaving the status bar's count blank", async () => {
    const { pane, deps } = setup([]);
    await open(pane);
    expect(pane.element.querySelector(".gallery-status")?.textContent).toBe("Nothing in this folder to show.");
    expect(deps.reportReadout).toHaveBeenLastCalledWith("");
  });

  it("moves the selection by key, opens on Enter, and previews on Space until dismissed", async () => {
    const { pane, deps } = setup([file("a.png"), file("b.png"), file("c.txt"), file("d.png")]);
    await open(pane);
    const key = (name: string) => pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: name }));

    key("ArrowRight");
    expect(tileNamed(pane, "a").classList.contains("is-selected")).toBe(true);
    key("ArrowRight");
    key(" ");
    expect(pane.hasTransient?.()).toBe(true);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    expect(preview.hidden).toBe(false);
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/b.png");

    // Stepping skips what has nothing to preview.
    key("ArrowRight");
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/d.png");
    pane.dismissTransient?.();
    expect(preview.hidden).toBe(true);
    expect(tileNamed(pane, "d").classList.contains("is-selected")).toBe(true);

    key("Enter");
    expect(deps.openEntry).toHaveBeenCalledWith(
      "lib:footage/d.png",
      { anchor: expect.any(HTMLElement), marked: true },
      undefined,
    );
  });

  it("points the assistant at the selected tile, saying while the preview shows it", async () => {
    const { pane } = setup([folder("day 2"), file("a.png"), file("b.png")]);
    await open(pane);
    expect(pane.selectedFile?.()).toBeUndefined();

    tileNamed(pane, "day 2").click();
    expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/day 2", previewing: false });

    tileNamed(pane, "a").click();
    expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/a.png", previewing: true });
    pane.element.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
    expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/b.png", previewing: true });

    pane.dismissTransient?.();
    expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/b.png", previewing: false });
    pane.clearInput();
    expect(pane.selectedFile?.()).toBeUndefined();
  });

  // A click on an arrow keeps focus on the pane, where the keys listen, and
  // a run of them is a double-click that must not open the picture — the
  // run past the last one included.
  it("steps the preview with its arrows, each inert with nowhere to go", async () => {
    const { pane, deps } = setup([file("a.png"), file("c.txt"), file("d.png")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const prev = preview.querySelector(".file-preview-nav.is-prev") as HTMLButtonElement;
    const next = preview.querySelector(".file-preview-nav.is-next") as HTMLButtonElement;
    const shown = () => preview.querySelector("img")?.getAttribute("src");
    const inert = () => [prev, next].map((arrow) => arrow.getAttribute("aria-disabled"));

    tileNamed(pane, "a").click();
    expect(inert()).toEqual(["true", "false"]);

    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    next.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    next.click();
    expect(shown()).toBe("/raw?path=lib:footage/d.png");
    expect(inert()).toEqual(["false", "true"]);

    next.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
    next.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(preview.hidden).toBe(false);
    expect(shown()).toBe("/raw?path=lib:footage/d.png");
    expect(deps.openEntry).not.toHaveBeenCalled();

    prev.click();
    expect(shown()).toBe("/raw?path=lib:footage/a.png");
  });

  it("comes back to a folder where this session left it", async () => {
    const { pane } = setup([file("a.png"), file("b.png")]);
    await open(pane, "lib:footage/day 1");
    tileNamed(pane, "b").click();
    await open(pane, "lib:footage/day 2");
    expect(pane.element.querySelector(".is-selected")).toBeNull();
    await open(pane, "lib:footage/day 1");
    expect(tileNamed(pane, "b").classList.contains("is-selected")).toBe(true);
  });

  it("keeps its tiles on a refresh that finds the folder unchanged", async () => {
    const listFolder = vi.fn(async () => ({ entries: [file("a.png"), file("b.png")], order: BY_NAME }));
    const { pane } = setup([], { listFolder });
    await open(pane);
    const before = tileNamed(pane, "b");
    pane.refresh();
    await settle();
    expect(tileNamed(pane, "b")).toBe(before);

    listFolder.mockResolvedValueOnce({ entries: [file("a.png"), file("b.png", { version: "2-120" })], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(tileNamed(pane, "b")).not.toBe(before);
  });

  // A note's picture can change with the note itself untouched.
  it("redraws on a refresh that finds a note's picture changed", async () => {
    const note = (version: string) =>
      file("cast.md", { notePicture: { path: "lib:footage/lina.png", version, thumbnail: true } });
    const listFolder = vi.fn(async () => ({ entries: [note("1-1")], order: BY_NAME }));
    const { pane } = setup([], { listFolder });
    await open(pane);
    const before = tileNamed(pane, "cast");
    pane.refresh();
    await settle();
    expect(tileNamed(pane, "cast")).toBe(before);

    listFolder.mockResolvedValueOnce({ entries: [note("2-1")], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(tileNamed(pane, "cast")).not.toBe(before);
    expect(tileNamed(pane, "cast").querySelector("img")?.getAttribute("src")).toBe(
      "/thumb?path=lib:footage/lina.png&v=2-1",
    );
  });

  it("clears a failed listing's message once the folder lists", async () => {
    const listFolder = vi.fn(async (): Promise<{ entries: FolderEntry[]; order: FolderOrder }> => {
      throw new Error("Not found");
    });
    const { pane } = setup([], { listFolder });
    await open(pane);
    listFolder.mockResolvedValueOnce({ entries: [], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(pane.element.querySelector(".gallery-status")?.textContent).toBe("Nothing in this folder to show.");
  });

  // The folder's order, or its Sort by here, is the server's to apply, so
  // the tree and the gallery never disagree.
  it("draws the tiles in the order the listing gives", async () => {
    const { pane } = setup([file("small.png"), file("large.png"), folder("mid")]);
    await open(pane);
    const names = () => tiles(pane).map((tile) => tile.querySelector(".gallery-tile-name")?.textContent);
    expect(names()).toEqual(["small", "large", "mid"]);
  });

  describe("a drop among the tiles", () => {
    const listing = [file("a.png"), file("b.png"), file("c.png")];
    // jsdom lays nothing out, so every tile's middle is at x 0: a drop at 1 is
    // past it, at 0 before it.
    function drop(pane: GalleryPane, dragged: string, target: string, after: boolean): boolean {
      noteDragInFlight(`lib:footage/${dragged}`);
      const tile = tileNamed(pane, target.replace(/\.png$/, ""));
      const over = new MouseEvent("dragover", { bubbles: true, cancelable: true, clientX: after ? 1 : 0 });
      tile.dispatchEvent(over);
      tile.dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: after ? 1 : 0 }));
      noteDragInFlight(undefined);
      return over.defaultPrevented;
    }

    beforeEach(() => vi.mocked(setLocalSort).mockClear());

    it("arranges a folder shown in manual order, on this install", async () => {
      const { pane } = setup(listing, { listFolder: vi.fn(async () => ({ entries: listing, order: MANUAL })) });
      await open(pane);
      expect(drop(pane, "a.png", "c.png", true)).toBe(true);
      expect(setLocalSort).toHaveBeenLastCalledWith("lib:footage", { by: "manual" }, ["b.png", "c.png", "a.png"]);
      drop(pane, "c.png", "a.png", false);
      expect(setLocalSort).toHaveBeenLastCalledWith("lib:footage", { by: "manual" }, ["c.png", "a.png", "b.png"]);
    });

    // A folder the space lists for presets is a folder like any other.
    it("draws a tile for a folder holding templates, as for any folder", async () => {
      const root = [
        { ...folder("_templates"), path: "_templates" },
        { ...file("a.png"), path: "a.png" },
        { ...file("b.png"), path: "b.png" },
      ];
      const { pane } = setup(root, { listFolder: vi.fn(async () => ({ entries: root, order: MANUAL })) });
      await open(pane, "");
      expect(tiles(pane).map((tile) => tile.querySelector(".gallery-tile-name")?.textContent)).toEqual([
        "_templates",
        "a",
        "b",
      ]);
      noteDragInFlight("a.png");
      tileNamed(pane, "b").dispatchEvent(new MouseEvent("dragover", { bubbles: true, cancelable: true, clientX: 1 }));
      tileNamed(pane, "b").dispatchEvent(new MouseEvent("drop", { bubbles: true, cancelable: true, clientX: 1 }));
      noteDragInFlight(undefined);
      expect(setLocalSort).toHaveBeenLastCalledWith("", { by: "manual" }, ["_templates", "b.png", "a.png"]);
    });

    it("refuses one in any other order, and one from outside the folder", async () => {
      const { pane } = setup(listing);
      await open(pane);
      expect(drop(pane, "a.png", "c.png", true)).toBe(false);
      const manual = setup(listing, { listFolder: vi.fn(async () => ({ entries: listing, order: MANUAL })) });
      await open(manual.pane);
      expect(drop(manual.pane, "elsewhere/a.png", "c.png", true)).toBe(false);
      expect(setLocalSort).not.toHaveBeenCalled();
    });
  });

  describe("files dropped from outside Pragma", () => {
    const shot = new File(["x"], "shot.png", { type: "image/png" });
    const imported = (...paths: string[]) => ({ imported: paths, refused: [], failed: [], cancelled: false });
    function dropOn(target: HTMLElement, carried: Parameters<typeof fakeDrag>[1] = { files: [shot] }) {
      const over = fakeDrag("dragover", carried).event;
      target.dispatchEvent(over);
      const drop = fakeDrag("drop", carried).event;
      target.dispatchEvent(drop);
      return { over, drop };
    }

    it("copies them into the folder and selects the first new tile, opening nothing", async () => {
      const listing = Array.from({ length: 30 }, (_, i) => file(`take ${String(i).padStart(2, "0")}.png`));
      const listFolder = vi.fn(async () => ({ entries: listing, order: BY_NAME }));
      const importFiles = vi.fn(async () => imported("lib:footage/zz 1.png", "lib:footage/zz 2.png"));
      const { pane, deps, scroller } = setup([], { listFolder, importFiles });
      await open(pane);
      listFolder.mockResolvedValue({ entries: [...listing, file("zz 1.png"), file("zz 2.png")], order: BY_NAME });

      const { over, drop } = dropOn(scroller);
      expect(over.defaultPrevented).toBe(true);
      expect(over.dataTransfer?.dropEffect).toBe("copy");
      expect(drop.defaultPrevented).toBe(true);
      expect(importFiles).toHaveBeenCalledWith([shot], "lib:footage");
      await settle();
      expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/zz 1.png", previewing: false });
      expect(scroller.scrollTop).toBeGreaterThan(0);
      expect(deps.openEntry).not.toHaveBeenCalled();
    });

    it("takes them in an empty folder, which has no tiles to drop on", async () => {
      const listFolder = vi.fn(async () => ({ entries: [] as FolderEntry[], order: BY_NAME }));
      const importFiles = vi.fn(async () => imported("lib:footage/shot.png"));
      const { pane } = setup([], { listFolder, importFiles });
      await open(pane);
      listFolder.mockResolvedValue({ entries: [file("shot.png")], order: BY_NAME });
      const status = pane.element.querySelector(".gallery-status") as HTMLElement;
      dropOn(status);
      await settle();
      expect(tileNamed(pane, "shot").classList.contains("is-selected")).toBe(true);
    });

    it("copies them into a folder tile, lit while they are over it, and selects that tile", async () => {
      const importFiles = vi.fn(async () => imported("lib:footage/day 2/shot.png"));
      const { pane } = setup([folder("day 2"), file("a.png")], { importFiles });
      await open(pane);
      const day = tileNamed(pane, "day 2");
      day.dispatchEvent(fakeDrag("dragover", { files: [shot] }).event);
      expect(day.classList.contains("drag-over")).toBe(true);
      tileNamed(pane, "a").dispatchEvent(fakeDrag("dragover", { files: [shot] }).event);
      expect(day.classList.contains("drag-over")).toBe(false);
      expect(tileNamed(pane, "a").classList.contains("drag-over")).toBe(false);

      dropOn(day);
      expect(day.classList.contains("drag-over")).toBe(false);
      expect(importFiles).toHaveBeenCalledWith([shot], "lib:footage/day 2");
      await settle();
      expect(pane.selectedFile?.()?.path).toBe("lib:footage/day 2");
    });

    it("saves a copy of a thread's image dropped on it", async () => {
      const listFolder = vi.fn(async () => ({ entries: [file("a.png")], order: BY_NAME }));
      const saveChatImage = vi.fn(async () => "lib:footage/copy.png");
      const { pane, scroller } = setup([], { listFolder, saveChatImage });
      await open(pane);
      listFolder.mockResolvedValue({ entries: [file("a.png"), file("copy.png")], order: BY_NAME });
      const image = { thread: "c1", name: "copy.png" };
      const { over } = dropOn(scroller, { data: { [CHAT_IMAGE_DRAG_TYPE]: JSON.stringify(image) } });
      expect(over.dataTransfer?.dropEffect).toBe("copy");
      expect(saveChatImage).toHaveBeenCalledWith(image, "lib:footage");
      await settle();
      expect(pane.selectedFile?.()?.path).toBe("lib:footage/copy.png");
    });

    it("refuses them in a folder that takes no new files", async () => {
      const { pane, deps } = setup([folder("day 2")], { writable: () => false });
      await open(pane);
      const day = tileNamed(pane, "day 2");
      const { over, drop } = dropOn(day);
      expect(over.dataTransfer?.dropEffect).toBe("none");
      expect(day.classList.contains("drag-over")).toBe(false);
      expect(drop.defaultPrevented).toBe(false);
      expect(deps.importFiles).not.toHaveBeenCalled();
    });

    it("says what it couldn't copy, selecting nothing", async () => {
      const alert = vi.spyOn(window, "alert").mockImplementation(() => undefined);
      const importFiles = vi.fn(async () => ({ ...imported(), refused: ["notes.docx"] }));
      const { pane, scroller } = setup([file("a.png")], { importFiles });
      await open(pane);
      dropOn(scroller, { files: [new File(["x"], "notes.docx")] });
      await settle();
      expect(alert).toHaveBeenCalledWith(expect.stringContaining("notes.docx"));
      expect(pane.selectedFile?.()).toBeUndefined();
      alert.mockRestore();
    });
  });

  describe("entries dragged in from the tree or another gallery", () => {
    // Over a tile, `clientX` is measured from its left edge.
    function entryDrag(type: string, clientX = 0, kind = DRAGGED_ENTRY_TYPE): DragEvent {
      const { event } = fakeDrag(type, { data: { [kind]: "file" } });
      Object.defineProperty(event, "clientX", { value: clientX });
      return event;
    }
    function dropOn(target: HTMLElement, clientX = 0, kind = DRAGGED_ENTRY_TYPE) {
      const over = entryDrag("dragover", clientX, kind);
      target.dispatchEvent(over);
      const lit = target.closest(".gallery-tile")?.classList.contains("drag-over") ?? false;
      const drop = entryDrag("drop", clientX, kind);
      target.dispatchEvent(drop);
      return { over, lit, drop };
    }

    beforeEach(() => vi.mocked(setLocalSort).mockClear());

    it("moves them into the folder and selects the first to land, opening nothing", async () => {
      const listFolder = vi.fn(async () => ({ entries: [file("a.png")], order: BY_NAME }));
      const draggedPaths = () => ["lib:footage/day 1/shot.png"];
      const { pane, deps, scroller } = setup([], { listFolder, draggedPaths });
      await open(pane);
      listFolder.mockResolvedValue({ entries: [file("a.png"), file("shot.png")], order: BY_NAME });

      const { over, drop } = dropOn(scroller);
      expect(over.defaultPrevented).toBe(true);
      expect(over.dataTransfer?.dropEffect).toBe("move");
      expect(drop.defaultPrevented).toBe(true);
      expect(deps.moveDropped).toHaveBeenCalledWith(drop, "lib:footage");
      await settle();
      expect(pane.selectedFile?.()).toEqual({ path: "lib:footage/shot.png", previewing: false });
      expect(deps.openEntry).not.toHaveBeenCalled();
    });

    it("moves a tree's selection or a tile into a folder tile, lit while over it, and selects that tile", async () => {
      const draggedPaths = () => ["lib:footage/a.png", "lib:footage/day 1/shot.png"];
      const { pane, deps } = setup([folder("day 2"), file("a.png")], { draggedPaths });
      await open(pane);
      const { over, lit } = dropOn(tileNamed(pane, "day 2"), 0, SELECTION_DRAG_TYPE);
      expect(over.dataTransfer?.dropEffect).toBe("move");
      expect(lit).toBe(true);
      expect(tileNamed(pane, "day 2").classList.contains("drag-over")).toBe(false);
      expect(deps.moveDropped).toHaveBeenCalledWith(expect.anything(), "lib:footage/day 2");
      await settle();
      expect(pane.selectedFile?.()?.path).toBe("lib:footage/day 2");
    });

    it("refuses what a drop on the folder's tree row would refuse", async () => {
      let dragged = ["notes/a.md"];
      const { pane, deps, scroller } = setup([folder("day 2"), file("a.png")], { draggedPaths: () => dragged });
      await open(pane);
      const refused = (target: HTMLElement) => {
        const { over, lit, drop } = dropOn(target);
        return [over.dataTransfer?.dropEffect, lit, drop.defaultPrevented];
      };
      // Another root's entry, which would be a copy.
      expect(refused(scroller)).toEqual(["none", false, false]);
      // A folder into itself.
      dragged = ["lib:footage/day 2"];
      expect(refused(tileNamed(pane, "day 2"))).toEqual(["none", false, false]);
      // An entry already in the folder.
      dragged = ["lib:footage/a.png"];
      expect(refused(scroller)).toEqual(["none", false, false]);
      expect(deps.moveDropped).not.toHaveBeenCalled();

      const readOnly = setup([folder("day 2")], {
        draggedPaths: () => ["lib:footage/day 1/shot.png"],
        writable: () => false,
      });
      await open(readOnly.pane);
      expect(refused(tileNamed(readOnly.pane, "day 2"))).toEqual(["none", false, false]);
      expect(readOnly.deps.moveDropped).not.toHaveBeenCalled();
    });

    it("in manual order, arranges from a folder tile's outer quarters and moves into its middle", async () => {
      const listing = [file("a.png"), folder("day 2"), file("c.png")];
      const { pane, deps } = setup(listing, {
        listFolder: vi.fn(async () => ({ entries: listing, order: MANUAL })),
        draggedPaths: () => ["lib:footage/a.png"],
      });
      await open(pane);
      const day = tileNamed(pane, "day 2");
      day.getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
      noteDragInFlight("lib:footage/a.png");

      day.dispatchEvent(entryDrag("dragover", 90));
      expect([day.classList.contains("drop-after"), day.classList.contains("drag-over")]).toEqual([true, false]);
      day.dispatchEvent(entryDrag("dragover", 50));
      expect([day.classList.contains("drop-after"), day.classList.contains("drag-over")]).toEqual([false, true]);
      day.dispatchEvent(entryDrag("drop", 50));
      noteDragInFlight(undefined);
      expect(deps.moveDropped).toHaveBeenCalledWith(expect.anything(), "lib:footage/day 2");
      expect(setLocalSort).not.toHaveBeenCalled();
    });
  });

  it("says why a folder couldn't be listed", async () => {
    const { pane } = setup([], { listFolder: vi.fn(async () => Promise.reject(new Error("Not found"))) });
    await open(pane);
    expect(pane.element.querySelector(".gallery-status")?.textContent).toBe("Not found");
    expect(tiles(pane)).toHaveLength(0);
  });

  // A tile's menu is its tree row's, on the tile it selects; the browser's
  // own would save the thumbnail as if it were the file.
  it("opens a tile's menu on the tile it selects, and the toolbar's around the tiles", async () => {
    const { pane, deps } = setup([file("frame.png"), file("notes.md")]);
    await open(pane);
    const onTile = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
    tileNamed(pane, "notes").dispatchEvent(onTile);
    expect(onTile.defaultPrevented).toBe(true);
    expect(tileNamed(pane, "notes").classList.contains("is-selected")).toBe(true);
    expect(deps.openMenu).toHaveBeenLastCalledWith(
      { x: 30, y: 40 },
      { entry: expect.objectContaining({ path: "lib:footage/notes.md" }), naming: expect.anything() },
    );
    expect(pane.element.querySelector(".file-preview")?.hasAttribute("hidden")).toBe(true);

    const around = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
    pane.element.querySelector(".gallery-canvas")?.dispatchEvent(around);
    expect(around.defaultPrevented).toBe(true);
    expect(deps.openMenu).toHaveBeenLastCalledWith({ x: 5, y: 6 });
  });

  // With extensions hidden, the field holds the name without one, and the
  // name handed back has it again.
  it("renames a tile in place, keeping the extension it hides", async () => {
    const { pane, deps } = setup([file("frame.png"), file("notes.md")]);
    await open(pane);
    const naming = namingOf(pane, deps, "frame");
    const submit = vi.fn();
    naming.rename("lib:footage/frame.png", submit);
    const field = fieldOf(pane) as HTMLInputElement;
    expect(field.value).toBe("frame");
    expect(document.activeElement).toBe(field);
    expect(field.closest<HTMLElement>(".gallery-tile")?.draggable).toBe(false);

    // A double-click in the field selects a word; it never opens the tile.
    field.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(deps.openEntry).not.toHaveBeenCalled();
    // The field keeps the browser's menu, for its text.
    const inField = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    field.dispatchEvent(inField);
    expect(inField.defaultPrevented).toBe(false);

    field.value = "still";
    press(field, "Enter");
    expect(submit).toHaveBeenCalledWith("still.png");
    expect(fieldOf(pane)).toBeNull();
    expect(tileNamed(pane, "frame").draggable).toBe(true);
    expect(document.activeElement).toBe(pane.element);

    naming.rename("lib:footage/notes.md", submit);
    press(fieldOf(pane) as HTMLInputElement, "Escape");
    expect(submit).toHaveBeenCalledTimes(1);
    expect(tileNamed(pane, "notes")).toBeDefined();
  });

  it("holds a refresh until the name being typed is in", async () => {
    const listFolder = vi.fn(async () => ({ entries: [file("a.png")], order: BY_NAME }));
    const { pane, deps } = setup([], { listFolder });
    await open(pane);
    namingOf(pane, deps, "a").rename("lib:footage/a.png", vi.fn());
    const field = fieldOf(pane) as HTMLInputElement;
    field.value = "b";

    listFolder.mockResolvedValue({ entries: [file("a.png"), file("c.png")], order: BY_NAME });
    pane.refresh();
    await settle();
    expect(fieldOf(pane)).toBe(field);
    expect(field.value).toBe("b");
    expect(tileNamed(pane, "c")).toBeUndefined();

    press(field, "Escape");
    await settle();
    expect(tileNamed(pane, "c")).toBeDefined();
  });

  // Folders lead, so a new file's stand-in follows the last folder and a new
  // folder's goes first. The count leaves it out until it is real.
  it("names a new entry on a stand-in tile among its kind", async () => {
    const { pane, deps } = setup([folder("day 1"), file("a.png")]);
    await open(pane);
    const naming = namingOf(pane, deps, "a");
    const submit = vi.fn();
    naming.create({ parentPath: "lib:footage", type: "file", kind: "table" }, submit);
    const field = fieldOf(pane) as HTMLInputElement;
    const standIn = field.closest<HTMLElement>(".gallery-tile");
    expect(field.placeholder).toBe("Table name");
    expect(standIn?.querySelector<HTMLElement>(".gallery-tile-icon")?.dataset.entryIcon).toBe("table");
    expect(standIn?.dataset.index).toBe("1");
    expect(deps.reportReadout).toHaveBeenLastCalledWith("1 folder · 1 file");

    // A press on the stand-in is no press on an entry.
    standIn?.click();
    expect(pane.element.querySelector(".is-selected")).toBeNull();

    field.value = "Shots";
    press(field, "Enter");
    expect(submit).toHaveBeenCalledWith("Shots");
    expect(fieldOf(pane)).toBeNull();
    expect(tiles(pane)).toHaveLength(2);

    naming.create({ parentPath: "lib:footage", type: "directory" }, submit);
    expect(fieldOf(pane)?.placeholder).toBe("Folder name");
    expect(fieldOf(pane)?.closest<HTMLElement>(".gallery-tile")?.dataset.index).toBe("0");
  });

  // What the toolbar's menu makes, which a right-click on the space around
  // the tiles opens, lands in the folder shown and is named on its tile.
  it("names a create from the space around the tiles in the folder shown, closing a preview", async () => {
    const { pane } = setup([folder("day 1"), file("frame.png")]);
    await open(pane);
    tileNamed(pane, "frame").click();
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    expect(preview.hidden).toBe(false);

    const target = pane.createTarget();
    expect(target).toEqual({ root: { library: "footage" }, node: null, top: "lib:footage", naming: expect.anything() });
    target?.naming?.create({ parentPath: "lib:footage", type: "file", kind: "note" }, vi.fn());
    expect(preview.hidden).toBe(true);
    expect(fieldOf(pane)?.placeholder).toBe("Note name");
    expect(document.activeElement).toBe(fieldOf(pane));

    await open(pane, "scenes");
    expect(pane.createTarget()).toEqual({ node: null, top: "scenes", naming: expect.anything() });
  });

  // As the tree opens a folder to show the row it adds there.
  it("steps into a folder tile to name what is made inside it", async () => {
    const { pane, deps } = setup([folder("day 1")]);
    await open(pane);
    const naming = namingOf(pane, deps, "day 1");
    naming.create({ parentPath: "lib:footage/day 1", type: "file", kind: "note" }, vi.fn());
    expect(deps.openFolder).toHaveBeenCalledWith("lib:footage/day 1");
    expect(fieldOf(pane)).toBeNull();

    await open(pane, "lib:footage/day 1");
    expect(fieldOf(pane)?.placeholder).toBe("Note name");

    // Asked for in a folder that never opens, it is dropped when another does.
    press(fieldOf(pane) as HTMLInputElement, "Escape");
    naming.create({ parentPath: "lib:footage/day 1/x", type: "file" }, vi.fn());
    await open(pane, "lib:footage/day 2");
    expect(fieldOf(pane)).toBeNull();
  });

  // A duplicate's copy is named the moment it exists, a moment before the
  // gallery's listing has it.
  it("lists again for a rename whose entry hasn't arrived, and drops one that never does", async () => {
    const listFolder = vi.fn(async () => ({ entries: [file("a.png")], order: BY_NAME }));
    const { pane, deps } = setup([], { listFolder });
    await open(pane);
    const naming = namingOf(pane, deps, "a");
    listFolder.mockResolvedValueOnce({ entries: [file("a.png"), file("a 2.png")], order: BY_NAME });
    naming.rename("lib:footage/a 2.png", vi.fn());
    await settle();
    expect(fieldOf(pane)?.value).toBe("a 2");
    expect(tileNamed(pane, "a").classList.contains("is-selected")).toBe(false);
    press(fieldOf(pane) as HTMLInputElement, "Escape");

    naming.rename("lib:footage/gone.png", vi.fn());
    await settle();
    expect(fieldOf(pane)).toBeNull();
  });

  it("commits the name being typed when the folder changes", async () => {
    const { pane, deps } = setup([file("a.png")]);
    await open(pane);
    const submit = vi.fn();
    namingOf(pane, deps, "a").rename("lib:footage/a.png", submit);
    (fieldOf(pane) as HTMLInputElement).value = "b";
    await open(pane, "lib:footage/day 2");
    expect(submit).toHaveBeenCalledWith("b.png");
  });

  // Every kind's ways to open sit in one ⋮ at its foot: a still's and a
  // page's ends its bottom bar, a clip's its player. Nothing lies over the
  // group's toolbar, which the backdrop dims.
  it("puts the previewed file's ⋮ at its foot, and nothing over the group's toolbar", async () => {
    const { pane } = setup([file("frame.png"), file("logo.svg"), file("take.mp4"), file("scene.md")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    for (const [name, place] of Object.entries({
      frame: ".file-preview-frame .media-hud-bar:last-child > .media-hud-more:last-child",
      logo: ".file-preview-frame .media-hud-bar:last-child > .media-hud-more:last-child",
      take: ".file-preview-frame .video-player-more",
      scene: ".file-preview-document .media-hud-bar > .media-hud-more:last-child",
    })) {
      tileNamed(pane, name).click();
      const mores = [...preview.querySelectorAll("[aria-label='More options']")];
      expect(
        mores.map((more) => more.matches(place)),
        name,
      ).toEqual([true]);
      expect(preview.querySelector(".floating-toolbar"), name).toBeNull();
      pane.dismissTransient?.();
    }
  });

  // The backdrop lies over the group's ⋮, which it dims: the rest of a
  // double-click on it presses nothing there, and a new run does.
  it("closes from the backdrop, the rest of its double-click pressing nothing beneath", async () => {
    const { pane } = setup([file("frame.png")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const beneath = document.createElement("button");
    const pressed = vi.fn();
    beneath.addEventListener("click", pressed);
    document.body.append(beneath);
    const press = (target: Element, type: string, detail: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail }));

    tileNamed(pane, "frame").click();
    press(preview, "mousedown", 1);
    press(preview, "click", 1);
    expect(preview.hidden).toBe(true);
    press(beneath, "mousedown", 2);
    press(beneath, "click", 2);
    press(beneath, "dblclick", 2);
    expect(pressed).not.toHaveBeenCalled();

    press(beneath, "mousedown", 1);
    press(beneath, "click", 1);
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  // A tile can lie under the preview's ⋮: the rest of a double-click on it
  // lands on the ⋮, opening no menu, and opens the tile.
  it("opens on a double-click begun on its tile, the rest of it landing on the ⋮", async () => {
    const { pane, deps } = setup([file("frame.png")]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const press = (target: Element, type: string, detail: number) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));

    press(tileNamed(pane, "frame"), "mousedown", 1);
    tileNamed(pane, "frame").click();
    const more = preview.querySelector(".media-hud-more") as HTMLButtonElement;
    press(more, "mousedown", 2);
    press(more, "click", 2);
    press(more, "dblclick", 2);
    expect(preview.hidden).toBe(false);
    expect(deps.contextMenu.open).not.toHaveBeenCalled();
    expect(deps.openEntry).toHaveBeenCalledTimes(1);
    expect(deps.openEntry).toHaveBeenCalledWith("lib:footage/frame.png", expect.anything(), undefined);
  });

  it("offers the previewed file's menu from its ⋮, keeping the preview", async () => {
    const { pane, deps } = setup([file("frame.png", { thumbnail: true })]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    tileNamed(pane, "frame").click();
    const button = preview.querySelector(".media-hud-more") as HTMLButtonElement;

    button.click();
    expect(deps.contextMenu.open).toHaveBeenCalledWith({
      menu: MEDIA_MENU,
      arg: { file: "lib:footage/frame.png", bookmark: "lib:footage/frame.png", context: "lib:footage" },
      anchor: button,
      align: "end",
      ariaLabel: "More options",
    });
    expect(deps.openMenu).not.toHaveBeenCalled();
    expect(deps.openEntry).not.toHaveBeenCalled();
    expect(preview.hidden).toBe(false);
  });

  // The image view's overlay, on two bars. The decoded picture has the last
  // word on its size.
  it("lays the image view's overlay over the previewed picture", async () => {
    const { pane, deps } = setup([
      file("frame.png", { size: 4_404_019, thumbnail: true, width: 100, height: 100 }),
      file("take.mp4", { size: 2048, thumbnail: true, width: 1920, height: 1080, duration: 12 }),
    ]);
    await open(pane);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const bars = () =>
      [...preview.querySelectorAll<HTMLElement>(".media-hud-bar")].map((bar) =>
        [...bar.children].map((cell) => cell.textContent).join(" | "),
      );

    tileNamed(pane, "frame").click();
    expect(bars()).toEqual(["100 × 100 (1:1) |  | ", "frame.png | "]);
    expect(preview.querySelector(".media-hud-bar:last-child > :last-child")?.matches(".media-hud-more")).toBe(true);
    // The scale it is shown at, at the right, once it is shown.
    const img = preview.querySelector("img") as HTMLImageElement;
    Object.defineProperty(img, "naturalWidth", { value: 3840 });
    Object.defineProperty(img, "naturalHeight", { value: 2160 });
    img.getBoundingClientRect = () => ({ left: 0, top: 0, width: 960, height: 540 }) as DOMRect;
    img.dispatchEvent(new Event("load"));
    expect(bars()).toEqual(["3840 × 2160 (16:9) |  | 25%", "frame.png | "]);

    pane.dismissTransient?.();
    tileNamed(pane, "take").click();
    // Dimensions and ratio as the video view writes them, the LOOK badge,
    // empty before any look is picked, and the scale once it is shown; along
    // the bottom, what the header read gives and the size the listing gives.
    // No name, and no length, which the pill shows.
    expect(deps.videoFormat).toHaveBeenCalledWith("lib:footage/take.mp4");
    await vi.waitFor(() => expect(bars()).toEqual(["1920 × 1080 (16:9) |  | ", "23.976 fps · H.264 · 8-bit | 2.0 KB"]));
  });
});

describe("a previewed note", () => {
  // In the space, so a note's links and pictures resolve from its folder.
  const inFolder = (name: string) => file(name, { path: `notes/${name}` });
  const previewOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview") as HTMLElement;
  const pageOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview-page") as HTMLElement;
  const click = (target: Element) => {
    const event = new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 });
    target.dispatchEvent(event);
    return event;
  };
  // A note in a folder with a picture after it, clicked open.
  async function previewed(name: string, overrides: Partial<GalleryPaneDeps> = {}) {
    const shown = setup([inFolder(name), inFolder("z.png")], overrides);
    await open(shown.pane, "notes");
    tileNamed(shown.pane, name.replace(/\.md$/, "")).click();
    await settle();
    return shown;
  }

  // Laid out at the preview's measure, the page is zoomed to the size shown so
  // its lines break at the same words, down to a floor below which it
  // rewraps rather than shrink past reading.
  it("zooms its page to the size shown, between a legible floor and full size", () => {
    expect(pageZoom(606, 646)).toBeCloseTo(0.938, 3);
    expect(pageZoom(300, 646)).toBe(0.75);
    expect(pageZoom(900, 900)).toBe(1);
  });

  // A double-click begun on the ⋮ is two presses of it, and opens nothing in
  // the gallery's place.
  it("shows below full size, and offers the note's menu from the ⋮ ending its bar", async () => {
    const { pane, deps } = await previewed("scene.md");
    const note = previewOf(pane).querySelector(".file-preview-document") as HTMLElement;
    const control = note.querySelector(".media-hud-bar > .media-hud-more") as HTMLButtonElement;
    expect(note.style.getPropertyValue("--page-scale")).toBe(String(PAGE_PREVIEW_SCALE));
    expect(control.getAttribute("aria-label")).toBe("More options");

    for (const [type, detail] of [
      ["mousedown", 1],
      ["click", 1],
      ["mousedown", 2],
      ["click", 2],
      ["dblclick", 2],
    ] as const) {
      control.dispatchEvent(new MouseEvent(type, { bubbles: true, detail }));
    }
    expect(deps.contextMenu.open).toHaveBeenCalledTimes(2);
    expect(deps.contextMenu.open).toHaveBeenCalledWith(
      expect.objectContaining({
        menu: PREVIEW_PAGE_MENU,
        arg: { file: "notes/scene.md", bookmark: "notes/scene.md", context: "" },
      }),
    );
    expect(deps.openEntry).not.toHaveBeenCalled();
    expect(previewOf(pane).hidden).toBe(false);
  });

  // The count is over what the editor would hold, frontmatter and title
  // lifted out, in the status bar's words.
  it("shows its reading view, titled, with its name and the status bar's count", async () => {
    const content = "---\ntags: [ada]\n---\n# Night watch\n\nAda climbs the **stairs**.\n";
    const { pane, deps } = await previewed("scene.md", { loadFile: vi.fn(async (path) => textFile(path, content)) });

    expect(previewOf(pane).hidden).toBe(false);
    expect(deps.loadFile).toHaveBeenCalledWith("notes/scene.md");
    const title = pageOf(pane).querySelector<HTMLInputElement>(".editor-title-input");
    expect([title?.value, title?.readOnly]).toEqual(["Night watch", true]);
    expect(pageOf(pane).querySelector("h1")).toBeNull();
    expect(pageOf(pane).querySelector(".editor-reading-content p")?.textContent).toBe("Ada climbs the stairs.");
    const bar = [...previewOf(pane).querySelectorAll(".media-hud-bar > *")].map((cell) => cell.textContent);
    expect(bar).toEqual(["scene.md", "4 words · 27 characters", ""]);
    expect(pane.inspector?.textContent).toContain("scene.md");
  });

  it("stays open for a click in the note, a picture in it included, and opens a space link here", async () => {
    const content = "# Lamp room\n\nSee [[keeper]].\n\n![plan](plan.png)\n";
    const { pane, deps } = await previewed("scene.md", {
      loadFile: vi.fn(async (path) => textFile(path, content)),
      readingResolvers: vi.fn(() => ({
        image: (href: string) => `/raw?path=${href}`,
        link: () => undefined,
        wikilink: () => "notes/keeper.md",
        wikilinkPending: () => false,
        hint: () => undefined,
      })),
    });

    click(pageOf(pane).querySelector("p") as HTMLElement);
    click(pageOf(pane).querySelector("img") as HTMLImageElement);
    expect(previewOf(pane).hidden).toBe(false);

    const followed = click(pageOf(pane).querySelector("a[data-space-path]") as HTMLAnchorElement);
    expect(followed.defaultPrevented).toBe(true);
    expect(deps.readingResolvers).toHaveBeenCalledWith("notes/scene.md");
    expect(deps.openPath).toHaveBeenCalledWith("notes/keeper.md", undefined);
  });

  // A double-click on a tile opens it: its first click opened the preview,
  // and the rest lands on the page. One begun in the open note is the text's.
  it("opens on a double-click begun on its tile, not on one begun in the open note", async () => {
    const press = (target: Element, detail: number) =>
      target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, detail }));
    const shown = setup([inFolder("scene.md")]);
    await open(shown.pane, "notes");
    press(tileNamed(shown.pane, "scene"), 1);
    tileNamed(shown.pane, "scene").click();
    press(pageOf(shown.pane), 2);
    pageOf(shown.pane).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(shown.deps.openEntry).toHaveBeenCalledTimes(1);

    const { pane, deps } = await previewed("scene.md");
    press(pageOf(pane), 1);
    press(pageOf(pane), 2);
    pageOf(pane).dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect(deps.openEntry).not.toHaveBeenCalled();
    click(previewOf(pane));
    expect(previewOf(pane).hidden).toBe(true);
  });

  // Stepped past and back while its first read is slow, the page fills
  // from the read it is showing for, never the stale one.
  it("steps between notes and pictures, filling a note from its latest read only", async () => {
    const reads: ((file: FileResponse) => void)[] = [];
    const loadFile = vi.fn(() => new Promise<FileResponse>((resolve) => reads.push(resolve)));
    const { pane } = setup([inFolder("a.png"), inFolder("b.md"), inFolder("c.png")], { loadFile });
    await open(pane, "notes");
    const arrow = (side: string) => previewOf(pane).querySelector(`.file-preview-nav.is-${side}`) as HTMLElement;

    tileNamed(pane, "a").click();
    arrow("next").click();
    expect(pageOf(pane)).not.toBeNull();
    arrow("next").click();
    expect(previewOf(pane).querySelector("img")?.getAttribute("src")).toBe("/raw?path=notes/c.png");
    arrow("prev").click();
    reads[0](textFile("notes/b.md", "# Old\n"));
    await settle();
    expect(pageOf(pane).textContent).toBe("");
    reads[1](textFile("notes/b.md", "# New\n"));
    await settle();
    expect(pageOf(pane).querySelector<HTMLInputElement>(".editor-title-input")?.value).toBe("New");
  });

  it("scrolls the note by key, the arrows still stepping", async () => {
    const { pane } = await previewed("a.md");
    const page = pageOf(pane);
    Object.defineProperty(page, "clientHeight", { value: 300 });
    Object.defineProperty(page, "scrollHeight", { value: 2000 });
    Object.defineProperty(page, "scrollTop", { value: 0, writable: true });

    press(pane.element, "ArrowDown");
    expect(page.scrollTop).toBe(40);
    press(pane.element, "PageDown");
    expect(page.scrollTop).toBe(300);
    press(pane.element, "End");
    expect(page.scrollTop).toBe(2000);
    press(pane.element, "Home");
    expect(page.scrollTop).toBe(0);
    press(pane.element, "ArrowRight");
    expect(previewOf(pane).querySelector("img")?.getAttribute("src")).toBe("/raw?path=notes/z.png");
  });

  it("says in the page why the note couldn't be read", async () => {
    const { pane } = await previewed("a.md", {
      loadFile: vi.fn(async () => {
        throw new Error("No file at notes/a.md");
      }),
    });
    expect(pageOf(pane).textContent).toBe("No file at notes/a.md");
  });

  // A refresh may move the previewed entry or take it away. It is nobody's
  // keypress, so closing leaves focus where it was.
  it("follows its entry through a refresh, and closes without taking focus once it is gone", async () => {
    let listing = [inFolder("b.md")];
    const { pane, deps } = setup([], { listFolder: vi.fn(async () => ({ entries: listing, order: BY_NAME })) });
    await open(pane, "notes");
    tileNamed(pane, "b").click();
    await settle();

    listing = [inFolder("a.png"), inFolder("b.md")];
    pane.refresh();
    await settle();
    press(pane.element, "Enter");
    expect(deps.openEntry).toHaveBeenLastCalledWith(
      "notes/b.md",
      { anchor: expect.any(HTMLElement), marked: true },
      undefined,
    );

    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    listing = [inFolder("a.png")];
    pane.refresh();
    await settle();
    expect(previewOf(pane).hidden).toBe(true);
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("a previewed Table", () => {
  // In a library, so what its path cells name is taken on trust.
  const takes = (path: string): TableFileResponse => ({
    kind: "table",
    path,
    revision: "r1",
    version: "1.0",
    name: "Takes",
    columns: [
      { id: "take", label: "Take", type: "text" },
      { id: "ref", label: "Ref", type: "path" },
    ],
    rows: [{ values: { take: "one", ref: "z.png" } }, { values: { take: "two", ref: "" } }],
  });
  const previewOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview") as HTMLElement;
  const pageOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview-page") as HTMLElement;
  async function previewed() {
    const shown = setup([file("takes.table.html"), file("z.png")], {
      loadFile: vi.fn(async (path: string): Promise<FileResponse> => takes(path)),
    });
    await open(shown.pane);
    tileNamed(shown.pane, "takes").click();
    await settle();
    return shown;
  }

  it("shows the Table on a note's page as its tab reads it, with its name and size on the bar", async () => {
    const { pane, deps } = await previewed();
    expect(previewOf(pane).hidden).toBe(false);
    expect(deps.loadFile).toHaveBeenCalledWith("lib:footage/takes.table.html");
    const frame = previewOf(pane).querySelector(".file-preview-document") as HTMLElement;
    expect(frame.style.getPropertyValue("--page-scale")).toBe(String(PAGE_PREVIEW_SCALE));
    expect(pageOf(pane).classList.contains("table-page")).toBe(true);
    expect(pageOf(pane).querySelector<HTMLInputElement>(".editor-title-input")?.value).toBe("Takes");
    expect([...pageOf(pane).querySelectorAll("tbody tr")].map((row) => row.firstElementChild?.textContent)).toEqual([
      "one",
      "two",
    ]);
    const bar = [...previewOf(pane).querySelectorAll(".media-hud-bar > *")].map((cell) => cell.textContent);
    expect(bar).toEqual(["takes.table.html", "2 columns · 2 rows", ""]);
  });

  it("stays open for a click on its page, opens a path cell's entry here, and steps on", async () => {
    const { pane, deps } = await previewed();
    pageOf(pane)
      .querySelector("td")
      ?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    expect(previewOf(pane).hidden).toBe(false);

    (pageOf(pane).querySelector(".path-field-entry") as HTMLButtonElement).click();
    expect(deps.openPath).toHaveBeenCalledWith("lib:footage/z.png", undefined);

    press(pane.element, "ArrowRight");
    expect(previewOf(pane).querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/z.png");
  });
});

describe("a previewed screenplay", () => {
  // A note, which Fountain never prints: reading view leaves it out.
  const script = "INT. CELLAR - NIGHT\n\nAda climbs. [[louder?]]";
  const previewOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview") as HTMLElement;
  const pageOf = (pane: GalleryPane) => pane.element.querySelector(".file-preview-page") as HTMLElement;

  it("shows the screenplay as its reading view does, with the status bar's count, and lets its editor go", async () => {
    const { pane, deps } = setup([file("act.fountain"), file("z.png")], {
      formats: testFormats(),
      loadFile: vi.fn(
        async (path: string): Promise<FileResponse> => ({
          kind: "text",
          path,
          revision: "r1",
          content: script,
          documentType: "screenplay",
          toolkits: [],
          classLinks: [],
          fields: [],
        }),
      ),
    });
    await open(pane);
    tileNamed(pane, "act").click();
    await settle();

    expect(deps.loadFile).toHaveBeenCalledWith("lib:footage/act.fountain");
    expect(pageOf(pane).classList.contains("editor-page")).toBe(true);
    const editor = pageOf(pane).querySelector(".cm-editor.fountain-editor") as HTMLElement;
    const view = EditorView.findFromDOM(editor) as EditorView;
    expect(view.state.readOnly).toBe(true);
    expect([...editor.querySelectorAll(".cm-line")].map((line) => line.textContent)).toEqual([
      "INT. CELLAR - NIGHT",
      "",
      "Ada climbs.",
    ]);
    const bar = [...previewOf(pane).querySelectorAll(".media-hud-bar > *")].map((cell) => cell.textContent);
    expect(bar).toEqual(["act.fountain", "7 words · 44 characters", ""]);

    const destroy = vi.spyOn(view, "destroy");
    press(pane.element, "ArrowRight");
    expect(previewOf(pane).querySelector("img")?.getAttribute("src")).toBe("/raw?path=lib:footage/z.png");
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
