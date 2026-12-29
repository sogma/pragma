// The space's files of one kind edited last, which the app for that kind of
// document lists. A preset is no document of the space's, so one in a folder
// of them is left out.
import type { Stats } from "node:fs";
import { contentFiles } from "./contentFiles.ts";
import { presetPaths } from "./presets.ts";
import { walkSpace } from "./spaceWalk.ts";

const LISTED = 20;

/** A file at its rooted path, stored at `file`. */
export interface RecentFile {
  path: string;
  file: string;
  stats: Stats;
}

/** The newest first. */
export async function recentFiles(spaceRoot: string, isOfKind: (path: string) => boolean): Promise<RecentFile[]> {
  const isPreset = presetPaths(spaceRoot);
  const { files } = await walkSpace(spaceRoot, "skip");
  const found = await Promise.all(
    files
      .filter((path) => isOfKind(path) && !isPreset(path))
      .map(async (path) => {
        const file = contentFiles.path(spaceRoot, path);
        const stats = await contentFiles.stat(file).catch(() => undefined);
        return stats ? [{ path, file, stats }] : [];
      }),
  );
  return found
    .flat()
    .sort((a, b) => b.stats.mtime.getTime() - a.stats.mtime.getTime() || (a.path < b.path ? -1 : 1))
    .slice(0, LISTED);
}
