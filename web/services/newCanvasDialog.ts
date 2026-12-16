// New Canvas: the canvas's name, then its size, picked from the size Tables
// the space lists and Pragma's own (docs/protocol.md's Sizes) or typed, or
// Infinite. Each tile draws its size's proportions; the Tables are the
// presets' order, the space's first and Pragma's last.
import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import type { SizeGroup, SizePreset } from "../../src/protocol/sizePresets.ts";
import type { EntryIcon } from "../core/paths.ts";
import { onPresetsChanged } from "../core/presets.ts";
import { MAX_CANVAS_SIDE, MIN_CANVAS_SIDE } from "../lib/canvasSides.ts";
import { createEntryIcon, el } from "../lib/dom.ts";
import { createSegmented } from "../lib/segmented.ts";
import type { DialogService } from "./dialog.ts";
import { type PresetRow, type PresetSource, sizeDetail } from "./presetMenu.ts";

/** What Create makes: a canvas of this size, or an infinite one starting
 * at it. */
export interface NewCanvasChoice {
  name: string;
  width: number;
  height: number;
  ppi?: number;
  infinite: boolean;
}

export interface NewCanvasOptions {
  /** The size sources, read again whenever the presets change. */
  sources(): PresetSource[];
  /** The size the fields start at. */
  size: { width: number; height: number };
  /** Whether a canvas made here starts Infinite, as far as that's known. */
  startsInfinite(): boolean;
  /** Settles once `startsInfinite` has its answer: the mode switches to it
   * unless one was picked meanwhile. */
  modeRead?: Promise<unknown>;
  /** Manage Sizes: the Presets section, opened at Sizes. */
  manage(): void;
  /** Makes the canvas. The dialog stays open while it runs, and a throw
   * shows its message there. */
  create(choice: NewCanvasChoice): Promise<void>;
}

type Mode = "fixed" | "infinite";

// One size Table, as the left column lists it.
interface SizeTable {
  key: string;
  label: string;
  groups: readonly SizeGroup[];
}

interface SourceTables {
  label: string;
  mark: EntryIcon;
  tables: SizeTable[];
}

// A size as a tile shows it, and where it sits.
interface SizeTile {
  id: string;
  size: SizePreset;
  table: SizeTable;
  group: string;
}

/** Every size Table the sources hold, each source's under its heading: one
 * in a folder named by the folders it sits in, a source's listed folder too
 * when it lists several. A folder this computer can't find holds none. */
export function sizeTablesOf(sources: readonly PresetSource[]): SourceTables[] {
  return sources.flatMap((source) => {
    const tables: SizeTable[] = [];
    const walk = (rows: readonly PresetRow[], within: readonly string[]) => {
      for (const row of rows) {
        if (row.rows) walk(row.rows, [...within, row.label]);
        else if (row.groups?.length) {
          tables.push({
            key: `${source.key}|${row.path}`,
            label: [...within, row.label].join(" › "),
            groups: row.groups,
          });
        }
      }
    };
    for (const folder of source.folders) {
      if (folder.missing) continue;
      walk(folder.rows, source.folders.length > 1 && folder.label ? [folder.label] : []);
    }
    return tables.length > 0 ? [{ label: source.label, mark: source.mark, tables }] : [];
  });
}

const tilesOf = (table: SizeTable): SizeTile[][] =>
  table.groups.map((group, groupIndex) =>
    group.sizes.map((size, sizeIndex) => ({
      id: `${table.key}|${groupIndex}|${sizeIndex}`,
      size,
      table,
      group: group.name,
    })),
  );

// What the size line says a picked tile is.
const fromLabel = (tile: SizeTile) => [tile.table.label, tile.group, tile.size.name].filter(Boolean).join(" › ");

const SVG = "http://www.w3.org/2000/svg";

function svgChild(parent: SVGElement, tag: string, attributes: Record<string, string | number>): void {
  const child = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) child.setAttribute(name, String(value));
  parent.append(child);
}

const tenth = (value: number) => Math.round(value * 10) / 10;

/** A size's picture: a photo frame at its proportions fitted in 76 by 56,
 * with a sun and a ridge that stretch with it. */
