import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { sanitizeEntryName } from "../protocol/entryName.ts";
import { isHiddenPath } from "../protocol/relativeReference.ts";
import { basenameOf, parseRootedPath } from "../protocol/rootedPath.ts";
import { isCanvasFile } from "../protocol/types.ts";
import { type CanvasCompanion, canvasCompanion } from "./canvasCompanion.ts";
import { checkPair, freeCanvasName, moveCanvasPair } from "./canvasEntries.ts";
import { contentFiles } from "./contentFiles.ts";
import { PathAccessError, type ResolvedRootedPath, trashFolder } from "./rootedFiles.ts";
import { CANVAS_TRASH_RECEIPT, uniqueEntryName } from "./spaceFiles.ts";
import { WorkAreaError } from "./workArea/spaceFS.ts";

// Keep the original names together, even when two posters from different
// projects reach Trash. Only the outer name gets a collision suffix.
export async function trashCanvas(source: ResolvedRootedPath, assets: CanvasCompanion, permanent: boolean) {
  const trash = permanent ? path.dirname(source.filePath) : trashFolder(source.rootDir);
  if (!permanent) await mkdir(trash, { recursive: true });
  const name = path.basename(source.filePath);
  const container = contentFiles.path(trash, permanent ? `.delete-${randomUUID()}` : uniqueEntryName(trash, name));
  await mkdir(container);
  const folder = contentFiles.path(container, path.basename(assets.dir));
  const receipt = contentFiles.path(container, CANVAS_TRASH_RECEIPT);
  try {
    await writeFile(receipt, JSON.stringify({ origin: source.rooted.path }), { flag: "wx" });
    await checkPair(source.filePath, assets);
    await rename(assets.dir, folder);
    try {
      await rename(source.filePath, contentFiles.path(container, name));
    } catch (error) {
      await rename(folder, assets.dir);
      throw error;
    }
  } catch (error) {
    await rm(receipt, { force: true });
    await rmdir(container);
    throw error;
  }
  if (permanent) await rm(container, { recursive: true });
}

export async function restoreCanvas(folder: string, destination: ResolvedRootedPath): Promise<string> {
  const receipt = contentFiles.path(folder, CANVAS_TRASH_RECEIPT);
  const malformed = new WorkAreaError("conflict", "Check the canvas and its images in the Trash before restoring.");
  if ((await contentFiles.lstat(receipt)).size > 8192) throw malformed;
  let origin: string;
  try {
    origin = JSON.parse(await contentFiles.readText(receipt)).origin;
    if (
      typeof origin !== "string" ||
      !isCanvasFile(origin) ||
      parseRootedPath(origin).path !== origin ||
      isHiddenPath(origin)
    )
      throw malformed;
  } catch {
    throw malformed;
  }
  const name = basenameOf(origin);
  const doc = contentFiles.path(folder, name);
  const assets = await canvasCompanion(doc);
  if (!assets || (await contentFiles.names(folder)).length !== 3) throw malformed;
  const dir = destination.filePath;
  if (!contentFiles.statSync(dir, { throwIfNoEntry: false })?.isDirectory())
    throw new PathAccessError(404, "No such folder");
  const target = contentFiles.path(dir, freeCanvasName(dir, sanitizeEntryName(name)));
  await moveCanvasPair({ ...destination, filePath: doc }, assets, target, { origin });
  await unlink(receipt);
  await rmdir(folder);
  return target;
}
