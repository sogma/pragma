// The paths a document holds, as the Graph tab draws them and a delete warns
// of them: a note's links and embeds, a Table's path cells and links, a
// Class's links, a Flow's file and Applet nodes, an Applet's imports, a
// Canvas's layers. Each is read as its kind reads it, from the document's
// folder.
import type { GraphEdgeKind, LinkedFromResponse } from "../protocol/api.ts";
import { parseAppletFile } from "../protocol/appletFile.ts";
import { APPLET_NODE_TYPE, appletNodeConfig } from "../protocol/appletNode.ts";
import { canvasPaths, parseCanvasFile } from "../protocol/canvasFile.ts";
import { parseClassFile } from "../protocol/classFile.ts";
import { parseFlowFile } from "../protocol/flowFile.ts";
import { computeFlowCapabilities } from "../protocol/flowNodes.ts";
import { createPathIndex, findEntry, type PathIndex, resolveWrittenPath } from "../protocol/pathIndex.ts";
import { type PathForm, readWrittenPath, resolveDeclaredPath } from "../protocol/relativeReference.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isWithin,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
  sameRoot,
} from "../protocol/rootedPath.ts";
import { parseTableFile } from "../protocol/tableFile.ts";
import { fileKindForPath, holdsPath, isCanvasFile } from "../protocol/types.ts";
import { canvasCompanion } from "./canvasCompanion.ts";
import { contentFiles } from "./contentFiles.ts";
import { documentIndex, type IndexRoot } from "./documentIndex.ts";
import { presetPaths } from "./presets.ts";
import { formatWithinRoot, resolveRootedPath } from "./rootedFiles.ts";
import { isTreeVisibleFile, listRootPaths } from "./tree.ts";

/** A path a document holds, as written, and how it is read: as a link is, as
 * a declared path (an Applet's import, a Flow's Applet), or as an address (a
 * Flow's capability), which names its root already. */
export interface HeldPath {
  /** The document holding it, as a rooted path. */
  from: string;
  written: string;
  read: PathForm | "declared" | "address";
  kind: GraphEdgeKind;
}

export interface HeldDocument {
  /** Its title, or the name it gives itself, where its kind has one. */
  label?: string;
  paths: HeldPath[];
}

/** How many documents are read at once: enough to keep the disk busy, few
 * enough to stay well clear of the open-file limit. */
const READ_CONCURRENCY = 64;

/** What the document at the rooted path `file`, stored at `absolute`, holds,
 * or undefined for a kind holding no paths or a file that doesn't read as its
 * kind. A note's paths come from the document index, so its root must have
 * been checked first. Throws when the file can't be read. */
export async function readHeldPaths(file: string, absolute: string): Promise<HeldDocument | undefined> {
  const paths: HeldPath[] = [];
  const hold = (written: string, read: HeldPath["read"], kind: GraphEdgeKind) => {
    paths.push({ from: file, written, read, kind });
  };
  const kind = fileKindForPath(file);
  if (kind === "note") {
    const index = documentIndex();
    const { links, embeds } = index.notePaths(absolute);
    for (const link of links) hold(link.raw, link.form, "link");
    for (const embed of embeds) hold(embed, "markdown", "embed");
    return { label: index.noteHead(absolute).title, paths };
  }
  if (kind === "canvas") {
    const canvas = parseCanvasFile(await contentFiles.readText(absolute));
    if (!canvas) return undefined;
    for (const src of canvasPaths(canvas)) hold(src, "markdown", "canvasLayer");
    return { label: canvas.name, paths };
  }
  if (kind !== "table" && kind !== "class" && kind !== "flow" && kind !== "applet") return undefined;
  const text = await contentFiles.readText(absolute);
  if (kind === "table") {
    const table = parseTableFile(text);
    if (!table) return undefined;
    const columns = table.columns.filter((column) => holdsPath(column.type)).map((column) => column.id);
    for (const row of table.rows) {
      for (const column of columns) {
        const value = row.values[column]?.trim();
        if (value) hold(value, "markdown", "tablePath");
      }
    }
    for (const link of table.links ?? []) hold(link, "markdown", "tableLink");
    return { label: table.name, paths };
  }
  if (kind === "class") {
    const definition = parseClassFile(text);
    if (!definition) return undefined;
    for (const link of definition.links) hold(link, "markdown", "classLink");
    return { label: definition.name, paths };
  }
  if (kind === "flow") {
    const flow = parseFlowFile(text);
    if (!flow) return undefined;
    for (const capability of computeFlowCapabilities(flow.graph, file)) {
      if (!("path" in capability)) continue;
      const reads =
        capability.type === "readFile" || capability.type === "readClass" || capability.type === "readDocuments";
      hold(capability.path, "address", reads ? "flowRead" : "flowWrite");
    }
    for (const node of flow.graph.nodes) {
      if (node.type !== APPLET_NODE_TYPE) continue;
      const appletPath = appletNodeConfig(node.config).appletPath;
      if (appletPath) hold(appletPath, "declared", "flowApplet");
    }
    return { label: flow.name, paths };
  }
  const applet = parseAppletFile(text);
  for (const entry of applet.manifest.imports ?? []) hold(entry.path, "declared", "appletImport");
  return { label: applet.manifest.meta?.name, paths };
}