export function sizePicture(width: number, height: number): SVGSVGElement {
  const scale = Math.min(76 / width, 56 / height);
  const w = Math.max(8, Math.round(width * scale));
  const h = Math.max(8, Math.round(height * scale));
  const svg = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({
    width: w,
    height: h,
    viewBox: `0 0 ${w} ${h}`,
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 1.5,
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
    "aria-hidden": "true",
  }))
    svg.setAttribute(name, String(value));
  svgChild(svg, "rect", { x: 0.75, y: 0.75, width: w - 1.5, height: h - 1.5, rx: 2 });
  const ridge = [
    [1.5, h * 0.8],
    [w * 0.32, h * 0.46],
    [w * 0.52, h * 0.7],
    [w * 0.68, h * 0.55],
    [w - 1.5, h * 0.8],
  ];
  svgChild(svg, "polyline", { points: ridge.map(([x, y]) => `${tenth(x)},${tenth(y)}`).join(" ") });
  svgChild(svg, "circle", { cx: tenth(w * 0.74), cy: tenth(h * 0.28), r: tenth(Math.max(1.5, Math.min(w, h) * 0.1)) });
  return svg;
}

// A side as typed: digits alone, at most five of them.
const sideText = (typed: string) => typed.replace(/\D/g, "").slice(0, 5);

