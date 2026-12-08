// How a change made from one read of a Table lands on the Table as it is
// now: a three-way merge of the Table read (`base`), the changed Table
// (`theirs`) and the live one (`live`).
//
// The live Table's later edit wins. A cell both changed keeps the live
// value; a row or column the live Table touched since the read stays,
// though `theirs` removed it; one the live Table removed stays removed.
//
// A row is known by its id. One without an id of its own (none, or one
// another row repeats) is known by its cells in the columns both Tables
// have, so a change to its cells reads as removing it and adding another.
import { canonicalize } from "./canonical.ts";
import { newRowId, type TableColumn, type TableFile, type TableRow } from "./types.ts";

/** A cell the change set: its column, and the value it had. */
export interface CellChange {
  column: string;
  was: string;
}

/** What the change did to the live Table. A row is the merged Table's,
 * but a removed one, which is the live Table's. */
export type TableChange =
  | { kind: "added"; row: TableRow; proposedId?: string }
  | { kind: "removed"; row: TableRow }
  | { kind: "changed"; row: TableRow; cells: CellChange[] }
  | { kind: "column"; column: string; change: "added" | "removed" | "changed" }
  | { kind: "order" }
  | { kind: "table"; field: string };

/** What the live Table kept over the change. `row`: a row the change
 * removed, edited since the read. `gone`: a row the change changes, removed
 * since the read, as the change has it. A column without `theirs` is one the
 * change removed, touched since; one without `yours`, one the change
 * changes, removed since. `order`: the rows' order, changed on both sides. */
export type KeptTableEdit =
  | { kind: "cell"; row: TableRow; column: string; yours: string; theirs: string }
  | { kind: "row"; row: TableRow }
  | { kind: "gone"; row: TableRow }
  | { kind: "column"; column: string; yours?: TableColumn; theirs?: TableColumn }
  | { kind: "order" }
  | { kind: "table"; field: string; yours: unknown; theirs: unknown };

export interface TableMerge {
  table: TableFile;
  changes: TableChange[];
  kept: KeptTableEdit[];
  /** Each merged row the live Table has, and that row as the live Table
   * has it: with the cells of a column the change removed. */
  liveRows: Map<TableRow, TableRow>;
}

const same = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));

type Decision = "keep" | "take" | "kept";

function decide(base: unknown, theirs: unknown, live: unknown): Decision {
  if (same(theirs, base) || same(live, theirs)) return "keep";
  return same(live, base) ? "take" : "kept";
}

// The pane saves the name, metadata and format version from its own copy,
// so a change to them is refused while the Table is open, and never taken
// here. Columns and rows go by their own rules.
const OWN_FIELDS = new Set(["version", "name", "metadata", "columns", "rows"]);

const cell = (row: TableRow, column: string): string => row.values[column] ?? "";

const differs = (row: TableRow, other: TableRow, columns: readonly string[]): boolean =>
  columns.some((column) => cell(row, column) !== cell(other, column));

// A column's settings, one value for the merge. A page lists attribute names
// lowercased and the server as written, and the change is read in a page
// while the live copy came from the server.
function settingsOf(column: TableColumn): unknown {
  const { id: _id, unknownAttributes, ...settings } = column;
  const folded = unknownAttributes?.map(([name, value]) => [name.toLowerCase(), value]);
  return folded ? { ...settings, unknownAttributes: folded } : settings;
}

function sharedColumns(table: TableFile, other: TableFile): string[] {
  const ids = new Set(other.columns.map((column) => column.id));
  return table.columns.map((column) => column.id).filter((id) => ids.has(id));
}

function soleRows(table: TableFile): Map<string, TableRow> {
  const counts = new Map<string, number>();
  for (const row of table.rows) if (row.id) counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
  const rows = new Map<string, TableRow>();
  for (const row of table.rows) if (row.id && counts.get(row.id) === 1) rows.set(row.id, row);
  return rows;
}

// Each row of `base` and the row of `other` it is, where `other` has it.
function matchRows(base: TableFile, other: TableFile): Map<TableRow, TableRow> {
  const [baseIds, otherIds] = [soleRows(base), soleRows(other)];
  const columns = sharedColumns(base, other);
  const cells = (row: TableRow) => JSON.stringify(columns.map((column) => cell(row, column)));
  const unnamed = new Map<string, TableRow[]>();
  for (const row of other.rows) {
    if (row.id && otherIds.get(row.id) === row) continue;
    unnamed.set(cells(row), [...(unnamed.get(cells(row)) ?? []), row]);
  }
  const matched = new Map<TableRow, TableRow>();
  for (const row of base.rows) {
    const found = row.id && baseIds.get(row.id) === row ? otherIds.get(row.id) : unnamed.get(cells(row))?.shift();
    if (found) matched.set(row, found);
  }
  return matched;
}