/** The entry a held path lands on, or the rooted path it spells when it lands
 * on nothing; undefined when it spells no path at all. `indexOf` gives each
 * root's index, undefined for one not listed, whose paths name nothing. */
export function resolveHeld(
  reference: HeldPath,
  indexOf: (root: PathRoot) => PathIndex | undefined,
): { rooted: RootedPath; type: "file" | "directory" } | RootedPath | undefined {
  const docDir = dirnameOf(reference.from);
  if (reference.read === "markdown" || reference.read === "wikilink") {
    const found = resolveWrittenPath(docDir, reference.written, reference.read, indexOf);
    if (found) return { rooted: parseRootedPath(found.path), type: found.type };
    return readWrittenPath(docDir, reference.written, reference.read)?.target;
  }
  let rooted: RootedPath;
  try {
    rooted =
      reference.read === "address"
        ? parseRootedPath(reference.written)
        : resolveDeclaredPath(docDir, reference.written);
  } catch {
    return undefined;
  }
  const paths = indexOf(rooted.root);
  const found = paths && findEntry(paths, rooted.path, "any");
  return found ? { rooted: { root: rooted.root, path: found.path }, type: found.type } : rooted;
}

/** What a delete of `targets`, rooted paths, leaves pointing at nothing: the
 * documents outside them holding a path that lands on one or inside one. A
 * library's documents name nothing outside it, so the space's are read, and a
 * target's library's own. A preset's paths count only into the presets: they
 * are written for where its copies will be, not where it sits. */
export async function linksInto(
  spaceRoot: string,
  targets: readonly string[],
  omit?: string,
): Promise<LinkedFromResponse> {
  const roots: IndexRoot[] = [{ dir: spaceRoot, root: "space" }];
  const asked = targets.map((target) => resolveRootedPath(spaceRoot, target, "read"));
  for (const target of asked) {
    if (!isCanvasFile(target.filePath)) continue;
    const assets = await canvasCompanion(target.filePath);
    if (assets) asked.push(resolveRootedPath(spaceRoot, formatWithinRoot(target, assets.dir), "read"));
  }
  for (const { rooted, rootDir } of asked) {
    if (!roots.some((root) => sameRoot(root.root, rooted.root))) roots.push({ dir: rootDir, root: rooted.root });
  }
  const listings = await Promise.all(roots.map((root) => listRootPaths(root.dir)));
  const indexes = listings.map((listing) => createPathIndex(listing));
  const indexOf = (root: PathRoot): PathIndex | undefined => {
    const at = roots.findIndex((each) => sameRoot(each.root, root));
    return at === -1 ? undefined : indexes[at];
  };

  // Each target as its root spells it, a folder taking everything inside it.
  const gone: { root: PathRoot; path: string; folder: boolean }[] = [];
  for (const { rooted } of asked) {
    const paths = indexOf(rooted.root);
    const found = paths && findEntry(paths, rooted.path, "any");
    if (found) gone.push({ root: rooted.root, path: found.path, folder: found.type === "directory" });
  }
  const isGone = (rooted: RootedPath): boolean =>
    gone.some(
      (entry) =>
        sameRoot(entry.root, rooted.root) &&
        (entry.folder ? isWithin(entry.path, rooted.path) : entry.path === rooted.path),
    );
  if (gone.length === 0) return { files: [], links: 0 };

  const isPreset = presetPaths(spaceRoot);
  const linking = new Map<string, number>();
  async function count(root: IndexRoot, file: string): Promise<void> {
    if (isGone({ root: root.root, path: file })) return;
    const from = formatRootedPath({ root: root.root, path: file });
    if (from === omit) return;
    const held = await readHeldPaths(from, contentFiles.path(root.dir, file));
    let links = 0;
    for (const reference of held?.paths ?? []) {
      const target = resolveHeld(reference, indexOf);
      if (!target || !("type" in target) || !isGone(target.rooted)) continue;
      if (isPreset(from) && !isPreset(formatRootedPath(target.rooted))) continue;
      links += 1;
    }
    if (links > 0) linking.set(from, links);
  }
  for (const [at, root] of roots.entries()) {
    await documentIndex().check(root);
    const files = listings[at].files.filter((file) => isTreeVisibleFile(basenameOf(file)));
    for (let start = 0; start < files.length; start += READ_CONCURRENCY) {
      // A file that can't be read or parsed holds no paths, as one with none.
      const batch = files.slice(start, start + READ_CONCURRENCY);
      await Promise.all(batch.map((file) => count(root, file).catch(() => undefined)));
    }
  }
  const files = [...linking.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return { files, links: files.reduce((sum, file) => sum + (linking.get(file) ?? 0), 0) };
}
