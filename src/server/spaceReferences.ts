// Keeping paths intact across a move: after a rename lands on disk, every
// path a space document holds that the move would break is rewritten to name
// what it named before, written from the document's place as a new one would
// be.
//
// A scan, not an index: an index would be a second copy of the file listing
// with no watcher to keep it true through a git pull or an outside edit.
// Resolve, then compare — never a substring replace: `projects/a` must not
// match inside `projects/ab`, and a reference in a code fence is not one.

import type { RewrittenPath } from "../protocol/api.ts";
import { folderNamed, folderValueOf, isPlaceValue } from "../protocol/class.ts";
import { withoutBom } from "../protocol/frontmatter.ts";
import { applyReferenceEdits, findMarkdownReferences, inPlace } from "../protocol/markdownLinks.ts";
import {
  createPathIndex,
  type FoundEntry,
  findEntry,
  type PathIndex,
  resolveWrittenPath,
} from "../protocol/pathIndex.ts";
import { formatWrittenPath, type PathForm, readWrittenPath } from "../protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath, isLibraryRoot, type PathRoot } from "../protocol/rootedPath.ts";
import { scopeOf } from "../protocol/scopes.ts";
import { isCanvasFile, isMarkdownFile } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { holdsPaths, rewriteDocumentPaths } from "./documentPaths.ts";
import { writeDocument } from "./history.ts";
import { resolveWithinSpace } from "./rootedFiles.ts";
import { readAtRevision, revisionOf, withFileLock } from "./spaceFiles.ts";
import { listRootPaths } from "./tree.ts";

// A destination that isn't a path: a web link, `mailto:` and the like, or a
// bare `#anchor`.
const NOT_A_PATH = /^(?!(?:lib|space):)[A-Za-z][A-Za-z0-9+.-]*:|^\/\/|^#/;

/** How many documents are read at once. High enough that the filesystem
 * stays busy, low enough to stay well clear of the open-file limit. */
const READ_CONCURRENCY = 64;

export interface ReferenceRewriteResult {
  /** Space paths, as they are after the move, whose content this changed. A
   * pane holding one of these has a buffer that is now behind the file, and
   * its next save would put the stale text back. */
  rewritten: string[];
  /** What the rewrite could not fix, in the user's words. */
  warnings: string[];
  /** Each rewritten document's changed paths, in document order. */
  rewrites: Record<string, RewrittenPath[]>;
}

/** The earlier move's rewrites of each document, keyed by its path before
 * this move, which that move's response named. */
export type RewriteRestore = Readonly<Record<string, readonly RewrittenPath[]>>;

/** A canvas has already written its own new paths under the save lock.
 * Other documents can name either the canvas or images in its folder. */
export interface CompanionMove {
  from: string;
  to: string;
  rewritten?: RewrittenPath[];
  warning?: string;
}

export function unsupportedLinkWarning(docPath: string) {
  return `“${docPath}” has unsupported layers. Check their links.`;
}

/** A request's `restore`, keeping only well-formed pairs. */
export function readRewriteRestore(value: unknown): RewriteRestore | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const restore: Record<string, RewrittenPath[]> = {};
  for (const [docPath, pairs] of Object.entries(value)) {
    if (!Array.isArray(pairs)) continue;
    restore[docPath] = pairs.filter(
      (pair): pair is RewrittenPath => typeof pair?.was === "string" && typeof pair?.now === "string",
    );
  }
  return restore;
}

// One document's earlier rewrites, taken in the order they were made: a
// form that two different paths were both rewritten to goes back to each in
// turn, as they stand in the document.
export function restorer(pairs: readonly RewrittenPath[] | undefined): (now: string) => string | undefined {
  const queues = new Map<string, string[]>();
  for (const { was, now } of pairs ?? []) queues.set(now, [...(queues.get(now) ?? []), was]);
  return (now) => queues.get(now)?.shift();
}

