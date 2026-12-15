// A Class's rows, each read from its own file: the host's half of the rules
// src/protocol/class.ts states.
import { lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SpaceTreeNode } from "../protocol/api.ts";
import {
  type ClassPlace,
  type ClassRow,
  classFolders,
  classWorlds,
  compareRowNames,
  folderInScope,
  isRowEntry,
  matchesRules,
  namesWorldFolders,
  type ReadFolder,
  readsFolder,
  rowKeys,
  rowKindOf,
  tableRowValues,
} from "../protocol/class.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { isNamed } from "../protocol/entryName.ts";
import { fountainTitlePage } from "../protocol/fountainLines.ts";
import { type ClassQuery, type ClassQueryResult, classRowRecord, queryRows } from "../protocol/loadClassNode.ts";
import { type PropertyTypes, propertyFields } from "../protocol/propertyTypes.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import { basenameOf, dirnameOf, formatRootedPath } from "../protocol/rootedPath.ts";
import { rootedScopeOf } from "../protocol/scopes.ts";
import { type ClassFile, formatUtcDateTime, splitDocumentName, type TableColumn } from "../protocol/types.ts";
import { documentIndex } from "./documentIndex.ts";
import { presetPaths } from "./presets.ts";
import { propertyTypesAt, propertyTypesReader } from "./propertyTypes.ts";
import { formatWithinRoot, isSpaceTarget, namedEntryPath, resolveHeldPath, resolveRootedPath } from "./rootedFiles.ts";
import { buildTree, listRootPaths, rootScopesOnDisk, scopeBlockOnDisk, spaceListing } from "./tree.ts";

function isFile(absolutePath: string): boolean {
  return lstatSync(absolutePath, { throwIfNoEntry: false })?.isFile() ?? false;
}

/** The scope `folder` sits in, as a rooted folder, by the scopes on disk. */
export function scopeFolderOf(spaceRoot: string, folder: string): string {
  return rootedScopeOf(rootScopesOnDisk(spaceRoot, folder), folder);
}

function classPlaceOf(spaceRoot: string, classPath: string): ClassPlace {
  const folder = dirnameOf(classPath);
  return { scope: scopeFolderOf(spaceRoot, folder), folder };
}

/** The rows `classPath` holds: those of the folders its Folder rule
 * names, else of its whole root, kept by its filter. A Class file that
 * can't be read gives none at all. */
export async function classRows(spaceRoot: string, classPath: string): Promise<ClassRow[]> {
  return (await readClassRows(spaceRoot, classPath)).rows;
}

/** The rows a Load Class query keeps of `classPath`'s, each as a Flow takes
 * it, how many matched before its limit, and the files they were read from. */
export async function queryClassRows(
  spaceRoot: string,
  classPath: string,
  query: ClassQuery,
): Promise<ClassQueryResult & { paths: string[] }> {
  const read = await readClassRows(spaceRoot, classPath);
  const kept = queryRows(read.rows, query, read.place);
  return {
    rows: kept.rows.map((row) => classRowRecord(row, row.types ?? read.types)),
    matched: kept.matched,
    fields: read.fields,
    types: read.types,
    keys: rowKeys(read.rows),
    paths: kept.rows.map((row) => row.path),
  };
}

// The Class's rows, its place, and the types its context gives: a row whose
// own context gives others carries them.
export async function readClassRows(
  spaceRoot: string,
  classPath: string,
): Promise<{ rows: ClassRow[]; place?: ClassPlace; fields: TableColumn[]; types: TableColumn[] }> {
  const resolved = resolveRootedPath(spaceRoot, classPath, "read");
  const file = parseClassFile(await readFile(resolved.filePath, "utf8"));
  if (!file) return { rows: [], fields: [], types: [] };
  const rooted = formatRootedPath(resolved.rooted);
  const place = classPlaceOf(spaceRoot, rooted);
  if (namesWorldFolders(file.filter)) {
    Object.assign(place, classWorlds(place.folder, (await listRootPaths(resolved.rootDir)).settings ?? {}));
  }
  const types = propertyTypesReader(spaceRoot);
  const rows = await folderRows(spaceRoot, classFolders(place, file.filter), place.scope, types);
  const context = types.contextOf(rooted);
  return {
    rows: rows
      .filter((row) => matchesRules(row, file.filter, place))
      .map((row) =>
        types.contextOf(row.path) === context ? row : { ...row, types: propertyFields(types.typesAt(row.path)) },
      ),
    place,
    fields: file.fields,
    types: propertyFields(types.typesAt(rooted)),
  };
}

/** The rows `folders` hold: each one's, by the tree's visibility and in the
 * folder's own order, as the tree shows it, so a row dragged here or in the
 * tree lands in place in both. A folder with its subfolders gives them
 * depth-first, as the tree lists them. Each row's folder is written from
 * `scope`, the Class's scope's folder.
 *
 * Rows from several folders are in name order instead, since no one folder's
 * order covers them, and a file reached twice is one row. A folder this host
 * can't read gives none. */
export async function folderRows(
  spaceRoot: string,
  folders: readonly ReadFolder[],
  scope: string,
  types = propertyTypesReader(spaceRoot),
): Promise<ClassRow[]> {
  const rows = new Map<string, ClassRow>();
  const isPreset = presetPaths(spaceRoot);
  for (const { folder, subfolders } of folders) {
    let nodes: SpaceTreeNode[];
    let target: ReturnType<typeof resolveHeldPath>;
    try {
      target = resolveHeldPath(spaceRoot, folder, "read");
      const treeRoot = isSpaceTarget(target) ? "space" : "library";
      const listing = treeRoot === "space" ? spaceListing() : {};
      const depth = subfolders ? Number.POSITIVE_INFINITY : 1;
      nodes = await buildTree(target.filePath, target.rootDir, treeRoot, { depth, ...listing });
    } catch {
      continue;
    }
    // A Class lists presets only from among them.
    collect(target, target.filePath, nodes, rows, {
      skipsPresets: isPreset(folder) ? undefined : isPreset,
      scope,
      typesAt: types.typesAt,
    });
  }
  const listed = [...rows.values()];
  return folders.length > 1 ? listed.sort(compareRowNames) : listed;
}

