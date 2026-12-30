// One tree entry at a time. Every route writes, so each resolves its target
// through the rooted resolver, not the space's own — the one doorway that
// refuses a root not marked read-write (docs/architecture.md's Document
// writes and reference integrity section).
//
// Binder order, folder sorts, site queues, published copies and link
// rewriting are space bookkeeping a library has none of: the per-folder
// routes at the end refuse a library outright, and the rest skip that
// bookkeeping for one.
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import type { Hono } from "hono";
import type {
  CreateEntryRequestBody,
  CreateEntryResponse,
  DeleteEntryRequestBody,
  DeleteEntryResponse,
  DuplicateEntryRequestBody,
  MoveEntryRequestBody,
  MoveEntryResponse,
  MoveNameTakenBody,
  SetOrderRequestBody,
  SetSortRequestBody,
  SortKeysResponse,
  UploadEntryResponse,
} from "../../protocol/api.ts";
import { bookmarksAfterMove } from "../../protocol/bookmarks.ts";
import {
  createdFileName,
  entryNameKey,
  illegalEntryNameReason,
  isHiddenName,
  newEntryNameProblem,
  sanitizeEntryName,
  uploadedFileName,
} from "../../protocol/entryName.ts";
import { parseSortChoice, toSortValue } from "../../protocol/folderSort.ts";
import { isPrivate, parseFrontmatter, withoutPublishState } from "../../protocol/frontmatter.ts";
import { presetsAfterMove } from "../../protocol/presets.ts";
import { deleteSogmaDocument } from "../../protocol/publisher.ts";
import { isLibraryPath, sameRoot } from "../../protocol/rootedPath.ts";
import { isCanvasFile, isMarkdownFile, rawFileTypeForPath } from "../../protocol/types.ts";
import { companionDir } from "../canvasCompanion.ts";
import { copyCanvasPair, freeCanvasName, moveCanvasPair, withCompanion } from "../canvasEntries.ts";
import { trashCanvas } from "../canvasTrash.ts";
import { contentFiles } from "../contentFiles.ts";
import { followMove, isAtOrUnder, movedContexts } from "../contextMemory.ts";
import { documentIndex } from "../documentIndex.ts";
import { readFolderProperties, writeFolderProperties } from "../folderProperties.ts";
import { forgetEntry } from "../forgetEntry.ts";
import { movedFrameFolders } from "../frameFolders.ts";
import { recordMove, spaceIdOf } from "../generationLog.ts";
import { moveHistory } from "../history.ts";
import {
  updateContextPicks,
  updateFlowAppModes,
  updateFrameFolders,
  updateLocalSorts,
  updateTableLayouts,
  updateZoomedFolder,
} from "../layout.ts";
import { duplicatedLocalSorts, movedByPath, movedLocalSorts } from "../localSorts.ts";
import { keepSpacePresets } from "../presets.ts";
import { requirePublisher } from "../publishers.ts";
import {
  formatWithinRoot,
  isSpaceTarget,
  namedEntryPath,
  PathAccessError,
  refuseLink,
  resolveRootedPath,
  resolveWithinSpace,
} from "../rootedFiles.ts";
import { queuePagesLinkingWithin } from "../siteLinks.ts";
import {
  addPendingEntry,
  movePendingPaths,
  queuePendingDeletes,
  removePendingEntry,
  resolveSiteForPath,
} from "../sites.ts";
import { keepSpaceBookmarks } from "../spaceBookmarks.ts";
import { findNameCollision, foldersToMake, moveEntryToTrash, uniqueEntryName, withFileLock } from "../spaceFiles.ts";
import { type ReferenceRewriteResult, readRewriteRestore, rewriteMovedReferences } from "../spaceReferences.ts";
import {
  duplicateStructureEntry,
  placeStructureEntry,
  readStructure,
  removeStructureEntry,
  renameStructureEntry,
  structurePlaceOf,
  writeStructure,
} from "../structure.ts";
import { moveThreads } from "../threads.ts";
import { listedEntries, spaceListing } from "../tree.ts";
import { writeKeptEntries } from "../workArea/editorSandbox.ts";
import { recordWrite } from "../writtenPaths.ts";
import type { Incoming, RouteContext } from "./shared.ts";