interface MoveIndexes {
  before: PathIndex;
  after: PathIndex;
  scopes: ReadonlySet<string>;
  scopesBefore: ReadonlySet<string>;
  /** Old path → new, for every file and folder the move carried. */
  moved: ReadonlyMap<string, string>;
}

// A move happens inside the space, so a path into a library is never one it
// breaks.
const spaceOnly =
  (index: PathIndex) =>
  (root: PathRoot): PathIndex | undefined =>
    isLibraryRoot(root) ? undefined : index;

// A wikilink is read as written; anything else carries its `#anchor` or
// `?query` through the rewrite.
function splitSuffix(raw: string, form: PathForm): { path: string; suffix: string } {
  const at = form === "markdown" ? raw.search(/[?#]/) : -1;
  return at === -1 ? { path: raw, suffix: "" } : { path: raw.slice(0, at), suffix: raw.slice(at) };
}

/** The folders a document's paths are read from, before the move and after. */
interface Place {
  fromDir: string;
  toDir: string;
}

/** The replacement for one path, or undefined to leave it alone. Only a path
 * that no longer names what it named before is rewritten: still naming it,
 * it stays as written, which is what keeps a moved scope's relative paths
 * between its own files untouched. `exact` takes one naming it in another
 * case as no longer naming it: a canvas derives URLs from what it spells. */
function rewritePath(
  raw: string,
  form: PathForm,
  { fromDir, toDir }: Place,
  indexes: MoveIndexes,
  exact = false,
): string | undefined {
  const { path: written, suffix } = splitSuffix(raw.trim(), form);
  if (written === "" || (form === "markdown" && NOT_A_PATH.test(written))) return undefined;

  const was: FoundEntry | undefined = resolveWrittenPath(fromDir, written, form, spaceOnly(indexes.before));
  if (was === undefined) return undefined;
  const nowAt = indexes.moved.get(was.path) ?? was.path;
  if (nowAt === was.path && fromDir === toDir) return undefined;
  if (resolveWrittenPath(toDir, written, form, spaceOnly(indexes.after))?.path === nowAt) {
    const spelled = readWrittenPath(toDir, written, form)?.target;
    if (!exact || (spelled && formatRootedPath(spelled) === nowAt)) return undefined;
  }

  const rewritten = formatWrittenPath(
    toDir,
    { root: "space", path: nowAt },
    { form, scopes: indexes.scopes, folder: was.type === "directory" },
  );
  if (rewritten === undefined) return undefined;
  // An author who wrote a wikilink's `.md` keeps it.
  const md = form === "wikilink" && was.type === "file" && /\.md$/i.test(written) && /\.md$/i.test(nowAt);
  return `${rewritten}${md ? ".md" : ""}${suffix}`;
}

/** The replacement for one of a Class's Folder values, written from its
 * scope's folder, `before` the move and `after`, or undefined to leave it
 * alone: a pattern names no one folder, `this.file.folder` and `world` name
 * folders by where the Class is and what scopes set, and a value still naming
 * the folder it named stays as written. */
function rewriteFolderValue(raw: string, before: string, after: string, indexes: MoveIndexes): string | undefined {
  const value = raw.trim();
  if (value === "" || value.includes("*") || isPlaceValue(value)) return undefined;
  const was = findEntry(indexes.before, folderNamed(before, value).folder, "directory")?.path;
  if (was === undefined) return undefined;
  const nowAt = indexes.moved.get(was) ?? was;
  if (nowAt === was && before === after) return undefined;
  if (findEntry(indexes.after, folderNamed(after, value).folder, "directory")?.path === nowAt) return undefined;
  return folderValueOf(after, nowAt);
}

/** Whether `candidate`, written after the move, names what `raw` named
 * before it: the test an earlier form passes to be written back. */
function namesSamePath(raw: string, candidate: string, form: PathForm, place: Place, indexes: MoveIndexes): boolean {
  const asWritten = (value: string) => {
    const { path: written } = splitSuffix(value.trim(), form);
    return written === "" || (form === "markdown" && NOT_A_PATH.test(written)) ? undefined : written;
  };
  const [before, after] = [asWritten(raw), asWritten(candidate)];
  if (before === undefined || after === undefined) return false;
  const was = resolveWrittenPath(place.fromDir, before, form, spaceOnly(indexes.before));
  if (was === undefined) return false;
  const nowAt = indexes.moved.get(was.path) ?? was.path;
  return resolveWrittenPath(place.toDir, after, form, spaceOnly(indexes.after))?.path === nowAt;
}

/** The same test for a Class's Folder value, read from its scope's folder. */
function namesSameFolder(raw: string, candidate: string, before: string, after: string, indexes: MoveIndexes): boolean {
  const [value, earlier] = [raw.trim(), candidate.trim()];
  if (earlier === "" || earlier.includes("*") || isPlaceValue(earlier)) return false;
  const was = findEntry(indexes.before, folderNamed(before, value).folder, "directory")?.path;
  if (was === undefined) return false;
  const nowAt = indexes.moved.get(was) ?? was;
  return findEntry(indexes.after, folderNamed(after, earlier).folder, "directory")?.path === nowAt;
}

/** Rewrites every path the move at `from` → `to` would otherwise have
 * broken. Call it *after* the rename has landed: it reads the space as it is
 * now and reconstructs what each path meant before the move, so a failure
 * here costs some stale links rather than an aborted move.
 *
 * A library is never rewritten, being no part of the space's own
 * bookkeeping. With `restore`, a path an earlier move wrote goes back to how
 * it was written, which a path still naming its entry otherwise never would. */
export async function rewriteMovedReferences(
  spaceRoot: string,
  from: string,
  to: string,
  restore?: RewriteRestore,
  companion?: CompanionMove,
): Promise<ReferenceRewriteResult> {
  const after = await listRootPaths(spaceRoot);

  // Both directions matter. A moved document can link to an image
  // that travelled with it or to another document that stayed behind.
  const moved = new Map<string, string>();
  const movedFrom = new Map<string, string>();
  const entries = companion ? [{ from, to }, companion] : [{ from, to }];
  for (const path of [...after.files, ...after.folders]) {
    const entry = entries.find(({ to }) => path === to || path.startsWith(`${to}/`));
    if (!entry) continue;
    const old = entry.from + path.slice(entry.to.length);
    moved.set(old, path);
    movedFrom.set(path, old);
  }
  if (moved.size === 0) return { rewritten: [], warnings: [], rewrites: {} };

  const back = (path: string) => movedFrom.get(path) ?? path;
  const indexes: MoveIndexes = {
    before: createPathIndex({ files: after.files.map(back), folders: after.folders.map(back) }),
    after: createPathIndex(after),
    scopes: new Set(after.scopes),
    scopesBefore: new Set(after.scopes.map(back)),
    moved,
  };

  // A concurrent save gets to keep its edit. Report the stale paths and
  // continue rewriting the other documents.
  const warnings: string[] = [];
  async function rewriteDocument(docPath: string): Promise<{ docPath: string; pairs: RewrittenPath[] } | undefined> {
    if (companion && docPath === to) {
      return companion.rewritten ? { docPath, pairs: companion.rewritten } : undefined;
    }
    try {
      const absolute = resolveWithinSpace(spaceRoot, docPath);
      const bytes = await contentFiles.readBytes(absolute);
      const content = bytes.toString("utf8");
      const place = { fromDir: dirnameOf(back(docPath)), toDir: dirnameOf(docPath) };
      const scopes = {
        before: scopeOf(indexes.scopesBefore, place.fromDir),
        after: scopeOf(indexes.scopes, place.toDir),
      };

      // An earlier form is only taken where it names the same entry: the
      // user may have written the path since, or moved what it named.
      const earlier = restorer(restore?.[back(docPath)]);
      const pairs: RewrittenPath[] = [];
      const replace = (
        raw: string,
        rewrite: () => string | undefined,
        same: (candidate: string) => boolean,
      ): string | undefined => {
        const was = earlier(raw);
        const replacement = was !== undefined && was !== raw && same(was) ? was : rewrite();
        if (replacement !== undefined && replacement !== raw) pairs.push({ was: raw, now: replacement });
        return replacement;
      };
      const path = (raw: string, form: PathForm) => {
        const same = (candidate: string) =>
          (form !== "wikilink" || !/[[\]|]/.test(candidate)) && namesSamePath(raw, candidate, form, place, indexes);
        return replace(
          raw,
          () => {
            const next = rewritePath(raw, form, place, indexes, isCanvasFile(docPath));
            // A legal filename can break the brackets or make an abbreviated
            // target ambiguous. Keep the author's link intact for a move back.
            if (next !== undefined && form === "wikilink" && !same(next)) {
              if (same(`${next}.md`)) return `${next}.md`;
              warnings.push(`“${docPath}” still links to “${raw}”. Use a Markdown link for “${next}”.`);
              return undefined;
            }
            return next;
          },
          same,
        );
      };

      const edits = [];
      for (const reference of isMarkdownFile(docPath) ? findMarkdownReferences(content) : []) {
        const replacement = path(reference.raw, reference.kind === "wikilink" ? "wikilink" : "markdown");
        if (replacement !== undefined && replacement !== reference.raw) {
          edits.push({ from: reference.from, to: reference.to, replacement: inPlace(reference, replacement) });
        }
      }
      const linked = applyReferenceEdits(content, edits);
      const rewritten =
        rewriteDocumentPaths(
          docPath,
          linked,
          (written) => path(written, "markdown"),
          (value) =>
            replace(
              value,
              () => rewriteFolderValue(value, scopes.before, scopes.after, indexes),
              (candidate) => namesSameFolder(value, candidate, scopes.before, scopes.after, indexes),
            ),
          back(docPath) !== docPath,
          (held, readOnly) => {
            // Skipped paths must never appear in the move's Undo pairs.
            const next = rewritePath(held, "markdown", place, indexes, true);
            if (next !== undefined && next !== held) {
              warnings.push(readOnly ? `“${docPath}” is read-only. Check its links.` : unsupportedLinkWarning(docPath));
            }
          },
        ) ?? linked;
      if (rewritten === content) return undefined;

      // A save landing between the read above and this write would be
      // overwritten by a copy that predates it, so the rewrite yields: that
      // document keeps its stale links, and the save keeps its edit.
      return await withFileLock(absolute, async () => {
        if (!(await readAtRevision(absolute, revisionOf(bytes)))) {
          warnings.push(`“${docPath}” changed during the move. Check its links.`);
          return undefined;
        }
        const written = isMarkdownFile(docPath) ? withoutBom(rewritten) : rewritten;
        await writeDocument(spaceRoot, absolute, written, { source: "links" });
        return { docPath, pairs };
      });
    } catch {
      warnings.push(`Couldn’t check or update links in “${docPath}”.`);
      return undefined;
    }
  }

  // In batches rather than one file after another: the pass is dominated by
  // waiting on the filesystem, and a whole space read one `await` at a time
  // spends most of its time idle. Bounded so a large space cannot exhaust
  // the process's file descriptors, and each batch keeps its listing order
  // so the reported paths don't shuffle between runs.
  const documents = after.files.filter((path) => isMarkdownFile(path) || holdsPaths(path));
  const rewritten: string[] = [];
  const rewrites: Record<string, RewrittenPath[]> = {};
  for (let i = 0; i < documents.length; i += READ_CONCURRENCY) {
    const batch = await Promise.all(documents.slice(i, i + READ_CONCURRENCY).map(rewriteDocument));
    for (const done of batch) {
      if (done === undefined) continue;
      rewritten.push(done.docPath);
      rewrites[done.docPath] = done.pairs;
    }
  }

  return { rewritten, warnings: [...new Set(warnings)].sort(), rewrites };
}