/** The row `doc`, a document in the space, makes in the Class `file` at
 * `classPath`, or undefined when the Class doesn't hold it: as the Class's
 * rows list it, without reading any other. */
export function classRowOf(
  spaceRoot: string,
  classPath: string,
  file: ClassFile,
  doc: { path: string; filePath: string },
): ClassRow | undefined {
  // A folder's row is its `index.md`, listed by the folder holding it.
  const indexed = isNamed(basenameOf(doc.path), "index.md");
  const entry = indexed ? dirnameOf(doc.path) : doc.path;
  const node = { name: basenameOf(entry), type: indexed ? ("directory" as const) : ("file" as const) };
  if (entry === "" || isHiddenPath(entry) || !isRowEntry(node.name, node.type, indexed)) return undefined;
  const folder = dirnameOf(entry);
  const place = classPlaceOf(spaceRoot, classPath);
  // A World folder holding the row is named by a scope above it, and the
  // Class's own by one above the Class.
  if (namesWorldFolders(file.filter)) {
    const blocks = { ...scopesAbove(spaceRoot, dirnameOf(classPath)), ...scopesAbove(spaceRoot, folder) };
    Object.assign(place, classWorlds(place.folder, blocks));
  }
  const isPreset = presetPaths(spaceRoot);
  const reached = classFolders(place, file.filter).some(
    (read) => readsFolder(read, folder) && (isPreset(read.folder) || !isPreset(entry)),
  );
  if (!reached) return undefined;
  const row = readRow(doc.filePath, doc.path, node, folderInScope(place.scope, folder), (rooted) =>
    propertyTypesAt(spaceRoot, rooted),
  );
  return matchesRules(row, file.filter, place) ? row : undefined;
}

// Each scope's `pragma` value at or above the space folder `folder`, by its
// folder.
function scopesAbove(spaceRoot: string, folder: string): Record<string, unknown> {
  const blocks: Record<string, unknown> = {};
  for (let at = folder; ; at = dirnameOf(at)) {
    blocks[at] = scopeBlockOnDisk(spaceRoot, at);
    if (at === "") return blocks;
  }
}

// A folder's row comes before the rows below it. A walk that stopped at the
// read folder's own level lists its folders without children, so only a
// read with its subfolders descends. A folder's row sits in the folder
// holding it.
function collect(
  target: ReturnType<typeof resolveRootedPath>,
  dir: string,
  nodes: readonly SpaceTreeNode[],
  rows: Map<string, ClassRow>,
  walk: { skipsPresets?: (path: string) => boolean; scope: string; typesAt: (rooted: string) => PropertyTypes },
): void {
  const folder = folderInScope(walk.scope, formatWithinRoot(target, dir));
  for (const node of nodes) {
    const absolute = path.join(dir, node.name);
    if (walk.skipsPresets?.(formatWithinRoot(target, absolute))) continue;
    const file = node.type === "directory" ? namedEntryPath(absolute, "index.md") : absolute;
    const rowPath = formatWithinRoot(target, file);
    if (!rows.has(rowPath) && isRowEntry(node.name, node.type, node.type === "directory" && isFile(file))) {
      rows.set(rowPath, readRow(file, rowPath, node, folder, walk.typesAt));
    }
    if (node.children) collect(target, absolute, node.children, rows, walk);
  }
}

// A row's title and values, as its kind keeps them, beside the file's own
// facts. A folder's row is its `index.md`, a note named for the folder.
// A Table's values are typed by its own context's types, which `typesAt`
// reads only for a Table, the one kind whose values are all text.
function readRow(
  file: string,
  rowPath: string,
  node: Pick<SpaceTreeNode, "name" | "type">,
  folder: string,
  typesAt: (rooted: string) => PropertyTypes,
): ClassRow {
  const kind = node.type === "directory" ? "note" : (rowKindOf(node.name) ?? "note");
  const stem = node.type === "directory" ? node.name : splitDocumentName(node.name).stem;
  const stats = lstatSync(file);
  const facts = {
    path: rowPath,
    name: node.name,
    kind,
    size: stats.size,
    modified: formatUtcDateTime(stats.mtime),
    folder,
  };
  if (kind === "note") {
    const { data, title, error } = documentIndex().noteHead(file);
    const inlineTags = documentIndex().inlineTags(file);
    return {
      ...facts,
      title: title ?? stem,
      properties: data,
      ...(error ? { error } : {}),
      ...(inlineTags.length > 0 ? { inlineTags } : {}),
    };
  }
  if (kind === "screenplay") {
    // Keys in lower case, as a field reads them in any case; the first of a
    // key named twice.
    const properties: Record<string, unknown> = {};
    for (const { key, value } of fountainTitlePage(readFileSync(file, "utf8"))) {
      properties[key.toLowerCase()] ??= value;
    }
    const title = typeof properties.title === "string" && properties.title ? properties.title : stem;
    return { ...facts, title, properties };
  }
  if (kind === "table") {
    const { title, metadata } = documentIndex().tableHead(file);
    return { ...facts, title: title ?? stem, properties: tableRowValues(metadata, typesAt(rowPath)) };
  }
  return { ...facts, title: stem, properties: {} };
}
