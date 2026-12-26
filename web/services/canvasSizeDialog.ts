// New Canvas and Canvas Size, one dialog: a size picked from the size Tables
// the space lists and Pragma's own (docs/protocol.md's Sizes) or typed, with
// its resolution, or Infinite. Each tile draws its size's proportions; the
// space's Tables come first, in the presets' order, and Pragma's last. New
// Canvas asks for a name and a folder too, Canvas Size where the layers stay.
import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import type { SizeGroup, SizePreset } from "../../src/protocol/sizePresets.ts";
import type { EntryIcon } from "../core/paths.ts";
import { onPresetsChanged } from "../core/presets.ts";
import { MAX_CANVAS_PPI, MAX_CANVAS_SIDE, MIN_CANVAS_SIDE } from "../lib/canvasSides.ts";
import { dialogActions, dialogButton } from "../lib/dialogParts.ts";
import { createEntryIcon, el } from "../lib/dom.ts";
import { createSegmented } from "../lib/segmented.ts";
import type { DialogService } from "./dialog.ts";
import { type PresetRow, type PresetSource, sizeDetail } from "./presetMenu.ts";
import { createFolderField, spaceRow } from "./treePicker.ts";

interface Size {
  width: number;
  height: number;
}

/** A canvas of this size, or an infinite one starting at it. */
export interface SizeChoice extends Size {
  ppi?: number;
  infinite: boolean;
}

export interface NewCanvasChoice extends SizeChoice {
  name: string;
  /** The folder of the space picked. */
  folder: string;
}

/** Where the layers stay as the size changes, as a share of each side. */
export type Anchor = readonly [number, number];

/** A size for a canvas that exists: its layers move by `shift` when it is
 * given, else by the anchor's share of the change. */
export interface CanvasSizeChoice extends SizeChoice {
  anchor: Anchor;
  shift?: { x: number; y: number };
}

interface SizeDialogOptions {
  /** The size sources, read again whenever the presets change. */
  sources(): PresetSource[];
  /** Manage Presets: the Presets section, opened at Sizes. */
  manage(): void;
}

export interface NewCanvasOptions extends SizeDialogOptions {
  /** The folder of the space the Folder field starts on. */
  folder: string;
  /** The name it starts with, selected so typing replaces it. */
  name?: string;
  /** The size the fields start at. */
  size: Size;
  /** Whether a canvas made in `folder` starts Infinite, as far as that's
   * known. */
  startsInfinite(folder: string): boolean;
  /** Settles once `startsInfinite` has its answer for `folder`: the mode
   * switches to it unless one was picked meanwhile. */
  modeRead?(folder: string): Promise<unknown>;
  /** Makes the canvas. The dialog stays open while it runs, and a throw
   * shows its message there. */
  create(choice: NewCanvasChoice): Promise<void>;
}

/** The selected layer, which Match Selection sizes the canvas to. A layer
 * with no size of its own, such as a group, has no box. */
export interface SelectedLayer {
  name: string;
  box?: { x: number; y: number; width: number; height: number };
}

export interface CanvasSizeOptions extends SizeDialogOptions {
  /** The canvas's name, beside the title. */
  name: string;
  size: Size;
  ppi?: number;
  infinite: boolean;
  /** What the layers draw, the size the canvas takes as Infinite. */
  follows?: Size;
  anchor: Anchor;
  selection?: SelectedLayer;
  apply(choice: CanvasSizeChoice): void | Promise<void>;
}