// `row` with a value for each of `columns` and no other, from `values`: the
// row itself when that is what it holds.
function fitted(row: TableRow, values: Record<string, string>, columns: readonly string[]): TableRow {
  const fit = Object.fromEntries(columns.map((column) => [column, values[column] ?? ""]));
  const unchanged =
    Object.keys(row.values).length === columns.length && columns.every((column) => row.values[column] === fit[column]);
  return unchanged ? row : { ...row, values: fit };
}

// `merged` with what `theirs` adds, each after the item it follows in
// `theirs`: first when it follows none, last when the one it follows is
// gone. `counterpart` gives an item of `theirs` as `merged` has it.
function placeAdded<T>(
  merged: readonly T[],
  theirs: readonly T[],
  added: ReadonlyMap<T, T>,
  counterpart: (item: T) => T | undefined,
): T[] {
  const placed = [...merged];
  theirs.forEach((item, index) => {
    const adding = added.get(item);
    if (adding === undefined) return;
    const before = index === 0 ? undefined : counterpart(theirs[index - 1]);
    const at = before === undefined ? -1 : placed.indexOf(before);
    placed.splice(index === 0 ? 0 : at === -1 ? placed.length : at + 1, 0, adding);
  });
  return placed;
}

function keysOf(...records: Record<string, unknown>[]): string[] {
  return [...new Set(records.flatMap((record) => Object.keys(record)))];
}

