// Folders dragged in from the computer, read whole. A drop's items can be
// taken only while its event runs, so each folder's entry is taken then and
// its files read after.
//
// A hidden entry, a `.git` folder among them, is left behind: Pragma lists
// none, and one could hold more files than the folder's own.

import { isHiddenName } from "../../src/protocol/entryName.ts";

/** A file in a dropped folder: its path inside the folder, `/`-separated. */
export interface DroppedFile {
  path: string;
  file: File;
}

export interface DroppedFolder {
  name: string;
  /** Its files, every folder down, stopping once past `limit`: a caller
   * that gets more than `limit` back knows the folder holds too many. */
  read(limit: number): Promise<DroppedFile[]>;
}

/** The folders a drop brings from outside Pragma; its loose files are left
 * out. Called during the drop. */
export function droppedFolders(event: DragEvent): DroppedFolder[] {
  const folders: DroppedFolder[] = [];
  for (const item of event.dataTransfer?.items ?? []) {
    const entry = item.kind === "file" ? item.webkitGetAsEntry() : null;
    if (!isDirectory(entry)) continue;
    folders.push({ name: entry.name, read: (limit) => readFolder(entry, "", [], limit) });
  }
  return folders;
}

function isDirectory(entry: FileSystemEntry | null): entry is FileSystemDirectoryEntry {
  return entry?.isDirectory === true;
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return entry.isFile;
}

// A reader hands a folder's entries over in batches, until an empty one.
async function entriesOf(folder: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = folder.createReader();
  const entries: FileSystemEntry[] = [];
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return entries;
    entries.push(...batch);
  }
}

async function readFolder(
  folder: FileSystemDirectoryEntry,
  prefix: string,
  found: DroppedFile[],
  limit: number,
): Promise<DroppedFile[]> {
  for (const entry of await entriesOf(folder)) {
    if (found.length > limit) break;
    if (isHiddenName(entry.name)) continue;
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (isDirectory(entry)) await readFolder(entry, path, found, limit);
    else if (isFile(entry)) {
      found.push({ path, file: await new Promise<File>((resolve, reject) => entry.file(resolve, reject)) });
    }
  }
  return found;
}
