// The host walks visible entries and reads each file in its own scope.
// Class membership and ordering are shared with hosts without a filesystem.
import { lstatSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SpaceTreeNode } from "../protocol/api.ts";
import {
  type ClassPlace,
  type ClassRow,
  classWorlds,
  folderInScope,
  isRowEntry,
  namesWorldFolders,
  type ReadFolder,
  readsFolder,
  rowKindOf,
  tableRowValues,
} from "../protocol/class.ts";
import { classMembers, prepareClass, queryClass } from "../protocol/classCompile.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { isNamed } from "../protocol/entryName.ts";
import { fountainTitlePage } from "../protocol/fountainLines.ts";
import { isPrivate } from "../protocol/frontmatter.ts";
import type { ClassQuery, ClassQueryResult } from "../protocol/loadClassNode.ts";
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
  return (await readClassRows(spaceRoot, { kind: "owner", path: classPath })).rows;
}

/** Keep the definition that passed the privacy check with its resolved
 * path. An unreadable definition must never be replaced by a blank one. */
export interface GrantedClass {
  path: string;
  file: ClassFile | undefined;
}

// References need private names for disambiguation, never their contents.
type ClassRead = { kind: "owner"; path: string } | ({ kind: "references" | "flow" } & GrantedClass);

async function classSource(spaceRoot: string, read: ClassRead, query?: ClassQuery) {
  const resolved = resolveRootedPath(spaceRoot, read.path, "read");
  const file = read.kind === "owner" ? parseClassFile(await readFile(resolved.filePath, "utf8")) : read.file;
  if (!file) return undefined;
  const rooted = formatRootedPath(resolved.rooted);
  const place = classPlaceOf(spaceRoot, rooted);
  if (namesWorldFolders(file.filter) || (query && namesWorldFolders(query.filters))) {
    Object.assign(place, classWorlds(place.folder, (await listRootPaths(resolved.rootDir)).settings ?? {}));
  }
  const types = propertyTypesReader(spaceRoot);
  const { context, types: local } = types.placeAt(rooted);
  const plan = prepareClass(file, place, propertyFields(local));
  const records = await folderRows(spaceRoot, plan.folders, place.scope, types, read.kind);
  const typesFor = (row: ClassRow) => {
    const own = types.placeAt(row.path);
    return own.context === context ? undefined : propertyFields(own.types);
  };
  return { plan, records, typesFor };
}

export async function queryClassRows(
  spaceRoot: string,
  granted: GrantedClass,
  query: ClassQuery,
): Promise<ClassQueryResult & { paths: string[] }> {
  const source = await classSource(spaceRoot, { kind: "flow", ...granted }, query);
  if (!source) return { rows: [], matched: 0, fields: [], types: [], keys: [], paths: [] };
  return queryClass(source.plan, source.records, query, source.typesFor);
}

// The Class's rows, its place, and the types its context gives: a row whose
// own context gives others carries them.
export async function readClassRows(
  spaceRoot: string,
  read: ClassRead,
): Promise<{ rows: ClassRow[]; place?: ClassPlace; fields: TableColumn[]; types: TableColumn[] }> {
  const source = await classSource(spaceRoot, read);
  if (!source) return { rows: [], fields: [], types: [] };
  const { plan, records, typesFor } = source;
  const rows = classMembers(plan, records).map((row) => {
    const types = typesFor(row);
    return types ? { ...row, types } : row;
  });
  return { rows, place: plan.place, fields: plan.fields, types: plan.types };
}

/** The rows `folders` hold: each one's, by the tree's visibility and in the
 * folder's own order, as the tree shows it, so a row dragged here or in the
 * tree lands in place in both. A folder with its subfolders gives them
 * depth-first, as the tree lists them. Each row's folder is written from
 * `scope`, the Class's scope's folder.
 *
 * Overlapping folders need only one disk read per row. A folder this host
 * can't read gives none. */
export async function folderRows(
  spaceRoot: string,
  folders: readonly ReadFolder[],
  scope: string,
  types = propertyTypesReader(spaceRoot),
  audience: ClassRead["kind"] = "owner",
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
      audience,
    });
  }
  return [...rows.values()];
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
  const plan = prepareClass(file, place);
  const reached = plan.folders.some((read) => readsFolder(read, folder) && (isPreset(read.folder) || !isPreset(entry)));
  if (!reached) return undefined;
  const row = readRow(doc.filePath, doc.path, node, folderInScope(place.scope, folder), (rooted) =>
    propertyTypesAt(spaceRoot, rooted),
  );
  return row && plan.matches(row) ? row : undefined;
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
  walk: {
    skipsPresets?: (path: string) => boolean;
    scope: string;
    typesAt: (rooted: string) => PropertyTypes;
    audience: ClassRead["kind"];
  },
): void {
  const folder = folderInScope(walk.scope, formatWithinRoot(target, dir));
  for (const node of nodes) {
    const absolute = path.join(dir, node.name);
    if (walk.skipsPresets?.(formatWithinRoot(target, absolute))) continue;
    const file = node.type === "directory" ? namedEntryPath(absolute, "index.md") : absolute;
    const rowPath = formatWithinRoot(target, file);
    if (!rows.has(rowPath) && isRowEntry(node.name, node.type, node.type === "directory" && isFile(file))) {
      const row = readRow(file, rowPath, node, folder, walk.typesAt, walk.audience);
      if (row) rows.set(rowPath, row);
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
  audience: ClassRead["kind"] = "owner",
): ClassRow | undefined {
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
    if (audience === "flow" && (error !== undefined || isPrivate(data))) return undefined;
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
    const { title, metadata, private: hidden } = documentIndex().tableHead(file);
    if (audience === "flow" && hidden) return undefined;
    return { ...facts, title: title ?? stem, properties: tableRowValues(metadata, typesAt(rowPath)) };
  }
  return { ...facts, title: stem, properties: {} };
}
