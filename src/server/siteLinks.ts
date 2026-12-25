// Links between the pages of a site (docs/publishing.md's Links section): a
// link in a page being published to another page of its site goes out as
// that page's path from the site's root. The file in the space keeps the
// link the author wrote.

import type { PublishNote } from "../protocol/api.ts";
import { entryNameKey, isNamed } from "../protocol/entryName.ts";
import { isPrivateDocument, readFrontmatter } from "../protocol/frontmatter.ts";
import {
  applyReferenceEdits,
  destinationText,
  findMarkdownReferences,
  isPathDestination,
  type MarkdownReference,
  markdownLinkText,
} from "../protocol/markdownLinks.ts";
import { createPathIndex, findEntry, type PathIndex, resolveWrittenPath } from "../protocol/pathIndex.ts";
import { readWrittenPath } from "../protocol/relativeReference.ts";
import { dirnameOf, isWithin } from "../protocol/rootedPath.ts";
import { isMarkdownFile, splitDocumentName } from "../protocol/types.ts";
import { escapePipes, splitWikilinkLabel } from "../protocol/wikilink.ts";
import { contentFiles } from "./contentFiles.ts";
import { addPendingEntry, resolveSiteForPath } from "./sites.ts";
import { walkSpace } from "./spaceWalk.ts";

/** Lowercase alphanumeric segments separated by hyphens, per public-api.md
 * §4's `slug` field. "untitled" only stands in for a name that is all
 * punctuation or whitespace, which the API gives no behavior for. */
export function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "untitled"
  );
}

/** The path a page at `page` answers to on its site, from the slugs its
 * folders and its own file are published under: a folder's `index.md` at
 * its folder's path, the home page at `/`. Both space-relative, as a
 * listing spells them. It must name what the publisher builds from the
 * slugs a publish sends, or every link to the page misses it. */
export function sitePagePath(siteDir: string, page: string): string {
  const segments = (siteDir === "" ? page : page.slice(siteDir.length + 1)).split("/");
  const name = segments.pop() ?? "";
  if (!isNamed(name, "index.md")) segments.push(splitDocumentName(name).stem);
  return `/${segments.map(slugify).join("/")}`;
}

interface SiteListing {
  siteDir: string;
  index: PathIndex;
}

async function listSite(spaceRoot: string, siteDir: string): Promise<SiteListing> {
  const { files, folders } = await walkSpace(contentFiles.path(spaceRoot, siteDir), "skip");
  const rooted = (each: string) => (siteDir === "" ? each : `${siteDir}/${each}`);
  // A path is matched from the space's root down, so the folders holding
  // the site are listed too, though nothing else beside them is.
  const above = siteDir === "" ? [] : siteDir.split("/").map((_, at, all) => all.slice(0, at + 1).join("/"));
  return { siteDir, index: createPathIndex({ files: files.map(rooted), folders: [...above, ...folders.map(rooted)] }) };
}

type PageTarget = { ok: true; page: string; published: boolean } | { ok: false; reason: string };

// Folded, so a link spelled in another case than the folder it names is
// still known to be inside the site.
function isWithinFolded(folder: string, path: string): boolean {
  return isWithin(entryNameKey(folder), entryNameKey(path));
}

// The page a link names, when it names one this site can show. A note
// that can't go out (private, or a block that doesn't parse) is none.
async function pageTarget(
  spaceRoot: string,
  site: SiteListing,
  docDir: string,
  written: string,
  form: "wikilink" | "markdown",
): Promise<PageTarget> {
  const spelled = readWrittenPath(docDir, written, form);
  if (!spelled) return { ok: false, reason: "the path names nothing" };
  if (spelled.target.root !== "space" || !isWithinFolded(site.siteDir, spelled.target.path)) {
    return { ok: false, reason: "it is outside the site" };
  }
  const found = resolveWrittenPath(docDir, written, form, (root) => (root === "space" ? site.index : undefined));
  if (!found) return { ok: false, reason: "the file is missing" };
  const page = found.type === "directory" ? findEntry(site.index, `${found.path}/index.md`, "file")?.path : found.path;
  if (page === undefined) return { ok: false, reason: "the folder has no index.md" };
  if (!isMarkdownFile(page)) return { ok: false, reason: "it isn't a page" };
  if (resolveSiteForPath(spaceRoot, page)?.siteDir !== site.siteDir)
    return { ok: false, reason: "it is in another site" };
  const text = await contentFiles.readText(contentFiles.path(spaceRoot, page)).catch(() => undefined);
  if (text === undefined) return { ok: false, reason: "the file is missing" };
  if (isPrivateDocument(text)) return { ok: false, reason: "the page can't be published" };
  return { ok: true, page, published: typeof readFrontmatter(text).data.id === "string" };
}

