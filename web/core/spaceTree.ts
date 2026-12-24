import { createGlossaryIndex, resolveGlossaryName } from "../../src/protocol/glossaryNames.ts";
import { isPathDestination, linksAndEmbeds } from "../../src/protocol/markdownLinks.ts";
import type { NameIndex } from "../../src/protocol/nameIndex.ts";
import {
  createPathIndex,
  type FoundEntry,
  matchEntries,
  type PathIndex,
  projectReadme,
  resolveWrittenPath,
} from "../../src/protocol/pathIndex.ts";
import {
  formatWrittenPath,
  type PathForm,
  readWrittenPath,
  resolveFileReference,
} from "../../src/protocol/relativeReference.ts";
import {
  dirnameOf,
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  isWithin,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
} from "../../src/protocol/rootedPath.ts";
import { isAgentsFile, rootedScopeOf, type ScopeFolders } from "../../src/protocol/scopes.ts";
import {
  type DocumentType,
  documentTypeFor,
  imageMediaTypeForPath,
  isCanvasFile,
  isMarkdownFile,
} from "../../src/protocol/types.ts";
import { worldFolder } from "../../src/protocol/worldNames.ts";
import type { PathNames } from "../lib/pathLabel.ts";
import type { LinkLead } from "../markdownRender.ts";
import {
  canvasPictureUrl,
  fetchLibraryPaths,
  fetchLibraryTree,
  fetchSpacePaths,
  fetchSpacePresets,
  fetchTree,
  type RootPathsResponse,
  rawFileUrl,
  type SpaceTreeNode,
} from "./apiClient.ts";
import { ownSortOf } from "./folderOrder.ts";
import { ensureLibraryPermissions, libraryIds, libraryName } from "./libraries.ts";
import {
  type EntryIcon,
  entryIcon,
  type FileType,
  fileTypeClass,
  flattenTreeFilePaths,
  isJsonFile,
  nodeFileType,
  pathHint,
  treeTotalsLabel,
} from "./paths.ts";
import { inTemplateFolders, isPresetPath, setPresets } from "./presets.ts";
import { writesNotified } from "./written.ts";

// Owns the last tree fetched from the server — every consumer (the tree
// view, drag/reorder, link resolution) reads from here rather than each
// holding its own copy or re-fetching. One module-level instance: a space has
// exactly one tree, same reasoning as services/gitStatus.ts's single
// gitStatusStore.
let currentTree: SpaceTreeNode[] = [];
// Every file and folder the space holds, which a written path is read
// against: the tree leaves out the files it doesn't show. Undefined until the
// first read lands.
let currentPaths: RootPathsResponse | undefined;
// The change version the tree was read at, undefined until a read names one.
let readAt: string | undefined;
// How many of the window's writes (core/written.ts) the listing held when its
// read went out, undefined until a read lands, and the most any read started
// with, landed or still going.
let listedThrough: number | undefined;
let startedThrough = 0;
let readsStarted = 0;
let lastInstalled = 0;

export function getTree(): SpaceTreeNode[] {
  return currentTree;
}

/** A file may have a direct link even when its folder has no row. */
export function listedFile(path: string): boolean {
  return currentPaths?.files.includes(path) ?? false;
}

/** Every file a picker offers, in tree order: what a listed preset folder
 * holds left out, since the space's content never holds one. New ▸
 * Template, Looks and the Presets section are where presets are offered. */
export function offeredFiles(): string[] {
  return flattenTreeFilePaths(currentTree).filter((path) => !isPresetPath(path));
}

/** Every file a Class can link, by path, in tree order: what a picker
 * offers, and the Markdown templates of the space's template folders, which
 * its New note starts from. */
export function classLinkFiles(): string[] {
  return flattenTreeFilePaths(currentTree).filter(
    (path) => !isPresetPath(path) || (isMarkdownFile(path) && inTemplateFolders(path)),
  );
}

/** The change version the current tree was read at: equal to the space's
 * version now means nothing changed since. */
export function treeChanges(): string | undefined {
  return readAt;
}

const libraryLoadListeners = new Set<() => void>();

