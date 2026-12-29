// Templates, looks and canvas sizes share the order of sources in
// `_presets.json`, with Pragma's own last. Menus and the size dialog
// present those sources differently.
import type { PresetFolderView } from "../../src/protocol/api.ts";
import { formatAspectRatio } from "../../src/protocol/aspectRatio.ts";
import { LOOKS } from "../../src/protocol/looks.ts";
import {
  type LutEntry,
  type LutFileEntry,
  lutsIn,
  type PresetKind,
  presetFolderOf,
} from "../../src/protocol/presets.ts";
import { dirnameOf, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import type { SizeEntry, SizeGroup, SizePreset } from "../../src/protocol/sizePresets.ts";
import type { TemplateEntry } from "../../src/protocol/templates.ts";
import { type EntryIcon, fileTypeClass, stripExtension } from "../core/paths.ts";
import { pragmaLuts, presetFoldersOf } from "../core/presets.ts";
import type { MenuItem, MenuSearch } from "./menus.ts";

/** One pickable preset, or a folder of them. */
export interface PresetRow {
  /** A rooted path, or for one of Pragma's own its path among them; for a
   * look a LUT menu lists, its name or a LUT file's address. */
  path: string;
  label: string;
  icon: EntryIcon;
  rows?: PresetRow[];
  /** A size Table's sizes, by group. */
  groups?: SizeGroup[];
  pragma?: true;
  /** The space's copies of this LUT file Pragma ships, which get no row of
   * their own. */
  copies?: PresetRow[];
}

/** A row and the copies it stands for: with any of them in use, it is the one
 * checked. */
export const withCopies = (row: PresetRow): readonly PresetRow[] => [row, ...(row.copies ?? [])];

/** Where presets come from: the space, a library, or Pragma. */
export interface PresetSource {
  key: string;
  label: string;
  mark: EntryIcon;
  folders: { path: string; label: string; missing?: string; rows: PresetRow[] }[];
}

const PRAGMA_SOURCE = "pragma";

const templateRow = (entry: TemplateEntry): PresetRow =>
  entry.kind === "group"
    ? { path: entry.path, label: entry.name, icon: { glyph: "folder" }, rows: entry.entries.map(templateRow) }
    : {
        path: entry.path,
        label: entry.kind === "file" ? stripExtension(entry.name) : entry.name,
        icon: entry.kind === "folder" ? { glyph: "folder" } : { glyph: fileTypeClass(entry.path) ?? "file" },
      };

const lutRow = (entry: LutEntry): PresetRow =>
  entry.kind === "group"
    ? { path: entry.path, label: entry.name, icon: { glyph: "folder" }, rows: entry.entries.map(lutRow) }
    : { path: entry.path, label: stripExtension(entry.name), icon: { glyph: "lut" } };

const sizeRow = (entry: SizeEntry): PresetRow =>
  entry.kind === "folder"
    ? { path: entry.path, label: entry.name, icon: { glyph: "folder" }, rows: entry.entries.map(sizeRow) }
    : { path: entry.path, label: stripExtension(entry.name), icon: { glyph: "table" }, groups: entry.groups };

// One of Pragma's own, and what it holds.
const pragmaRow = (row: PresetRow): PresetRow => ({
  ...row,
  pragma: true,
  ...(row.rows ? { rows: row.rows.map(pragmaRow) } : {}),
});

// The looks Pragma draws by formula, each path the look's name.
const LOOK_ROWS: readonly PresetRow[] = LOOKS.map(({ lut, label }) => ({
  path: lut,
  label,
  icon: { glyph: "lut" },
  pragma: true,
}));

/** Pragma's own templates as preset rows, their paths Pragma's. */
export function pragmaTemplateRows(entries: readonly TemplateEntry[]): PresetRow[] {
  return entries.map((entry) => pragmaRow(templateRow(entry)));
}

/** Pragma's own size Tables as preset rows, their paths Pragma's. */
export function pragmaSizeRows(entries: readonly SizeEntry[]): PresetRow[] {
  return entries.map((entry) => pragmaRow(sizeRow(entry)));
}

// The folder a listed one is shown as, within its root.
function folderLabel(view: PresetFolderView): string {
  const folder = presetFolderOf(view.written);
  return folder?.path || view.library?.label || view.path;
}

// `entries` less every LUT `drop` picks, and any folder left with none.
function lutsWithout(entries: readonly LutEntry[], drop: (lut: LutFileEntry) => boolean): LutEntry[] {
  return entries.flatMap((entry): LutEntry[] => {
    if (entry.kind === "lut") return drop(entry) ? [] : [entry];
    const inner = lutsWithout(entry.entries, drop);
    return inner.length > 0 ? [{ ...entry, entries: inner }] : [];
  });
}

/** What every LUT menu lists: the space's LUTs, then Pragma's own, the files
 * it ships before the looks it draws by formula. The space's copy of one it
 * ships shows as Pragma's row, never beside it as one of the space's. */
export function lutSources(): PresetSource[] {
  const shipped = new Set(lutsIn(pragmaLuts()).map((lut) => lut.path));
  const isCopy = (lut: LutFileEntry) => lut.copyOf !== undefined && shipped.has(lut.copyOf);
  const views = presetFoldersOf("luts");
  const copies = views.flatMap((view) => lutsIn(view.luts ?? [])).filter(isCopy);
  const own = views.flatMap((view) => {
    const luts = lutsWithout(view.luts ?? [], isCopy);
    return view.luts?.length && luts.length === 0 ? [] : [{ ...view, luts }];
  });
  const standing = (row: PresetRow): PresetRow =>
    row.rows
      ? { ...row, rows: row.rows.map(standing) }
      : { ...row, copies: copies.filter((lut) => lut.copyOf === row.path).map(lutRow) };
  const files = pragmaLuts().map((entry) => standing(pragmaRow(lutRow(entry))));
  return presetSources("luts", [...files, ...LOOK_ROWS], own);
}

/** The sources of `kind` the space lists, or of the `views` given, roots in
 * the order the file first names them, and Pragma's own last when given. */
export function presetSources(
  kind: PresetKind,
  pragma: readonly PresetRow[] = [],
  views: readonly PresetFolderView[] = presetFoldersOf(kind),
): PresetSource[] {
  const sources: PresetSource[] = [];
  for (const view of views) {
    const key = view.library ? `lib:${view.library.id}` : "space";
    let source = sources.find((held) => held.key === key);
    if (!source) {
      source = view.library
        ? { key, label: view.library.label, mark: { glyph: "library" }, folders: [] }
        : { key, label: "This space", mark: { glyph: "space" }, folders: [] };
      sources.push(source);
    }
    const missing =
      view.missing === "library" ? "Not on this computer" : view.missing === "folder" ? "Missing" : undefined;
    const rows =
      kind === "templates"
        ? (view.templates ?? []).map(templateRow)
        : kind === "luts"
          ? (view.luts ?? []).map(lutRow)
          : (view.sizes ?? []).map(sizeRow);
    source.folders.push({ path: view.path, label: folderLabel(view), ...(missing ? { missing } : {}), rows });
  }
  if (pragma.length > 0) {
    sources.push({
      key: PRAGMA_SOURCE,
      label: "Pragma",
      mark: { glyph: "pragma" },
      folders: [{ path: "", label: "", rows: [...pragma] }],
    });
  }
  return sources;
}

/** How many presets the sources hold, Pragma's left out. */
export function countPresets(sources: readonly PresetSource[]): number {
  const count = (rows: readonly PresetRow[]): number =>
    rows.reduce((total, row) => total + (row.rows ? count(row.rows) : 1), 0);
  return sources
    .filter((source) => source.key !== PRAGMA_SOURCE)
    .reduce((total, source) => total + source.folders.reduce((sum, folder) => sum + count(folder.rows), 0), 0);
}

// A source's rows as menu items: a folder a flyout, a preset what `leaf`
// makes of it.
function rowItems(rows: readonly PresetRow[], group: string, leaf: (row: PresetRow) => MenuItem): MenuItem[] {
  return rows.map((row) =>
    row.rows
      ? { label: row.label, icon: true, entryIcon: row.icon, group, submenu: rowItems(row.rows, "inner", leaf) }
      : { ...leaf(row), icon: true, entryIcon: row.icon, group },
  );
}

// A row under its source's heading, set in from it.
const indented = (item: MenuItem): MenuItem => ({
  ...item,
  className: [item.className, "context-menu-indented"].filter(Boolean).join(" "),
});

/** Each source under its heading, a line between sources. A source with one
 * folder shows what it holds; with several, each folder is a flyout. */
export function presetMenuItems(sources: readonly PresetSource[], leaf: (row: PresetRow) => MenuItem): MenuItem[] {
  return sources.flatMap((source) => {
    const heading: MenuItem = { label: source.label, icon: true, entryIcon: source.mark, group: source.key };
    const shown = source.folders.flatMap((folder): MenuItem[] => {
      if (folder.missing) {
        return [
          {
            label: folder.label,
            icon: true,
            entryIcon: { glyph: "folder" },
            detail: folder.missing,
            group: source.key,
          },
        ];
      }
      if (source.folders.length === 1) return rowItems(folder.rows, source.key, leaf);
      if (folder.rows.length === 0) return [];
      const submenu = rowItems(folder.rows, "inner", leaf);
      return [{ label: folder.label, icon: true, entryIcon: { glyph: "folder" }, group: source.key, submenu }];
    });
    return [heading, ...shown.map(indented)];
  });
}

// Where a preset sits, said after its name in a search's matches: its
// source, then the folder holding it, which one of Pragma's own has only
// from the rows it is under.
function whereLabel(source: PresetSource, path: string, under: readonly string[]): string {
  if (source.key === PRAGMA_SOURCE) return [source.label, ...under].join(" › ");
  let folder = "";
  try {
    folder = dirnameOf(parseRootedPath(path).path);
  } catch {
    folder = "";
  }
  return folder ? `${source.label} › ${folder}` : source.label;
}

/** A search over every source's presets: a flat list, each match saying
 * where it sits. */
export function presetSearch(
  sources: readonly PresetSource[],
  placeholder: string,
  leaf: (row: PresetRow) => MenuItem,
): MenuSearch {
  return {
    placeholder,
    filter(query) {
      const wanted = query.trim().toLocaleLowerCase();
      const matches: MenuItem[] = [];
      const walk = (source: PresetSource, rows: readonly PresetRow[], under: readonly string[] = []) => {
        for (const row of rows) {
          if (row.rows) {
            walk(source, row.rows, [...under, row.label]);
            continue;
          }
          const where = whereLabel(source, row.path, under);
          if (!`${row.label} ${where}`.toLocaleLowerCase().includes(wanted)) continue;
          matches.push({ ...leaf(row), icon: true, entryIcon: row.icon, detail: where, group: "matches" });
        }
      };
      for (const source of sources) for (const folder of source.folders) walk(source, folder.rows);
      return matches;
    },
  };
}

/** A size as its picker says it: its pixels, then the ppi it prints at or
 * its ratio. */
export function sizeDetail(size: Pick<SizePreset, "width" | "height" | "ppi">): string {
  const pixels = `${size.width} × ${size.height}`;
  return size.ppi ? `${pixels} @ ${size.ppi} ppi` : `${pixels} · ${formatAspectRatio(size.width, size.height)}`;
}

/** The words a kind of preset goes by on every surface. */
export const PRESET_KIND_NAMES: Record<PresetKind, string> = { templates: "Templates", luts: "LUTs", sizes: "Sizes" };

/** Opens the Presets section at a kind's heading, given `{ kind }`. */
export const MANAGE_PRESETS = "presets.manage";

/** The row ending a picker of `kind`: Manage Presets, beside the Presets
 * section's glyph, which opens that section at the kind's heading. */
export function managePresetsItem(kind: PresetKind): MenuItem {
  return {
    command: MANAGE_PRESETS,
    arg: { kind },
    label: "Manage Presets",
    icon: true,
    className: "preset-menu-manage",
    group: "manage",
  };
}