/** Opens New Canvas; resolves once it has closed, made or cancelled. */
export function openNewCanvasDialog(dialog: DialogService, options: NewCanvasOptions): Promise<void> {
  let mode: Mode = options.startsInfinite() ? "infinite" : "fixed";
  let modePicked = false;
  let sources = sizeTablesOf(options.sources());
  let tableKey: string | undefined;
  let picked: SizeTile | undefined;
  // Once a size is chosen or typed, the Tables arriving later move nothing.
  let touched = false;

  const content = el("div", "new-canvas");
  const body = el("div", "dialog-body new-canvas-body");

  const nameField = el("label", "dialog-field");
  const name = el("input", "form-input dialog-input new-canvas-name");
  name.type = "text";
  name.placeholder = "Canvas name";
  name.spellcheck = false;
  nameField.append(el("span", "dialog-field-label", "Name"), name);

  const modes = createSegmented<Mode>(
    "Canvas mode",
    [
      { value: "fixed", label: "Fixed", className: "new-canvas-fixed" },
      { value: "infinite", label: "Infinite", className: "new-canvas-infinite-mode" },
    ],
    (value) => {
      modePicked = true;
      setMode(value);
    },
  );
  modes.element.classList.add("new-canvas-mode");
  const searchField = el("label", "new-canvas-search");
  const search = el("input", "form-input new-canvas-search-input");
  search.type = "text";
  search.placeholder = "Search sizes";
  search.setAttribute("aria-label", "Search sizes");
  searchField.append(el("span", "new-canvas-search-icon"), search);
  const bar = el("div", "new-canvas-bar");
  bar.append(modes.element, searchField);

  const nav = el("nav", "new-canvas-tables");
  nav.setAttribute("aria-label", "Size Tables");
  const sizes = el("div", "new-canvas-sizes");
  const picker = el("div", "new-canvas-picker");
  picker.append(nav, sizes);

  const sideInput = (label: string) => {
    const input = el("input", "form-input new-canvas-side");
    input.type = "text";
    input.inputMode = "numeric";
    input.setAttribute("aria-label", label);
    return input;
  };
  const width = sideInput("Width");
  const height = sideInput("Height");
  width.value = String(options.size.width);
  height.value = String(options.size.height);
  const ratio = el("span", "caption new-canvas-ratio");
  const from = el("span", "caption new-canvas-from");
  const sizeLine = el("div", "new-canvas-size");
  sizeLine.append(
    el("span", "dialog-field-label", "Size"),
    width,
    el("span", "new-canvas-unit", "×"),
    height,
    el("span", "new-canvas-unit", "px"),
    ratio,
    from,
  );

  const infinitePanel = el("div", "new-canvas-infinite");
  infinitePanel.append(
    el(
      "p",
      "new-canvas-infinite-note",
      "An infinite canvas has no fixed size. It grows to fit its layers as you place them.",
    ),
  );

  const error = el("p", "new-canvas-error");
  error.hidden = true;
  body.append(nameField, bar, picker, sizeLine, infinitePanel, error);

  const actions = el("div", "dialog-actions new-canvas-actions");
  const manage = el("button", "new-canvas-manage");
  manage.type = "button";
  manage.append(el("span", "new-canvas-manage-icon"), "Manage Sizes");
  const cancel = el("button", "btn btn-large", "Cancel");
  cancel.type = "button";
  const create = el("button", "btn btn-large primary dialog-primary", "Create");
  create.type = "button";
  actions.append(manage, el("span", "new-canvas-spacer"), cancel, create);
  content.append(body, actions);

  const allTiles = () => sources.flatMap((source) => source.tables.flatMap((table) => tilesOf(table).flat()));
  const shownTable = () =>
    sources.flatMap((source) => source.tables).find((table) => table.key === tableKey) ?? sources[0]?.tables[0];

  // The Table holding the size the fields start at, that size picked; else
  // the first Table.
  function startAt(): void {
    const w = Number(width.value);
    const h = Number(height.value);
    picked = allTiles().find((tile) => tile.size.width === w && tile.size.height === h && !tile.size.ppi);
    tableKey = picked?.table.key ?? sources[0]?.tables[0]?.key;
  }

  function setMode(next: Mode): void {
    mode = next;
    modes.select(mode);
    const fixed = mode === "fixed";
    searchField.hidden = !fixed;
    picker.hidden = !fixed;
    sizeLine.hidden = !fixed;
    infinitePanel.hidden = fixed;
    showError("");
  }

  function drawNav(): void {
    const query = search.value.trim();
    nav.replaceChildren(
      ...sources.flatMap((source) => {
        const heading = el("div", "new-canvas-source");
        heading.append(createEntryIcon(source.mark), el("span", "new-canvas-source-label", source.label));
        const rows = source.tables.map((table) => {
          const row = el("button", "new-canvas-table");
          row.type = "button";
          const current = !query && table.key === shownTable()?.key;
          row.classList.toggle("is-selected", current);
          if (current) row.setAttribute("aria-current", "true");
          const count = table.groups.reduce((total, group) => total + group.sizes.length, 0);
          row.append(
            el("span", "new-canvas-table-icon"),
            el("span", "new-canvas-table-label", table.label),
            el("span", "new-canvas-table-count", String(count)),
          );
          row.addEventListener("click", () => {
            touched = true;
            tableKey = table.key;
            search.value = "";
            draw();
          });
          return row;
        });
        return [heading, ...rows];
      }),
    );
  }

  function tileButton(tile: SizeTile): HTMLButtonElement {
    const button = el("button", "new-canvas-tile");
    button.type = "button";
    button.dataset.tile = tile.id;
    const picture = el("span", "new-canvas-tile-picture");
    picture.append(sizePicture(tile.size.width, tile.size.height));
    const words = el("span", "new-canvas-tile-words");
    words.append(
      el("span", "new-canvas-tile-name", tile.size.name),
      el("span", "new-canvas-tile-detail", sizeDetail(tile.size)),
    );
    button.append(picture, words);
    button.addEventListener("click", () => pick(tile));
    button.addEventListener("dblclick", () => {
      pick(tile);
      void submit();
    });
    return button;
  }

  const grid = (tiles: readonly SizeTile[]) => {
    const element = el("div", "new-canvas-grid");
    element.append(...tiles.map(tileButton));
    return element;
  };

  function drawSizes(): void {
    const query = search.value.trim().toLocaleLowerCase();
    const shown: HTMLElement[] = [];
    if (query) {
      let count = 0;
      const found: HTMLElement[] = [];
      for (const source of sources) {
        for (const table of source.tables) {
          for (const tiles of tilesOf(table)) {
            const where = [source.label, table.label, tiles[0]?.group].filter(Boolean).join(" › ");
            const hits = tiles.filter((tile) =>
              `${tile.size.name} ${sizeDetail(tile.size)} ${where}`.toLocaleLowerCase().includes(query),
            );
            if (hits.length === 0) continue;
            count += hits.length;
            found.push(el("div", "new-canvas-group", where), grid(hits));
          }
        }
      }
      shown.push(
        el("div", "new-canvas-matches", count ? `${count} ${count === 1 ? "size" : "sizes"}` : "No sizes match"),
        ...found,
      );
    } else {
      const table = shownTable();
      if (!table) shown.push(el("p", "new-canvas-empty", "No size Tables yet. Manage Sizes adds a folder of them."));
      for (const tiles of table ? tilesOf(table) : []) {
        const group = tiles[0]?.group;
        shown.push(group ? el("div", "new-canvas-group", group) : el("div", "new-canvas-group-gap"), grid(tiles));
      }
    }
    sizes.replaceChildren(...shown);
    drawPicked();
  }

  // The ring on the picked tile, and what the size line says of the size.
  function drawPicked(): void {
    for (const tile of sizes.querySelectorAll<HTMLElement>(".new-canvas-tile")) {
      const on = tile.dataset.tile === picked?.id;
      tile.classList.toggle("is-selected", on);
      tile.setAttribute("aria-pressed", String(on));
    }
    const w = Number(width.value);
    const h = Number(height.value);
    ratio.textContent = formatAspectRatio(w, h);
    from.textContent = picked ? fromLabel(picked) : "Custom size";
  }

  function draw(): void {
    drawNav();
    drawSizes();
  }

  function pick(tile: SizeTile): void {
    touched = true;
    picked = tile;
    width.value = String(tile.size.width);
    height.value = String(tile.size.height);
    for (const input of [width, height]) input.classList.remove("is-invalid");
    showError("");
    drawPicked();
  }

  function showError(message: string): void {
    error.textContent = message;
    error.hidden = !message;
  }

  for (const input of [width, height]) {
    input.addEventListener("input", () => {
      touched = true;
      input.value = sideText(input.value);
      input.classList.remove("is-invalid");
      picked = undefined;
      showError("");
      drawPicked();
    });
  }
  name.addEventListener("input", () => {
    name.classList.remove("is-invalid");
    showError("");
  });
  search.addEventListener("input", draw);
  for (const input of [name, width, height]) {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || create.disabled) return;
      event.preventDefault();
      void submit();
    });
  }

  // A side a canvas can't take is refused with the range it can.
  function chosen(): NewCanvasChoice | undefined {
    const typed = name.value.trim();
    if (!typed) {
      name.classList.add("is-invalid");
      showError("Enter a name.");
      name.focus();
      return undefined;
    }
    const w = Number(width.value);
    const h = Number(height.value);
    const fits = (side: number) => side >= MIN_CANVAS_SIDE && side <= MAX_CANVAS_SIDE;
    if (mode === "fixed" && !(fits(w) && fits(h))) {
      if (!fits(w)) width.classList.add("is-invalid");
      if (!fits(h)) height.classList.add("is-invalid");
      showError(`A side runs from ${MIN_CANVAS_SIDE} to ${MAX_CANVAS_SIDE} pixels.`);
      return undefined;
    }
    const size = fits(w) && fits(h) ? { width: w, height: h } : options.size;
    const ppi = mode === "fixed" ? picked?.size.ppi : undefined;
    return { name: typed, ...size, ...(ppi ? { ppi } : {}), infinite: mode === "infinite" };
  }

  let handle: ReturnType<DialogService["open"]> | undefined;
  async function submit(): Promise<void> {
    const choice = chosen();
    if (!choice || !handle) return;
    create.disabled = true;
    cancel.disabled = true;
    try {
      await options.create(choice);
      handle.close();
    } catch (failed) {
      showError(failed instanceof Error ? failed.message : "Couldn't make the canvas.");
    } finally {
      create.disabled = false;
      cancel.disabled = false;
    }
  }

  create.addEventListener("click", () => void submit());
  cancel.addEventListener("click", () => handle?.close());
  manage.addEventListener("click", () => {
    handle?.close();
    options.manage();
  });

  startAt();
  setMode(mode);
  draw();
  handle = dialog.open({
    title: "New Canvas",
    icon: { glyph: "canvas" },
    content,
    className: "dialog-wide new-canvas-dialog",
    initialFocus: name,
  });
  const stop = onPresetsChanged(() => {
    sources = sizeTablesOf(options.sources());
    if (!touched) startAt();
    draw();
  });
  void options.modeRead?.then(() => {
    if (!modePicked) setMode(options.startsInfinite() ? "infinite" : "fixed");
  });
  void handle.closed.then(stop);
  return handle.closed;
}
