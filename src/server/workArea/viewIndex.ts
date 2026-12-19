// Each snapshot owns its index, including checks still running when a newer
// version arrives. These are editor queries. They include private documents
// and must not supply results to an agent.
import { isHiddenName } from "../../protocol/entryName.ts";
import { basenameOf, formatRootedPath, type PathRoot, parseRootedPath } from "../../protocol/rootedPath.ts";
import { readSearchQuery } from "../../protocol/searchQuery.ts";
import { createDocumentIndex, type IndexRoot } from "../documentIndex.ts";
import { carrying, matchingLines, writtenTags } from "../spaceSearch.ts";
import type { SpaceWalk } from "../spaceWalk.ts";
import { isSearchableFile } from "../tree.ts";
import type { SpaceFS } from "./spaceFS.ts";

function indexRoot(root: PathRoot): IndexRoot {
  return { root, dir: formatRootedPath({ root, path: "" }) };
}

export function createViewIndex(snapshot: SpaceFS) {
  function walk(dir: string): SpaceWalk {
    const listing: SpaceWalk = { files: [], folders: [] };
    function visit(folder: string) {
      for (const entry of snapshot.list(folder)) {
        if (isHiddenName(basenameOf(entry.path))) continue;
        const { path } = parseRootedPath(entry.path);
        if (entry.kind === "file") listing.files.push(path);
        else {
          listing.folders.push(path);
          visit(entry.path);
        }
      }
    }
    visit(dir);
    return listing;
  }

  const index = createDocumentIndex({
    walk,
    readText: (file) => snapshot.readText(file),
    revision(file) {
      const entry = snapshot.stat(file, "literal");
      return entry?.kind === "file" ? entry.revision : undefined;
    },
  });
  const space = indexRoot("space");
  return {
    view: snapshot.view,
    version: snapshot.version,
    tagged(root: PathRoot = "space") {
      return index.tagged(indexRoot(root));
    },
    backlinks(target: string) {
      const { root } = parseRootedPath(target);
      return index.backlinks(target, root === "space" ? [space] : [indexRoot(root), space]);
    },
    async search(query: string, root: PathRoot = "space") {
      const { tags, text } = readSearchQuery(query);
      if (!text && tags.length === 0) return [];
      const at = indexRoot(root);
      const tagged = tags.length ? await carrying(at, tags, index) : undefined;
      const files = tagged ? [...tagged.keys()] : walk(at.dir).files;
      return files.flatMap((file) => {
        if (!isSearchableFile(file)) return [];
        const path = formatRootedPath({ root, path: file });
        const hits = text ? matchingLines(snapshot.readText(path), text) : writtenTags(tagged?.get(file) ?? [], tags);
        return hits.map((hit) => ({ path, ...hit }));
      });
    },
  };
}
