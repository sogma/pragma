// docs/protocol.md's Sizes: the canvas sizes the Tables in a folder listed
// for `sizes` hold. Columns are read by id, so a label can say anything, and
// a row that names no size is left out rather than refused.
import { groupInOrder } from "./groupOrder.ts";
import { isTableFile, type TableFile } from "./types.ts";

export interface SizePreset {
  name: string;
  width: number;
  height: number;
  ppi?: number;
}

/** A Table's sizes sharing one `group` value, "" for the ones with none. */
export interface SizeGroup {
  name: string;
  sizes: SizePreset[];
}

/** A sizes folder's entries: each Table holding a size, and each folder
 * holding one. A name is the file's or folder's own. */
export type SizeEntry =
  | { kind: "table"; name: string; path: string; groups: SizeGroup[] }
  | { kind: "folder"; name: string; path: string; entries: SizeEntry[] };

/** A listed entry under a sizes folder, as a tree lists it. */
export interface SizeSource {
  name: string;
  path: string;
  type: "file" | "directory";
  children?: readonly SizeSource[];
}

// A whole number above 0, written as digits alone.
function whole(text: string | undefined): number | undefined {
  const written = (text ?? "").trim();
  if (!/^\d+$/.test(written)) return undefined;
  const value = Number(written);
  return value > 0 && Number.isSafeInteger(value) ? value : undefined;
}

/** A Table's sizes, grouped by its `group` column in the order Class views
 * group in. A row is a size when its `width` and `height` are whole numbers;
 * one with no `name` is called by its size. */
export function readSizeTable(file: Pick<TableFile, "columns" | "rows">): SizeGroup[] {
  const sizes = file.rows.flatMap((row) => {
    const width = whole(row.values.width);
    const height = whole(row.values.height);
    if (width === undefined || height === undefined) return [];
    const ppi = whole(row.values.ppi);
    const size: SizePreset = { name: row.values.name?.trim() || `${width} × ${height}`, width, height };
    if (ppi !== undefined) size.ppi = ppi;
    return [{ size, group: row.values.group?.trim() ?? "" }];
  });
  const column = file.columns.find((one) => one.id === "group");
  const options = column?.type === "select" ? (column.options ?? []) : [];
  return groupInOrder(sizes, (one) => one.group, options).map(({ value, items }) => ({
    name: value,
    sizes: items.map((one) => one.size),
  }));
}

/** What a sizes folder holds: each Table holding a size, and each folder
 * holding one, in the listing's order. `groupsAt` answers a Table's sizes by
 * its path. */
export function readSizes(
  listing: readonly SizeSource[],
  groupsAt: (path: string) => SizeGroup[] | undefined,
): SizeEntry[] {
  const entries: SizeEntry[] = [];
  for (const node of listing) {
    if (node.type === "file") {
      const groups = isTableFile(node.name) ? groupsAt(node.path) : undefined;
      if (groups?.length) entries.push({ kind: "table", name: node.name, path: node.path, groups });
      continue;
    }
    const inner = readSizes(node.children ?? [], groupsAt);
    if (inner.length > 0) entries.push({ kind: "folder", name: node.name, path: node.path, entries: inner });
  }
  return entries;
}

/** Every Table path the listing holds, for a reader to load before
 * `readSizes`. */
export function sizeTablePaths(listing: readonly SizeSource[]): string[] {
  return listing.flatMap((node) =>
    node.type === "file" ? (isTableFile(node.name) ? [node.path] : []) : sizeTablePaths(node.children ?? []),
  );
}
