// The space as a graph, for the inspector's Graph tab: every entry the tree
// shows, and each path a document's own text holds, resolved by the rules the
// Links tab and backlinks use. A note's links and embeds come from the
// document index; a Table, Class, Flow or Applet is read whole, as few spaces
// hold many.
//
// A screenplay's world names are not read: their lines are told apart by the
// screenplay editor's grammar, which only the browser runs.

import path from "node:path";
import type {
  GraphEdge,
  GraphEdgeKind,
  GraphNode,
  GraphNodeKind,
  GraphScope,
  LibraryEntry,
  SpaceGraphResponse,
} from "../protocol/api.ts";
import { createPathIndex, findEntry, type PathIndex } from "../protocol/pathIndex.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryRoot,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
  sameRoot,
} from "../protocol/rootedPath.ts";
import { isScopeAgentsFile, scopeOf } from "../protocol/scopes.ts";
import { type TagDefinition, tagDefinition, tagKey } from "../protocol/tags.ts";
import { fileKindForPath, splitDocumentName } from "../protocol/types.ts";
import { classRows } from "./classRows.ts";
import { contentFiles } from "./contentFiles.ts";
import { documentIndex } from "./documentIndex.ts";
import { type HeldPath, readHeldPaths, resolveHeld } from "./heldPaths.ts";
import { readLibraries } from "./libraries.ts";
import { presetPaths } from "./presets.ts";
import { readSpaceTags } from "./spaceTags.ts";
import { isTreeVisibleFile, listRootPaths } from "./tree.ts";

interface Listing {
  files: string[];
  folders: string[];
}

// The graph has no LUT kind, so a LUT is a plain file there.
function fileKind(file: string): GraphNodeKind {
  const kind = fileKindForPath(file);
  return kind === undefined || kind === "lut" ? "file" : kind;
}