// A library's tree and listing, kept beside the space's because a document
// in a library resolves its links against its own library. Each loads the
// first time something asks, so a library nobody reads costs nothing, and is
// announced when it lands or fails, so an open document can resolve again.
function libraryCache<T>(fetch: (id: string) => Promise<T>) {
  const loaded = new Map<string, T>();
  // A load in flight, or failed: either way not asked for again until the
  // library is forgotten, or every redraw of an unresolved link would ask once
  // more. A load a forget overtook is dropped when it lands.
  const loads = new Map<string, Promise<T | undefined>>();
  const failed = new Set<string>();
  const announce = () => {
    for (const listener of libraryLoadListeners) listener();
  };
  function load(id: string): Promise<T | undefined> {
    const known = loaded.get(id);
    if (known) return Promise.resolve(known);
    const pending = loads.get(id);
    if (pending) return pending;
    const next: Promise<T | undefined> = fetch(id).then(
      (value) => {
        if (loads.get(id) !== next) return undefined;
        loaded.set(id, value);
        announce();
        return value;
      },
      () => {
        if (loads.get(id) === next) {
          failed.add(id);
          announce();
        }
        return undefined;
      },
    );
    loads.set(id, next);
    return next;
  }
  function get(id: string): T | undefined {
    const known = loaded.get(id);
    if (!known) void load(id);
    return known;
  }
  return {
    get,
    // Asked for, and neither landed nor failed.
    pending: (id: string) => get(id) === undefined && !failed.has(id),
    load,
    forget(id: string): void {
      loaded.delete(id);
      loads.delete(id);
      failed.delete(id);
    },
  };
}

const libraryTrees = libraryCache(fetchLibraryTree);
const libraryPaths = libraryCache(fetchLibraryPaths);

/** A library's tree, its listing asked for beside it: a tab opened from the
 * tree reads its scope from the listing. */
export async function loadLibraryTree(id: string): Promise<SpaceTreeNode[]> {
  void libraryPaths.load(id);
  return (await libraryTrees.load(id)) ?? [];
}

/** Drops a library's tree and listing after its files changed, so the next
 * document to ask loads them afresh. */
export function forgetLibraryTree(id: string): void {
  libraryTrees.forget(id);
  libraryPaths.forget(id);
}

/** Calls `listener` whenever a library's tree or listing lands, or fails to. */
export function onLibraryTreeLoaded(listener: () => void): () => void {
  libraryLoadListeners.add(listener);
  return () => libraryLoadListeners.delete(listener);
}

// Fetches a fresh tree and listing and stores them. Callers re-render
// whatever they own afterward (the tree view) — this module has no
// subscribers of its own.
//
// A read started before a write never counts that write as listed, even
// landing after a newer read.
export async function refresh(): Promise<SpaceTreeNode[]> {
  const request = ++readsStarted;
  const through = writesNotified();
  startedThrough = Math.max(startedThrough, through);
  // A change between requests can leave link resolution one version behind
  // the visible tree indefinitely. Retry the pair once before the next poll.
  for (let attempt = 0; attempt < 2; attempt++) {
    const [read, paths, listed] = await Promise.all([
      fetchTree(),
      fetchSpacePaths(),
      fetchSpacePresets().catch(() => undefined),
    ]).catch((error: unknown) => {
      if (!currentPaths) readAt ??= "";
      throw error;
    });
    if (request < lastInstalled) return currentTree;
    if (read.changes !== undefined && paths.changes !== undefined && read.changes !== paths.changes) continue;
    lastInstalled = request;
    currentTree = read.tree;
    readAt = read.changes;
    currentPaths = paths;
    listedThrough = through;
    if (listed) setPresets(listed);
    return currentTree;
  }
  if (request === readsStarted) startedThrough = listedThrough ?? 0;
  // A failed first listing would stop tab restoration. An empty stamp asks
  // the next poll to refresh while the missing listing confirms no deletions.
  if (!currentPaths && readAt === undefined) {
    readAt = "";
    return currentTree;
  }
  throw new Error("The space changed while loading the tree. Try refreshing again.");
}

/** Whether a read of the space has started since the window's writes
 * reached `through`, landed or still going: one that will list them. */
export function listingCovers(through: number): boolean {
  return startedThrough >= through;
}

