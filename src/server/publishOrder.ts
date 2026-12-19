// Update Page Order (docs/publishing.md's Page order section): a section's
// published pages, in the order its folder keeps, sent as the order of the
// pages under that section on the site.
import path from "node:path";
import { isNamed } from "../protocol/entryName.ts";
import { isPrivate, readFrontmatter } from "../protocol/frontmatter.ts";
import { type PublisherConnection, reorderSogmaDocuments } from "../protocol/publisher.ts";
import { isMarkdownFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { orderByFolder } from "./folderOrder.ts";
import { readFolderProperties } from "./folderProperties.ts";
import { isSpaceTarget, namedEntryPath, PathAccessError, resolveRootedPath } from "./rootedFiles.ts";
import { readSiteFile, resolveSiteForPath } from "./sites.ts";
import { listFolder } from "./tree.ts";

export type PublishOrderResult =
  | { ok: true; pages: number }
  | { ok: false; message: string; status: 400 | 403 | 404 | 502 };

type Frontmatter = { ok: true; data: Record<string, unknown> } | { ok: false; message: string };

function readDocumentFrontmatter(absolute: string, relative: string): Frontmatter {
  const { data, error } = readFrontmatter(contentFiles.readTextSync(absolute));
  if (error === undefined) return { ok: true, data };
  return { ok: false, message: `The frontmatter of ${relative} isn't valid YAML (${error}). Fix it first.` };
}

/** Sends the order of the pages under the section whose `index.md` is
 * `relativeIndexPath`, or the site's top level for its home page. Fewer
 * than two published pages leave nothing to order, and nothing is sent. */
export async function runPublishOrder(
  spaceRoot: string,
  publisher: PublisherConnection,
  relativeIndexPath: string,
): Promise<PublishOrderResult> {
  let indexPath: string;
  try {
    const resolved = resolveRootedPath(spaceRoot, relativeIndexPath, "read");
    if (!isSpaceTarget(resolved)) return { ok: false, message: "Only a page in the space has a site.", status: 400 };
    indexPath = resolved.filePath;
  } catch (error) {
    if (error instanceof PathAccessError) return { ok: false, message: error.message, status: error.status };
    throw error;
  }
  if (!isNamed(path.basename(indexPath), "index.md")) {
    return { ok: false, message: "Only a folder's index.md orders the pages in it.", status: 400 };
  }
  if (!contentFiles.exists(indexPath)) return { ok: false, message: "File not found.", status: 404 };

  const index = readDocumentFrontmatter(indexPath, relativeIndexPath);
  if (!index.ok) return { ok: false, message: index.message, status: 400 };
  if (isPrivate(index.data)) return { ok: false, message: "Private documents can't be published.", status: 400 };

  const target = resolveSiteForPath(spaceRoot, relativeIndexPath);
  if (!target) return { ok: false, message: "This document isn't inside a published site.", status: 400 };

  // The home page is a top-level page itself, so it is one of the pages it
  // orders; a section's index.md is their parent instead.
  const folder = path.posix.dirname(relativeIndexPath);
  const isHomePage = (folder === "." ? "" : folder) === target.siteDir;
  const sectionId = typeof index.data.id === "string" ? index.data.id : undefined;
  if (!isHomePage && !sectionId) {
    return {
      ok: false,
      message: "Publish this page first: the pages in its folder are ordered under it.",
      status: 400,
    };
  }

  const dir = path.dirname(indexPath);
  const listing = await listFolder(dir, "space");
  const { ordered } = await orderByFolder(dir, listing, readFolderProperties(dir), async (entry) => entry.stats);

  // A page on the site is one whose file carries an `id`, `private` or not:
  // marking a page private leaves its published copy where it was.
  const documentIds: string[] = [];
  const owners = new Map<string, string>();
  for (const entry of ordered) {
    let source: string | undefined;
    if (entry.type === "directory") {
      const sub = contentFiles.path(dir, entry.name);
      // Another site's folder is that site's top level, not a page of this one.
      if (readSiteFile(sub)) continue;
      const subIndex = namedEntryPath(sub, "index.md");
      if (contentFiles.exists(subIndex)) source = subIndex;
    } else if (isMarkdownFile(entry.name) && (isHomePage || !isNamed(entry.name, "index.md"))) {
      source = contentFiles.path(dir, entry.name);
    }
    if (source === undefined) continue;

    const relative = path.relative(spaceRoot, source).split(path.sep).join("/");
    const read = readDocumentFrontmatter(source, relative);
    if (!read.ok) return { ok: false, message: read.message, status: 400 };
    const id = read.data.id;
    if (typeof id !== "string") continue;
    const other = owners.get(id);
    if (other !== undefined) {
      return {
        ok: false,
        message: `${other} and ${relative} carry the same id. Remove it from the one that is a copy.`,
        status: 400,
      };
    }
    owners.set(id, relative);
    documentIds.push(id);
  }

  if (documentIds.length < 2) return { ok: true, pages: documentIds.length };

  const result = await reorderSogmaDocuments(publisher, {
    siteId: target.site.id,
    parentId: isHomePage ? null : (sectionId ?? null),
    documentIds,
  });
  if (result.ok) return { ok: true, pages: documentIds.length };
  if (!result.responded) return { ok: false, message: result.message, status: 502 };
  // The list is checked here for everything but what the service holds, so
  // its refusal means the site's set of pages differs from the folder's.
  if (result.code === "malformed_request") {
    return {
      ok: false,
      message:
        "The site has a different set of pages in this section than this folder. Publish the pages moved into or out of it, then try again.",
      status: 400,
    };
  }
  return { ok: false, message: result.message, status: 400 };
}
