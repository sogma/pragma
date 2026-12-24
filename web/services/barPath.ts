// A path as a status bar writes it: every folder from where the entry is down
// to its name, the leading ones giving way whole where the room is short. The
// bar draws its own path with these pieces, and the list of pages standing on
// it draws theirs, so the two read as one column.
import { isSkillAddress, parseSkillAddress, skillFolderPath } from "../../src/protocol/agentsAddress.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryRoot,
  parseRootedPath,
  type RootedPath,
} from "../../src/protocol/rootedPath.ts";
import { isTrashedPath } from "../core/paths.ts";
import { el } from "../lib/dom.ts";

export interface BarPath {
  /** The library it is in, by id. */
  library?: string;
  /** The folders above the entry, outermost first, each with its rooted path
   * when it is one to open. */
  folders: { name: string; path?: string }[];
  /** The entry's own name, absent for the top folder of its root. */
  name?: string;
}

function skillPathOf(address: string): string | undefined {
  try {
    return skillFolderPath(parseSkillAddress(address));
  } catch {
    return undefined;
  }
}

export function readBarPath(filePath: string): BarPath {
  let rooted: RootedPath | undefined;
  // A skill's folders and the trash are ones the tree hides, so none is one
  // to open: the path shows as text, a user skill's from `~`.
  const skillAddress = isSkillAddress(filePath);
  const skill = skillAddress ? skillPathOf(filePath) : undefined;
  try {
    if (!skillAddress && !isTrashedPath(filePath)) rooted = parseRootedPath(filePath);
  } catch {
    // An unparseable path still names a file to someone; show it verbatim,
    // with no folder to open, rather than blanking the bar over a breadcrumb.
  }
  const within = skill ?? rooted?.path ?? filePath;
  const dir = dirnameOf(within);
  const names = dir ? dir.split("/") : [];
  return {
    library: rooted && isLibraryRoot(rooted.root) ? rooted.root.library : undefined,
    folders: names.map((name, index) => ({
      name,
      path: rooted && formatRootedPath({ root: rooted.root, path: names.slice(0, index + 1).join("/") }),
    })),
    name: within ? basenameOf(within) : undefined,
  };
}

/** A folder with the separator after it, so one the width drops takes its
 * separator along. */
export function barPathStep(...shown: (Node | string)[]): HTMLElement {
  const step = el("span", "editor-statusbar-path-step");
  step.append(...shown, el("span", "editor-statusbar-path-separator", "/"));
  return step;
}

/** The entry's name. An element, not a bare text node: the fit measures the
 * path's last element to tell whether the name shows whole. */
export const barPathName = (name: string): HTMLElement => el("span", "editor-statusbar-path-name", name);

/** What marks a library in a path, before its name. */
export const barLibraryIcon = (): HTMLElement => el("span", "editor-statusbar-path-root-icon");

/** What stands for the folders a path has dropped. Its "…/" comes from the
 * stylesheet, so a copy of the path never holds an ellipsis. */
export const barPathMore = (): HTMLElement => el("span", "editor-statusbar-path-more");

/** Shows every one of `steps`, then drops them from the front, `more` in
 * their place, until `path` has room for its name. False when even the name
 * alone hasn't. */
export function foldBarPath(path: HTMLElement, steps: readonly HTMLElement[], more: HTMLElement): boolean {
  more.remove();
  for (const step of steps) step.hidden = false;
  for (const step of steps) {
    if (nameFits(path)) return true;
    step.hidden = true;
    if (!more.isConnected) path.prepend(more);
  }
  return nameFits(path);
}

// A path hugs its name, so with room to spare the two edges are one edge
// measured twice, and a zoomed page rounds each its own way: compared
// exactly, a name that fits could still drop a folder.
function nameFits(path: HTMLElement): boolean {
  const end = path.lastElementChild?.getBoundingClientRect().right ?? 0;
  return end - path.getBoundingClientRect().right < 0.01;
}
