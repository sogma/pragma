// A model's reads of the space, bounded to one scope's folder, "" for the
// whole space. The tools every model surface shares (spaceReader.ts) read
// here, so the bound sits beside the privacy rule instead of in each tool.
//
// Outside the folder reads as missing, as a hidden file does, and a private
// file is never listed, found or read (docs/architecture.md, Privacy): a
// model learns nothing of either, not even that it exists.
import path from "node:path";
import type { SpaceTreeNode } from "../protocol/api.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { formatRootedPath, isLibraryRoot, isWithin } from "../protocol/rootedPath.ts";
import { readSearchQuery } from "../protocol/searchQuery.ts";
import { isMarkdownFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import type { IndexRoot } from "./documentIndex.ts";
import { createPassageSearch, type PassageResults } from "./passageSearch.ts";
import { presetPaths } from "./presets.ts";
import { absent, resolveWithinSpace } from "./rootedFiles.ts";
import { readSpaceFile } from "./spaceFiles.ts";
import { carrying, matchingLines, writtenTags } from "./spaceSearch.ts";
import { walkSpace } from "./spaceWalk.ts";
import { buildTree, filterPrivateNodes, isSearchableFile, spaceListing } from "./tree.ts";

/** The scope's entries in tree order, checked again for privacy on every list. */
export async function scopeTree(spaceRoot: string, scope: string): Promise<SpaceTreeNode[]> {
  const dir = contentFiles.path(spaceRoot, scope);
  const nodes = await buildTree(dir, spaceRoot, "space", { ...spaceListing(), namesOnly: true });
  return filterPrivateNodes(spaceRoot, nodes);
}

/** A file's text by its space-relative path, through the space's privacy
 * doorway, while it sits in the scope's folder. */
export async function readInScope(spaceRoot: string, scope: string, relativePath: string): Promise<string> {
  const filePath = resolveWithinSpace(spaceRoot, relativePath);
  const inSpace = path.relative(spaceRoot, filePath).split(path.sep).join("/");
  if (!isWithin(scope, inSpace)) throw absent(filePath);
  return readSpaceFile(spaceRoot, inSpace);
}

/** A library's folder as its tree lists it, private files left out; "" is
 * the library's top. */
export async function libraryTree(libraryDir: string, folder: string): Promise<SpaceTreeNode[]> {
  const dir = contentFiles.path(libraryDir, folder);
  return filterPrivateNodes(libraryDir, await buildTree(dir, libraryDir, "library"));
}

export async function searchPassages(
  spaceRoot: string,
  folder: string,
  query: string,
  limits: { matches: number; line?: number },
  withheld?: string,
): Promise<PassageResults> {
  const search = createPassageSearch(query, limits.line);
  const isPreset = presetPaths(spaceRoot);
  const { files } = await walkSpace(resolveWithinSpace(spaceRoot, folder), "skip");
  // A ranking needs all eligible notes. Bound simultaneous reads even when
  // the whole space is one folder.
  for (let i = 0; i < files.length; i += 8) {
    await Promise.all(
      files.slice(i, i + 8).map(async (file) => {
        if (!isMarkdownFile(file)) return;
        const address = folder ? `${folder}/${file}` : file;
        if (address === withheld || isPreset(address)) return;
        const content = await readSpaceFile(spaceRoot, address).catch(() => undefined);
        if (content !== undefined) search.add(address, content);
      }),
    );
  }
  return search.results(limits.matches);
}

/** One match of a model's search: a line of a document, a tag one carries
 * in its properties, or, in a library, an entry whose name holds the text. */
export type SearchMatch =
  | { path: string; line: number; text: string }
  | { path: string; tag: string }
  | { path: string; type: "file" | "directory" };

export interface SearchAsked {
  /** The space or a library, and the folder in it searched, "" for its top. */
  at: IndexRoot;
  folder: string;
  query: string;
  /** The most matches given. */
  limit: number;
  /** A file never shown, by its path in the root. */
  withheld?: string;
}

/** A model's search, in tree order: each line holding the query's text,
 * ignoring case, in a document carrying every tag its `tag:` terms name. In
 * a library names count too: it is mostly media, which has no text to find,
 * and a list of a large folder stops long before its end. A preset is found
 * only by a search narrowed to its folder, as the Search view finds one. */
export async function searchFiles(spaceRoot: string, asked: SearchAsked): Promise<SearchMatch[]> {
  const { at, folder, limit } = asked;
  const { tags: wanted, text: needle } = readSearchQuery(asked.query);
  const matches: SearchMatch[] = [];
  if (!needle && wanted.length === 0) return matches;
  const inLibrary = isLibraryRoot(at.root);
  const named = (name: string) => inLibrary && needle !== "" && name.toLowerCase().includes(needle.toLowerCase());
  const tagged = wanted.length > 0 ? await carrying(at, wanted) : undefined;
  const isPresetPath = presetPaths(spaceRoot);
  const isPreset = (inside: string) => isPresetPath(formatRootedPath({ root: at.root, path: inside }));
  const amongPresets = isPreset(folder);
  const add = (match: SearchMatch) => {
    if (matches.length < limit) matches.push(match);
  };

  const visit = async (nodes: readonly SpaceTreeNode[]): Promise<void> => {
    for (const node of nodes) {
      if (matches.length >= limit) return;
      if (node.path === asked.withheld || (!amongPresets && isPreset(node.path))) continue;
      if (node.type === "directory") {
        if (!tagged && named(node.name)) add({ path: node.path, type: "directory" });
        await visit(node.children ?? []);
        continue;
      }
      const tags = tagged?.get(node.path);
      if (tagged && !tags) continue;
      // A file read as gone is left out whole: nothing says it isn't private.
      let content: string | undefined;
      if (isSearchableFile(node.path)) {
        const file = contentFiles.path(at.dir, node.path);
        content = await contentFiles.readText(file).catch(() => undefined);
        if (content === undefined || isPrivateContent(node.path, content)) continue;
      }
      if (named(node.name)) add({ path: node.path, type: "file" });
      if (content === undefined) continue;
      const hits = tags && !needle ? writtenTags(tags, wanted) : matchingLines(content, needle);
      for (const hit of hits) add({ path: node.path, ...hit });
    }
  };
  const dir = contentFiles.path(at.dir, folder);
  await visit(await buildTree(dir, at.dir, inLibrary ? "library" : "space"));
  return matches;
}
