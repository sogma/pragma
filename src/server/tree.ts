// The space tree: which files show, the tree itself, the private-document
// filter every model-facing caller applies, and search.

import type { Dirent, Stats } from "node:fs";
import path from "node:path";
import { loadGlobalConfig, showsAllFileTypes } from "../config/loadConfig.ts";
import type { RootPathsResponse, SpaceTreeNode } from "../protocol/api.ts";
import { entryNameKey, isHiddenName, isNamed } from "../protocol/entryName.ts";
import { compareEntryNames, parseFolderSort } from "../protocol/folderSort.ts";
import { opensFrontmatter, splitFrontmatter } from "../protocol/frontmatter.ts";
import { hasMetadataBlock } from "../protocol/metadata.ts";
import { pragmaFileRole, SITE_FILENAME } from "../protocol/pragmaFiles.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { dirnameOf, isLibraryRoot, parseRootedPath } from "../protocol/rootedPath.ts";
import { isSettingsBlock, settingFolder, settingValue, WORLD_SETTING } from "../protocol/scopeSettings.ts";
import { isAgentsFile, isScopeAgentsFile, opensScope, type ScopeFolders } from "../protocol/scopes.ts";
import {
  type FileKind,
  fileKindForPath,
  hasKnownKind,
  isCanvasFile,
  isExrFile,
  isFontFile,
  isMarkdownFile,
  isModelFile,
} from "../protocol/types.ts";
import { canvasCompanion, companionDir } from "./canvasCompanion.ts";
import { contentFiles } from "./contentFiles.ts";
import { entryDescription } from "./descriptions.ts";
import { documentIndex } from "./documentIndex.ts";
import { orderByFolder } from "./folderOrder.ts";
import { readFolderProperties } from "./folderProperties.ts";
import { readLibraries } from "./libraries.ts";
import { namedEntryPath } from "./rootedFiles.ts";
import { readSiteManifest } from "./sites.ts";
import { walkSpace } from "./spaceWalk.ts";
import { readStructure } from "./structure.ts";

// Flows and applets are out because their panes have no reading view.
const LIBRARY_KINDS = new Set<FileKind>([
  "note",
  "screenplay",
  "table",
  "class",
  "image",
  "video",
  "audio",
  "pdf",
  "lut",
]);

// Files no pane opens, listed all the same: a canvas links or exports them.
const isPaneless = (name: string): boolean => isFontFile(name) || isModelFile(name) || isExrFile(name);

/** What a library tree lists, which is narrower than what a space tree
 * does: only kinds whose pane can render the document non-editably, since a
 * read-only library can't host a pane that autosaves. */
function isLibraryVisibleFile(name: string): boolean {
  const kind = fileKindForPath(name);
  return !isHiddenName(name) && ((kind !== undefined && LIBRARY_KINDS.has(kind)) || isPaneless(name));
}

export function isTreeVisibleFile(name: string): boolean {
  return !isHiddenName(name) && (hasKnownKind(name) || isPaneless(name));
}

export interface ListingOptions {
  /** Every file but a dotfile, not only those Pragma opens: Settings →
   * Files, "Show all file types". A space listing only. */
  allFileTypes?: boolean;
}

/** How the space lists its files by the install's config, read per call so
 * a change in Settings shows on the next read. */
export function spaceListing(): ListingOptions {
  return { allFileTypes: showsAllFileTypes(loadGlobalConfig()) };
}

/** What a space listing shows, by the setting above. */
export function isSpaceListedFile(name: string, { allFileTypes = false }: ListingOptions = {}): boolean {
  if (!allFileTypes) return isTreeVisibleFile(name);
  return !isHiddenName(name);
}

