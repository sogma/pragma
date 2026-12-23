// What the assistant may change in a Table, read as text. Each row's cells
// follow the columns by position, so a mistake moves values without breaking
// the file: a change is refused where the text could mean something else.
import { isDeepStrictEqual } from "node:util";
import { parseTableFile } from "../protocol/tableFile.ts";
import { serializeTableFile } from "../protocol/tableHtml.ts";
import {
  emptyFieldValue,
  emptyTable,
  holdsPath,
  newRowValue,
  type TableColumn,
  type TableFile,
  type TableRow,
  tableCell,
  unusedRowId,
} from "../protocol/types.ts";

/** A path a document newly names, as it is written there, and where. */
export interface NamedPath {
  value: string;
  where: string;
  /** `entry` is a file or a folder, which ends in `/`. */
  wants: "media" | "entry" | "file" | "folder" | "flow";
}

const cell = (row: TableRow | undefined, { id }: TableColumn) => (row && tableCell(row.values, id)) ?? "";

// The rows both hold under an id. One two rows share names neither.
function sharedRows(was: TableFile, wants: TableFile) {
  const now = Map.groupBy(wants.rows, ({ id }) => id);
  return [...Map.groupBy(was.rows, ({ id }) => id)].flatMap(([id, rows]) => {
    const same = now.get(id);
    return id && rows.length === 1 && same?.length === 1 ? [[rows[0], same[0]] as const] : [];
  });
}

/** The columns whose id a change replaces, which only the Table's own pane
 * can do, as it rewrites the Flows that name them: one whose label or cells
 * come back under a new id. */
export function columnIdChanges(was: TableFile, wants: TableFile): string[] {
  const kept = new Set(wants.columns.map((column) => column.id));
  const old = new Set(was.columns.map((column) => column.id));
  const added = wants.columns.filter((column) => !old.has(column.id));
  const rows = sharedRows(was, wants);
  return was.columns
    .filter((column) => !kept.has(column.id))
    .filter((column) => {
      const moved = (to: TableColumn) =>
        rows.some(([row]) => cell(row, column) !== "") &&
        rows.every(([row, now]) => cell(row, column) === cell(now, to));
      return added.some((to) => to.label === column.label || moved(to));
    })
    .map((column) => column.id);
}

// Whether the columns moved over cells left where they were, which puts each
// value under another column.
function leftBehind(was: TableFile, wants: TableFile): boolean {
  const rows = sharedRows(was, wants);
  const written = (columns: readonly TableColumn[], row: TableRow) => columns.map((column) => cell(row, column));
  const shared = was.columns.filter((column) => wants.columns.some(({ id }) => id === column.id));
  return (
    rows.some(([row, now]) => shared.some((column) => cell(row, column) !== cell(now, column))) &&
    rows.every(([row, now]) => isDeepStrictEqual(written(was.columns, row), written(wants.columns, now)))
  );
}

const EMPTY_CELL = "<td></td>";

// The first line written otherwise than Pragma writes it, since the reader
// skips markup it has no place for. A row may lack the cells of the `added`
// columns at the end, which stand empty in it.
function miswritten(text: string, table: TableFile, added = 0): string | undefined {
  const lines = text.trim().split("\n");
  const exact = serializeTableFile(table).trim().split("\n");
  const lacks = (line: string, whole: string) =>
    Array.from({ length: added }, (_, n) => `${EMPTY_CELL.repeat(n + 1)}</tr>`).some(
      (rest) => line.endsWith("</tr>") && line.slice(0, -"</tr>".length) + rest === whole,
    );
  const at = exact.findIndex((line, index) => line !== lines[index] && !lacks(lines[index] ?? "", line));
  if (at === -1 && lines.length === exact.length) return;
  const quoted = (line: string | undefined) => (line === undefined ? "nothing" : `\`${line.slice(0, 300)}\``);
  const index = at === -1 ? exact.length : at;
  return `Line ${index + 1} is ${quoted(lines[index])} where Pragma writes ${quoted(exact[index])}.`;
}

// What in a Table this version can't read keeps the whole of it from changing.
function unsupported({ version, columns }: TableFile): string | undefined {
  if (version !== emptyTable().version) return `its format version is ${JSON.stringify(version)}`;
  const unknown = columns.find((column) => column.unknownType || column.unknownAttributes);
  return unknown && `its column ${JSON.stringify(unknown.id)} has a type or an attribute Pragma doesn't know`;
}

// A row already there never gains an id. One without is told by its cells
// when unchanged, else by its place, its paths or its other cells, never by a
// value many rows share alone.
function rowsBefore({ columns, rows }: TableFile, prior: TableFile | undefined): (TableRow | undefined)[] {
  const priorRows = prior?.rows ?? [];
  // A column only one of the two has says nothing of which row is which.
  const known = columns.filter(({ id }) => prior?.columns.some((column) => column.id === id));
  const paths = known.filter(({ type }) => holdsPath(type));
  const others = known.filter(({ type }) => !holdsPath(type));
  const same = (row: TableRow, was: TableRow, among: readonly TableColumn[]) =>
    among.every((each) => cell(row, each) === cell(was, each));
  const filled = (row: TableRow, among: readonly TableColumn[]) => among.some((each) => cell(row, each));
  const cells = (row: TableRow) => JSON.stringify(known.map((each) => cell(row, each)));

  const left = new Set(priorRows.filter(({ id }) => !id));
  const byId = new Map(priorRows.map((row) => [row.id, row]));
  const byCells = Map.groupBy(left, cells);
  // Every unchanged row is claimed before a changed one looks for its own.
  const claimed = rows.map((row) => (row.id ? byId.get(row.id) : byCells.get(cells(row))?.shift()));
  for (const was of claimed) if (was) left.delete(was);
  let place = 0;
  return rows.map((row, index) => {
    const inPlace = priorRows[place];
    const found = () => {
      if (inPlace && left.has(inPlace) && same(row, inPlace, paths)) return inPlace;
      const among = [paths, others].filter((each) => filled(row, each));
      return [...left].find((was) => among.some((each) => same(row, was, each)));
    };
    const was = claimed[index] ?? (row.id ? undefined : found());
    if (was) {
      left.delete(was);
      place = priorRows.indexOf(was) + 1;
    }
    return was;
  });
}

