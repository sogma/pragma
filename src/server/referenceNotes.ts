import { type ClassRow, measureOf, rowValue } from "../protocol/class.ts";
import { isPrivate } from "../protocol/frontmatter.ts";
import { splitNoteTitle } from "../protocol/markdownTitle.ts";
import {
  type ReferenceProperty,
  type ReferenceQuery,
  type ReferenceSelection,
  referenceMatches,
} from "../protocol/resolveReferencesNode.ts";
import type { TableColumn } from "../protocol/types.ts";
import { folderRows, readClassRows } from "./classRows.ts";
import { readSpaceFile } from "./spaceFiles.ts";

const visible = (row: ClassRow) => !row.error && !isPrivate(row.properties);

function stateProperties(rows: ClassRow[], fields: TableColumn[]): ReferenceProperty[] {
  const options = new Map<string, ReferenceProperty>();
  const labels = new Map(fields.map((field) => [field.id, field.label]));
  for (const field of fields) {
    const date = field.type === "date" || field.type === "datetime";
    if (field.id.startsWith("file.") || (!date && !["number", "integer", "score"].includes(field.type))) continue;
    options.set(field.id, { key: field.id, label: field.label, type: date ? "text" : "number" });
  }
  for (const row of rows) {
    if (!visible(row)) continue;
    for (const [key, raw] of Object.entries(row.properties)) {
      if (key.startsWith("file.") || options.has(key)) continue;
      const value = measureOf(raw);
      if (value) options.set(key, { key, label: labels.get(key) ?? key, type: "number" in value ? "number" : "text" });
    }
  }
  return [...options.values()];
}

export async function readReferenceNotes(
  spaceRoot: string,
  source: string,
  byClass: boolean,
  query: ReferenceQuery,
): Promise<ReferenceSelection> {
  const collection = byClass
    ? await readClassRows(spaceRoot, source)
    : { rows: await folderRows(spaceRoot, [{ folder: source, subfolders: true }], ""), fields: [] };
  const rows = collection.rows.filter((row) => row.kind === "note");
  const properties = stateProperties(rows, collection.fields);
  const notes: ReferenceSelection["notes"] = [];
  if (!query.text.trim()) return { properties, notes };

  const body = async (row: ClassRow) => splitNoteTitle(await readSpaceFile(spaceRoot, row.path)).body;
  for (const { main, state } of referenceMatches(rows, query, visible)) {
    notes.push({
      name: String(rowValue(main, "file.name")),
      path: `/${main.path}`,
      body: await body(main),
      state: state && query.stateBy ? String(state.properties[query.stateBy]) : "",
      state_path: state ? `/${state.path}` : "",
      state_body: state ? await body(state) : "",
    });
  }
  return { properties, notes };
}
