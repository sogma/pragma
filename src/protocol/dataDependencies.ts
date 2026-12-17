import { ADD_ROW_NODE_TYPE, addRowColumns } from "./addRowNode.ts";
import { measureOf } from "./class.ts";
import { columnPinsConfig } from "./columnPins.ts";
import { classQueryLines, LOAD_CLASS_NODE_TYPE, linePortId } from "./loadClassNode.ts";
import { prepareTable } from "./tableCompile.ts";
import {
  type ClassFile,
  type FlowNodeInstance,
  isComparisonTest,
  isNewerFormatVersion,
  type TableFile,
  testTakesValues,
} from "./types.ts";
import { UPDATE_ROW_NODE_TYPE, updateRowColumns } from "./updateRowNode.ts";

/** A row writer only depends on columns its pins supply. A whole record
 * arriving on a wire can only be checked when the run has its fields. */
export function tableDependencyProblem(
  node: FlowNodeInstance,
  wired: ReadonlySet<string>,
  table: TableFile,
): string | undefined {
  if (node.type === "loadRow") {
    const { selectedValue } = node.config;
    if (typeof selectedValue !== "string" || !selectedValue) return undefined;
    const first = table.columns[0];
    if (!first || !table.rows.some((row) => row.values[first.id] === selectedValue)) {
      return `The Table no longer has a row "${selectedValue}".`;
    }
    return undefined;
  }
  if (node.type !== ADD_ROW_NODE_TYPE && node.type !== UPDATE_ROW_NODE_TYPE) return undefined;
  if (wired.has("path")) return undefined;
  if (isNewerFormatVersion(table.version))
    return "This version of Pragma can't fully read the Table, so it's read-only.";
  if (!table.columns.length) return "The Table has no columns yet.";

  const saved = columnPinsConfig(node.config);
  const pins = node.type === ADD_ROW_NODE_TYPE ? addRowColumns(node.config) : updateRowColumns(node.config);
  const { columnsById, problems } = prepareTable({ columns: table.columns, rows: [] });
  for (const { id, type } of pins) {
    if (!wired.has(id) && !(Object.hasOwn(saved.values, id) && saved.values[id])) continue;
    const column = columnsById.get(id);
    if (!column) return `The Table has no column "${id}".`;
    if (problems.some((problem) => problem.column.id === id))
      return `The Table has no unambiguous, readable column "${id}".`;
    if (column.type !== type) return `Column "${id}" changed from ${type} to ${column.type}.`;
  }
  return undefined;
}

/** A Class's fields describe the properties it shows. A query may use any
 * property its rows hold, including ones absent from the definition. */
export function classDependencyProblem(
  node: FlowNodeInstance,
  wired: ReadonlySet<string>,
  file: ClassFile,
): string | undefined {
  if (node.type !== LOAD_CLASS_NODE_TYPE || wired.has("path")) return undefined;
  const used = new Set<string>();
  for (const line of classQueryLines(node.config)) {
    const property = line.property.trim();
    if (!property || !testTakesValues(line.test)) continue;
    const pin = linePortId(line);
    if (wired.has(pin)) {
      if (used.has(pin)) return `More than one filter uses the wired input "${pin}".`;
      used.add(pin);
      continue;
    }
    if (isComparisonTest(line.test) && line.values.length && !line.values.some(measureOf)) {
      const label = file.fields.find((field) => field.id === property)?.label || property;
      return `The "${label}" filter needs a number or date to compare against.`;
    }
  }
  return undefined;
}
