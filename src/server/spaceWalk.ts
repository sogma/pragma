// Every file and folder under a folder that a path can name: no dot entry,
// and nothing reached through a link, which the resolver refuses. Siblings
// are listed in parallel, since on a slow mount every listing is a round trip.
import type { Dirent } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { isHiddenName } from "../protocol/entryName.ts";

export interface SpaceWalk {
  files: string[];
  folders: string[];
}

/** The files and folders under `dir`, relative to it with `/`, in no set
 * order. A folder that can't be listed holds nothing when `unreadable` is
 * "skip", and fails the whole walk when it is "fail": a caller that edits or
 * unpublishes what it finds must not act on part of it. */
export async function walkSpace(dir: string, unreadable: "skip" | "fail"): Promise<SpaceWalk> {
  const files: string[] = [];
  const folders: string[] = [];
  // Whether the folder was there to list. One removed since its parent was
  // listed is no part of the space, and no failure: a write landing mid-walk
  // would otherwise fail the walk.
  const walk = async (absolute: string, relative: string): Promise<boolean> => {
    let listed: Dirent[];
    try {
      listed = await readdir(absolute, { withFileTypes: true });
    } catch (error) {
      if (relative !== "" && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
      if (unreadable === "fail") throw error;
      return true;
    }
    await Promise.all(
      listed.map(async (entry) => {
        if (isHiddenName(entry.name) || entry.isSymbolicLink()) return;
        const child = relative === "" ? entry.name : `${relative}/${entry.name}`;
        if (entry.isDirectory()) {
          if (await walk(path.join(absolute, entry.name), child)) folders.push(child);
        } else if (entry.isFile()) {
          files.push(child);
        }
      }),
    );
    return true;
  };
  await walk(dir, "");
  return { files, folders };
}
