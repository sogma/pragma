// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpaceTreeNode } from "../../../src/protocol/api.ts";
import type { SizeEntry } from "../../../src/protocol/sizePresets.ts";
import { setPresets } from "../../../web/core/presets.ts";
import {
  type CanvasSizeOptions,
  type NewCanvasOptions,
  openCanvasSizeDialog,
  openNewCanvasDialog,
} from "../../../web/services/canvasSizeDialog.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { pragmaSizeRows, presetSources } from "../../../web/services/presetMenu.ts";

const PRINT: SizeEntry = {
  kind: "table",
  name: "Print.table.html",
  path: "sizes/Print.table.html",
  groups: [
    {
      name: "Paper",
      sizes: [
        { name: "A4", width: 2480, height: 3508, ppi: 300 },
        { name: "Letter", width: 2550, height: 3300, ppi: 300 },
      ],
    },
    { name: "", sizes: [{ name: "Square", width: 1080, height: 1080 }] },
  ],
};
const FILM: SizeEntry = {
  kind: "table",
  name: "Broadcast and film.table.html",
  path: "Broadcast and film.table.html",
  groups: [
    { name: "HD", sizes: [{ name: "1080p", width: 1920, height: 1080 }] },
    { name: "DCI", sizes: [{ name: "2K scope", width: 2048, height: 858 }] },
  ],
};

const directory = (path: string, children: SpaceTreeNode[] = []): SpaceTreeNode => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type: "directory",
  children,
});
// What the folder picker lists.
vi.mock("../../../web/core/spaceTree.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../web/core/spaceTree.ts")>()),
  getTree: () => [directory("posters", [directory("posters/spring")]), directory("reels")],
}));

let pragma: SizeEntry[] = [FILM];

function listSpace(sizes: SizeEntry[] = [PRINT]): void {
  setPresets({ folders: [{ kind: "sizes", written: "sizes/", path: "sizes", sizes }] });
}

function open(overrides: Partial<NewCanvasOptions> = {}) {
  const create = vi.fn(async () => undefined);
  const manage = vi.fn();
  const closed = openNewCanvasDialog(createDialogService(document.body), {
    folder: "posters/spring",
    sources: () => presetSources("sizes", pragmaSizeRows(pragma)),
    size: { width: 1920, height: 1080 },
    startsInfinite: () => false,
    manage,
    create,
    ...overrides,
  });
  return { closed, create, manage, ...parts() };
}

function parts() {
  const panel = document.querySelector<HTMLElement>(".size-dialog-panel") as HTMLElement;
  const q = <E extends Element = HTMLElement>(selector: string) => panel.querySelector<E>(selector) as E;
  const all = (selector: string) => [...panel.querySelectorAll<HTMLElement>(selector)];
  const button = (label: string) =>
    all("button").find((one) => one.textContent === label) as HTMLButtonElement | undefined;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  return {
    panel,
    name: q<HTMLInputElement>(".size-dialog-name"),
    width: q<HTMLInputElement>('input[aria-label="Width"]'),
    height: q<HTMLInputElement>('input[aria-label="Height"]'),
    search: q<HTMLInputElement>(".size-dialog-search-input"),
    type,
    button,
    nav: () =>
      all(".size-dialog-tables > *").map((row) =>
        row.classList.contains("size-dialog-source")
          ? `# ${row.textContent}`
          : `${row.textContent}${row.classList.contains("is-selected") ? " *" : ""}`,
      ),
    tiles: () =>
      all(".size-dialog-sizes > *").map((part) =>
        part.classList.contains("size-dialog-grid")
          ? [...part.querySelectorAll(".size-dialog-tile")].map(
              (tile) =>
                `${tile.querySelector(".size-dialog-tile-name")?.textContent} (${tile.querySelector(".size-dialog-tile-detail")?.textContent})${tile.classList.contains("is-selected") ? " *" : ""}`,
            )
          : part.textContent,
      ),
    tile: (name: string) =>
      all(".size-dialog-tile").find((tile) => tile.querySelector(".size-dialog-tile-name")?.textContent === name),
    table: (label: string) =>
      all(".size-dialog-table").find((row) => row.querySelector(".size-dialog-table-label")?.textContent === label),
    ppi: q<HTMLInputElement>('input[aria-label="Resolution"]'),
    lock: q<HTMLButtonElement>(".size-dialog-lock"),
    cell: (label: string) => q<HTMLButtonElement>(`[aria-label="Anchor ${label}"]`),
    change: () => q(".size-dialog-change").textContent,
    match: q<HTMLButtonElement>(".size-dialog-match"),
    selection: () => q(".size-dialog-selection").textContent,
    title: () => document.querySelector(".dialog-title")?.textContent,
    folder: q<HTMLButtonElement>(".folder-field"),
    pickFolder: async (path: string) => {
      q<HTMLButtonElement>(".folder-field").click();
      const row = await vi.waitFor(() => {
        const found = document.querySelector<HTMLElement>(`.tree-picker .node-label[data-path="${path}"]`);
        if (!found) throw new Error(`No row for ${path}.`);
        return found;
      });
      row.click();
    },
    from: () => q(".size-dialog-from").textContent,
    ratio: () => q(".size-dialog-ratio").textContent,
    error: () => (q(".size-dialog-error").hidden ? undefined : q(".size-dialog-error").textContent),
    shown: (selector: string) => !q(selector).hidden,
  };
}

