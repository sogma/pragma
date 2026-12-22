// The control a permission prompt puts under the files a run asks to read:
// allow a folder holding them, so the files a later run names there aren't
// asked for, or those files alone (docs/protocol.md, Capabilities and
// grants).
import { folderChoices } from "../../src/protocol/folderGrants.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { flowCapabilityKey, hasKnownKind } from "../../src/protocol/types.ts";
import { type EntryIcon, folderTitle, treePath } from "../core/paths.ts";
import { entryIconAt, rootIconAt } from "../core/spaceTree.ts";
import { el } from "../lib/dom.ts";
import { type PickerChoice, type PickerMenus, wireChoicePicker } from "../lib/picker.ts";

// The files' own choice; no folder's address is empty.
const FILES = "";

interface AskedRead {
  key: string;
  type: string;
  path?: string;
}

export interface FolderAccess {
  /** The reads a picked folder stands for, in the order asked. */
  readonly keys: readonly string[];
  readonly element: HTMLElement;
  /** The folder's grant, unless the files alone are picked. */
  readonly picked: { key: string; type: string; path: string } | undefined;
  /** Closes the control's menu, and says whether it was open. */
  closeMenu(): boolean;
}

/** A control for each group of files asked for that one folder could stand
 * for: a library's, or those under one top folder of the space. A folder a
 * node names is left out, since it is asked for once already. */
export function offerFolders(asked: readonly AskedRead[], contextMenu: PickerMenus): FolderAccess[] {
  const groups = new Map<string, { keys: string[]; paths: string[] }>();
  for (const { key, type, path } of asked) {
    if (type !== "readFile" || path === undefined || !hasKnownKind(path)) continue;
    const widest = folderChoices([path]).at(-1);
    if (widest === undefined) continue;
    const group = groups.get(widest) ?? { keys: [], paths: [] };
    groups.set(widest, group);
    group.keys.push(key);
    group.paths.push(path);
  }
  return [...groups.values()].map(({ keys, paths }) => folderAccess(keys, paths, contextMenu));
}

const isWholeLibrary = (folder: string): boolean => parseRootedPath(folder).path === "";

function folderIcon(folder: string): EntryIcon {
  const path = treePath(folder);
  return rootIconAt(path) ?? entryIconAt(path, "directory");
}

function folderAccess(keys: string[], paths: string[], contextMenu: PickerMenus): FolderAccess {
  const folders = folderChoices(paths);
  // Spans, since a dialog's message is a paragraph, which holds no block.
  const element = el("span", "folder-access");
  const line = el("span", "folder-access-line");
  const button = el("button", "form-input settings-select");
  const note = el("span", "folder-access-note caption", "Includes subfolders and files added later.");
  line.append(el("span", "", "Read access"), button);
  element.append(line, note);

  // Drawn as the tree draws them: each folder over the one it holds, down to
  // the files.
  const choices: PickerChoice[] = [
    ...folders.toReversed().map((folder, depth) => ({
      value: folder,
      label: folderTitle(folder),
      entryIcon: folderIcon(folder),
      depth,
      ...(isWholeLibrary(folder) ? { pill: "Library" } : {}),
    })),
    {
      value: FILES,
      label: paths.length === 1 ? "Only this file" : `Only these ${paths.length} files`,
      entryIcon: paths.length === 1 ? entryIconAt(treePath(paths[0]), "file") : { glyph: "file" },
      depth: folders.length,
    },
  ];
  const describe = (value: string) => {
    note.hidden = value === FILES;
    // Two folders on the way down can share a name; the whole path tells
    // which one this is.
    if (value === FILES) delete button.dataset.tooltip;
    else button.dataset.tooltip = treePath(value);
  };
  const picker = wireChoicePicker(button, choices, {
    role: "Read access",
    contextMenu,
    align: "end",
    pick: describe,
  });
  // The closest folder starts picked, so a Flow asks once for what it reads
  // there. A whole library never does: Allow has focus as the prompt opens,
  // and one Enter would be too little to say for that much.
  const start = isWholeLibrary(folders[0]) ? FILES : folders[0];
  picker.show(start);
  describe(start);

  return {
    keys,
    element,
    get picked() {
      if (picker.value === FILES) return undefined;
      const folder = { type: "readFolder", path: picker.value } as const;
      return { key: flowCapabilityKey(folder), ...folder };
    },
    closeMenu() {
      const open = contextMenu.isOpen(button);
      if (open) contextMenu.close();
      return open;
    },
  };
}