type Setup = ({ kind: "new" } & NewCanvasOptions) | ({ kind: "resize" } & CanvasSizeOptions);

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
function sizeTablesOf(sources: readonly PresetSource[]): SourceTables[] {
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
function sizePicture(width: number, height: number): SVGSVGElement {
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

// A number as typed: digits alone, at most `length` of them.
const digits = (typed: string, length: number) => typed.replace(/\D/g, "").slice(0, length);

const fits = (side: number) => side >= MIN_CANVAS_SIDE && side <= MAX_CANVAS_SIDE;

const ANCHOR_ROWS = ["top", "middle", "bottom"];
const ANCHOR_COLUMNS = ["left", "center", "right"];
const anchorName = ([x, y]: Anchor) =>
  x === 0.5 && y === 0.5 ? "center" : `${ANCHOR_ROWS[y * 2]} ${ANCHOR_COLUMNS[x * 2]}`;

// The anchor preview's box, which the canvas now and after are fitted in.
const PREVIEW = { width: 150, height: 60 };

/** Opens New Canvas; resolves once it has closed, made or cancelled. */
export function openNewCanvasDialog(dialog: DialogService, options: NewCanvasOptions): Promise<void> {
  return openSizeDialog(dialog, { kind: "new", ...options });
}

/** Opens Canvas Size for a canvas that exists; resolves once it has closed. */
export function openCanvasSizeDialog(dialog: DialogService, options: CanvasSizeOptions): Promise<void> {
  return openSizeDialog(dialog, { kind: "resize", ...options });
}

function openSizeDialog(dialog: DialogService, setup: Setup): Promise<void> {
  const resizing = setup.kind === "resize" ? setup : undefined;
  const infinite = setup.kind === "resize" ? setup.infinite : setup.startsInfinite(setup.folder);
  let mode: Mode = infinite ? "infinite" : "fixed";
  let modePicked = false;
  let sources = sizeTablesOf(setup.sources());
  let tableKey: string | undefined;
  let picked: SizeTile | undefined;
  // Once a size is chosen or typed, the Tables arriving later move nothing.
  let touched = false;
  // The lock keeps the ratio the sides had when it was turned on, or that a
  // pick then gave them: one taken afresh at each keystroke would drift.
  let locked = false;
  let ratioKept = 0;
  let anchor: Anchor = resizing?.anchor ?? [0.5, 0.5];
  let matched = false;

  const content = el("div", resizing ? "size-dialog size-dialog-resize" : "size-dialog");
  const body = el("div", "dialog-body size-dialog-body");

  const name = el("input", "form-input dialog-input size-dialog-name");
  name.type = "text";
  name.placeholder = "Canvas name";
  if (setup.kind === "new" && setup.name) name.value = setup.name;
  name.spellcheck = false;
  const nameField = el("label", "dialog-field");
  nameField.append(el("span", "dialog-field-label", "Name"), name);
  const place =
    setup.kind === "new"
      ? createFolderField({
          value: setup.folder,
          roots: async () => [spaceRow()],
          label: "Choose a folder",
          onPick: () => {
            showError("");
            followFolder();
          },
        })
      : undefined;
  const nameLine = el("div", "dialog-field-line size-dialog-place");
  nameLine.append(nameField);
  if (place) {
    // The button shows its value, which a label around it would replace as
    // its name: the two name it together.
    const label = el("span", "dialog-field-label", "Folder");
    label.id = "size-dialog-folder-label";
    place.element.id = "size-dialog-folder";
    place.element.setAttribute("aria-labelledby", `${label.id} ${place.element.id}`);
    const folderField = el("div", "dialog-field");
    folderField.append(label, place.element);
    nameLine.append(folderField);
  }

  const modes = createSegmented<Mode>(
    "Canvas mode",
    [
      { value: "fixed", label: "Fixed", className: "size-dialog-fixed" },
      { value: "infinite", label: "Infinite", className: "size-dialog-infinite-mode" },
    ],
    (value) => {
      modePicked = true;
      setMode(value);
    },
  );
  modes.element.classList.add("size-dialog-mode");
  const searchField = el("label", "size-dialog-search");
  const search = el("input", "form-input size-dialog-search-input");
  search.type = "text";
  search.placeholder = "Search sizes";
  search.setAttribute("aria-label", "Search sizes");
  searchField.append(el("span", "size-dialog-search-icon"), search);
  const bar = el("div", "size-dialog-bar");
  bar.append(modes.element, searchField);

  const nav = el("nav", "size-dialog-tables");
  nav.setAttribute("aria-label", "Size Tables");
  const sizes = el("div", "size-dialog-sizes");
  const picker = el("div", "size-dialog-picker");
  picker.append(nav, sizes);

  const numberInput = (label: string, className: string) => {
    const input = el("input", `form-input ${className}`);
    input.type = "text";
    input.inputMode = "numeric";
    input.setAttribute("aria-label", label);
    return input;
  };
  const startSize = setup.size;
  const width = numberInput("Width", "size-dialog-side");
  const height = numberInput("Height", "size-dialog-side");
  width.value = String(startSize.width);
  height.value = String(startSize.height);
  const lock = el("button", "size-dialog-lock");
  lock.type = "button";
  lock.setAttribute("aria-label", "Keep the ratio");
  lock.append(el("span", "size-dialog-lock-glyph"));
  const ratio = el("span", "caption size-dialog-ratio");
  const from = el("span", "caption ellipsis size-dialog-from");
  const dims = el("div", "size-dialog-dims");
  dims.append(
    el("span", "dialog-field-label size-dialog-label", "Size"),
    width,
    lock,
    height,
    el("span", "size-dialog-unit", "px"),
    ratio,
    from,
  );
  const ppi = numberInput("Resolution", "size-dialog-ppi");
  ppi.placeholder = "None";
  ppi.value = resizing?.ppi ? String(resizing.ppi) : "";
  const resolution = el("div", "size-dialog-resolution");
  resolution.append(el("span", "dialog-field-label", "Resolution"), ppi, el("span", "size-dialog-unit", "ppi"));
  const sizeLine = el("div", "size-dialog-size");
  sizeLine.append(dims, resolution);

  const anchorCells = [0, 0.5, 1].flatMap((y) =>
    [0, 0.5, 1].map((x) => {
      const cell = el("button", "size-dialog-anchor-cell");
      cell.type = "button";
      cell.setAttribute("aria-label", `Anchor ${anchorName([x, y])}`);
      cell.addEventListener("click", () => {
        anchor = [x, y];
        matched = false;
        drawPicked();
      });
      return { cell, x, y };
    }),
  );
  const anchorGrid = el("div", "size-dialog-anchor");
  anchorGrid.setAttribute("role", "group");
  anchorGrid.setAttribute("aria-label", "Anchor");
  anchorGrid.append(...anchorCells.map(({ cell }) => cell));
  const before = el("div", "size-dialog-before");
  const after = el("div", "size-dialog-after");
  const preview = el("div", "size-dialog-preview");
  preview.setAttribute("aria-hidden", "true");
  preview.append(before, after);
  const change = el("span", "size-dialog-change");
  const changeWords = el("div", "size-dialog-change-words");
  changeWords.append(change);
  const match = el("button", "btn size-dialog-match");
  match.type = "button";
  match.append(el("span", "size-dialog-match-icon"), "Match Selection");
  const selectionLine = el("span", "caption ellipsis size-dialog-selection");
  const matchColumn = el("div", "size-dialog-match-column");
  matchColumn.append(match, selectionLine);
  const anchorRow = el("div", "size-dialog-anchor-row");
  anchorRow.append(
    el("span", "dialog-field-label size-dialog-label", "Anchor"),
    anchorGrid,
    preview,
    changeWords,
    matchColumn,
  );

  const infinitePanel = el("div", "size-dialog-infinite");
  infinitePanel.append(el("p", "size-dialog-infinite-note", infiniteNote()));

  const error = el("p", "size-dialog-error");
  error.hidden = true;
  body.append(
    ...(resizing ? [] : [nameLine]),
    bar,
    picker,
    infinitePanel,
    sizeLine,
    ...(resizing ? [anchorRow] : []),
    error,
  );

  const manage = el("button", "size-dialog-manage");
  manage.type = "button";
  manage.append(el("span", "size-dialog-manage-icon"), "Manage Presets");
  const cancel = dialogButton("Cancel");
  const primary = dialogButton("", { primary: true });
  const actions = dialogActions(manage, el("span", "size-dialog-spacer"), cancel, primary);
  actions.classList.add("size-dialog-actions");
  content.append(body, actions);

  function infiniteNote(): string {
    if (!resizing) return "An infinite canvas has no fixed size. It grows to fit its layers as you place them.";
    const { follows } = resizing;
    const now = follows ? `, ${follows.width}\u00a0×\u00a0${follows.height} now,` : "";
    return resizing.infinite
      ? `This canvas has no fixed size: it follows its layers${now} and grows as you place more.`
      : `An infinite canvas has no fixed size: this one would follow its layers${now} and grow as you place more.`;
  }

  const allTiles = () => sources.flatMap((source) => source.tables.flatMap((table) => tilesOf(table).flat()));
  const shownTable = () =>
    sources.flatMap((source) => source.tables).find((table) => table.key === tableKey) ?? sources[0]?.tables[0];
  const typedSize = () => ({ width: Number(width.value), height: Number(height.value) });
  const isCurrent = (size: SizePreset) =>
    resizing !== undefined &&
    !resizing.infinite &&
    size.width === resizing.size.width &&
    size.height === resizing.size.height &&
    size.ppi === resizing.ppi;

  // The Table holding the size the fields start at, that size picked; else
  // the first Table.
  function startAt(): void {
    const { width: w, height: h } = typedSize();
    const startPpi = resizing?.ppi;
    picked = allTiles().find((tile) => tile.size.width === w && tile.size.height === h && tile.size.ppi === startPpi);
    tableKey = picked?.table.key ?? sources[0]?.tables[0]?.key;
  }

  function setMode(next: Mode): void {
    mode = next;
    modes.select(mode);
    const fixed = mode === "fixed";
    if (!fixed) matched = false;
    searchField.hidden = !fixed;
    picker.hidden = !fixed;
    dims.hidden = !fixed;
    anchorRow.hidden = !fixed;
    infinitePanel.hidden = fixed;
    primary.textContent = !resizing ? "Create" : fixed ? "Resize" : resizing.infinite ? "Apply" : "Make Infinite";
    showError("");
    drawPicked();
  }

  // A context keeps the mode its canvases were last switched to, so the mode
  // goes with the folder until one is picked here.
  function followFolder(): void {
    if (setup.kind !== "new" || !place) return;
    const folder = place.value();
    void Promise.resolve(setup.modeRead?.(folder)).then(() => {
      if (!modePicked && place.value() === folder) setMode(setup.startsInfinite(folder) ? "infinite" : "fixed");
    });
  }

  function drawNav(): void {
    const query = search.value.trim();
    nav.replaceChildren(
      ...sources.flatMap((source) => {
        const heading = el("div", "size-dialog-source");
        heading.append(createEntryIcon(source.mark), el("span", "size-dialog-source-label", source.label));
        const rows = source.tables.map((table) => {
          const row = el("button", "size-dialog-table");
          row.type = "button";
          const current = !query && table.key === shownTable()?.key;
          row.classList.toggle("is-selected", current);
          if (current) row.setAttribute("aria-current", "true");
          const count = table.groups.reduce((total, group) => total + group.sizes.length, 0);
          row.append(
            el("span", "size-dialog-table-icon"),
            el("span", "ellipsis size-dialog-table-label", table.label),
            el("span", "size-dialog-table-count", String(count)),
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
    const button = el("button", "size-dialog-tile");
    button.type = "button";
    button.dataset.tile = tile.id;
    const picture = el("span", "size-dialog-tile-picture");
    picture.append(sizePicture(tile.size.width, tile.size.height));
    const words = el("span", "size-dialog-tile-words");
    words.append(
      el("span", "ellipsis size-dialog-tile-name", tile.size.name),
      el("span", "ellipsis size-dialog-tile-detail", sizeDetail(tile.size)),
    );
    if (isCurrent(tile.size)) button.append(el("span", "size-dialog-current", "Current"));
    button.append(picture, words);
    button.addEventListener("click", () => pick(tile));
    button.addEventListener("dblclick", () => {
      pick(tile);
      void submit();
    });
    return button;
  }

  const grid = (tiles: readonly SizeTile[]) => {
    const element = el("div", "size-dialog-grid");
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
            found.push(el("div", "size-dialog-group", where), grid(hits));
          }
        }
      }
      shown.push(
        el("div", "size-dialog-matches", count ? `${count} ${count === 1 ? "size" : "sizes"}` : "No sizes match"),
        ...found,
      );
    } else {
      const table = shownTable();
      if (!table) shown.push(el("p", "size-dialog-empty", "No size Tables yet. Manage Presets adds a folder of them."));
      for (const tiles of table ? tilesOf(table) : []) {
        const group = tiles[0]?.group;
        shown.push(group ? el("div", "size-dialog-group", group) : el("div", "size-dialog-group-gap"), grid(tiles));
      }
    }
    sizes.replaceChildren(...shown);
    drawPicked();
  }

  // The ring on the picked tile, and what the size line and the anchor row
  // say of the size.
  function drawPicked(): void {
    for (const tile of sizes.querySelectorAll<HTMLElement>(".size-dialog-tile")) {
      const on = tile.dataset.tile === picked?.id;
      tile.classList.toggle("is-selected", on);
      tile.setAttribute("aria-pressed", String(on));
    }
    const { width: w, height: h } = typedSize();
    ratio.textContent = formatAspectRatio(w, h);
    from.textContent = picked
      ? fromLabel(picked)
      : matched && resizing?.selection
        ? resizing.selection.name
        : "Custom size";
    lock.setAttribute("aria-pressed", String(locked));
    lock.dataset.tooltip = locked ? "Keeping the ratio" : "Keep the ratio";
    if (resizing) drawChange(resizing);
  }

  // The anchor grid, the canvas now (dashed) and after (solid) pinned at the
  // anchor, what changes, and Match Selection.
  function drawChange(options: CanvasSizeOptions): void {
    for (const { cell, x, y } of anchorCells)
      cell.setAttribute("aria-pressed", String(!matched && x === anchor[0] && y === anchor[1]));
    anchorGrid.classList.toggle("is-matched", matched);
    const was = options.size;
    const { width: w, height: h } = typedSize();
    const valid = fits(w) && fits(h);
    const next = valid ? { width: w, height: h } : was;
    const box = matched ? options.selection?.box : undefined;
    const left = box ? Math.min(0, box.x) : 0;
    const top = box ? Math.min(0, box.y) : 0;
    const spanX = box ? Math.max(was.width, box.x + box.width) - left : Math.max(was.width, next.width);
    const spanY = box ? Math.max(was.height, box.y + box.height) - top : Math.max(was.height, next.height);
    const scale = Math.min(PREVIEW.width / spanX, PREVIEW.height / spanY);
    const inset = { x: (PREVIEW.width - spanX * scale) / 2, y: (PREVIEW.height - spanY * scale) / 2 };
    const place = (element: HTMLElement, x: number, y: number, size: Size) => {
      element.style.left = `${tenth(inset.x + (x - left) * scale)}px`;
      element.style.top = `${tenth(inset.y + (y - top) * scale)}px`;
      element.style.width = `${tenth(size.width * scale)}px`;
      element.style.height = `${tenth(size.height * scale)}px`;
    };
    const pinned = (size: Size) => [(spanX - size.width) * anchor[0], (spanY - size.height) * anchor[1]] as const;
    if (box) {
      place(before, 0, 0, was);
      place(after, box.x, box.y, box);
    } else {
      place(before, ...pinned(was), was);
      place(after, ...pinned(next), next);
    }
    const sameSize = next.width === was.width && next.height === was.height;
    change.textContent =
      sameSize && !box
        ? `${was.width} × ${was.height}, unchanged`
        : `${was.width} × ${was.height} → ${next.width} × ${next.height}`;
    const selection = options.selection;
    const canMatch = selection?.box !== undefined;
    match.disabled = !canMatch;
    match.setAttribute("aria-pressed", String(matched));
    matchColumn.dataset.tooltip = canMatch
      ? "Size the canvas to the selected layer"
      : selection
        ? "Select a layer with a size first"
        : "Select a layer first";
    selectionLine.textContent = selection?.box
      ? `${selection.name} · ${selection.box.width} × ${selection.box.height}`
      : selection
        ? `${selection.name} has no size of its own`
        : "No layer selected";
  }

  function draw(): void {
    drawNav();
    drawSizes();
  }

  function setSides(size: Size): void {
    width.value = String(size.width);
    height.value = String(size.height);
    if (locked) ratioKept = size.width / size.height;
    for (const input of [width, height]) input.classList.remove("is-invalid");
  }

  function pick(tile: SizeTile): void {
    touched = true;
    picked = tile;
    matched = false;
    setSides(tile.size);
    ppi.value = tile.size.ppi ? String(tile.size.ppi) : "";
    ppi.classList.remove("is-invalid");
    showError("");
    drawPicked();
  }

  function showError(message: string): void {
    error.textContent = message;
    error.hidden = !message;
  }

  for (const [input, other, toOther] of [
    [width, height, (side: number) => side / ratioKept],
    [height, width, (side: number) => side * ratioKept],
  ] as const) {
    input.addEventListener("input", () => {
      touched = true;
      input.value = digits(input.value, 5);
      const side = Number(input.value);
      if (locked && ratioKept > 0 && side > 0) other.value = String(Math.max(1, Math.round(toOther(side))));
      for (const one of [width, height]) one.classList.remove("is-invalid");
      picked = undefined;
      matched = false;
      showError("");
      drawPicked();
    });
  }
  lock.addEventListener("click", () => {
    locked = !locked;
    const { width: w, height: h } = typedSize();
    if (locked) ratioKept = w > 0 && h > 0 ? w / h : 0;
    drawPicked();
  });
  ppi.addEventListener("input", () => {
    ppi.value = digits(ppi.value, 4);
    ppi.classList.remove("is-invalid");
    if (picked && String(picked.size.ppi ?? "") !== ppi.value) picked = undefined;
    showError("");
    drawPicked();
  });
  match.addEventListener("click", () => {
    const box = resizing?.selection?.box;
    if (!box) return;
    touched = true;
    picked = undefined;
    matched = true;
    setSides(box);
    showError("");
    drawPicked();
  });
  name.addEventListener("input", () => {
    name.classList.remove("is-invalid");
    showError("");
  });
  search.addEventListener("input", draw);
  for (const input of [name, width, height, ppi]) {
    input.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || primary.disabled) return;
      event.preventDefault();
      void submit();
    });
  }

  // A side a canvas can't take, or a resolution, is refused with the range
  // it can.
  function chosen(): SizeChoice | undefined {
    const { width: w, height: h } = typedSize();
    if (mode === "fixed" && !(fits(w) && fits(h))) {
      if (!fits(w)) width.classList.add("is-invalid");
      if (!fits(h)) height.classList.add("is-invalid");
      showError(`A side runs from ${MIN_CANVAS_SIDE} to ${MAX_CANVAS_SIDE} pixels.`);
      return undefined;
    }
    const resolution = ppi.value ? Number(ppi.value) : undefined;
    if (resolution !== undefined && !(resolution >= 1 && resolution <= MAX_CANVAS_PPI)) {
      ppi.classList.add("is-invalid");
      showError(`A resolution runs from 1 to ${MAX_CANVAS_PPI} ppi.`);
      return undefined;
    }
    const size = mode === "fixed" ? { width: w, height: h } : startSize;
    return { ...size, ...(resolution ? { ppi: resolution } : {}), infinite: mode === "infinite" };
  }

  let handle: ReturnType<DialogService["open"]> | undefined;
  async function submit(): Promise<void> {
    if (!handle) return;
    const typed = name.value.trim();
    if (setup.kind === "new" && !typed) {
      name.classList.add("is-invalid");
      showError("Enter a name.");
      name.focus();
      return;
    }
    const choice = chosen();
    if (!choice) return;
    primary.disabled = true;
    cancel.disabled = true;
    try {
      if (setup.kind === "new") await setup.create({ name: typed, folder: place?.value() ?? setup.folder, ...choice });
      else {
        const box = matched ? setup.selection?.box : undefined;
        await setup.apply({ ...choice, anchor, ...(box ? { shift: { x: -box.x, y: -box.y } } : {}) });
      }
      handle.close();
    } catch (failed) {
      showError(failed instanceof Error ? failed.message : "Couldn't size the canvas.");
    } finally {
      primary.disabled = false;
      cancel.disabled = false;
    }
  }

  primary.addEventListener("click", () => void submit());
  cancel.addEventListener("click", () => handle?.close());
  manage.addEventListener("click", () => {
    handle?.close();
    setup.manage();
  });

  startAt();
  setMode(mode);
  draw();
  const title = document.createDocumentFragment();
  if (resizing) title.append("Canvas Size ", el("span", "dialog-title-muted", resizing.name));
  else title.append("New Canvas");
  handle = dialog.open({
    title,
    icon: { glyph: "canvas" },
    content,
    className: "dialog-wide size-dialog-panel",
    initialFocus: !resizing ? name : mode === "fixed" ? width : primary,
  });
  if (!resizing) name.select();
  else if (mode === "fixed") width.select();
  const stop = onPresetsChanged(() => {
    sources = sizeTablesOf(setup.sources());
    if (!touched) startAt();
    draw();
  });
  followFolder();
  void handle.closed.then(stop);
  return handle.closed;
}
