import {
  type ClassRow,
  classWorlds,
  isFileField,
  measureOf,
  namesWorldFolders,
  rowKeys,
  rowValue,
} from "../protocol/class.ts";
import { frontmatterDescription, isPrivate } from "../protocol/frontmatter.ts";
import { classRowRecord } from "../protocol/loadClassNode.ts";
import { splitNoteTitle } from "../protocol/markdownTitle.ts";
import { propertyFields } from "../protocol/propertyTypes.ts";
import {
  type ReferenceQuery,
  type ReferenceSelection,
  referenceKind,
  referenceMatches,
} from "../protocol/resolveReferencesNode.ts";
import type { TableColumn } from "../protocol/types.ts";
import { folderRows, type GrantedClass, readClassRows } from "./classRows.ts";
import { propertyTypesReader } from "./propertyTypes.ts";
import { readSpaceFile } from "./spaceFiles.ts";
import { listRootPaths } from "./tree.ts";

const visible = (row: ClassRow) => !row.error && !isPrivate(row.properties);

// An untyped date still needs a text pin for comparisons. Never infer a
// type from a private note, or override one declared by the source.
function filterTypes(rows: ClassRow[], declared: TableColumn[]): TableColumn[] {
  const types = new Map(declared.map((field) => [field.id, field]));
  for (const row of rows) {
    for (const [id, raw] of Object.entries(row.properties)) {
      if (isFileField(id) || types.has(id)) continue;
      const value = measureOf(raw);
      if (value)
        types.set(id, { id, label: id, type: "number" in value ? "number" : value.dayOnly ? "date" : "datetime" });
    }
  }
  return [...types.values()];
}

export async function readReferenceNotes(
  spaceRoot: string,
  source: string | GrantedClass,
  query: ReferenceQuery,
): Promise<ReferenceSelection> {
  const reader = propertyTypesReader(spaceRoot);
  async function readFolder(folder: string) {
    const { context: scope, types } = reader.placeAt(folder);
    return {
      rows: await folderRows(spaceRoot, [{ folder, subfolders: true }], scope, reader, "references"),
      fields: [],
      types: propertyFields(types),
      place: { folder, scope },
    };
  }
  const byClass = typeof source !== "string";
  const collection = byClass
    ? await readClassRows(spaceRoot, { kind: "references", ...source })
    : await readFolder(source);
  const rows = collection.rows.filter((row) => row.kind === "note" || referenceKind(row.path));
  const shown = rows.filter(visible);
  const result: ReferenceSelection = {
    fields: collection.fields,
    types: filterTypes(shown, collection.types),
    keys: rowKeys(shown),
    notes: [],
  };
  if (!query.text.trim()) return result;

  const place = collection.place;
  if (place && query.children && namesWorldFolders(query.children.filters) && !("worlds" in place)) {
    Object.assign(place, classWorlds(place.folder, (await listRootPaths(spaceRoot)).settings ?? {}));
  }
  const note = async (row: ClassRow) => {
    const description = frontmatterDescription(row.properties);
    return {
      name: String(rowValue(row, "file.name")),
      path: `/${row.path}`,
      body: row.kind === "note" ? splitNoteTitle(await readSpaceFile(spaceRoot, row.path)).body : "",
      ...(description ? { description } : {}),
    };
  };
  for (const { main, children } of referenceMatches(rows, query, visible, place)) {
    const selected = [];
    for (const child of children) {
      const types = byClass ? (child.types ?? collection.types) : propertyFields(reader.typesAt(child.path));
      selected.push({ ...(await note(child)), properties: classRowRecord(child, types) });
    }
    result.notes.push({ ...(await note(main)), children: selected });
  }
  return result;
}