/** Whether the space's listing says nothing is at `rootedPath`. Never for a
 * library's path, whose listing may be old or not loaded yet, or while the
 * listing may lack a write noted since its read went out. */
export function listedAsGone(rootedPath: string): boolean {
  if (listedThrough !== writesNotified() || !currentPaths) return false;
  const { root, path } = parseRootedPath(rootedPath);
  if (isLibraryRoot(root)) return false;
  return matchEntries(path, "any", indexesOf(currentPaths).paths.names).length === 0;
}

/** Whether its root's listing says the folder `folder` opens no scope now,
 * gone or its AGENTS.md changed. Never while that listing isn't loaded, or
 * the space's may lack a write noted since its read went out. */
export function listedAsNoScope(folder: string): boolean {
  const listing = listingOf(folder);
  if (!listing || (listing === currentPaths && listedThrough !== writesNotified())) return false;
  return scopeOfEntry(folder) !== folder;
}

function findChildrenIn(tree: SpaceTreeNode[], dirPath: string): SpaceTreeNode[] | undefined {
  if (dirPath === "") return tree;
  for (const node of tree) {
    if (node.type === "directory" && node.path === dirPath) return node.children ?? [];
    if (node.children) {
      const found = findChildrenIn(node.children, dirPath);
      if (found) return found;
    }
  }
  return undefined;
}

function findNodeIn(tree: SpaceTreeNode[], dirPath: string): SpaceTreeNode | undefined {
  for (const node of tree) {
    if (node.type === "directory" && node.path === dirPath) return node;
    if (node.children) {
      const found = findNodeIn(node.children, dirPath);
      if (found) return found;
    }
  }
  return undefined;
}

// Returns the live node/children arrays from the current tree — not a
// clone — so a caller that mutates a returned node in place is mutating the
// one tree every other reader sees too.
export function findDirectoryChildren(dirPath: string): SpaceTreeNode[] | undefined {
  return findChildrenIn(currentTree, dirPath);
}

export function findDirectoryNode(dirPath: string): SpaceTreeNode | undefined {
  return findNodeIn(currentTree, dirPath);
}

/** A space folder's entry names in its own order, as the tree lists them,
 * while that order is manual, so a drag can arrange it; undefined while it
 * is another, and for the space's top folder, which has no row to carry an
 * order. */
export function manualArrangement(dirPath: string): string[] | undefined {
  const node = dirPath === "" ? undefined : findDirectoryNode(dirPath);
  if (!node || ownSortOf(node).by !== "manual") return undefined;
  return (findDirectoryChildren(dirPath) ?? []).map((child) => child.name);
}

/** A file or folder the tree draws, by its space path. */
export function findEntry(path: string, tree: SpaceTreeNode[] = currentTree): SpaceTreeNode | undefined {
  for (const node of tree) {
    if (node.path === path) return node;
    const found = node.children && findEntry(path, node.children);
    if (found) return found;
  }
  return undefined;
}

/** The class a file's icon wears where only its rooted path is at hand: a
 * tab, a Quick Open row, a search result, a Links row, a gallery tile. Never
 * for a library tree's row, whose paths are relative to the library: a space
 * file at the same path would lend it Pragma's colours. */
export function fileTypeAt(path: string): FileType | undefined {
  const entry = isAgentsFile(path) || isJsonFile(path) ? findEntry(path) : undefined;
  return entry ? nodeFileType(entry) : fileTypeClass(path);
}

/** An entry's icon where only its rooted path is at hand, as the tree draws
 * it: a folder takes its site and scope from the tree, a file its kind as
 * `fileTypeAt` reads it, under the same rule. */
export function entryIconAt(path: string, type: "file" | "directory"): EntryIcon {
  if (type === "file") return { glyph: fileTypeAt(path) };
  const folder = findDirectoryNode(path);
  return folder ? entryIcon(folder) : { glyph: "folder" };
}

/** A root's own icon: the space's at "", a library's at its top, whose id
 * holds no "/". Undefined for any other folder, which wears its own. */
export function rootIconAt(path: string): EntryIcon | undefined {
  if (path === "") return { glyph: "space" };
  return isLibraryPath(path) && !path.includes("/") ? { glyph: "library" } : undefined;
}

