import { mkdir, rename, rmdir, unlink } from "node:fs/promises";
import path from "node:path";
import type { RewrittenPath } from "../protocol/api.ts";
import { layerAddress } from "../protocol/canvasFile.ts";
import { copyName, entryNameKey } from "../protocol/entryName.ts";
import { formatWrittenPath } from "../protocol/relativeReference.ts";
import { basenameOf, dirnameOf, parseRootedPath, sameRoot } from "../protocol/rootedPath.ts";
import { isCanvasFile, splitDocumentName } from "../protocol/types.ts";
import {
  CANVAS_MANIFEST,
  type CanvasCompanion,
  canvasCompanion,
  companionDir,
  manifestText,
  ownedName,
} from "./canvasCompanion.ts";
import { contentFiles, writeExclusiveSync } from "./contentFiles.ts";
import { rewriteDocumentPaths } from "./documentPaths.ts";
import { writeDocument } from "./history.ts";
import {
  formatWithinRoot,
  isSpaceTarget,
  linkBelow,
  PathAccessError,
  type ResolvedRootedPath,
  refuseLink,
} from "./rootedFiles.ts";
import { findNameCollision, withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import { type CompanionMove, restorer, unsupportedLinkWarning } from "./spaceReferences.ts";
import { scopesOnDisk } from "./tree.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

// Acquire the same lock as a save before taking the staging lock. A first
// image can turn a single file into a pair while a command is waiting.
export function withCompanion<T>(
  source: ResolvedRootedPath,
  run: (assets?: CanvasCompanion) => Promise<T>,
): Promise<T> {
  if (!isCanvasFile(source.filePath)) return run();
  return withFileLock(source.filePath, async () => {
    refuseLink(source.rootDir, source.filePath);
    return run(await canvasCompanion(source.filePath));
  });
}

export function freeCanvasName(dir: string, name: string): string {
  const taken = new Set<string>();
  for (const entry of contentFiles.namesSync(dir)) {
    const key = entryNameKey(entry);
    taken.add(key);
    if (key.endsWith(".canvas")) taken.add(`${key}.html`);
  }
  if (!taken.has(entryNameKey(name))) return name;
  const { stem, extension } = splitDocumentName(name);
  return copyName(stem, extension, taken);
}

export async function checkPair(source: string, assets: CanvasCompanion, content?: string) {
  const held = await canvasCompanion(source);
  const files = new Set(assets.files);
  if (
    !held ||
    held.dir !== assets.dir ||
    held.manifest !== assets.manifest ||
    held.declaration !== assets.declaration ||
    held.files.length !== files.size ||
    !held.files.every((file) => files.has(file)) ||
    (content !== undefined && (await contentFiles.readText(source)) !== content)
  ) {
    throw new WorkAreaError("conflict", "The canvas assets changed. Refresh the folder and try again.");
  }
}

// Resolve paths against the original location even when the HTML is in
// History or Trash. A layer can refer to a folder through an unsafe link,
// so checking its scope must skip that folder too.
export function placedCanvas(
  rootDir: string,
  content: string,
  from: string,
  to: string,
  names: ReadonlyMap<string, string>,
  restore?: readonly RewrittenPath[],
) {
  const disk = scopesOnDisk(rootDir);
  const scopes = {
    has: (folder: string) => !linkBelow(rootDir, contentFiles.path(rootDir, folder)) && disk.has(folder),
  };
  const pairs: RewrittenPath[] = [];
  const files = new Map(Array.from(names, ([before, after]) => [entryNameKey(before), after]));
  const source = parseRootedPath(from);
  const destination = parseRootedPath(to);
  const earlier = restorer(restore);
  let warning: string | undefined;
  const rewrite = (raw: string, skipped = false) => {
    const held = layerAddress(raw, from);
    if (!held || held.folder) return undefined;
    // An absolute reference can't establish ownership, but it can be a
    // second link to an image that the relative reference already owns.
    const known =
      sameRoot(held.target.root, source.root) &&
      entryNameKey(dirnameOf(held.target.path)) === entryNameKey(companionDir(source.path))
        ? files.get(entryNameKey(basenameOf(held.target.path)))
        : undefined;
    const owned = known ?? ownedName(from, raw);
    const target = owned ? { root: destination.root, path: `${companionDir(destination.path)}/${owned}` } : held.target;
    const pointsAt = (value: string) => {
      const read = layerAddress(value, to);
      return read && !read.folder && read.target.path === target.path && sameRoot(read.target.root, target.root);
    };
    if (skipped) {
      if (pointsAt(raw)) return undefined;
      // The companion must stay verifiable. Moving its image away from a
      // verbatim layer would leave an unclaimed file in the new folder.
      if (known) {
        throw new WorkAreaError("conflict", `An unsupported layer needs “${known}”. Its path must stay the same.`);
      }
      warning = unsupportedLinkWarning(to);
      return undefined;
    }
    const candidate = earlier(raw);
    const original = candidate && pointsAt(candidate) ? candidate : undefined;
    if (!original && pointsAt(raw)) return undefined;
    const written = formatWrittenPath(dirnameOf(to), target, { form: "markdown", scopes });
    if (!written) return undefined;
    const now = original ?? written + (raw.match(/[?#].*$/)?.[0] ?? "");
    if (now === raw) return undefined;
    pairs.push({ was: raw, now });
    return now;
  };
  const next = rewriteDocumentPaths(to, content, rewrite, undefined, true, (held) => rewrite(held, true));
  return { content: next ?? content, pairs, warning };
}

export async function copyCanvasPair(source: ResolvedRootedPath, assets: CanvasCompanion, target: string) {
  const doc = source.filePath;
  const dir = companionDir(target);
  const content = await contentFiles.readText(doc);
  const next = placedCanvas(
    source.rootDir,
    content,
    formatWithinRoot(source, doc),
    formatWithinRoot(source, target),
    new Map(assets.files.map((name) => [name, name])),
  );
  await checkPair(doc, assets, content);
  await mkdir(dir);
  const copied: string[] = [];
  try {
    const manifest = contentFiles.path(dir, CANVAS_MANIFEST);
    writeExclusiveSync(manifest, 0o666, (write) => write(Buffer.from(manifestText(target))));
    copied.push(manifest);
    for (const name of assets.files) {
      const file = contentFiles.path(assets.dir, name);
      refuseLink(source.rootDir, file);
      const copy = contentFiles.path(dir, name);
      await contentFiles.copyTo(file, copy);
      copied.push(copy);
    }
    writeExclusiveSync(target, 0o666, (write) => write(Buffer.from(next.content)));
  } catch (error) {
    for (const file of copied) await unlink(file);
    await rmdir(dir);
    throw error;
  }
}

export async function moveCanvasPair(
  source: ResolvedRootedPath,
  assets: CanvasCompanion,
  target: string,
  options: { restore?: readonly RewrittenPath[]; origin?: string } = {},
): Promise<CompanionMove> {
  const doc = source.filePath;
  const dir = companionDir(target);
  const from = options.origin ?? formatWithinRoot(source, doc);
  const to = formatWithinRoot(source, target);
  if (!isCanvasFile(to))
    throw new PathAccessError(400, "A canvas with files of its own must keep its .canvas.html extension.");
  if (target.startsWith(assets.dir + path.sep))
    throw new PathAccessError(400, "A canvas cannot move inside its own folder.");
  const before = await contentFiles.readText(doc);
  const names = new Map(assets.files.map((name) => [name, name]));
  const next = placedCanvas(source.rootDir, before, from, to, names, options.restore);
  const marker = assets.declaration;
  const changed = next.content !== before;
  const renaming = basenameOf(from) !== basenameOf(to);
  await checkPair(doc, assets, before);
  const checkDestination = () => {
    if (
      findNameCollision(path.dirname(target), path.basename(target), doc) ||
      findNameCollision(path.dirname(dir), path.basename(dir), assets.dir)
    ) {
      throw new WorkAreaError("conflict", "The destination already contains a canvas or its assets folder.");
    }
  };
  checkDestination();
  const undo: (() => Promise<void>)[] = [];
  try {
    if (changed) {
      if (options.origin || !isSpaceTarget(source)) await writeFileAtomic(doc, next.content);
      else await writeDocument(source.rootDir, doc, next.content, { source: "links" });
      undo.push(() => writeFileAtomic(doc, before));
    }
    if (renaming) {
      await writeFileAtomic(assets.manifest, manifestText(target));
      undo.push(() => writeFileAtomic(assets.manifest, marker));
    }
    // Keeping the previous pixels in History can take long enough that
    // another writer has filled a name that was available at preflight.
    if (changed || renaming) checkDestination();
    await rename(assets.dir, dir);
    undo.push(() => rename(dir, assets.dir));
    await rename(doc, target);
  } catch (error) {
    for (const step of undo.reverse()) await step();
    throw error;
  }
  return {
    from: formatWithinRoot(source, assets.dir),
    to: formatWithinRoot(source, dir),
    rewritten: changed ? next.pairs : undefined,
    warning: next.warning,
  };
}
