import { isColumnType, type TableColumn, type TableFile, type TableRow } from "./types.ts";

/** A read can supply just the cells and their columns. A write needs the
 * whole file, so it can keep its title, metadata, layout and links. */
export interface TableData {
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableRow[];
}

export type TableProblem =
  | { code: "missing-column-id"; column: TableColumn }
  | { code: "duplicate-column-id"; column: TableColumn }
  | { code: "unknown-column-type"; column: TableColumn };

/** Indexes belong to one snapshot. Schema problems are reported separately
 * so a host can read a file without silently dropping a column or row. */
export interface PreparedTable<T extends TableData = TableFile> {
  readonly table: T;
  readonly columnsById: ReadonlyMap<string, TableColumn>;
  readonly rowIndexesById: ReadonlyMap<string, readonly number[]>;
  readonly problems: readonly TableProblem[];
  rowIdAt(index: number): string | undefined;
}

export function prepareTable<T extends TableData>(table: T): PreparedTable<T> {
  const columnsById = new Map<string, TableColumn>();
  const problems: TableProblem[] = [];
  for (const column of table.columns) {
    const { id } = column;
    if (!id) problems.push({ code: "missing-column-id", column });
    else if (columnsById.has(id)) problems.push({ code: "duplicate-column-id", column });
    if (column.unknownType || !isColumnType(column.type)) problems.push({ code: "unknown-column-type", column });
    // The last occurrence supplies the stored cell on a malformed header.
    columnsById.set(id, column);
  }

  const rowIndexesById = new Map<string, number[]>();
  for (const [index, { id }] of table.rows.entries()) {
    if (!id) continue;
    const indexes = rowIndexesById.get(id);
    if (indexes) indexes.push(index);
    else rowIndexesById.set(id, [index]);
  }
  return {
    table,
    columnsById,
    rowIndexesById,
    problems,
    rowIdAt(index) {
      const id = table.rows[index]?.id;
      return id && rowIndexesById.get(id)?.length === 1 ? id : undefined;
    },
  };
}