/** What a space folder holds, all the way down, as its tree row's tooltip
 * counts it: "5 files, 2 folders". Undefined until the tree is first read,
 * and for a folder it doesn't list. A library's is never counted: a library
 * is listed a folder at a time, so a big or slow drive never decides how
 * fast it opens, and a count would read all of it. */
export function folderTotalsAt(path: string): string | undefined {
  if (currentPaths === undefined) return undefined;
  const children = findDirectoryChildren(path);
  return children && treeTotalsLabel(children);
}

/** What a path label asks of the space: a library's name and an entry's
 * icon, each as every other surface draws it. */
export const pathNames: PathNames = { libraryName, icon: entryIconAt };

export interface SiteRoot {
  siteDir: string;
  siteName: string;
  assetsFolder?: string;
}

// Gates the right sidebar panel's Publish/Update section: the server's site
// resolution (src/server/sites.ts) and its nearest-ancestor rule
// (docs/publishing.md's Publishing a document section), run on the loaded
// tree to skip a round trip. Only `_site.json`'s name travels in the client
// tree; the full record is resolved server-side at publish time.
export function findSiteRoot(filePath: string): SiteRoot | undefined {
  const segments = filePath.split("/");
  for (let i = segments.length - 1; i >= 1; i--) {
    const dirPath = segments.slice(0, i).join("/");
    const node = findDirectoryNode(dirPath);
    if (node?.site) return { siteDir: dirPath, siteName: node.site.name, assetsFolder: node.site.assetsFolder };
  }
  return undefined;
}

// Every image under `dirPath`, raster or vector, in tree order, for a
// site's image settings to choose from: the service takes either.
export function imagesUnder(dirPath: string): string[] {
  const images: string[] = [];
  const walk = (nodes: readonly SpaceTreeNode[]): void => {
    for (const node of nodes) {
      if (node.type === "directory") walk(node.children ?? []);
      else if (imageMediaTypeForPath(node.path)) images.push(node.path);
    }
  };
  walk(findDirectoryNode(dirPath)?.children ?? []);
  return images;
}

// The folder an image pasted or dropped into `docPath` is copied into: its
// site's assets folder when it has one, else beside the document. A named
// folder that no longer exists falls back too, since the upload refuses a
// missing destination rather than creating it.
export function imageFolderFor(docPath: string): string {
  const site = findSiteRoot(docPath);
  if (site?.assetsFolder) {
    const folder = `${site.siteDir}/${site.assetsFolder}`;
    if (findDirectoryNode(folder)) return folder;
  }
  return dirnameOf(docPath);
}

// ---- Reading a written path ----

interface RootIndexes {
  paths: PathIndex;
  scopes: ReadonlySet<string>;
}

// Keyed by the listing itself: a refresh replaces it, which is what retires
// the index built from it. Built once per listing, not per lookup, because
// reading view resolves every link on each render.
const rootIndexes = new WeakMap<RootPathsResponse, RootIndexes>();

function indexesOf(listing: RootPathsResponse): RootIndexes {
  let indexes = rootIndexes.get(listing);
  if (!indexes) {
    indexes = { paths: createPathIndex(listing), scopes: new Set(listing.scopes) };
    rootIndexes.set(listing, indexes);
  }
  return indexes;
}

function pathIndexOf(root: PathRoot): PathIndex | undefined {
  const listing = isLibraryRoot(root) ? libraryPaths.get(root.library) : currentPaths;
  return listing && indexesOf(listing).paths;
}

// Whether a path written in a document in the folder `docDir` points into a
// root whose listing is still to land, so what it names can't be told. A
// library whose listing failed to load names nothing.
function pendingFrom(docDir: string, written: string, form: PathForm): boolean {
  const read = readWrittenPath(docDir, written, form);
  if (!read) return false;
  const { root } = read.target;
  return isLibraryRoot(root) ? libraryPaths.pending(root.library) : currentPaths === undefined;
}

/** What a path written in the document at `docPath` names, read by `form`:
 * the entry's rooted path and type. Undefined when it names nothing, or its
 * root's listing hasn't landed yet: that one is asked for, and announced
 * when it lands. */