beforeEach(() => {
  document.body.replaceChildren();
  pragma = [FILM];
  listSpace();
});
afterEach(() => setPresets({ folders: [] }));

describe("New Canvas", () => {
  it("starts on the folder it is handed, and makes the canvas in the one picked", async () => {
    const dialog = open();
    expect([dialog.title(), dialog.folder.textContent]).toEqual(["New Canvas", "posters/spring"]);
    const named = dialog.folder.getAttribute("aria-labelledby")?.split(" ") ?? [];
    expect(named.map((id) => document.getElementById(id)?.textContent)).toEqual(["Folder", "posters/spring"]);
    await dialog.pickFolder("reels");
    expect([dialog.folder.textContent, document.activeElement]).toEqual(["reels", dialog.folder]);
    dialog.type(dialog.name, "Poster");
    dialog.button("Create")?.click();
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({
      name: "Poster",
      folder: "reels",
      width: 1920,
      height: 1080,
      infinite: false,
    });
  });

  it("clears what the last folder refused once another is picked", async () => {
    const create = vi.fn(async () => {
      throw new Error("Poster.canvas.html already exists.");
    });
    const dialog = open({ name: "Poster", create });
    dialog.button("Create")?.click();
    await vi.waitFor(() => expect(dialog.error()).toBe("Poster.canvas.html already exists."));
    await dialog.pickFolder("reels");
    expect(dialog.error()).toBeUndefined();
  });

  it("goes to the mode the picked folder's canvases were last in, unless one was picked here", async () => {
    const startsInfinite = (folder: string) => folder === "reels";
    const dialog = open({ startsInfinite, modeRead: async () => undefined });
    expect(dialog.shown(".size-dialog-picker")).toBe(true);
    await dialog.pickFolder("reels");
    await vi.waitFor(() => expect(dialog.shown(".size-dialog-infinite")).toBe(true));
    dialog.button("Infinite")?.click();
    await dialog.pickFolder("posters");
    await Promise.resolve();
    await Promise.resolve();
    expect([dialog.folder.textContent, dialog.shown(".size-dialog-infinite")]).toEqual(["posters", true]);
  });

  it("starts on a name it is handed, selected so typing replaces it", () => {
    const { name } = open({ name: "sunset" });
    expect([name.value, name.selectionStart, name.selectionEnd]).toEqual(["sunset", 0, 6]);
    expect(document.activeElement).toBe(name);
  });

  it("lists each source's Tables, and opens on the one holding the size it starts at, that size picked", () => {
    const dialog = open();
    expect(dialog.nav()).toEqual(["# This space", "Print3", "# Pragma", "Broadcast and film2 *"]);
    expect(dialog.tiles()).toEqual(["HD", ["1080p (1920 × 1080 · 16:9) *"], "DCI", ["2K scope (2048 × 858 · 2.39:1)"]]);
    expect([dialog.width.value, dialog.height.value, dialog.ratio(), dialog.from()]).toEqual([
      "1920",
      "1080",
      "16:9",
      "Broadcast and film › HD › 1080p",
    ]);
    expect(document.activeElement).toBe(dialog.name);
  });

  it("opens on the first Table, nothing picked, for a size none holds", () => {
    const dialog = open({ size: { width: 640, height: 480 } });
    expect(dialog.nav()).toEqual(["# This space", "Print3 *", "# Pragma", "Broadcast and film2"]);
    expect(dialog.tiles()).toEqual([
      "Paper",
      ["A4 (2480 × 3508 @ 300 ppi)", "Letter (2550 × 3300 @ 300 ppi)"],
      "",
      ["Square (1080 × 1080 · 1:1)"],
    ]);
    expect(dialog.from()).toBe("Custom size");
  });

  it("makes the canvas named and sized as the tile picked, its resolution the tile's", async () => {
    const dialog = open();
    dialog.table("Print")?.click();
    dialog.tile("A4")?.click();
    expect([dialog.width.value, dialog.height.value, dialog.from()]).toEqual(["2480", "3508", "Print › Paper › A4"]);
    dialog.type(dialog.name, "  Poster ");
    dialog.button("Create")?.click();
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({
      name: "Poster",
      folder: "posters/spring",
      width: 2480,
      height: 3508,
      ppi: 300,
      infinite: false,
    });
  });

  it("drops the tile once a side is typed, keeping its digits alone and its resolution, and makes the typed size", async () => {
    const dialog = open();
    dialog.table("Print")?.click();
    dialog.tile("A4")?.click();
    dialog.type(dialog.width, "12a00");
    expect([dialog.width.value, dialog.from(), dialog.tile("A4")?.classList.contains("is-selected")]).toEqual([
      "1200",
      "Custom size",
      false,
    ]);
    dialog.type(dialog.name, "Banner");
    dialog.name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({
      name: "Banner",
      folder: "posters/spring",
      width: 1200,
      height: 3508,
      ppi: 300,
      infinite: false,
    });
  });

  it("makes a tile's canvas on a double click", async () => {
    const dialog = open();
    dialog.type(dialog.name, "Scope");
    dialog.tile("2K scope")?.dispatchEvent(new MouseEvent("dblclick"));
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({
      name: "Scope",
      folder: "posters/spring",
      width: 2048,
      height: 858,
      infinite: false,
    });
  });

  it("refuses no name and a side a canvas can't take, and shows a failed create, staying open", async () => {
    const create = vi.fn(async () => {
      throw new Error("Poster.canvas.html already exists");
    });
    const dialog = open({ create });
    dialog.button("Create")?.click();
    expect(dialog.error()).toBe("Enter a name.");
    expect(dialog.name.classList.contains("is-invalid")).toBe(true);

    dialog.type(dialog.name, "Poster");
    dialog.type(dialog.width, "8");
    dialog.button("Create")?.click();
    expect(dialog.error()).toBe("A side runs from 16 to 16000 pixels.");
    expect(dialog.width.classList.contains("is-invalid")).toBe(true);
    expect(create).not.toHaveBeenCalled();

    dialog.type(dialog.width, "800");
    dialog.button("Create")?.click();
    await vi.waitFor(() => expect(dialog.error()).toBe("Poster.canvas.html already exists"));
    expect(document.querySelector(".size-dialog-panel")).not.toBeNull();
    expect(dialog.button("Create")?.disabled).toBe(false);
  });

  it("makes an infinite canvas at the size it starts at, the sizes put away and the resolution kept", async () => {
    const dialog = open();
    dialog.button("Infinite")?.click();
    expect(
      [".size-dialog-picker", ".size-dialog-dims", ".size-dialog-search", ".size-dialog-infinite"].map(dialog.shown),
    ).toEqual([false, false, false, true]);
    expect(dialog.shown(".size-dialog-resolution")).toBe(true);
    dialog.type(dialog.name, "Board");
    dialog.button("Create")?.click();
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({
      name: "Board",
      folder: "posters/spring",
      width: 1920,
      height: 1080,
      infinite: true,
    });
  });

  it("starts in the mode its context last used once that arrives, unless one was picked meanwhile", async () => {
    let infinite = false;
    let arrive: () => void = () => undefined;
    const modeRead = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const dialog = open({ startsInfinite: () => infinite, modeRead: () => modeRead });
    expect(dialog.shown(".size-dialog-picker")).toBe(true);
    infinite = true;
    arrive();
    await vi.waitFor(() => expect(dialog.shown(".size-dialog-infinite")).toBe(true));

    document.body.replaceChildren();
    let late: () => void = () => undefined;
    const read = new Promise<void>((resolve) => (late = resolve));
    const picked = open({ startsInfinite: () => infinite, modeRead: () => read });
    expect(picked.shown(".size-dialog-infinite")).toBe(true);
    picked.button("Fixed")?.click();
    late();
    await Promise.resolve();
    await Promise.resolve();
    expect(picked.shown(".size-dialog-picker")).toBe(true);
  });

  it("searches every Table, the matches under their source, Table and group", () => {
    const dialog = open();
    dialog.type(dialog.search, "a4");
    expect(dialog.tiles()).toEqual(["1 size", "This space › Print › Paper", ["A4 (2480 × 3508 @ 300 ppi)"]]);
    expect(dialog.nav().some((row) => row.endsWith(" *"))).toBe(false);
    dialog.type(dialog.search, "16:9");
    expect(dialog.tiles()).toEqual(["1 size", "Pragma › Broadcast and film › HD", ["1080p (1920 × 1080 · 16:9) *"]]);
    dialog.type(dialog.search, "1:1");
    expect(dialog.tiles()).toEqual(["1 size", "This space › Print", ["Square (1080 × 1080 · 1:1)"]]);
    dialog.type(dialog.search, "zebra");
    expect(dialog.tiles()).toEqual(["No sizes match"]);
    dialog.table("Print")?.click();
    expect(dialog.search.value).toBe("");
    expect(dialog.nav()).toContain("Print3 *");
  });

  it("lists sizes arriving after it opened, picking the start size there until one is chosen", () => {
    pragma = [];
    const dialog = open();
    expect(dialog.nav()).toEqual(["# This space", "Print3 *"]);
    pragma = [FILM];
    listSpace();
    expect(dialog.nav()).toEqual(["# This space", "Print3", "# Pragma", "Broadcast and film2 *"]);
    expect(dialog.from()).toBe("Broadcast and film › HD › 1080p");

    dialog.table("Print")?.click();
    listSpace([PRINT]);
    expect(dialog.nav()).toContain("Print3 *");
  });

  it("says where to add Tables when there are none, and Manage Presets closes it for the Presets section", async () => {
    pragma = [];
    setPresets({ folders: [] });
    const dialog = open();
    expect(dialog.tiles()).toEqual(["No size Tables yet. Manage Presets adds a folder of them."]);
    dialog.button("Manage Presets")?.click();
    await dialog.closed;
    expect(dialog.manage).toHaveBeenCalled();
    expect(dialog.create).not.toHaveBeenCalled();
  });
});

