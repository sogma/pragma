// A model's reads of the space, bounded to one scope's folder, "" for the
// whole space. The tools every model surface shares (spaceReader.ts) read
// here, so the bound sits beside the privacy rule instead of in each tool.
//
// Outside the folder reads as missing, as a hidden file does, and a private
// file is never listed, found or read (docs/architecture.md, Privacy): a
// model learns nothing of either, not even that it exists.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { SpaceTreeNode } from "../protocol/api.ts";
import { isPrivateContent } from "../protocol/privacy.ts";
import { isWithin } from "../protocol/rootedPath.ts";
import { absent } from "./rootedFiles.ts";
import { readSpaceFile, resolveWithinSpace } from "./spaceFiles.ts";
import {
  buildTree,
  filterPrivateNodes,
  isSearchableFile,
  type SpaceSearchMatch,
  searchSpaceFiles,
  spaceListing,
} from "./tree.ts";

/** The scope's folder as the space tree shows it, private files left out. */
export async function scopeTree(spaceRoot: string, scope: string): Promise<SpaceTreeNode[]> {
  const dir = path.join(spaceRoot, ...scope.split("/"));
  return filterPrivateNodes(spaceRoot, await buildTree(dir, spaceRoot, "space", spaceListing()));
}

/** The agent search over the scope's text files. */
export function searchScope(spaceRoot: string, scope: string, query: string): Promise<SpaceSearchMatch[]> {
  return searchSpaceFiles(spaceRoot, query, scope);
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
  const dir = path.join(libraryDir, ...folder.split("/"));
  return filterPrivateNodes(libraryDir, await buildTree(dir, libraryDir, "library"));
}

/** One match in a library: an entry whose name holds the query, or a line of
 * a document that does. */
export interface LibraryMatch {
  path: string;
  type: "file" | "directory";
  line?: number;
  text?: string;
}

/** A library's search under `folder`, in tree order, up to `limit` matches.
 * Names count as well as text: a library is mostly media, which has no text
 * to find, and a list of a large folder stops long before its end. */
export async function searchLibrary(
  libraryDir: string,
  folder: string,
  query: string,
  limit: number,
): Promise<LibraryMatch[]> {
  const needle = query.trim().toLowerCase();
  const matches: LibraryMatch[] = [];
  if (!needle) return matches;
  const visit = async (nodes: readonly SpaceTreeNode[]): Promise<void> => {
    for (const node of nodes) {
      if (matches.length >= limit) return;
      if (node.name.toLowerCase().includes(needle)) matches.push({ path: node.path, type: node.type });
      if (node.type === "directory") {
        await visit(node.children ?? []);
        continue;
      }
      if (!isSearchableFile(node.path)) continue;
      const content = await readFile(path.join(libraryDir, ...node.path.split("/")), "utf8").catch(() => "");
      if (isPrivateContent(node.path, content)) continue;
      for (const [index, line] of content.split("\n").entries()) {
        if (matches.length >= limit) return;
        if (line.toLowerCase().includes(needle)) {
          matches.push({ path: node.path, type: "file", line: index + 1, text: line.trim() });
        }
      }
    }
  };
  await visit(await libraryTree(libraryDir, folder));
  return matches;
}
