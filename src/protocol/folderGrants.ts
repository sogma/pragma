// A grant to read everything under one folder, which a user picks in place
// of the files a run asks to read (docs/protocol.md, Capabilities and
// grants). The browser asks and the server allows by the same rule here, or
// a user would be asked for what is already allowed, or refused after
// allowing it.
import { isDeclaredAddress, isHiddenPath } from "./relativeReference.ts";
import {
  dirnameOf,
  formatDeclaredPath,
  isLibraryRoot,
  isWithin,
  parseRootedPath,
  type RootedPath,
} from "./rootedPath.ts";
import { type FlowReadFolderCapability, flowCapabilityKey } from "./types.ts";

const FOLDER_KEY = "readFolder:";

// The grants a folder's stands for: a read of one file, and of the layers a
// canvas draws from one scope, which are files under that scope's folder.
const COVERED_KEYS = ["readFile:", "readLayers:"];

// The folder at `from` and each above it, closest first, ending at the top
// folder in the space or at a library's root. The space's own root is never
// one: allowing it would leave no file in the space to ask for.
function foldersUp(from: RootedPath): string[] {
  const folders: string[] = [];
  for (let path = from.path; path !== ""; path = dirnameOf(path)) {
    folders.push(formatDeclaredPath({ root: from.root, path }));
  }
  if (isLibraryRoot(from.root)) folders.push(formatDeclaredPath({ root: from.root, path: "" }));
  return folders;
}

/** The folder grant `key` spells, or undefined when it is another kind's
 * key or names a folder no grant may cover. */
export function readFolderOfKey(key: string): FlowReadFolderCapability | undefined {
  if (!key.startsWith(FOLDER_KEY)) return undefined;
  const path = key.slice(FOLDER_KEY.length);
  if (!isDeclaredAddress(path)) return undefined;
  const folder = parseRootedPath(path);
  if (isHiddenPath(folder.path) || foldersUp(folder).length === 0) return undefined;
  return { type: "readFolder", path };
}

/** Whether a held folder grant allows what `key` asks. A hidden entry is
 * reached by its own key alone. */
export function heldByFolder(held: ReadonlySet<string>, key: string): boolean {
  const covered = COVERED_KEYS.find((prefix) => key.startsWith(prefix));
  const address = covered && key.slice(covered.length);
  if (!address || !isDeclaredAddress(address)) return false;
  const target = parseRootedPath(address);
  if (isHiddenPath(target.path)) return false;
  return foldersUp(target).some((path) => held.has(flowCapabilityKey({ type: "readFolder", path })));
}

/** Whether the grants `held` allow what `key` asks: that key itself, or a
 * folder's that stands for it. */
export function holdsGrant(held: ReadonlySet<string>, key: string): boolean {
  return held.has(key) || heldByFolder(held, key);
}

/** The folders a user may allow in place of the files at `addresses`, each
 * holding them all, closest first. None for a hidden file, one at the
 * space's top, or files no folder holds together. */
export function folderChoices(addresses: readonly string[]): string[] {
  const [first] = addresses;
  if (first === undefined || !addresses.every(isDeclaredAddress)) return [];
  const targets = addresses.map(parseRootedPath);
  if (targets.some((target) => isHiddenPath(target.path))) return [];
  const { root, path } = targets[0];
  return foldersUp({ root, path: dirnameOf(path) }).filter((folder) =>
    addresses.every((address) => isWithin(folder, address)),
  );
}
