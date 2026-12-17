import {
  type ClassPlace,
  type ClassRow,
  classFolders,
  classViews,
  compareRowNames,
  prepareRules,
  type ReadFolder,
  rowKeys,
  viewFields,
  viewRows,
} from "./class.ts";
import { type ClassQuery, type ClassQueryResult, classRowRecord, queryRows } from "./loadClassNode.ts";
import { formatRootedPath, isWithinAddress, parseRootedPath } from "./rootedPath.ts";
import type { ClassFile, ClassView, TableColumn } from "./types.ts";

/** The definition and its scope determine the plan. Records belong to one
 * evaluation only, so a new listing needs no new plan. */
export interface PreparedClass {
  readonly place: ClassPlace;
  readonly folders: readonly ReadFolder[];
  readonly fields: TableColumn[];
  readonly types: TableColumn[];
  readonly views: ClassView[];
  matches(row: ClassRow): boolean;
}

export function prepareClass(file: ClassFile, place: ClassPlace, types: TableColumn[] = []): PreparedClass {
  const root = formatRootedPath({ root: parseRootedPath(place.scope).root, path: "" });
  const matches = prepareRules(file.filter, place);
  return {
    place,
    folders: classFolders(place, file.filter),
    fields: file.fields,
    types,
    views: classViews(file),
    matches: (row) => isWithinAddress(root, row.path) && matches(row),
  };
}

/** Hosts supply visible entries in tree order. Overlapping folders can
 * reach a file twice, and only a single folder has a shared tree order. */
export function classMembers(plan: PreparedClass, records: readonly ClassRow[]): ClassRow[] {
  const seen = new Set<string>();
  const rows = records.filter((row) => {
    if (seen.has(row.path)) return false;
    seen.add(row.path);
    return plan.matches(row);
  });
  return plan.folders.length > 1 ? rows.sort(compareRowNames) : rows;
}

/** The view narrows membership. Keep the two counts distinct so a host
 * can tell an empty view from an empty Class. */
export function selectClassView(plan: PreparedClass, records: readonly ClassRow[], index = 0) {
  const view = plan.views[index] ?? plan.views[0];
  const members = classMembers(plan, records);
  return {
    view,
    fields: viewFields(plan.fields, view),
    rows: viewRows(members, view, plan.place),
    total: members.length,
  };
}

/** A Flow queries the entire Class, independently of any view. Only
 * returned paths count as reads, even when more records matched. */
export function queryClass(
  plan: PreparedClass,
  records: readonly ClassRow[],
  query: ClassQuery = { filters: [] },
  typesFor?: (row: ClassRow) => TableColumn[] | undefined,
): ClassQueryResult & { paths: string[] } {
  const members = classMembers(plan, records);
  const kept = queryRows(members, query, plan.place);
  return {
    rows: kept.rows.map((row) => classRowRecord(row, row.types ?? typesFor?.(row) ?? plan.types)),
    matched: kept.matched,
    fields: plan.fields,
    types: plan.types,
    keys: rowKeys(members),
    paths: kept.rows.map((row) => row.path),
  };
}
