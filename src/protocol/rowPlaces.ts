// Where a row a Flow hands on was read: its Table, by address, its place
// there, from 0, and its id when it has one, as Update Row finds it again.
// Kept beside the record, keyed by the record itself, never as a field of
// it: a field would show in Show Object and Get Field, reach a run's
// returned results and change what reuse compares.
//
// A node that builds a record afresh hands on no place, as it should: what
// it hands on is no longer the row as read.

import { rowWithId, type TableRow } from "./types.ts";

export interface RowPlace {
  table: string;
  index: number;
  id?: string;
}

const places = new WeakMap<object, RowPlace>();

/** Records that `record` is the row at `index` of the Table at `table`,
 * with the id it has there. */
export function placeRow(record: object, table: string, index: number, id?: string): void {
  places.set(record, id ? { table, index, id } : { table, index });
}

/** `row`'s id among `rows`, when no other row repeats it. */
export function soleRowId(rows: readonly TableRow[], row: TableRow): string | undefined {
  return row.id && rowWithId(rows, row.id) === row ? row.id : undefined;
}

/** Where a row handed on was read, when it is one. */
export function rowPlace(value: unknown): RowPlace | undefined {
  return typeof value === "object" && value !== null ? places.get(value) : undefined;
}