export function resolvePathFrom(docPath: string, written: string, form: PathForm): FoundEntry | undefined {
  return resolveWrittenPath(dirnameOf(docPath), written, form, pathIndexOf);
}

/** The folders a scope opens over in the root the rooted path `path` sits
 * in, for writing a path from there. None while a library's listing is
 * still to land: that one is asked for. */
export function scopesOf(path: string): ReadonlySet<string> {
  const listing = listingOf(path);
  return listing ? indexesOf(listing).scopes : new Set();
}

/** The scope the entry at the rooted path `path` sits in, as that scope's
 * folder's rooted path: "" for the space's own, a library's top for its. */
export function scopeOfEntry(path: string): string {
  return rootedScopeOf(scopesOf(path), path);
}

/** A space note's project, or the space root when it has no project README. */
export function projectFolderOf(path: string): string {
  const readme = currentPaths && projectReadme(indexesOf(currentPaths).paths, dirnameOf(path));
  return readme ? dirnameOf(readme) : "";
}

// The listing of the root `path` sits in, a library's asked for when it
// hasn't landed.
function listingOf(path: string): RootPathsResponse | undefined {
  let root: PathRoot;
  try {
    root = parseRootedPath(path).root;
  } catch {
    return undefined;
  }
  return isLibraryRoot(root) ? libraryPaths.get(root.library) : currentPaths;
}

/** How a document in the folder `docDir` writes a path to `target`, by the
 * protocol's one writing rule, with its root's scopes; undefined when it
 * can't name the target. Every path the browser writes comes from here. */
export function writePathFrom(
  docDir: string,
  target: RootedPath,
  { form = "markdown", folder = false, scopes = scopesOf(docDir) }: WritePathOptions = {},
): string | undefined {
  return formatWrittenPath(docDir, target, { form, scopes, folder });
}

export interface WritePathOptions {
  form?: PathForm;
  folder?: boolean;
  /** The root's scopes, when the caller holds them already. */
  scopes?: ScopeFolders;
}

// A folder's path ends in `/`, as a link writes one, so whatever opens it
// knows to show its gallery.
const linkTarget = (found: FoundEntry | undefined) =>
  found && (found.type === "directory" ? `${found.path}/` : found.path);

/** How reading view resolves what the document at `docPath` points at.
 * An embed or a Markdown link into a library whose listing hasn't landed
 * keeps the path as written, since the server can still serve it. */
export function readingResolvers(docPath: string) {
  return readingResolversIn(dirnameOf(docPath));
}

/** The same for text read as a document in the folder `docDir` reads it,
 * `""` being the space root. A wikilink into a root whose listing is still
 * to land is pending: neither a link nor missing until the listing lands.
 * An embedded canvas shows its flattened picture. */
export function readingResolversIn(docDir: string) {
  const found = (written: string, form: PathForm) => linkTarget(resolveWrittenPath(docDir, written, form, pathIndexOf));
  const markdown = (href: string) => found(href, "markdown") ?? resolveFileReference(docDir, href);
  const pending = (written: string, form: PathForm) => pendingFrom(docDir, written, form);
  return {
    image(href: string): string | undefined {
      const path = markdown(href);
      if (path === undefined) return undefined;
      if (isCanvasFile(path)) return canvasPictureUrl(path);
      return imageMediaTypeForPath(path) ? rawFileUrl(path) : undefined;
    },
    link: (href: string) => (href.startsWith("#") ? undefined : markdown(href)),
    wikilink: (target: string) => found(target, "wikilink"),
    wikilinkPending: (target: string) => pending(target, "wikilink"),
    hint: (lead: LinkLead, text: string) => linkHint(lead, text, pending),
  };
}

// A link's hint where no page of its file shows: the file's path, the web
// address, or the target as written when the listing holds nothing there.
// A Markdown link to no file at all, a bare `#anchor`, says nothing, and so
// does a path whose root's listing is still to land.
function linkHint(
  lead: LinkLead,
  text: string,
  pending: (written: string, form: PathForm) => boolean,
): string | undefined {
  if ("url" in lead) return lead.url === text ? undefined : lead.url;
  if (lead.path !== undefined && !listedAsGone(lead.path)) return pathHint(lead.path, text);
  const written = lead.written.trim();
  if (!written || (lead.form === "markdown" && !isPathDestination(written))) return undefined;
  return pending(lead.written, lead.form) ? undefined : `Not found: ${written}`;
}

