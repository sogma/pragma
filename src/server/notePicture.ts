// A note's first picture, for its gallery tile: the first image it embeds
// that names a picture file or a canvas in the space or a library. A web
// picture is never one, so listing a folder contacts nothing.
import type { Stats } from "node:fs";
import type { NotePicture } from "../protocol/api.ts";
import { resolveFileReference } from "../protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath } from "../protocol/rootedPath.ts";
import { fileKindForPath, isMarkdownFile, thumbnailKindForPath } from "../protocol/types.ts";
import { findCanvas } from "./canvasPicture.ts";
import { contentFiles } from "./contentFiles.ts";
import { documentIndex } from "./documentIndex.ts";
import { type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { fileVersion, type ThumbnailStore } from "./thumbnailStore.ts";

/** The first picture the note at the rooted path `note`, stored at
 * `absolute`, embeds, or undefined where it embeds none that is there. An
 * embed naming nothing, a missing file, or a canvas that can't be read, is
 * passed over for the next. */
export async function notePicture(
  spaceRoot: string,
  note: string,
  absolute: string,
  thumbnails: ThumbnailStore,
): Promise<NotePicture | undefined> {
  if (!isMarkdownFile(note)) return undefined;
  for (const embed of documentIndex().notePaths(absolute).embeds) {
    const written = resolveFileReference(dirnameOf(note), embed);
    const kind = written && fileKindForPath(written);
    if (!written || (kind !== "image" && kind !== "canvas")) continue;
    let target: ResolvedRootedPath;
    let stats: Stats | undefined;
    try {
      target = resolveHeldPath(spaceRoot, written, "read");
      stats = contentFiles.lstatSync(target.filePath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!stats?.isFile()) continue;
    const path = formatRootedPath(target.rooted);
    if (kind === "canvas") {
      const found = await findCanvas(spaceRoot, path, target.filePath).catch(() => undefined);
      if (!found) continue;
      return { path, version: found.version, thumbnail: false };
    }
    const version = fileVersion(stats);
    const facts = thumbnailKindForPath(target.filePath)
      ? await thumbnails.facts({ root: target.rootDir, file: target.filePath, version })
      : undefined;
    return { path, version, thumbnail: facts !== undefined && facts.thumbnail !== false };
  }
  return undefined;
}