// A link's destination when it names a path, or undefined for an embed, a
// web link or a bare `#anchor`. A wikilink always names one.
function linkDestination(reference: MarkdownReference): { written: string; form: "wikilink" | "markdown" } | undefined {
  if (reference.kind === "wikilink") return { written: reference.raw, form: "wikilink" };
  if (reference.isImage) return undefined;
  const written = destinationText(reference.raw);
  return isPathDestination(written) ? { written, form: "markdown" } : undefined;
}

/** `markdown`, the body of the page at `page`, with each link to another
 * page of its site as that page's site path. A wikilink naming no page goes
 * out as its display text, since the site reads no wikilinks; a Markdown
 * link naming none is left as written. Both are reported, and so is a page
 * linked before it was ever published. */
export async function rewritePageLinks(
  spaceRoot: string,
  page: string,
  siteDir: string,
  markdown: string,
): Promise<{ markdown: string; notes: PublishNote[] }> {
  const references = findMarkdownReferences(markdown).flatMap((reference) => {
    const destination = linkDestination(reference);
    return destination ? [{ reference, ...destination }] : [];
  });
  if (references.length === 0) return { markdown, notes: [] };

  const site = await listSite(spaceRoot, siteDir);
  const docDir = dirnameOf(page);
  const edits: Array<{ from: number; to: number; replacement: string }> = [];
  const notes: PublishNote[] = [];
  const unpublished = new Set<string>();
  for (const { reference, written, form } of references) {
    const target = await pageTarget(spaceRoot, site, docDir, written, form);
    const link = reference.link;
    if (form === "wikilink" && link) {
      const whole = markdown.slice(link.from, link.to);
      // Each pipe goes out escaped: the link may sit in a table, where a bare
      // one would split its row, and anywhere else both read the same.
      const { display } = splitWikilinkLabel(whole.slice(2, -2));
      if (target.ok) {
        const address = sitePagePath(siteDir, target.page);
        edits.push({ ...link, replacement: `[${escapePipes(markdownLinkText(display))}](${address})` });
      } else {
        edits.push({ ...link, replacement: escapePipes(display) });
        notes.push({ level: "warn", text: `Sent "${whole}" as plain text: ${target.reason}.` });
      }
    } else if (target.ok) {
      const fragment = /#.*$/s.exec(written.trim())?.[0] ?? "";
      edits.push({
        from: reference.from,
        to: reference.to,
        replacement: sitePagePath(siteDir, target.page) + fragment,
      });
    } else {
      notes.push({ level: "warn", text: `Left "${reference.raw}" as written: ${target.reason}.` });
    }
    if (target.ok && !target.published) unpublished.add(target.page);
  }

  if (unpublished.size > 0) {
    const pages = [...unpublished];
    const count = pages.length === 1 ? "1 page" : `${pages.length} pages`;
    notes.push({ level: "info", text: `Linked ${count} not published yet: ${pages.join(", ")}.` });
  }
  return { markdown: applyReferenceEdits(markdown, edits), notes };
}

/** After `folder` (space-relative) moved: each page under it whose links
 * reach another page that moved with it is queued to publish again. Their
 * paths in the space still hold, so the move rewrote none of them, yet the
 * site paths they were published with changed with the folder. A site that
 * moved whole keeps its paths, so its pages are left alone. */
export async function queuePagesLinkingWithin(spaceRoot: string, folder: string): Promise<void> {
  const { files } = await walkSpace(contentFiles.path(spaceRoot, folder), "skip");
  const sites = new Map<string, Promise<SiteListing>>();
  for (const file of files.sort()) {
    if (!isMarkdownFile(file)) continue;
    const page = `${folder}/${file}`;
    const target = resolveSiteForPath(spaceRoot, page);
    if (!target || isWithin(folder, target.siteDir)) continue;
    const text = await contentFiles.readText(contentFiles.path(spaceRoot, page)).catch(() => undefined);
    if (text === undefined || isPrivateDocument(text)) continue;

    const listing = sites.get(target.siteDir) ?? listSite(spaceRoot, target.siteDir);
    sites.set(target.siteDir, listing);
    const site = await listing;
    let linksWithin = false;
    for (const reference of findMarkdownReferences(text)) {
      const destination = linkDestination(reference);
      if (!destination) continue;
      const linked = await pageTarget(spaceRoot, site, dirnameOf(page), destination.written, destination.form);
      if (linked.ok && isWithin(folder, linked.page)) {
        linksWithin = true;
        break;
      }
    }
    if (!linksWithin) continue;
    const { data } = readFrontmatter(text);
    await addPendingEntry(
      spaceRoot,
      target.siteDir,
      typeof data.id === "string" ? { op: "publish", id: data.id } : { op: "publish", path: page },
    );
  }
}
