// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SizeEntry } from "../../../src/protocol/sizePresets.ts";
import { setPresets } from "../../../web/core/presets.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { type NewCanvasOptions, openNewCanvasDialog } from "../../../web/services/newCanvasDialog.ts";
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

let pragma: SizeEntry[] = [FILM];

function listSpace(sizes: SizeEntry[] = [PRINT]): void {
  setPresets({ folders: [{ kind: "sizes", written: "sizes/", path: "sizes", sizes }] });
}

function open(overrides: Partial<NewCanvasOptions> = {}) {
  const create = vi.fn(async () => undefined);
  const manage = vi.fn();
  const closed = openNewCanvasDialog(createDialogService(document.body), {
    sources: () => presetSources("sizes", pragmaSizeRows(pragma)),
    size: { width: 1920, height: 1080 },
    startsInfinite: () => false,
    manage,
    create,
    ...overrides,
  });
  const panel = document.querySelector<HTMLElement>(".new-canvas-dialog") as HTMLElement;
  const q = <E extends Element = HTMLElement>(selector: string) => panel.querySelector<E>(selector) as E;
  const all = (selector: string) => [...panel.querySelectorAll<HTMLElement>(selector)];
  const button = (label: string) =>
    all("button").find((one) => one.textContent === label) as HTMLButtonElement | undefined;
  const type = (input: HTMLInputElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  };
  return {
    closed,
    create,
    manage,
    panel,
    name: q<HTMLInputElement>(".new-canvas-name"),
    width: q<HTMLInputElement>('input[aria-label="Width"]'),
    height: q<HTMLInputElement>('input[aria-label="Height"]'),
    search: q<HTMLInputElement>(".new-canvas-search-input"),
    type,
    button,
    nav: () =>
      all(".new-canvas-tables > *").map((row) =>
        row.classList.contains("new-canvas-source")
          ? `# ${row.textContent}`
          : `${row.textContent}${row.classList.contains("is-selected") ? " *" : ""}`,
      ),
    tiles: () =>
      all(".new-canvas-sizes > *").map((part) =>
        part.classList.contains("new-canvas-grid")
          ? [...part.querySelectorAll(".new-canvas-tile")].map(
              (tile) =>
                `${tile.querySelector(".new-canvas-tile-name")?.textContent} (${tile.querySelector(".new-canvas-tile-detail")?.textContent})${tile.classList.contains("is-selected") ? " *" : ""}`,
            )
          : part.textContent,
      ),
    tile: (name: string) =>
      all(".new-canvas-tile").find((tile) => tile.querySelector(".new-canvas-tile-name")?.textContent === name),
    table: (label: string) =>
      all(".new-canvas-table").find((row) => row.querySelector(".new-canvas-table-label")?.textContent === label),
    from: () => q(".new-canvas-from").textContent,
    ratio: () => q(".new-canvas-ratio").textContent,
    error: () => (q(".new-canvas-error").hidden ? undefined : q(".new-canvas-error").textContent),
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
      width: 2480,
      height: 3508,
      ppi: 300,
      infinite: false,
    });
  });

  it("drops the tile once a side is typed, keeping its digits alone, and makes the typed size", async () => {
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
    expect(dialog.create).toHaveBeenCalledWith({ name: "Banner", width: 1200, height: 3508, infinite: false });
  });

  it("makes a tile's canvas on a double click", async () => {
    const dialog = open();
    dialog.type(dialog.name, "Scope");
    dialog.tile("2K scope")?.dispatchEvent(new MouseEvent("dblclick"));
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({ name: "Scope", width: 2048, height: 858, infinite: false });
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
    expect(document.querySelector(".new-canvas-dialog")).not.toBeNull();
    expect(dialog.button("Create")?.disabled).toBe(false);
  });

  it("makes an infinite canvas at the size it starts at, the sizes put away", async () => {
    const dialog = open();
    dialog.button("Infinite")?.click();
    expect(
      [".new-canvas-picker", ".new-canvas-size", ".new-canvas-search", ".new-canvas-infinite"].map(dialog.shown),
    ).toEqual([false, false, false, true]);
    dialog.type(dialog.name, "Board");
    dialog.button("Create")?.click();
    await dialog.closed;
    expect(dialog.create).toHaveBeenCalledWith({ name: "Board", width: 1920, height: 1080, infinite: true });
  });

  it("starts in the mode its context last used once that arrives, unless one was picked meanwhile", async () => {
    let infinite = false;
    let arrive: () => void = () => undefined;
    const modeRead = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    const dialog = open({ startsInfinite: () => infinite, modeRead });
    expect(dialog.shown(".new-canvas-picker")).toBe(true);
    infinite = true;
    arrive();
    await vi.waitFor(() => expect(dialog.shown(".new-canvas-infinite")).toBe(true));

    document.body.replaceChildren();
    let late: () => void = () => undefined;
    const picked = open({ startsInfinite: () => infinite, modeRead: new Promise<void>((resolve) => (late = resolve)) });
    expect(picked.shown(".new-canvas-infinite")).toBe(true);
    picked.button("Fixed")?.click();
    late();
    await Promise.resolve();
    await Promise.resolve();
    expect(picked.shown(".new-canvas-picker")).toBe(true);
  });

  it("searches every Table, the matches under their source, Table and group", () => {
    const dialog = open();
    dialog.type(dialog.search, "a4");
    expect(dialog.tiles()).toEqual(["1 size", "This space › Print › Paper", ["A4 (2480 × 3508 @ 300 ppi)"]]);
    expect(dialog.nav().some((row) => row.endsWith(" *"))).toBe(false);
    dialog.type(dialog.search, "16:9");
    expect(dialog.tiles()).toEqual(["1 size", "Pragma › Broadcast and film › HD", ["1080p (1920 × 1080 · 16:9) *"]]);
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

  it("says where to add Tables when there are none, and Manage Sizes closes it for the Presets section", async () => {
    pragma = [];
    setPresets({ folders: [] });
    const dialog = open();
    expect(dialog.tiles()).toEqual(["No size Tables yet. Manage Sizes adds a folder of them."]);
    dialog.button("Manage Sizes")?.click();
    await dialog.closed;
    expect(dialog.manage).toHaveBeenCalled();
    expect(dialog.create).not.toHaveBeenCalled();
  });
});