// The tree, gallery and manual order see the same siblings. Only a verified
// companion leaves that list. A library can't show its owner, so it must
// keep the folder. Written paths always use the full walk.
export async function listedEntries(dir: string, treeRoot: TreeRoot, listing: ListingOptions) {
  const all = await contentFiles.list(dir);
  const visible = treeRoot === "library" ? isLibraryVisibleFile : (name: string) => isSpaceListedFile(name, listing);
  const entries = all.filter(
    (entry) =>
      !isHiddenName(entry.name) &&
      !entry.isSymbolicLink() &&
      (entry.isDirectory() || (entry.isFile() && visible(entry.name))),
  );
  const assets = new Map<string, string>();
  if (treeRoot === "space") {
    const folders = new Set(entries.filter((entry) => entry.isDirectory()).map(({ name }) => entryNameKey(name)));
    const candidates = entries.filter(
      (entry) => entry.isFile() && isCanvasFile(entry.name) && folders.has(entryNameKey(companionDir(entry.name))),
    );
    const siblings = all.map((entry) => entry.name);
    await Promise.all(
      candidates.map(async ({ name }) => {
        const companion = await canvasCompanion(contentFiles.path(dir, name), undefined, siblings).catch(
          () => undefined,
        );
        if (companion) assets.set(name, companion.dir);
      }),
    );
  }
  const omitted = new Set([...assets.values()].map((folder) => path.basename(folder)));
  return { entries: entries.filter(({ name }) => !omitted.has(name)), assets, all };
}

/** Resolves a client-supplied relative path against the space root, rejecting
 * anything that escapes it (`..` traversal, absolute paths). Shared by every
 * space-touching surface — the HTTP API, the embedded assistant's tools, and
 * (eventually) the MCP server — so this boundary is enforced exactly once. */

/** Which root is being walked. A library is not a space, so none of the
 * space's own machinery applies to it — no `_structure.json` or
 * `_properties.json` ordering, no site manifests — regardless of
 * whether it ever becomes writable. That is a separate question from
 * permission, which only governs writing. */
export type TreeRoot = "space" | "library";

/** `keepEmpty` keeps a library folder that lists nothing. Set for a writable
 * library: a folder just made through its tree would otherwise vanish on the
 * re-read, before anything could go in it. A space walk keeps them always.
 *
 * `depth` stops the walk that many levels down: a folder at the limit comes
 * back with no `children` at all, which is what tells a reader it was not
 * listed rather than listed empty. Kept even where `keepEmpty` would prune
 * it, since knowing it is empty would mean walking it.
 *
 * A names-only walk keeps every ordering rule. It skips editor details
 * and leaves descriptions to the caller that knows which ones fit. */
