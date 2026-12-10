// A note's first picture, for its gallery tile: the first image it embeds
// that names a picture file in the space or a library. A web picture is never
// one, so listing a folder contacts nothing.
import { lstatSync, type Stats } from "node:fs";
import type { NotePicture } from "../protocol/api.ts";
import { resolveFileReference } from "../protocol/relativeReference.ts";
import { dirnameOf, formatRootedPath } from "../protocol/rootedPath.ts";
import { fileKindForPath, isMarkdownFile, thumbnailKindForPath } from "../protocol/types.ts";
import { documentIndex } from "./documentIndex.ts";
import { type ResolvedRootedPath, resolveHeldPath } from "./rootedFiles.ts";
import { fileVersion, type ThumbnailStore } from "./thumbnailStore.ts";

/** The first picture the note at the rooted path `note`, stored at
 * `absolute`, embeds, or undefined where it embeds none that is there. An
 * embed naming nothing, or a missing file, is passed over for the next. */
export async function notePicture(
  spaceRoot: string,
  note: string,
  absolute: string,
  thumbnails: ThumbnailStore,
): Promise<NotePicture | undefined> {
  if (!isMarkdownFile(note)) return undefined;
  for (const embed of documentIndex().notePaths(absolute).embeds) {
    const written = resolveFileReference(dirnameOf(note), embed);
    if (!written || fileKindForPath(written) !== "image") continue;
    let target: ResolvedRootedPath;
    let stats: Stats | undefined;
    try {
      target = resolveHeldPath(spaceRoot, written, "read");
      stats = lstatSync(target.filePath, { throwIfNoEntry: false });
    } catch {
      continue;
    }
    if (!stats?.isFile()) continue;
    const version = fileVersion(stats);
    const facts = thumbnailKindForPath(target.filePath)
      ? await thumbnails.facts({ root: target.rootDir, file: target.filePath, version })
      : undefined;
    return {
      path: formatRootedPath(target.rooted),
      version,
      thumbnail: facts !== undefined && facts.thumbnail !== false,
    };
  }
  return undefined;
}
