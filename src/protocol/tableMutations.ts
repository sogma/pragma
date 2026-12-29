// A change returns a new Table, or the same snapshot when no save is
// needed. Keep the original intact for other readers and failed writes.
import type { FlowUpdateRowRequestBody } from "./api.ts";
import { localDay } from "./localDay.ts";
import { stampTableDates } from "./metadata.ts";
import {
  formatRootPath,
  formatWrittenPath,
  type PathForm,
  readWrittenPath,
  resolveWiredPath,
} from "./relativeReference.ts";
import type { RootedPath } from "./rootedPath.ts";
import type { ScopeFolders } from "./scopes.ts";
import type { PreparedTable } from "./tableCompile.ts";
import { serializeTableFile } from "./tableHtml.ts";
import {
  holdsPath,
  isNewerFormatVersion,
  newRowValues,
  newTableRow,
  type TableColumn,
  type TableFile,
  type TableRow,
  type TableShape,
  tableCell,
  unusedRowId,
} from "./types.ts";
import { readTableShape } from "./writeTableNode.ts";

type Cells = Readonly<Record<string, string>>;
export type RowUpdate = Pick<FlowUpdateRowRequestBody, "match" | "place" | "id" | "onlyUnchanged" | "values">;

export interface TableWriteContext {
  now: Date;
  targetPath: string;
  /** Original HTML for comparing whole writes byte for byte. An in-memory
   * host can omit it to compare the two serialized snapshots. */
  original?: string;
  /** Supply both folders for values a Flow gives, whose paths are read as
   * written, as a wired path is. Without them the caller gives cells exactly
   * as the Table stores them. */
  paths?: { sourceDir: string; tableDir: string; scopes: ScopeFolders };
}

export class RefusedTableChange extends Error {
  override name = "RefusedTableChange";
}

function writable(table: TableFile, targetPath: string, kind: "Table" | "file"): void {
  if (isNewerFormatVersion(table.version)) {
    throw new RefusedTableChange(`"${targetPath}" is a ${kind} this version of Pragma can't fully read`);
  }
}

function checkColumns(prepared: PreparedTable, targetPath: string, fields: string[]): void {
  writable(prepared.table, targetPath, "Table");
  if (!prepared.table.columns.length) throw new RefusedTableChange(`"${targetPath}" has no columns yet`);
  const unknown = fields.find((id) => !prepared.columnsById.has(id));
  if (unknown !== undefined) throw new RefusedTableChange(`"${targetPath}" has no column "${unknown}"`);
}

function written(column: TableColumn, given: string, paths: TableWriteContext["paths"]): string {
  if (!paths || !holdsPath(column.type) || !given.trim()) return given;
  const value = given.trim();
  let target: RootedPath;
  try {
    target = resolveWiredPath(paths.sourceDir, value);
  } catch (error) {
    throw new RefusedTableChange(error instanceof Error ? error.message : String(error));
  }
  const folder = /[/\\]$/.test(value);
  const reference = formatWrittenPath(paths.tableDir, target, { form: "markdown", scopes: paths.scopes, folder });
  if (reference === undefined) {
    throw new RefusedTableChange(`A Table in a library can only name files in that library, not "${value}"`);
  }
  return reference;
}

function writtenCells(columns: readonly TableColumn[], values: Cells, paths: TableWriteContext["paths"]): Cells {
  if (!paths) return values;
  return Object.fromEntries(
    columns
      .filter(({ id }) => Object.hasOwn(values, id))
      .map((column) => [column.id, written(column, values[column.id], paths)]),
  );
}

function stamped(table: TableFile, now: Date): TableFile {
  return { ...table, metadata: stampTableDates(table.metadata, localDay(now)) };
}

export function addRow(prepared: PreparedTable, values: Cells, context: TableWriteContext): TableFile {
  checkColumns(prepared, context.targetPath, Object.keys(values));
  const { table } = prepared;
  const row = newTableRow(table, writtenCells(table.columns, values, context.paths), context.now);
  return stamped({ ...table, rows: [...table.rows, row] }, context.now);
}

function entry(dir: string, value: string, form: PathForm): string {
  const read = readWrittenPath(dir, value.trim(), form);
  return read ? formatRootPath(read.target, read.folder) : value.trim();
}

function quotedCell(value: string): string {
  return JSON.stringify(value.length > 60 ? `${value.slice(0, 59)}…` : value);
}

function noSingleRow(targetPath: string, found: number, place: number | undefined, key?: [string, string]): string {
  if (place !== undefined) {
    const row = `Row ${place + 1} of "${targetPath}" is no longer as the run read it`;
    return found === 0 ? row : `${row}, and ${found} rows now match it`;
  }
  const what = key ? `${key[0]} ${quotedCell(key[1])}` : "every field of the row to find";
  if (found === 0) return `No row of "${targetPath}" has ${what}`;
  return `${found} rows of "${targetPath}" have ${what}. Give a field that tells them apart.`;
}