export function mergeTableChange(base: TableFile, theirs: TableFile, live: TableFile): TableMerge {
  const changes: TableChange[] = [];
  const kept: KeptTableEdit[] = [];
  const [theirOf, liveOf] = [matchRows(base, theirs), matchRows(base, live)];
  const baseOfLive = new Map([...liveOf].map(([baseRow, liveRow]) => [liveRow, baseRow]));

  // Columns: the live Table's in its order, then the ones `theirs` adds. A
  // column's settings are one value, and a column is touched by any change
  // to its settings or its cells.
  const byId = (table: TableFile) => new Map(table.columns.map((column) => [column.id, column]));
  const [baseColumns, theirColumns, liveColumns] = [byId(base), byId(theirs), byId(live)];
  const touched = (baseColumn: TableColumn, column: TableColumn, rows: Map<TableRow, TableRow>) =>
    !same(settingsOf(baseColumn), settingsOf(column)) ||
    [...rows].some(([baseRow, row]) => cell(baseRow, baseColumn.id) !== cell(row, baseColumn.id));
  const columns: TableColumn[] = [];
  for (const liveColumn of live.columns) {
    const id = liveColumn.id;
    const [baseColumn, theirColumn] = [baseColumns.get(id), theirColumns.get(id)];
    if (!theirColumn) {
      if (baseColumn && !touched(baseColumn, liveColumn, liveOf)) {
        changes.push({ kind: "column", column: id, change: "removed" });
        continue;
      }
      if (baseColumn) kept.push({ kind: "column", column: id, yours: liveColumn });
      columns.push(liveColumn);
      continue;
    }
    const decision = decide(baseColumn && settingsOf(baseColumn), settingsOf(theirColumn), settingsOf(liveColumn));
    if (decision === "kept") kept.push({ kind: "column", column: id, yours: liveColumn, theirs: theirColumn });
    if (decision === "take") changes.push({ kind: "column", column: id, change: "changed" });
    columns.push(decision === "take" ? theirColumn : liveColumn);
  }
  for (const baseColumn of base.columns) {
    const theirColumn = theirColumns.get(baseColumn.id);
    if (!liveColumns.has(baseColumn.id) && theirColumn && touched(baseColumn, theirColumn, theirOf)) {
      kept.push({ kind: "column", column: baseColumn.id, theirs: theirColumn });
    }
  }
  const addedColumns = new Map<TableColumn, TableColumn>();
  for (const column of theirs.columns) {
    if (baseColumns.has(column.id) || liveColumns.has(column.id)) continue;
    addedColumns.set(column, column);
    changes.push({ kind: "column", column: column.id, change: "added" });
  }
  const mergedColumns = new Map([...columns, ...addedColumns.values()].map((column) => [column.id, column]));
  const placedColumns = placeAdded(columns, theirs.columns, addedColumns, (column) => mergedColumns.get(column.id));
  const columnIds = placedColumns.map((column) => column.id);
  const newColumns = [...addedColumns.values()].map((column) => column.id);
  // Cells merge in the columns `theirs` has, but those it adds: it fills
  // those in whole.
  const merging = columnIds.filter((id) => theirColumns.has(id) && !newColumns.includes(id));

  // Rows: the live Table's, then the ones `theirs` adds.
  const mergedOfTheirs = new Map<TableRow, TableRow>();
  const mergedOfLive = new Map<TableRow, TableRow>();
  const liveShared = sharedColumns(base, live);
  const rows: TableRow[] = [];
  for (const liveRow of live.rows) {
    const baseRow = baseOfLive.get(liveRow);
    const theirRow = baseRow && theirOf.get(baseRow);
    if (baseRow && !theirRow && !differs(baseRow, liveRow, liveShared)) {
      changes.push({ kind: "removed", row: liveRow });
      continue;
    }
    const values = { ...liveRow.values };
    const cells: CellChange[] = [];
    const conflicts: { column: string; yours: string; theirs: string }[] = [];
    if (baseRow && theirRow) {
      for (const column of merging) {
        const [was, wants, has] = [cell(baseRow, column), cell(theirRow, column), cell(liveRow, column)];
        if (wants === was || has === wants) continue;
        if (has === was) {
          values[column] = wants;
          cells.push({ column, was });
        } else conflicts.push({ column, yours: has, theirs: wants });
      }
      for (const column of newColumns) values[column] = cell(theirRow, column);
    }
    const row = fitted(liveRow, values, columnIds);
    if (baseRow && !theirRow) kept.push({ kind: "row", row });
    if (cells.length > 0) changes.push({ kind: "changed", row, cells });
    for (const conflict of conflicts) kept.push({ kind: "cell", row, ...conflict });
    if (theirRow) mergedOfTheirs.set(theirRow, row);
    mergedOfLive.set(liveRow, row);
    rows.push(row);
  }
  const theirShared = sharedColumns(base, theirs);
  for (const baseRow of base.rows) {
    const theirRow = theirOf.get(baseRow);
    if (!liveOf.has(baseRow) && theirRow && differs(baseRow, theirRow, theirShared)) {
      kept.push({ kind: "gone", row: theirRow });
    }
  }

  // A row `theirs` adds keeps its id unless the live Table has used it since
  // for another row; then it gets a fresh one. One the live Table added the
  // same way is there already.
  const read = new Set(theirOf.values());
  const liveIds = soleRows(live);
  const used = new Set(live.rows.map((row) => row.id));
  const bothShared = sharedColumns(theirs, live);
  const addedRows = new Map<TableRow, TableRow>();
  for (const theirRow of theirs.rows) {
    if (read.has(theirRow)) continue;
    const liveRow = theirRow.id ? liveIds.get(theirRow.id) : undefined;
    const already = liveRow && mergedOfLive.get(liveRow);
    if (liveRow && already && !differs(theirRow, liveRow, bothShared)) {
      mergedOfTheirs.set(theirRow, already);
      continue;
    }
    const fit = fitted(theirRow, theirRow.values, columnIds);
    const clash = theirRow.id !== undefined && used.has(theirRow.id);
    const taken = [...base.rows, ...theirs.rows, ...live.rows, ...addedRows.values()];
    const row = clash ? { ...fit, id: newRowId(taken) } : fit;
    changes.push(clash ? { kind: "added", row, proposedId: theirRow.id } : { kind: "added", row });
    used.add(row.id);
    addedRows.set(theirRow, row);
    mergedOfTheirs.set(theirRow, row);
  }

  // The rows' order is one value: that of the rows all three have. Where
  // `theirs` takes it, a row only the live Table has follows the row it
  // follows there; where the live Table keeps it, a row `theirs` adds does.
  const common = new Map(base.rows.filter((row) => theirOf.has(row) && liveOf.has(row)).map((row, at) => [row, at]));
  const baseOfTheirs = new Map([...theirOf].map(([baseRow, theirRow]) => [theirRow, baseRow]));
  const orderIn = (table: TableFile, baseOf: Map<TableRow, TableRow>) =>
    table.rows.flatMap((row) => {
      const baseRow = baseOf.get(row);
      const at = baseRow && common.get(baseRow);
      return at === undefined ? [] : [at];
    });
  const order = decide([...common.values()], orderIn(theirs, baseOfTheirs), orderIn(live, baseOfLive));
  if (order === "take") changes.push({ kind: "order" });
  if (order === "kept") kept.push({ kind: "order" });
  let ordered: TableRow[];
  if (order === "take") {
    const theirOrder = [...new Set(theirs.rows.flatMap((row) => mergedOfTheirs.get(row) ?? []))];
    const listed = new Set(theirOrder);
    const liveOnly = new Map([...mergedOfLive].filter(([, row]) => !listed.has(row)));
    ordered = placeAdded(theirOrder, live.rows, liveOnly, (row) => mergedOfLive.get(row));
  } else ordered = placeAdded(rows, theirs.rows, addedRows, (row) => mergedOfTheirs.get(row));

  const table: TableFile = { ...live, columns: placedColumns, rows: ordered };
  const records = [base, theirs, live] as unknown as Record<string, unknown>[];
  for (const field of keysOf(...records).filter((key) => !OWN_FIELDS.has(key))) {
    const [was, wants, has] = records.map((record) => record[field]);
    const decision = decide(was, wants, has);
    if (decision === "kept") kept.push({ kind: "table", field, yours: has, theirs: wants });
    if (decision !== "take") continue;
    const record = table as unknown as Record<string, unknown>;
    if (wants === undefined) delete record[field];
    else record[field] = wants;
    changes.push({ kind: "table", field });
  }
  const liveRows = new Map([...mergedOfLive].map(([liveRow, row]) => [row, liveRow]));
  return { table, changes, kept, liveRows };
}