export async function buildTree(
  dir: string,
  root: string,
  treeRoot: TreeRoot = "space",
  {
    keepEmpty = false,
    depth = Number.POSITIVE_INFINITY,
    namesOnly = false,
    ...listing
  }: { keepEmpty?: boolean; depth?: number; namesOnly?: boolean } & ListingOptions = {},
): Promise<SpaceTreeNode[]> {
  // The folders a scope's World setting names. A scope names only a folder
  // inside it, so its own walk adds one before any row under it is drawn.
  const worlds = new Set<string>();

  // `properties` is `dir`'s own `_properties.json`, read once by the caller,
  // which also needs its sort.
  //
  // Siblings are read in parallel: on a slow mount (a Windows drive under
  // WSL) every readdir is a round trip, and a serial walk pays them all in
  // a row. The sort below restores order, so the parallel map can't leak it.
  async function walk(dir: string, properties: Record<string, unknown>, level: number): Promise<SpaceTreeNode[]> {
    const { entries, assets, all } = await listedEntries(dir, treeRoot, listing);
    const place = {
      atRoot: path.relative(root, dir) === "",
      inSite: !namesOnly && all.some((entry) => entry.isFile() && isNamed(entry.name, SITE_FILENAME)),
    };
    const agents = !namesOnly && entries.find((entry) => entry.isFile() && isAgentsFile(entry.name));
    if (agents) {
      const scope = path.relative(root, dir).split(path.sep).join("/");
      const world = settingValue(
        documentIndex().frontmatter(contentFiles.path(dir, agents.name)).pragma,
        WORLD_SETTING,
      );
      const folder = typeof world === "string" ? settingFolder(scope, world) : undefined;
      if (folder !== undefined) worlds.add(folder);
    }

    const listed = await Promise.all(
      entries.map(async (entry): Promise<SpaceTreeNode | undefined> => {
        const absolute = contentFiles.path(dir, entry.name);
        const relative = path.relative(root, absolute).split(path.sep).join("/");

        if (entry.isDirectory()) {
          const world = worlds.has(relative) ? { world: true } : {};
          if (level + 1 >= depth) return { name: entry.name, path: relative, type: "directory", ...world };

          if (treeRoot === "library") {
            const children = await walk(absolute, {}, level + 1);
            // Pruned in a read-only library: nothing can be created there, so a
            // folder that came back empty holds only kinds this phase doesn't
            // list, and saying so by omission beats a row that opens onto nothing.
            return keepEmpty || children.length > 0
              ? { name: entry.name, path: relative, type: "directory", children, ...world }
              : undefined;
          }

          // Empty directories still need to show up — otherwise a folder created
          // via the tree's "New Folder" action would vanish immediately, before
          // anyone had a chance to create a file inside it.
          const folderProperties = readFolderProperties(absolute);
          const children = await walk(absolute, folderProperties, level + 1);
          if (namesOnly) return { name: entry.name, path: relative, type: "directory", children };
          const sort = parseFolderSort(folderProperties.sort);
          const sortable = sort === undefined && readStructure(absolute) !== null;
          const site = readSiteManifest(absolute);
          return {
            name: entry.name,
            path: relative,
            type: "directory",
            children,
            sortable,
            ...(sort ? { sort } : {}),
            ...(site ? { site } : {}),
            ...world,
          };
        }

        if (namesOnly) return { name: entry.name, path: relative, type: "file" };
        const companion = assets.get(entry.name);
        const opens = () => opensScope(entry.name, () => documentIndex().frontmatter(absolute));
        const scope = isScopeAgentsFile(relative, opens);
        const role = treeRoot === "space" ? pragmaFileRole(entry.name, place) : undefined;
        return {
          name: entry.name,
          path: relative,
          type: "file",
          ...(companion ? { canvasAssets: path.relative(root, companion).split(path.sep).join("/") } : {}),
          ...(scope ? { opensScope: true } : {}),
          ...(role ? { pragmaFile: role } : {}),
        };
      }),
    );
    const nodes = listed.filter((node): node is SpaceTreeNode => node !== undefined);

    nodes.sort(compareEntryNames);

    if (treeRoot === "library") return nodes;

    const statsOf = (node: SpaceTreeNode) =>
      contentFiles.stat(contentFiles.path(dir, node.name)).catch(() => undefined);
    const { ordered, manifest } = await orderByFolder(dir, nodes, properties, statsOf);
    if (namesOnly || !manifest) return ordered;

    return ordered.map((node) => {
      const description = entryDescription(dir, node.name, node.type);
      return description ? { ...node, description } : node;
    });
  }

  return walk(dir, treeRoot === "space" ? readFolderProperties(dir) : {}, 0);
}

/** Every file and folder under `rootDir`, by the walk the tree takes but
 * with nothing left out for its kind: what a written path is read against.
 * A space's scopes come with it, read from each AGENTS.md's frontmatter. */
export async function listRootPaths(rootDir: string): Promise<RootPathsResponse> {
  const { files, folders } = await walkSpace(rootDir, "fail");
  const scopes: string[] = [];
  const settings: Record<string, Record<string, unknown>> = {};
  for (const file of files) {
    if (!isAgentsFile(file)) continue;
    const frontmatter = documentIndex().frontmatter(contentFiles.path(rootDir, file));
    if (!Object.hasOwn(frontmatter, "pragma")) continue;
    // A root is a scope whatever its own AGENTS.md says, so only its
    // settings are listed, never its folder.
    const folder = dirnameOf(file);
    if (folder !== "") scopes.push(folder);
    if (isSettingsBlock(frontmatter.pragma)) settings[folder] = frontmatter.pragma;
  }
  return { files: files.sort(), folders: folders.sort(), scopes: scopes.sort(), settings };
}