export async function buildSpaceGraph(spaceRoot: string): Promise<SpaceGraphResponse> {
  const index = documentIndex();
  const space = await listRootPaths(spaceRoot);
  const scopeFolders = new Set(space.scopes);
  const scopes = { has: (folder: string) => scopeFolders.has(folder) };
  const spaceRootIndex = { dir: spaceRoot, root: "space" as const };
  await index.check(spaceRootIndex);
  const isPreset = presetPaths(spaceRoot);

  const libraryListings = new Map<string, { entry: LibraryEntry; listing: Listing; paths: PathIndex }>();
  const spacePaths = createPathIndex(space);
  const indexOf = (root: PathRoot): PathIndex | undefined =>
    isLibraryRoot(root) ? libraryListings.get(root.library)?.paths : spacePaths;

  let vocabulary: readonly TagDefinition[] = [];
  try {
    vocabulary = readSpaceTags(spaceRoot).tags;
  } catch {
    vocabulary = [];
  }

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, { from: string; to: string; kind: GraphEdgeKind; weight: number }>();
  const rootedOf = new Map<string, RootedPath>();
  // Read in one pass and resolved in the next, once the libraries the space
  // names are listed.
  const held: HeldPath[] = [];

  const scopeKey = (rooted: RootedPath): string =>
    isLibraryRoot(rooted.root) ? `lib:${rooted.root.library}` : scopeOf(scopes, rooted.path);

  function entryNode(rooted: RootedPath, type: "file" | "directory"): GraphNode {
    const folder = type === "directory";
    const id = folder ? `${formatRootedPath(rooted)}/` : formatRootedPath(rooted);
    const known = nodes.get(id);
    if (known) return known;
    const library = isLibraryRoot(rooted.root);
    const name = basenameOf(rooted.path);
    const node: GraphNode = {
      id,
      kind: folder ? "folder" : fileKind(rooted.path),
      label: folder ? `${name}/` : splitDocumentName(name).stem,
      scope: scopeKey(rooted),
    };
    if (isPreset(formatRootedPath(rooted))) node.preset = true;
    if (library) node.library = true;
    if (!library && !folder && isScopeAgentsFile(rooted.path, (at) => scopeFolders.has(at))) node.opensScope = true;
    nodes.set(id, node);
    rootedOf.set(id, rooted);
    return node;
  }

  function missingNode(rooted: RootedPath): GraphNode {
    const id = `?${formatRootedPath(rooted)}`;
    const known = nodes.get(id);
    if (known) return known;
    const node: GraphNode = {
      id,
      kind: "missing",
      label: splitDocumentName(basenameOf(rooted.path)).stem,
      scope: scopeKey(rooted),
    };
    if (isLibraryRoot(rooted.root)) node.library = true;
    nodes.set(id, node);
    rootedOf.set(id, rooted);
    return node;
  }

  function tagNode(name: string): GraphNode {
    const id = `#${tagKey(name)}`;
    const known = nodes.get(id);
    if (known) return known;
    const node: GraphNode = { id, kind: "tag", label: `#${name}`, scope: null };
    const color = tagDefinition(vocabulary, name)?.color;
    if (color) node.color = color;
    nodes.set(id, node);
    return node;
  }

  function addEdge(from: string, to: string, kind: GraphEdgeKind, weight = 1): void {
    if (from === to) return;
    const key = `${from}\u0000${to}\u0000${kind}`;
    const known = edges.get(key);
    if (known) known.weight += weight;
    else edges.set(key, { from, to, kind, weight });
  }

  const spaceFile = (file: string) => entryNode({ root: "space", path: file }, "file");

  for (const file of space.files) if (isTreeVisibleFile(basenameOf(file))) spaceFile(file);
  for (const folder of space.folders) entryNode({ root: "space", path: folder }, "directory");

  // A document's own tags, each once whatever case it is written in.
  for (const tagged of await index.tagged(spaceRootIndex)) {
    if (!nodes.has(tagged.path)) continue;
    const seen = new Set<string>();
    for (const tag of tagged.tags) {
      if (seen.has(tagKey(tag.name))) continue;
      seen.add(tagKey(tag.name));
      addEdge(tagged.path, tagNode(tag.name).id, "tag");
    }
  }

  const classFiles: string[] = [];
  async function readDocument(file: string): Promise<void> {
    const node = nodes.get(file);
    if (!node) return;
    const read = await readHeldPaths(file, contentFiles.path(spaceRoot, file));
    if (!read) return;
    if (read.label) node.label = read.label;
    held.push(...read.paths);
    if (node.kind === "class") classFiles.push(file);
  }

  // A file that can't be read or parsed holds no paths, as for one with none.
  const documents = [...nodes.keys()].filter((id) => !id.endsWith("/") && !id.startsWith("#"));
  for (let at = 0; at < documents.length; at += 64) {
    await Promise.all(documents.slice(at, at + 64).map((file) => readDocument(file).catch(() => undefined)));
  }

  // Each Class's rows, as its toolkit and Links reach them, kept by its filter.
  const memberRows: { from: string; path: string }[] = [];
  for (const file of classFiles) {
    try {
      for (const row of await classRows(spaceRoot, file)) memberRows.push({ from: file, path: row.path });
    } catch {
      // A Class whose rows can't be read reaches none.
    }
  }

  // Only the libraries the space names are listed: one may be large, or on a
  // slow drive.
  const named = new Set<string>();
  for (const { written } of held) {
    const scheme = /^\s*lib:([^/\s]+)/.exec(written);
    if (scheme) named.add(scheme[1]);
  }
  for (const row of memberRows) {
    const root = parseRootedPath(row.path).root;
    if (isLibraryRoot(root)) named.add(root.library);
  }
  const registered = readLibraries(spaceRoot);
  for (const id of named) {
    const entry = registered.find((library) => library.id === id);
    if (!entry) continue;
    try {
      const listing = await listRootPaths(entry.path);
      libraryListings.set(id, { entry, listing, paths: createPathIndex(listing) });
    } catch {
      // A library that can't be listed resolves nothing, so its paths read as missing.
    }
  }

  for (const row of memberRows) {
    const rooted = parseRootedPath(row.path);
    const paths = indexOf(rooted.root);
    const found = paths && findEntry(paths, rooted.path, "any");
    if (found) addEdge(row.from, entryNode({ root: rooted.root, path: found.path }, found.type).id, "member");
  }

  for (const reference of held) {
    const target = resolveHeld(reference, indexOf);
    if (!target) continue;
    const node = "type" in target ? entryNode(target.rooted, target.type) : missingNode(target);
    addEdge(reference.from, node.id, reference.kind);
  }

  for (const folder of space.folders) {
    const parent = dirnameOf(folder);
    if (parent !== "") addEdge(`${parent}/`, `${folder}/`, "contains");
  }
  for (const file of space.files) {
    const parent = dirnameOf(file);
    if (parent !== "" && nodes.has(file)) addEdge(`${parent}/`, file, "contains");
  }

  // Scopes, parents before children, then each library the graph reaches.
  const scopeList: GraphScope[] = [{ id: "", name: basenameOf(spaceRoot.split(path.sep).join("/")), parent: null }];
  const byDepth = [...scopeFolders].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b));
  for (const folder of byDepth) {
    scopeList.push({ id: folder, name: basenameOf(folder), parent: scopeOf(scopes, dirnameOf(folder)) });
  }
  const reached = new Set([...nodes.values()].flatMap((node) => (node.scope?.startsWith("lib:") ? [node.scope] : [])));
  for (const id of [...reached].sort()) {
    const name = registered.find((library) => `lib:${library.id}` === id)?.label || id.slice("lib:".length);
    scopeList.push({ id, name, parent: null, library: true });
  }

  const nodeList = [...nodes.values()];
  const position = new Map(nodeList.map((node, at) => [node.id, at]));
  const edgeList: GraphEdge[] = [];
  for (const edge of edges.values()) {
    const from = position.get(edge.from);
    const to = position.get(edge.to);
    if (from === undefined || to === undefined) continue;
    const out: GraphEdge = { from, to, kind: edge.kind };
    const a = rootedOf.get(edge.from);
    const b = rootedOf.get(edge.to);
    const crosses = a && b && (!sameRoot(a.root, b.root) || scopeKey(a) !== scopeKey(b));
    if (edge.kind !== "tag" && crosses) out.crosses = true;
    if (edge.weight > 1) out.weight = edge.weight;
    edgeList.push(out);
  }
  return { scopes: scopeList, nodes: nodeList, edges: edgeList };
}