function resize(overrides: Partial<CanvasSizeOptions> = {}) {
  const apply = vi.fn();
  const manage = vi.fn();
  const closed = openCanvasSizeDialog(createDialogService(document.body), {
    sources: () => presetSources("sizes", pragmaSizeRows(pragma)),
    manage,
    name: "Poster",
    size: { width: 1920, height: 1080 },
    infinite: false,
    anchor: [0.5, 0.5],
    apply,
    ...overrides,
  });
  return { closed, apply, manage, ...parts() };
}

describe("Canvas Size", () => {
  it("names the canvas, marks its size Current, and resizes it from the center by default", async () => {
    const dialog = resize();
    expect(dialog.title()).toBe("Canvas Size Poster");
    expect(dialog.panel.querySelector(".size-dialog-name")).toBeNull();
    expect(dialog.tile("1080p")?.querySelector(".size-dialog-current")?.textContent).toBe("Current");
    expect(dialog.change()).toBe("1920 × 1080, unchanged");
    expect(document.activeElement).toBe(dialog.width);

    dialog.tile("2K scope")?.click();
    expect(dialog.change()).toBe("1920 × 1080 → 2048 × 858");
    dialog.cell("top left").click();
    expect(dialog.cell("top left").getAttribute("aria-pressed")).toBe("true");
    dialog.button("Resize")?.click();
    await dialog.closed;
    expect(dialog.apply).toHaveBeenCalledWith({ width: 2048, height: 858, infinite: false, anchor: [0, 0] });
  });

  it("marks Current only at the canvas's resolution too", () => {
    const dialog = resize({ size: { width: 2480, height: 3508 }, ppi: 300 });
    expect(dialog.nav()).toContain("Print3 *");
    expect(dialog.tile("A4")?.classList.contains("is-selected")).toBe(true);
    expect(dialog.tile("A4")?.querySelector(".size-dialog-current")).not.toBeNull();
    expect(dialog.ppi.value).toBe("300");
  });

  it("keeps the ratio while locked, from the sides it had when locked", () => {
    const dialog = resize();
    dialog.lock.click();
    expect(dialog.lock.getAttribute("aria-pressed")).toBe("true");
    dialog.type(dialog.width, "9");
    dialog.type(dialog.width, "96");
    dialog.type(dialog.width, "960");
    expect(dialog.height.value).toBe("540");
    dialog.type(dialog.height, "1080");
    expect(dialog.width.value).toBe("1920");
    dialog.lock.click();
    dialog.type(dialog.width, "100");
    expect(dialog.height.value).toBe("1080");
  });

  it("sets and clears the resolution, refusing one past 2400", async () => {
    const dialog = resize({ ppi: 72 });
    dialog.type(dialog.ppi, "3000");
    dialog.button("Resize")?.click();
    expect(dialog.error()).toBe("A resolution runs from 1 to 2400 ppi.");
    dialog.type(dialog.ppi, "300");
    expect(dialog.change()).toBe("1920 × 1080, unchanged");
    dialog.type(dialog.ppi, "");
    dialog.button("Resize")?.click();
    await dialog.closed;
    expect(dialog.apply).toHaveBeenCalledWith({ width: 1920, height: 1080, infinite: false, anchor: [0.5, 0.5] });
  });

  it("matches the selected layer, moving every layer so it sits at the top left", async () => {
    const dialog = resize({ selection: { name: "Key art", box: { x: -40, y: -960, width: 2000, height: 3000 } } });
    expect(dialog.selection()).toBe("Key art · 2000 × 3000");
    dialog.match.click();
    expect([dialog.width.value, dialog.height.value, dialog.from()]).toEqual(["2000", "3000", "Key art"]);
    expect(dialog.match.getAttribute("aria-pressed")).toBe("true");
    expect(dialog.cell("center").getAttribute("aria-pressed")).toBe("false");
    expect(dialog.change()).toBe("1920 × 1080 → 2000 × 3000");
    dialog.button("Resize")?.click();
    await dialog.closed;
    expect(dialog.apply).toHaveBeenCalledWith({
      width: 2000,
      height: 3000,
      infinite: false,
      anchor: [0.5, 0.5],
      shift: { x: 40, y: 960 },
    });
  });

  it("drops the match once a side is typed or an anchor picked", () => {
    const dialog = resize({ selection: { name: "Key art", box: { x: 0, y: 0, width: 600, height: 600 } } });
    dialog.match.click();
    expect(dialog.change()).toBe("1920 × 1080 → 600 × 600");
    dialog.cell("bottom right").click();
    expect(dialog.match.getAttribute("aria-pressed")).toBe("false");
    expect(dialog.cell("bottom right").getAttribute("aria-pressed")).toBe("true");
    dialog.type(dialog.width, "800");
    expect(dialog.change()).toBe("1920 × 1080 → 800 × 600");
  });

  it("can't match a selection with no size of its own, or none", () => {
    const group = resize({ selection: { name: "Title" } });
    expect([group.match.disabled, group.selection()]).toEqual([true, "Title has no size of its own"]);
    document.body.replaceChildren();
    const none = resize();
    expect([none.match.disabled, none.selection()]).toEqual([true, "No layer selected"]);
  });

  it("makes a fixed canvas infinite, and an infinite one's resolution changes alone", async () => {
    const fixed = resize({ follows: { width: 2000, height: 3000 } });
    fixed.button("Infinite")?.click();
    expect(fixed.panel.querySelector(".size-dialog-infinite-note")?.textContent).toBe(
      "An infinite canvas has no fixed size: this one would follow its layers, 2000\u00a0×\u00a03000 now, and grow as you place more.",
    );
    expect(fixed.shown(".size-dialog-anchor-row")).toBe(false);
    fixed.button("Make Infinite")?.click();
    await fixed.closed;
    expect(fixed.apply).toHaveBeenCalledWith({ width: 1920, height: 1080, infinite: true, anchor: [0.5, 0.5] });

    const infinite = resize({ infinite: true, follows: { width: 2000, height: 3000 } });
    expect(infinite.shown(".size-dialog-infinite")).toBe(true);
    infinite.type(infinite.ppi, "150");
    infinite.button("Apply")?.click();
    await infinite.closed;
    expect(infinite.apply).toHaveBeenCalledWith({
      width: 1920,
      height: 1080,
      ppi: 150,
      infinite: true,
      anchor: [0.5, 0.5],
    });
  });

  it("gives an infinite canvas a size, anchored", async () => {
    const dialog = resize({ infinite: true });
    expect(dialog.tile("1080p")?.querySelector(".size-dialog-current")).toBeNull();
    dialog.button("Fixed")?.click();
    dialog.type(dialog.height, "1200");
    dialog.cell("bottom center").click();
    dialog.button("Resize")?.click();
    await dialog.closed;
    expect(dialog.apply).toHaveBeenCalledWith({ width: 1920, height: 1200, infinite: false, anchor: [0.5, 1] });
  });
});