/** The folders a scope opens over in the space, asked one folder at a time:
 * an answer reads that folder's names and its AGENTS.md's frontmatter,
 * cached, so a path the server writes costs a few reads, never a walk of the
 * space. */
export function scopesOnDisk(spaceRoot: string): ScopeFolders {
  return {
    has(folder) {
      const dir = contentFiles.path(spaceRoot, folder);
      let entries: Dirent[];
      try {
        entries = contentFiles.listSync(dir);
      } catch {
        return false;
      }
      return entries.some(
        (entry) =>
          entry.isFile() &&
          opensScope(entry.name, () => documentIndex().frontmatter(contentFiles.path(dir, entry.name))),
      );
    },
  };
}

/** A single request may reuse a folder's scope. Sharing it across requests
 * would hide edits to AGENTS.md or read another sandbox's answer. */
export function cachedScopes(spaceRoot: string): ScopeFolders {
  const onDisk = scopesOnDisk(spaceRoot);
  const known = new Map<string, boolean>();
  return {
    has(folder) {
      const opens = known.get(folder) ?? onDisk.has(folder);
      known.set(folder, opens);
      return opens;
    },
  };
}

/** The `pragma` value of the AGENTS.md the folder `folder` holds in
 * `rootDir`, its name in any case, or undefined for a folder that opens no
 * scope. */
export function scopeBlockOnDisk(rootDir: string, folder: string): unknown {
  const dir = contentFiles.path(rootDir, folder);
  let entries: Dirent[];
  try {
    entries = contentFiles.listSync(dir);
  } catch {
    return undefined;
  }
  const agents = entries.find((entry) => entry.isFile() && isAgentsFile(entry.name));
  if (!agents) return undefined;
  const frontmatter = documentIndex().frontmatter(contentFiles.path(dir, agents.name));
  return Object.hasOwn(frontmatter, "pragma") ? frontmatter.pragma : undefined;
}

/** The folders a scope opens over in the root holding the rooted path
 * `rooted`: the space's, or a located library's. A library not located here
 * has none, so its top is its one scope. */
export function rootScopesOnDisk(spaceRoot: string, rooted: string): ScopeFolders {
  const { root } = parseRootedPath(rooted);
  if (!isLibraryRoot(root)) return scopesOnDisk(spaceRoot);
  const library = readLibraries(spaceRoot).find((each) => each.id === root.library);
  return library ? scopesOnDisk(library.path) : new Set<string>();
}

export interface FolderListingEntry {
  name: string;
  type: "file" | "directory";
  stats: Stats;
}

/** One folder's own entries, by the same visibility the tree applies, each
 * with what the filesystem says of it — directories first, then by name.
 *
 * A library folder that lists nothing is kept, unlike in the library tree:
 * knowing it would mean walking everything under it, on the folder a large
 * library is browsed through. An entry gone by the time it is read is left
 * out, not reported. */
export async function listFolder(
  dir: string,
  treeRoot: TreeRoot,
  listing: ListingOptions = {},
): Promise<FolderListingEntry[]> {
  const { entries } = await listedEntries(dir, treeRoot, listing);
  const listed = await Promise.all(
    entries.map(async (entry): Promise<FolderListingEntry | undefined> => {
      try {
        const stats = await contentFiles.stat(contentFiles.path(dir, entry.name));
        return { name: entry.name, type: entry.isDirectory() ? "directory" : "file", stats };
      } catch {
        return undefined;
      }
    }),
  );
  return listed.filter((entry): entry is FolderListingEntry => entry !== undefined).sort(compareEntryNames);
}

const LONGEST_OPENING = Buffer.byteLength("\uFEFF---\r\n");