function rowToUpdate(prepared: PreparedTable, request: RowUpdate, context: TableWriteContext): number {
  const { targetPath, paths } = context;
  const { match, place, id, onlyUnchanged, values } = request;
  const fields = Object.keys(match);
  if (!fields.length) throw new RefusedTableChange("The row to find has no fields to match");
  checkColumns(prepared, targetPath, [...fields, ...Object.keys(values)]);
  const {
    columnsById,
    table: { rows },
  } = prepared;
  const holds = (row: TableRow) =>
    fields.every((key) => {
      const cell = tableCell(row.values, key) ?? "";
      const wanted = match[key];
      if (paths && holdsPath(columnsById.get(key)?.type ?? "text") && cell.trim() && wanted.trim()) {
        return entry(paths.tableDir, cell, "markdown") === entry(paths.sourceDir, wanted, "wikilink");
      }
      return cell === wanted;
    });

  // Matching by cells after an id disappears could redirect an update
  // from a deleted row to a surviving row with the same values.
  if (id !== undefined) {
    const indexes = prepared.rowIndexesById.get(id);
    if (!indexes) {
      const read =
        place === undefined ? `The row with id "${id}" in "${targetPath}"` : `Row ${place + 1} of "${targetPath}"`;
      throw new RefusedTableChange(`${read} was deleted since the run read it`);
    }
    if (indexes.length > 1) {
      const places = indexes.map((index) => index + 1);
      const shared = `Rows ${places.slice(0, -1).join(", ")} and ${places.at(-1)} of "${targetPath}"`;
      throw new RefusedTableChange(`${shared} share the id of the row the run read, so none was changed`);
    }
    const [index] = indexes;
    if (onlyUnchanged && !holds(rows[index])) {
      throw new RefusedTableChange(
        `Row ${index + 1} of "${targetPath}" changed since the run read it, so it was left alone`,
      );
    }
    return index;
  }
  if (place !== undefined && rows[place] && holds(rows[place])) return place;
  const found = rows.flatMap((row, index) => (holds(row) ? [index] : []));
  if (found.length !== 1) {
    const column = fields.length === 1 ? columnsById.get(fields[0]) : undefined;
    const key: [string, string] | undefined = column && [column.label || column.id, match[column.id]];
    throw new RefusedTableChange(noSingleRow(targetPath, found.length, place, key));
  }
  return found[0];
}

export function updateRow(prepared: PreparedTable, request: RowUpdate, context: TableWriteContext): TableFile {
  const index = rowToUpdate(prepared, request, context);
  const { table } = prepared;
  const row = table.rows[index];
  const cells = writtenCells(table.columns, request.values, context.paths);
  if (Object.keys(cells).every((id) => (tableCell(row.values, id) ?? "") === cells[id])) return table;
  const rows = table.rows.slice();
  rows[index] = { ...row, values: { ...row.values, ...cells } };
  return stamped({ ...table, rows }, context.now);
}

/** A whole write keeps an id only for an unchanged row at the same place.
 * Compare the original bytes before stamping dates so a repeated write
 * leaves the file alone. */
export function writeTable(
  prepared: PreparedTable,
  shape: TableShape,
  rows: readonly Cells[],
  context: TableWriteContext,
): TableFile {
  const { table } = prepared;
  writable(table, context.targetPath, "file");
  let checked: TableShape;
  try {
    checked = readTableShape(shape);
  } catch (error) {
    throw new RefusedTableChange(error instanceof Error ? error.message : String(error));
  }
  const { columns } = checked;
  const ids = new Set(columns.map(({ id }) => id));
  const taken = new Set(prepared.rowIndexesById.keys());
  const out = rows.map((row, index) => {
    const unknown = Object.keys(row).find((id) => !ids.has(id));
    if (unknown !== undefined) throw new RefusedTableChange(`Row ${index + 1} has no column "${unknown}"`);
    const values = newRowValues(columns, writtenCells(columns, row, context.paths), context.now);
    const old = prepared.rowIdAt(index);
    if (old && columns.every(({ id }) => (tableCell(table.rows[index].values, id) ?? "") === values[id])) {
      return { id: old, values };
    }
    const id = unusedRowId(taken);
    taken.add(id);
    return { id, values };
  });
  const next: TableFile = {
    version: table.version,
    name: table.name,
    metadata: table.metadata ?? [],
    ...checked,
    rows: out,
    links: table.links,
  };
  if (serializeTableFile(next) === (context.original ?? serializeTableFile(table))) return table;
  return stamped(next, context.now);
}