export function mountEntryRoutes(app: Hono, { spaceRoot, editorSandbox }: RouteContext): void {
  // A root's own top level: the tree spells it "." and the path grammar
  // spells it "", which is the one place the two have to be reconciled —
  // "." is a traversal segment the parser refuses by design.
  const atRoot = (value: string | undefined): string => (value && value !== "." ? value : "");

  // A posted order must be exactly the directory's current tree-visible
  // entries, by the tree's own inclusion rule — otherwise a stale client
  // could silently drop or invent an entry.
  const isCurrentOrder = async (dirPath: string, order: unknown): Promise<boolean> => {
    if (!Array.isArray(order)) return false;
    const { entries } = await listedEntries(dirPath, "space", spaceListing());
    const currentNames = new Set(entries.map((entry) => entry.name));
    return order.length === currentNames.size && order.every((name) => currentNames.has(name));
  };

  // A folder's sort on this install follows what happens to its entries, in
  // any root. Best-effort: the entry has already changed, and a sort is only
  // how it shows.
  const keepLocalSorts = async (change: Parameters<typeof updateLocalSorts>[1]): Promise<void> => {
    try {
      await updateLocalSorts(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  // A Table's layout on this install follows its file the same way.
  const keepTableLayouts = async (change: Parameters<typeof updateTableLayouts>[1]): Promise<void> => {
    try {
      await updateTableLayouts(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  // And a Flow's App mode.
  const keepFlowAppModes = async (change: Parameters<typeof updateFlowAppModes>[1]): Promise<void> => {
    try {
      await updateFlowAppModes(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  // And the folder a context's frames were last saved to.
  const keepFrameFolders = async (change: Parameters<typeof updateFrameFolders>[1]): Promise<void> => {
    try {
      await updateFrameFolders(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  // And what each context keeps: its media's guides and look, its row cards'
  // mode, its threads' model.
  const keepContextPicks = async (change: Parameters<typeof updateContextPicks>[1]): Promise<void> => {
    try {
      await updateContextPicks(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  // And the folder the Space tree is zoomed into, which zooms out once it
  // leaves the space.
  const keepZoomedFolder = async (change: Parameters<typeof updateZoomedFolder>[1]): Promise<void> => {
    try {
      await updateZoomedFolder(spaceRoot, change);
    } catch {
      // best-effort only — the entry already changed
    }
  };

  /** A directory the space's own per-folder files live in. Its order is
   * `_structure.json` and `_properties.json`, which are space machinery by
   * definition — so a library is refused here even when it is writable.
   * This is the refusal that never flips. */
  const spaceDirOnly = (dir: string | undefined): string => {
    const resolved = resolveRootedPath(spaceRoot, atRoot(dir), "write");
    if (!isSpaceTarget(resolved)) {
      throw new PathAccessError(400, "Ordering is for space folders only");
    }
    return resolved.filePath;
  };

  app.all("/api/space/create", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as CreateEntryRequestBody;

    if (body.type !== "file" && body.type !== "directory") {
      return c.text('type must be "file" or "directory"', 400);
    }

    const name = body.name?.trim() ?? "";
    // Refused rather than repaired, unlike upload's: someone typed this, so
    // they can be told which rule it broke instead of finding the file
    // under a name they didn't choose.
    const problem = newEntryNameProblem(name);
    if (problem) return c.text(problem, 400);

    const entryName = body.type === "file" ? createdFileName(name) : name;

    const parent = resolveRootedPath(spaceRoot, atRoot(body.parentPath), "write");
    const parentDir = parent.filePath;
    const targetPath = contentFiles.path(parentDir, entryName);

    // The one route handed a parent that may not be there: a new entry's
    // folders are made with it, so `notes/2026/a.md` is one gesture. Only
    // an existing parent can hold a name that collides.
    const above = foldersToMake(parent.rootDir, parentDir);
    if ("blocked" in above) {
      const there = formatWithinRoot(parent, above.blocked);
      return c.text(
        contentFiles.statSync(above.blocked).isDirectory() ? `"${there}" is already there` : `"${there}" is a file`,
        409,
      );
    }
    if (above.make.length === 0 && findNameCollision(parentDir, entryName)) {
      return c.text("Already exists", 409);
    }
    const folders = above.make.map((made) => formatWithinRoot(parent, made));
    if (folders.length > 0) recordWrite(folders[0], above.make[0]);

    await writeKeptEntries(editorSandbox, [formatWithinRoot(parent, targetPath)], async () => {
      if (body.type === "directory") {
        await mkdir(targetPath, { recursive: true });
      } else {
        await mkdir(parentDir, { recursive: true });
        await writeFile(targetPath, typeof body.content === "string" ? body.content : "", { flag: "wx" });
      }
    });

    return c.json<CreateEntryResponse>({
      path: formatWithinRoot(parent, targetPath),
      type: body.type,
      ...(folders.length > 0 && { folders }),
    });
  });

  // Bytes into a root, the only write route whose body isn't JSON; picks a
  // name that doesn't collide and reports back the path it made. Electron
  // copies a dropped file through this same call a remote browser tab makes, so
  // neither host gets a shortcut the other lacks.
  //
  // Streamed to disk, never read whole, into a hidden temp file renamed into
  // place only after the last byte, so a cut-off drop leaves nothing a tree
  // would list.
  app.all("/api/space/upload", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const name = uploadedFileName(c.req.query("name") ?? "");
    if (!name) return c.text("Invalid name", 400);

    // The extension decides, and only the files the app reads as bytes pass.
    // They are never sniffed: a root is a folder of files a user also opens
    // in other tools, so a `.png` that isn't one is their file to keep, not this
    // route's to second-guess — and a permissive sniff is how an executable
    // gets written under a name the tree renders as a picture.
    if (!rawFileTypeForPath(name)) {
      return c.text("Only image, video, PDF, LUT, font and 3D model files can be added this way", 415);
    }

    const parent = resolveRootedPath(spaceRoot, atRoot(c.req.query("dir")), "write");
    const parentDir = parent.filePath;
    if (!contentFiles.exists(parentDir) || !contentFiles.statSync(parentDir).isDirectory())
      return c.text("No such folder", 404);

    const body = c.req.raw.body;
    if (!body) return c.text("Empty file", 400);

    const tempPath = contentFiles.path(parentDir, `.${name}.${process.pid}.${Date.now().toString(36)}.tmp`);
    try {
      await pipeline(Readable.fromWeb(body as unknown as NodeReadableStream), createWriteStream(tempPath));
      if ((await contentFiles.stat(tempPath)).size === 0) {
        await rm(tempPath, { force: true });
        return c.text("Empty file", 400);
      }
      // Named only now, after the last byte: two drops of the same name
      // racing each other would otherwise be handed one name twice.
      const finalName = uniqueEntryName(parentDir, name);
      const destination = contentFiles.path(parentDir, finalName);
      await writeKeptEntries(editorSandbox, [formatWithinRoot(parent, destination)], () =>
        rename(tempPath, destination),
      );
      return c.json<UploadEntryResponse>({
        path: formatWithinRoot(parent, destination),
        name: finalName,
      });
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });

  // A copy beside the original, named the way upload steps around a taken
  // name (`inventory 2.table.html`), so the gesture can never overwrite.
  // Files only: a folder copy would carry a site's `_site.json` binding, and
  // two folders would then publish to one remote site.
  app.all("/api/space/duplicate", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as DuplicateEntryRequestBody;
    const source = resolveRootedPath(spaceRoot, body.path, "write");
    const sourcePath = source.filePath;
    if (!contentFiles.exists(sourcePath)) return c.text("Not found", 404);
    if (!contentFiles.statSync(sourcePath).isFile()) return c.text("Only a file can be duplicated", 400);

    // Sanitized first: the original may carry a name written outside
    // pragma, and a name pragma writes has to be legal everywhere.
    const dir = path.dirname(sourcePath);
    const name = sanitizeEntryName(path.basename(sourcePath));
    if (!name) return c.text("Invalid name", 400);
    const relative = path.relative(spaceRoot, sourcePath).split(path.sep).join("/");
    const inSite = isSpaceTarget(source) && resolveSiteForPath(spaceRoot, relative) !== undefined;
    const unpublished =
      inSite && isMarkdownFile(sourcePath) ? withoutPublishState(contentFiles.readTextSync(sourcePath)) : undefined;
    const copyPath = await withCompanion(source, async (assets) => {
      const copyName = assets ? freeCanvasName(dir, name) : uniqueEntryName(dir, name);
      const target = contentFiles.path(dir, copyName);
      const writes = [formatWithinRoot(source, sourcePath), formatWithinRoot(source, target)];
      if (assets) {
        const folder = formatWithinRoot(source, companionDir(target));
        resolveRootedPath(spaceRoot, folder, "write");
        writes.push(formatWithinRoot(source, assets.dir), folder);
      }
      await writeKeptEntries(editorSandbox, writes, async () => {
        if (assets) await copyCanvasPair(source, assets, target);
        else if (unpublished !== undefined) await writeFile(target, unpublished, { flag: "wx" });
        else await contentFiles.copyTo(sourcePath, target);
      });
      return target;
    });
    const copyName = path.basename(copyPath);

    if (isSpaceTarget(source)) duplicateStructureEntry(dir, path.basename(sourcePath), copyName);
    await keepLocalSorts((sorts) => duplicatedLocalSorts(sorts, formatWithinRoot(source, sourcePath), copyName));

    return c.json<CreateEntryResponse>({ path: formatWithinRoot(source, copyPath), type: "file" });
  });

  app.all("/api/space/move", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as MoveEntryRequestBody;

    const from = resolveRootedPath(spaceRoot, body.from, "write");
    const to = resolveRootedPath(spaceRoot, body.to, "write");
    // Carrying an entry from one root to another is a copy, not a rename:
    // `rename` cannot cross a device, and a path that changed roots would
    // leave every reference already written against the old one pointing
    // at nothing. Refused whole rather than performed halfway.
    if (!sameRoot(from.rooted.root, to.rooted.root)) {
      return c.text("A move stays inside one root", 400);
    }
    const fromPath = from.filePath;
    const toPath = to.filePath;

    if (fromPath === toPath) return c.json<MoveEntryResponse>({ path: body.to });
    if (!contentFiles.exists(fromPath)) return c.text("Not found", 404);

    // Only the last segment is new: a move's destination directories
    // already exist on disk, so they were named under whatever rule
    // applied when they were made, and re-judging them here would refuse
    // a legal rename because of a folder the user isn't touching.
    const illegal = illegalEntryNameReason(path.basename(toPath));
    if (illegal) return c.text(illegal, 400);

    // A directory can't be dropped into itself or one of its own
    // descendants — `rename` would otherwise throw a cryptic ENOTEMPTY
    // (or, on some platforms, silently corrupt the tree).
    if (toPath.startsWith(fromPath + path.sep)) {
      return c.text("Cannot move a folder into itself", 400);
    }

    const toDir = path.dirname(toPath);
    const isDirectory = contentFiles.statSync(fromPath).isDirectory();
    const restore = readRewriteRestore(body.restore);
    const companion = await withCompanion(from, async (assets) => {
      if (assets && !isCanvasFile(toPath))
        throw new PathAccessError(400, "A canvas with files of its own must keep its .canvas.html extension.");
      // Moving a space entry can rewrite links across the entire space.
      const writes = isSpaceTarget(from) ? [""] : [body.from, body.to];
      if (assets) {
        for (const folder of [formatWithinRoot(from, assets.dir), formatWithinRoot(to, companionDir(toPath))]) {
          resolveRootedPath(spaceRoot, folder, "write");
          writes.push(folder);
        }
      }
      // A host without staging also needs to reserve the destination. Lock
      // the folder so a canvas and its companion claim both names together.
      return withFileLock(`move\0${entryNameKey(toDir)}`, () =>
        writeKeptEntries(editorSandbox, writes, async () => {
          refuseLink(from.rootDir, fromPath);
          refuseLink(to.rootDir, toPath);
          const name = path.basename(toPath);
          const taken =
            (assets && findNameCollision(toDir, companionDir(name), assets.dir)) ??
            findNameCollision(toDir, name, fromPath);
          if (taken) {
            const type = contentFiles.lstatSync(contentFiles.path(toDir, taken)).isDirectory() ? "directory" : "file";
            const free = assets ? freeCanvasName(toDir, name) : uniqueEntryName(toDir, name);
            return c.json<MoveNameTakenBody>({ message: "Already exists", taken: { name: taken, type }, free }, 409);
          }
          if (assets)
            return moveCanvasPair(from, assets, toPath, { restore: restore?.[formatWithinRoot(from, fromPath)] });
          await rename(fromPath, toPath);
        }),
      );
    });
    if (companion instanceof Response) return companion;
    const paired = companion && { from: companion.from, to: companion.to };
    if (companion) {
      await keepSpaceBookmarks(spaceRoot, (file) => bookmarksAfterMove(file, companion.from, companion.to));
      await keepLocalSorts((sorts) => movedLocalSorts(sorts, companion.from, companion.to));
      await moveThreads(spaceRoot, companion.from, companion.to);
      await recordMove(spaceIdOf(spaceRoot), companion.from, companion.to);
    }
    await keepLocalSorts((sorts) =>
      movedLocalSorts(sorts, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    await keepTableLayouts((layouts) =>
      movedByPath(layouts, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    await keepFlowAppModes((modes) =>
      movedByPath(modes, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    await keepFrameFolders((folders) =>
      movedFrameFolders(folders, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    await keepContextPicks((picks) =>
      movedContexts(picks, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    await keepZoomedFolder((folder) => {
      const [moved, landed] = [formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)];
      if (!folder || !isAtOrUnder(folder, moved)) return undefined;
      return isLibraryPath(landed) ? "" : followMove(folder, moved, landed);
    });
    // A bookmark follows its entry, in any root, as a sort does.
    await keepSpaceBookmarks(spaceRoot, (file) =>
      bookmarksAfterMove(file, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );
    // So does a listed preset folder, the one or the folder holding it.
    await keepSpacePresets(spaceRoot, (file) =>
      presetsAfterMove(file, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath)),
    );

    // A folder's threads follow it, in any root, and so do the generation
    // log's lines, read under the entry's new path.
    await moveThreads(spaceRoot, formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath));
    await recordMove(spaceIdOf(spaceRoot), formatWithinRoot(from, fromPath), formatWithinRoot(to, toPath));

    // A library has no space-wide link rewriting, but a paired move may
    // have changed the open canvas itself.
    const destination = formatWithinRoot(to, toPath);
    const rewritten = companion?.rewritten ? [destination] : [];
    const rewrites = companion?.rewritten ? { [destination]: companion.rewritten } : undefined;
    if (!isSpaceTarget(from)) {
      return c.json<MoveEntryResponse>({
        path: destination,
        companion: paired,
        rewritten,
        rewrites,
        warnings: companion?.warning ? [companion.warning] : [],
      });
    }

    // A file's earlier versions follow it, everything in a folder with it.
    await moveHistory(spaceRoot, fromPath, toPath);

    // A same-directory rename keeps the entry's position in its parent's
    // _structure.json. A move between directories leaves the old order: a
    // position in one directory's order means nothing in another's, where the
    // entry follows the ones listed until rearranged or placed by `after`.
    //
    // Its old place travels back as `wasAfter`, read before the entry leaves
    // the order, so a move back can pass it as `after`.
    let wasAfter: string | null | undefined;
    if (path.dirname(fromPath) === path.dirname(toPath)) {
      renameStructureEntry(path.dirname(fromPath), path.basename(fromPath), path.basename(toPath));
    } else {
      wasAfter = structurePlaceOf(path.dirname(fromPath), path.basename(fromPath));
      removeStructureEntry(path.dirname(fromPath), path.basename(fromPath));
      const after = typeof body.after === "string" || body.after === null ? body.after : undefined;
      if (after !== undefined) placeStructureEntry(path.dirname(toPath), path.basename(toPath), after);
    }

    // A published page's slug comes from its name and its parent from its
    // folder, so any move or rename leaves the service copy out of date. A
    // folder is carried by its own index.md: the pages under it follow
    // their parent on the service. Best-effort, like every other
    // pending-queue trigger.
    const movedPage = isDirectory ? namedEntryPath(toPath, "index.md") : isMarkdownFile(toPath) ? toPath : undefined;
    if (movedPage) {
      try {
        refuseLink(toPath, movedPage);
        if (contentFiles.exists(movedPage)) {
          const { data } = parseFrontmatter(contentFiles.readTextSync(movedPage));
          if (!isPrivate(data) && typeof data.id === "string") {
            const relativePagePath = path.relative(spaceRoot, movedPage).split(path.sep).join("/");
            const target = resolveSiteForPath(spaceRoot, relativePagePath);
            if (target) await addPendingEntry(spaceRoot, target.siteDir, { op: "publish", id: data.id });
          }
        }
      } catch {
        // best-effort only — the move above already succeeded
      }
    }

    const movedFrom = path.relative(spaceRoot, fromPath).split(path.sep).join("/");
    const relative = path.relative(spaceRoot, toPath).split(path.sep).join("/");

    // A page never published is queued by its path, and the move just
    // changed that path. Best-effort, like the trigger above.
    try {
      await movePendingPaths(spaceRoot, movedFrom, relative);
    } catch {
      // best-effort only — the move above already succeeded
    }

    // Links last, and best-effort: the rename has already landed, so a
    // rewrite that throws costs some stale references rather than an
    // aborted move. The paths it touched travel back so an open pane can
    // reload before its own next save puts the old text back.
    let references: ReferenceRewriteResult = { rewritten, warnings: [], rewrites: rewrites ?? {} };
    try {
      references = await rewriteMovedReferences(spaceRoot, movedFrom, relative, restore, companion);
    } catch {
      references.warnings.push(`Moved “${relative}”, but couldn’t update links in the space.`);
    }
    if (companion?.warning) references.warnings.push(companion.warning);

    // A rewritten document's content changed, so a published copy of it is
    // now out of date — the same reason an ordinary save queues one
    // (routes/file.ts). Dates are deliberately not restamped: the user
    // did not edit these files, and moving one document should not mark
    // twenty others as freshly updated.
    for (const rewrittenPath of references.rewritten) {
      try {
        const { data } = parseFrontmatter(contentFiles.readTextSync(resolveWithinSpace(spaceRoot, rewrittenPath)));
        if (isPrivate(data)) continue;
        const target = resolveSiteForPath(spaceRoot, rewrittenPath);
        if (!target) continue;
        await addPendingEntry(
          spaceRoot,
          target.siteDir,
          typeof data.id === "string" ? { op: "publish", id: data.id } : { op: "publish", path: rewrittenPath },
        );
      } catch {
        // best-effort only — the move and the rewrite both already succeeded
      }
    }
    if (isDirectory) {
      try {
        await queuePagesLinkingWithin(spaceRoot, relative);
      } catch {
        // best-effort only — the move and the rewrite both already succeeded
      }
    }

    return c.json<MoveEntryResponse>({
      path: relative,
      companion: paired,
      ...references,
      ...(wasAfter !== undefined ? { wasAfter } : {}),
    });
  });

  app.all("/api/space/delete", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as DeleteEntryRequestBody;

    const target = resolveRootedPath(spaceRoot, body.path, "write");
    const targetPath = target.filePath;
    const inSpace = isSpaceTarget(target);

    if (targetPath === target.rootDir) return c.text("Cannot delete the root itself", 400);
    if (!contentFiles.exists(targetPath)) return c.text("Not found", 404);
    // An empty folder holds nothing to restore, so it skips the trash; the
    // removal itself refuses a folder that holds anything by then.
    if (body.ifEmpty === true) {
      const removed = await writeKeptEntries(editorSandbox, [formatWithinRoot(target, targetPath)], () =>
        rmdir(targetPath).then(
          () => true,
          () => false,
        ),
      );
      if (!removed) return c.text("Not empty", 409);
      await forgetEntry(spaceRoot, target);
      return c.json<DeleteEntryResponse>({ path: formatWithinRoot(target, targetPath), pendingUnpublish: 0 });
    }

    // Published documents are captured before they're gone — afterwards
    // there is no frontmatter left to read an id from. Best-effort and never
    // blocks the delete. Nothing in a library is published.
    const { queuedDeletes, companion } = await withCompanion(target, async (assets) => {
      const writes = [formatWithinRoot(target, targetPath)];
      const folder = assets && formatWithinRoot(target, assets.dir);
      if (folder) {
        resolveRootedPath(spaceRoot, folder, "write");
        writes.push(folder);
      }
      return writeKeptEntries(editorSandbox, writes, async () => {
        const queued = inSpace ? await queuePendingDeletes(spaceRoot, targetPath) : [];

        // Soft delete unless the client sends an explicit `false`: a missing
        // field must never mean a real `rm`.
        //
        // Into the deleted entry's *own* root's `.trash`, not the open space's:
        // a rename onto another device would fail outright.
        if (assets) await trashCanvas(target, assets, body.trash === false);
        else if (body.trash !== false) await moveEntryToTrash(target.rootDir, targetPath);
        else await rm(targetPath, { recursive: true });
        return { queuedDeletes: queued, companion: folder };
      });
    });
    await forgetEntry(spaceRoot, target);
    if (companion) await forgetEntry(spaceRoot, resolveRootedPath(spaceRoot, companion, "write"));

    // Best-effort unpublish of each queued document, after the local
    // delete has already landed: a service failure never blocks a local
    // delete. Whatever fails here (no publisher, a network error) stays
    // queued and is counted back to the client rather than dropped.
    let pendingUnpublish = 0;
    for (const { siteDir, id, publisherId } of queuedDeletes) {
      // Each document unpublishes from the publisher its own site lives
      // on, so deleting a folder spanning two sites on two services
      // reaches both.
      const resolved = await requirePublisher(publisherId);
      const unpublished = resolved.ok ? (await deleteSogmaDocument(resolved.publisher, id)).ok : false;
      if (unpublished) await removePendingEntry(spaceRoot, siteDir, { id });
      else pendingUnpublish++;
    }

    return c.json<DeleteEntryResponse>({ path: formatWithinRoot(target, targetPath), pendingUnpublish, companion });
  });

  app.all("/api/space/order", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as SetOrderRequestBody;
    const dirPath = spaceDirOnly(body.dir);
    if (!(await isCurrentOrder(dirPath, body.order))) {
      return c.text("order must match the directory's current entries exactly", 400);
    }

    writeStructure(dirPath, body.order);
    return c.body(null, 204);
  });

  // One rule per folder, in `_properties.json`'s `sort`: never the order it
  // shows. No rule leaves `_structure.json`, so the old arrangement comes back
  // when manual is picked again. Name from A is the order with neither, so it
  // is written only while a kept manifest would otherwise win.
  app.all("/api/space/sort", async (c) => {
    if (c.req.method !== "POST") return c.body(null, 405);

    const body = (await c.req.json()) as Incoming<SetSortRequestBody>;
    const dirPath = spaceDirOnly(typeof body.dir === "string" ? body.dir : undefined);
    const sort = parseSortChoice(body.sort);
    if (!sort) return c.text("sort must be a sort", 400);
    const { sort: _previous, ...rest } = readFolderProperties(dirPath);
    const hasStructure = readStructure(dirPath) !== null;

    if (sort.by === "manual") {
      if (!hasStructure) {
        if (!(await isCurrentOrder(dirPath, body.order))) {
          return c.text("order must match the directory's current entries exactly", 400);
        }
        writeStructure(dirPath, body.order as string[]);
      }
      writeFolderProperties(dirPath, rest);
      return c.body(null, 204);
    }

    const plain = sort.by === "name" && sort.order === "asc" && !hasStructure;
    writeFolderProperties(dirPath, plain ? rest : { ...rest, sort });
    return c.body(null, 204);
  });

  // What the Property… picker suggests, from the same frontmatter the tree
  // orders by, so asking costs nothing once the folder has been sorted. A
  // read, so a library folder answers too: it takes a property sort on this
  // install, never as its own order.
  app.all("/api/space/sort-keys", async (c) => {
    if (c.req.method !== "GET") return c.body(null, 405);

    const dirPath = resolveRootedPath(spaceRoot, atRoot(c.req.query("dir")), "read").filePath;
    const sources: string[] = [];
    for (const entry of await contentFiles.list(dirPath)) {
      if (isHiddenName(entry.name) || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) sources.push(namedEntryPath(contentFiles.path(dirPath, entry.name), "index.md"));
      else if (isMarkdownFile(entry.name)) sources.push(contentFiles.path(dirPath, entry.name));
    }
    const counts = new Map<string, number>();
    for (const data of sources.map((source) => documentIndex().frontmatter(source))) {
      for (const [key, value] of Object.entries(data)) {
        if (toSortValue(value) !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    const keys = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([key]) => key);
    return c.json<SortKeysResponse>({ keys });
  });
}
