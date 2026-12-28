// Saving a picture as a file of a folder: the name it gets where the folder
// has the one asked for, and the bytes it is written as. Who may write there
// is the caller's to check.
import { loadGlobalConfig } from "../config/loadConfig.ts";
import type { FlowSaveImageResponse } from "../protocol/api.ts";
import { EXPORT_TYPES, imageSizeProblem } from "../protocol/canvasExports.ts";
import { newEntryNameProblem } from "../protocol/entryName.ts";
import { formatRootPath } from "../protocol/relativeReference.ts";
import { basenameOf, dirnameOf, formatRootedPath, type RootedPath } from "../protocol/rootedPath.ts";
import { nameTaken, numberedStem, type SaveImageSettings } from "../protocol/savedMedia.ts";
import { imageMediaTypeForPath } from "../protocol/types.ts";
import { contentFiles } from "./contentFiles.ts";
import { imageProcessor, type Picture, shownSize } from "./imageProcessor.ts";
import { inspectHeldWrite, resolveHeldPath } from "./rootedFiles.ts";
import { findNameCollision, moveEntryToTrash, withFileLock, writeFileAtomic } from "./spaceFiles.ts";

/** Saves what `picture` gives as `target`, or under the name `settings` leave
 * it where that one is taken. The folder is looked at before anything is
 * drawn, and again under its lock, so two saves never take one name. */
export async function saveImage(
  spaceRoot: string,
  target: RootedPath,
  settings: SaveImageSettings,
  picture: () => Promise<Picture>,
): Promise<FlowSaveImageResponse> {
  const folder: RootedPath = { root: target.root, path: dirnameOf(target.path) };
  const { filePath: folderPath, rootDir } = inspectHeldWrite(spaceRoot, formatRootedPath(folder));
  if (!(await contentFiles.stat(folderPath).catch(() => undefined))?.isDirectory()) {
    throw new Error(`"${formatRootPath(folder, true)}" isn't a folder`);
  }
  const name = basenameOf(target.path);
  const problem = newEntryNameProblem(name);
  if (problem) throw new Error(problem);
  const { extension } = EXPORT_TYPES[settings.type];
  if (!name.toLowerCase().endsWith(extension)) throw new Error(`"${name}" isn't a name for a ${extension} file`);

  const rootedAs = (entry: string) =>
    formatRootedPath({ root: folder.root, path: folder.path ? `${folder.path}/${entry}` : entry });

  // The name to write, or the file there that is kept or replaced, as the
  // disk spells it.
  const place = (): { name: string; there: boolean } => {
    if (settings.ifNameTaken === "increment") {
      // Every image's name counts, whatever its type: a tree shows none.
      const images = contentFiles.namesSync(folderPath).filter((entry) => imageMediaTypeForPath(entry));
      const stems = images.map((entry) => entry.slice(0, entry.lastIndexOf(".")));
      return { name: `${numberedStem(name.slice(0, -extension.length), stems)}${extension}`, there: false };
    }
    const there = findNameCollision(folderPath, name);
    if (there === undefined) return { name, there: false };
    const { filePath } = inspectHeldWrite(spaceRoot, rootedAs(there));
    if (contentFiles.statSync(filePath).isDirectory()) throw new Error(`"${there}" is a folder`);
    if (settings.ifNameTaken === "error") throw new Error(nameTaken(there));
    return { name: there, there: true };
  };
  const kept = ({ name, there }: ReturnType<typeof place>): FlowSaveImageResponse | undefined =>
    there && settings.ifNameTaken === "skip" ? { path: rootedAs(name), kept: true } : undefined;

  const before = kept(place());
  if (before) return before;
  const data = await encoded(await picture(), settings);
  return withFileLock(folderPath, async () => {
    const placed = place();
    const now = kept(placed);
    if (now) return now;
    const saved = rootedAs(placed.name);
    const { filePath } = resolveHeldPath(spaceRoot, saved, "write");
    if (placed.there && loadGlobalConfig().moveToTrash !== false) await moveEntryToTrash(rootDir, filePath);
    await writeFileAtomic(filePath, data);
    return { path: saved, kept: false };
  });
}

// A PNG saved as one stays as it is, byte for byte.
async function encoded(picture: Picture, { type, quality }: SaveImageSettings): Promise<Uint8Array> {
  if (type === "png" && picture.mediaType === "image/png") return picture.data;
  const size = await shownSize(picture);
  const problem = size && imageSizeProblem(type, size, "this image");
  if (problem) throw new Error(`${problem} Save it as a PNG instead.`);
  return (await imageProcessor().convert(picture, `image/${type}`, { quality })).data;
}