/** What a `[[` offers in one document, and what it writes the pick by. */
export interface LinkScope {
  /** The document's own path, rooted. */
  docPath: string;
  /** The files the document's root shows, and its folders, rooted. */
  files: readonly string[];
  folders: readonly string[];
  /** The folders a scope opens over in that root. */
  scopes: ReadonlySet<string>;
}

function treeFolders(nodes: readonly SpaceTreeNode[]): string[] {
  return nodes.flatMap((node) => (node.type === "directory" ? [node.path, ...treeFolders(node.children ?? [])] : []));
}

/** What a `[[` in the document at `docPath` offers from its own root. An
 * unloaded library offers nothing yet. */
export function linkScope(docPath: string): LinkScope | undefined {
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(docPath);
  } catch {
    return undefined;
  }
  const { root } = rooted;
  const tree = isLibraryRoot(root) ? (libraryTrees.get(root.library) ?? []) : currentTree;
  const address = (path: string) => formatRootedPath({ root, path });
  return {
    docPath,
    files: flattenTreeFilePaths(tree).map(address),
    folders: treeFolders(tree).map(address),
    scopes: scopesOf(docPath),
  };
}

/** Every file the registered libraries show, rooted, for a space document's
 * `[[`. Each library's tree loads the first time this asks. */
export async function libraryFiles(): Promise<string[]> {
  await ensureLibraryPermissions();
  const trees = await Promise.all(libraryIds().map(async (id) => ({ id, tree: await libraryTrees.load(id) })));
  return trees.flatMap(({ id, tree }) =>
    flattenTreeFilePaths(tree ?? []).map((path) => formatRootedPath({ root: { library: id }, path })),
  );
}

interface TreeNames {
  files: readonly string[];
  worlds: Map<string, NameIndex>;
}

// Keyed by the tree itself, as the listing's indexes are: a screenplay
// resolves every capitalised run on screen on each redraw.
const treeNames = new WeakMap<SpaceTreeNode[], TreeNames>();

// A library's names come from its listing, which its tree may not have read.
const listingTreeNames = new WeakMap<RootPathsResponse, TreeNames>();
function listingNames(listing: RootPathsResponse): TreeNames {
  let names = listingTreeNames.get(listing);
  if (!names) {
    names = { files: listing.files, worlds: new Map() };
    listingTreeNames.set(listing, names);
  }
  return names;
}

function namesOf(tree: SpaceTreeNode[]): TreeNames {
  let names = treeNames.get(tree);
  if (!names) {
    const files = flattenTreeFilePaths(tree);
    names = { files, worlds: new Map() };
    treeNames.set(tree, names);
  }
  return names;
}

/** What a name in the screenplay at `docPath` links to, by its world: the
 * folder its scope's World setting names. Undefined for a screenplay no scope
 * gives one. */
export function worldNameResolver(docPath: string): ((name: string) => string | undefined) | undefined {
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(docPath);
  } catch {
    return undefined;
  }
  const { root, path } = rooted;
  const library = isLibraryRoot(root) ? libraryPaths.get(root.library) : undefined;
  if (isLibraryRoot(root) && !library) return undefined;
  const folder = worldFolder(scopeBlockIn(path), path);
  if (folder === undefined) return undefined;
  const names = library ? listingNames(library) : namesOf(currentTree);
  let world = names.worlds.get(folder);
  if (!world) {
    world = createGlossaryIndex(names.files, folder);
    names.worlds.set(folder, world);
  }
  const index = world;
  return (name) => {
    const found = resolveGlossaryName(index, name);
    return found === undefined ? undefined : formatRootedPath({ root, path: found });
  };
}

/** The settings of each scope in the root the rooted path `path` sits in, a
 * library's included, by its folder named within that root, "" being the
 * root's own: a scope's AGENTS.md's `pragma` value, undefined for a folder
 * that opens none or a block that holds no settings. */
