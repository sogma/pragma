// Load Class's query: the rules a node narrows a Class's rows by, its sort
// and its limit, read alike by the card, the run and the host that answers.
import { type ClassPlace, type ClassRow, FILE_FIELDS, rowValue, viewRows } from "./class.ts";
import { formatRootPath, readWrittenPath } from "./relativeReference.ts";
import { dirnameOf } from "./rootedPath.ts";
import {
  type ClassRule,
  type FieldValueType,
  type FlowPort,
  holdsPath,
  isComparisonTest,
  type TableColumn,
  testTakesValues,
} from "./types.ts";

export const LOAD_CLASS_NODE_TYPE = "loadClass";

/** One of the node's filter lines: a Class rule, with the id its pin is
 * named by, kept when a line above it goes, and the type that pin takes. */
export interface ClassQueryLine extends ClassRule {
  id: number;
  pin: "number" | "text";
}

export interface ClassQuery {
  filters: ClassRule[];
  sort?: { property: string; order: "asc" | "desc" };
  limit?: number;
}

/** What the host answers: the rows kept, cut to the limit, each as text, and
 * how many matched before the cut. Beside them, as a Table's read gives its
 * columns, what a node's filter editor offers: the Class's fields, the types
 * its context gives, and the keys its rows use, `list` where one holds a list. */
export interface ClassQueryResult {
  rows: Record<string, string>[];
  matched: number;
  fields: TableColumn[];
  types: TableColumn[];
  keys: { key: string; list: boolean }[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A comparison's pin takes a number, any other test's text: a date is
 * compared as the text that spells it. */
export function linePinType(test: string, keyType: FieldValueType | undefined): "number" | "text" {
  return isComparisonTest(test) && keyType !== "date" && keyType !== "datetime" ? "number" : "text";
}

/** The node's lines as its config holds them. A line that isn't one is left
 * out, and one with no property filters nothing, as a Class's does. */
export function classQueryLines(config: Record<string, unknown>): ClassQueryLine[] {
  const raw = Array.isArray(config.filters) ? config.filters : [];
  const lines: ClassQueryLine[] = [];
  for (const each of raw) {
    if (!isRecord(each) || typeof each.property !== "string" || typeof each.test !== "string") continue;
    const id = typeof each.id === "number" && Number.isInteger(each.id) && each.id > 0 ? each.id : lines.length + 1;
    const values = Array.isArray(each.values) ? each.values.filter((value) => typeof value === "string") : [];
    const pin = each.pin === "number" ? "number" : "text";
    lines.push({ id, property: each.property, test: each.test, values, pin });
  }
  return lines;
}

/** A line's id that no line of `lines` holds, for a new one. */
export function nextLineId(lines: readonly { id: number }[]): number {
  return lines.reduce((top, line) => Math.max(top, line.id), 0) + 1;
}

/** The pin a line's value may come in on. */
export function linePortId(line: { id: number }): string {
  return `filter_${line.id}`;
}

/** A pin per line, in the lines' order, typed as its line stores it and
 * named for its property. Each is optional: unwired, the typed value holds. */
export function classQueryPins(config: Record<string, unknown>): FlowPort[] {
  return classQueryLines(config).map((line) => ({
    id: linePortId(line),
    type: line.pin,
    label: line.property.trim() || linePortId(line),
    required: false,
  }));
}

function sortOf(config: Record<string, unknown>): ClassQuery["sort"] {
  const property = typeof config.sortBy === "string" ? config.sortBy.trim() : "";
  if (!property) return undefined;
  return { property, order: config.sortOrder === "desc" ? "desc" : "asc" };
}

function limitOf(value: unknown): number | undefined {
  const limit = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof limit === "number" && Number.isInteger(limit) && limit >= 1 ? limit : undefined;
}

/** The query a node's config makes, each line's values replaced by the ones
 * `wired` brings for its pin. A line that says nothing yet, no property, or
 * no values where its test reads them, is left out, as a Class leaves it. */
export function classQueryOf(config: Record<string, unknown>, wired: Record<string, string[]> = {}): ClassQuery {
  const filters = classQueryLines(config)
    .map(({ property, test, values, ...line }) => ({
      property: property.trim(),
      test,
      values: testTakesValues(test) ? (wired[linePortId(line)] ?? values) : [],
    }))
    .filter((rule) => rule.property !== "" && !(testTakesValues(rule.test) && rule.values.length === 0));
  const sort = sortOf(config);
  const limit = limitOf(config.limit);
  return { filters, ...(sort ? { sort } : {}), ...(limit ? { limit } : {}) };
}

/** A query as a request carries it, refused whole when any part isn't one. */
export function readClassQuery(value: unknown): ClassQuery {
  if (!isRecord(value) || !Array.isArray(value.filters)) throw new Error("Missing query");
  const filters = value.filters.map((rule) => {
    if (!isRecord(rule) || typeof rule.property !== "string" || typeof rule.test !== "string") {
      throw new Error("A filter needs a property and a test");
    }
    if (!Array.isArray(rule.values) || rule.values.some((each) => typeof each !== "string")) {
      throw new Error("A filter's values must be text");
    }
    return { property: rule.property, test: rule.test, values: rule.values as string[] };
  });
  const sort = isRecord(value.sort) ? sortOf({ sortBy: value.sort.property, sortOrder: value.sort.order }) : undefined;
  const limit = limitOf(value.limit);
  return { filters, ...(sort ? { sort } : {}), ...(limit ? { limit } : {}) };
}

/** The rows a query keeps of a Class's, sorted as a view sorts, else in the
 * Class's own order, and how many matched before the limit. */
export function queryRows(
  rows: readonly ClassRow[],
  query: ClassQuery,
  place?: ClassPlace,
): { rows: ClassRow[]; matched: number } {
  const kept = viewRows(rows, { name: "", layout: "list", filter: query.filters, sort: query.sort }, place);
  return { rows: query.limit ? kept.slice(0, query.limit) : kept, matched: kept.length };
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(textOf).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/** A row as a Flow takes it: each value as text, as its cell shows it, a
 * list's items joined with ", ", and a media or path value handed on from
 * the root; then its file's facts. `types` are the ones its own file's
 * context gives its keys. */
export function classRowRecord(row: ClassRow, types: readonly TableColumn[]): Record<string, string> {
  const docDir = dirnameOf(row.path);
  const typeOf = (key: string) => types.find((field) => field.id === key)?.type;
  const record: Record<string, string> = {};
  for (const [key, value] of Object.entries(row.properties)) {
    const text = textOf(value);
    const type = typeOf(key);
    const read = type && holdsPath(type) && text.trim() ? readWrittenPath(docDir, text.trim(), "markdown") : undefined;
    record[key] = read ? formatRootPath(read.target, read.folder) : text;
  }
  for (const fact of FILE_FIELDS) record[fact.id] = textOf(rowValue(row, fact.id));
  return record;
}