// A Markdown block ends on a line of its own. A prefix ending in "---"
// may have cut a longer line, so only trust complete lines. A page's
// metadata may appear anywhere, even after a long document.
async function privacyText(file: string, markdown: boolean): Promise<string> {
  if (!markdown) return contentFiles.readText(file);
  const handle = await contentFiles.open(file);
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096));
    const head = buffer.subarray(0, bytesRead);
    const text = head.toString("utf8");
    if (bytesRead >= LONGEST_OPENING) {
      if (!opensFrontmatter(text) || splitFrontmatter(text.slice(0, text.lastIndexOf("\n") + 1))) return text;
    }
    return Buffer.concat([head, await handle.readFile()]).toString("utf8");
  } finally {
    await handle.close();
  }
}

/** Whether a file is marked `visibility: private` (see docs/architecture.md's
 * Privacy section): a note in its frontmatter, a Table, Flow,
 * Class or Canvas in its metadata block. Anything else is never private.
 *
 * Best-effort: an unreadable file reads as not-private rather than throwing,
 * since this filters what a remote-model-facing listing shows, not a
 * security boundary a missing file should be able to break. A file it does
 * read whose block doesn't parse is private: nothing can show it isn't. */

export async function isPrivateFile(absolutePath: string, spelling = absolutePath): Promise<boolean> {
  // An alias can hide a file's kind. Its full spelling determines how to
  // parse privacy, while the registered path selects which copy to read.
  const markdown = isMarkdownFile(spelling);
  if (!markdown && !hasMetadataBlock(spelling)) return false;
  let content: string;
  try {
    content = await privacyText(absolutePath, markdown);
  } catch {
    return false;
  }
  return isPrivateContent(spelling, content);
}

// Check siblings together, but descend one folder at a time so a large
// tree can't open every file at once. A metadata check can read a whole Flow.
const PRIVACY_BATCH = 4;

/** Keep directories even if all their files are private. Only the model's
 * listing loses private files. The user's own tree shows them all. */
export async function filterPrivateNodes(spaceRoot: string, nodes: SpaceTreeNode[]): Promise<SpaceTreeNode[]> {
  const result: SpaceTreeNode[] = [];
  for (let start = 0; start < nodes.length; start += PRIVACY_BATCH) {
    const batch = nodes.slice(start, start + PRIVACY_BATCH);
    const hidden = await Promise.all(
      batch.map((node) => {
        const file = contentFiles.path(spaceRoot, node.path);
        if (node.type === "file") return isPrivateFile(file);
        return node.description !== undefined && isPrivateFile(namedEntryPath(file, "README.md"));
      }),
    );
    for (const [index, node] of batch.entries()) {
      if (node.type === "file") {
        if (!hidden[index]) result.push(node);
        continue;
      }
      const children = node.children ? await filterPrivateNodes(spaceRoot, node.children) : undefined;
      // A folder's description is its README's, so a private README keeps it.
      const { description, ...rest } = node;
      result.push({ ...(hidden[index] ? rest : node), children });
    }
  }
  return result;
}

// Deliberately narrower than the tree's own visibility, which includes
// images: a search reads every searchable path as utf8 text, which would
// just decode binary image bytes into garbage. So this stays scoped to
// genuinely text files rather than "whatever the tree shows."
const SEARCHED_KINDS = new Set<FileKind>(["note", "screenplay", "table", "class", "flow", "applet", "canvas"]);

/** Whether a search reads a file's text: a document, never media. */
export function isSearchableFile(relativePath: string): boolean {
  const kind = fileKindForPath(relativePath);
  return kind !== undefined && SEARCHED_KINDS.has(kind);
}

function flattenEntries(nodes: readonly SpaceTreeNode[]): SpaceTreeNode[] {
  return nodes.flatMap((node) => [node, ...flattenEntries(node.children ?? [])]);
}

/** Every file and folder the space tree shows, space-relative, each folder
 * before what it holds, in tree order, under the folder `dir` when given:
 * what the Search view walks. */
export async function treeEntries(spaceRoot: string, dir = ""): Promise<SpaceTreeNode[]> {
  return flattenEntries(await buildTree(contentFiles.path(spaceRoot, dir), spaceRoot));
}