export function scopeBlockIn(path: string): (folder: string) => unknown {
  const listing = listingOf(path);
  return (folder) => listing?.settings?.[folder];
}

/** The same settings as one map, for a rule that reads every scope's. */
export function scopeSettingsIn(path: string): Readonly<Record<string, unknown>> {
  return listingOf(path)?.settings ?? {};
}

/** Resolves once the listing of the root the rooted path `path` sits in has
 * landed, or failed to: a library's is asked for if it hasn't been. */
export async function loadListingOf(path: string): Promise<void> {
  const { root } = parseRootedPath(path);
  if (isLibraryRoot(root)) await libraryPaths.load(root.library);
}

/** Whether its root's listing holds a folder at the rooted path `path`, a
 * root's top included; undefined while that listing is still to land. */
export function folderListed(path: string): boolean | undefined {
  const listing = listingOf(path);
  if (!listing) return undefined;
  const within = parseRootedPath(path).path;
  return within === "" || listing.folders.includes(within);
}

/** The AGENTS.md the folder at the rooted path `folder` holds, its name in
 * any case, rooted, as its root's listing has it. */
export function agentsFileIn(folder: string): string | undefined {
  const { root, path } = parseRootedPath(folder);
  const found = listingOf(folder)?.files.find((file) => dirnameOf(file) === path && isAgentsFile(file));
  return found === undefined ? undefined : formatRootedPath({ root, path: found });
}

/** Whether the folder at the rooted path `folder` holds a document of `type`
 * anywhere under it. */
export function holdsDocumentType(folder: string, type: DocumentType): boolean {
  const within = parseRootedPath(folder).path;
  return listingOf(folder)?.files.some((file) => isWithin(within, file) && documentTypeFor(file) === type) ?? false;
}

/** What a document links to, as the Links tab lists it: each file it names,
 * once, in order of first mention and, when worth showing, how often; then
 * the targets that name no file, as written, and those pointing into a root
 * whose listing is still to land, which can't be told either way. */
export interface ListedLinks {
  found: { path: string; count?: number }[];
  missing: string[];
  pending?: string[];
}

/** A text document's links, each file with where the text names it. */
export interface DocumentLinks extends ListedLinks {
  found: { path: string; count?: number; mentions: { from: number; to: number }[] }[];
}

/** A Markdown document's links and embeds, as the protocol reads a note's,
 * mentions as offsets into `content`; a link to a folder is left out. */
export function markdownLinks(docPath: string, content: string): DocumentLinks {
  const found = new Map<string, { from: number; to: number }[]>();
  const missing = new Set<string>();
  const pending = new Set<string>();
  for (const link of linksAndEmbeds(content)) {
    const hit = resolvePathFrom(docPath, link.raw, link.form);
    if (hit === undefined) {
      (pendingFrom(dirnameOf(docPath), link.raw, link.form) ? pending : missing).add(link.raw.trim());
      continue;
    }
    if (hit.type === "directory") continue;
    const mentions = found.get(hit.path);
    if (mentions) mentions.push({ from: link.from, to: link.to });
    else found.set(hit.path, [{ from: link.from, to: link.to }]);
  }
  return {
    found: [...found].map(([path, mentions]) => ({ path, mentions })),
    missing: [...missing],
    pending: [...pending],
  };
}

/** `paths` in the order the file tree draws them, each root's tree in turn;
 * a path no loaded tree holds goes last, as given. */
export function inTreeOrder(paths: readonly string[]): string[] {
  const roots = new Map<string, RootedPath["root"]>();
  for (const path of paths) {
    try {
      const { root } = parseRootedPath(path);
      roots.set(isLibraryRoot(root) ? `lib:${root.library}` : "space", root);
    } catch {
      // Unparseable: no tree holds it.
    }
  }
  const rank = new Map<string, number>();
  for (const root of roots.values()) {
    const tree = isLibraryRoot(root) ? libraryTrees.get(root.library) : currentTree;
    for (const file of flattenTreeFilePaths(tree ?? [])) rank.set(formatRootedPath({ root, path: file }), rank.size);
  }
  const at = (path: string) => rank.get(path) ?? rank.size;
  return [...paths].sort((a, b) => at(a) - at(b));
}