// Gives each added row an id and what a new row starts with, and lists the
// paths the change sets.
function settle(table: TableFile, prior: TableFile | undefined): NamedPath[] {
  const { columns, rows } = table;
  const before = rowsBefore(table, prior);
  const ids = new Set([...(prior?.rows ?? []), ...rows].map(({ id }) => id));
  const old = new Set(prior?.columns.map((column) => column.id) ?? columns.map((column) => column.id));
  const now = new Date();
  const named: NamedPath[] = [];
  for (const [index, row] of rows.entries()) {
    const was = before[index];
    const added = !row.id && !was;
    if (added) {
      row.id = unusedRowId(ids);
      ids.add(row.id);
    }
    for (const column of columns) {
      // A blank cell reads as one left out: in a row or a column just added it
      // takes what the Table's own editor would start it with.
      if (!cell(row, column)) {
        if (added) row.values[column.id] = newRowValue(column, now);
        else if (!old.has(column.id)) row.values[column.id] = emptyFieldValue(column);
      }
      const value = cell(row, column);
      if (!holdsPath(column.type) || !value.trim() || value === cell(was, column)) continue;
      const where = `Row ${index + 1}, column ${JSON.stringify(column.id)}`;
      named.push({ value, where, wants: column.type === "media" ? "media" : "entry" });
    }
  }
  for (const { id, mediaFolder } of columns) {
    if (!mediaFolder?.trim() || mediaFolder === prior?.columns.find((column) => column.id === id)?.mediaFolder)
      continue;
    named.push({ value: mediaFolder, where: `Column ${JSON.stringify(id)}'s data-media-folder`, wants: "folder" });
  }
  for (const link of table.links ?? []) {
    if (!prior?.links?.includes(link)) named.push({ value: link, where: "The Table's links", wants: "flow" });
  }
  return named;
}

function columnProblem({ columns, card, smallCard }: TableFile): string | undefined {
  if (!columns.length) return "A Table needs at least one column.";
  const fields = new Set(columns.map((column) => column.id));
  if (fields.size < columns.length || columns.some((column) => !column.id.trim())) {
    return "Each column needs a `data-field` of its own.";
  }
  if ([...(card ?? []), ...(smallCard ?? [])].some((tile) => "field" in tile && !fields.has(tile.field))) {
    return "The Table's card names a column it doesn't have.";
  }
}

function rowIdProblem({ rows }: TableFile): string | undefined {
  const ids = new Set<string>();
  for (const { id } of rows) {
    if (!id) continue;
    if (!id.trim() || ids.has(id)) {
      return `A row's \`data-id\` is blank or used twice: ${JSON.stringify(id)}. Omit it on a new row.`;
    }
    ids.add(id);
  }
}

// What a change to a Table must leave as it is.
function heldProblem(was: TableFile, wants: TableFile): string | undefined {
  if (
    was.name !== wants.name ||
    was.version !== wants.version ||
    !isDeepStrictEqual(was.metadata ?? [], wants.metadata ?? [])
  ) {
    return "Leave the Table's title, metadata and format version as they are.";
  }
  const [renamed] = columnIdChanges(was, wants);
  if (renamed !== undefined) {
    return `Keep the \`${renamed}\` column's \`data-field\`, by which Flows and rows know it. To rename the column, change only its heading.`;
  }
  if (leftBehind(was, wants)) {
    return "The columns changed places but the cells didn't, so each value would fall under another column. A row's cells follow the columns by position: write them again in the new order.";
  }
}

/** A Table as the assistant wrote it, with what the host fills in and the
 * paths it newly names, or why it can't be taken. `before` is the text it
 * replaces, absent for a new Table. */
export function checkTableChange(
  text: string,
  before?: string,
): { text: string; named: NamedPath[] } | { problem: string } {
  const prior = before?.trim() ? parseTableFile(before) : undefined;
  if (before?.trim()) {
    const why = !prior
      ? "Pragma can't read it"
      : (unsupported(prior) ?? (miswritten(before, prior) && "it isn't written the way Pragma writes one"));
    if (why) return { problem: `This Table can't be changed from here: ${why}. Tell the user, who can edit it.` };
  }
  const table = parseTableFile(text);
  if (!table) return { problem: "This isn't a Table Pragma can read." };
  const why = unsupported(table);
  if (why) return { problem: `This Table can't be ${prior ? "changed that way" : "made"} from here: ${why}.` };
  const old = new Set(prior?.columns.map(({ id }) => id));
  const added = prior ? table.columns.length - 1 - table.columns.findLastIndex(({ id }) => old.has(id)) : 0;
  const line = miswritten(text, table, added);
  if (line) return { problem: `The Table isn't in Pragma's exact format. ${line}` };
  const problem = columnProblem(table) ?? rowIdProblem(table) ?? (prior && heldProblem(prior, table));
  if (problem) return { problem };
  const named = settle(table, prior);
  return { text: serializeTableFile(table), named };
}
