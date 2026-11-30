// Where a row a Flow hands on was read: its Table, by address, and its place
// there, from 0, as Update Row looks for it again. Kept beside the record,
// keyed by the record itself, never as a field of it: a field would show in
// Show Object and Get Field, reach a run's returned results and change what
// reuse compares.
//
// A node that builds a record afresh hands on no place, as it should: what
// it hands on is no longer the row as read.

export interface RowPlace {
  table: string;
  index: number;
}

const places = new WeakMap<object, RowPlace>();

/** Records that `record` is the row at `index` of the Table at `table`. */
export function placeRow(record: object, table: string, index: number): void {
  places.set(record, { table, index });
}

/** Where a row handed on was read, when it is one. */
export function rowPlace(value: unknown): RowPlace | undefined {
  return typeof value === "object" && value !== null ? places.get(value) : undefined;
}
