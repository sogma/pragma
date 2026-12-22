// The control a permission prompt puts under the files a run asks to read:
// allow those files alone, or a folder holding them, so the files a later
// run names there aren't asked for (docs/protocol.md, Capabilities and
// grants).
import { folderChoices } from "../../src/protocol/folderGrants.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { flowCapabilityKey, hasKnownKind } from "../../src/protocol/types.ts";
import { folderTitle, treePath } from "../core/paths.ts";
import { el } from "../lib/dom.ts";
import { type PickerChoice, type PickerMenus, wireChoicePicker } from "../lib/picker.ts";

// The first choice's value; no folder's address is empty.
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
  /** The folder's grant, once one is picked in place of the files. */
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
  return [...groups.values()].map(({ keys, paths }) => folderAccess(keys, folderChoices(paths), contextMenu));
}

function folderAccess(keys: string[], folders: string[], contextMenu: PickerMenus): FolderAccess {
  // Spans, since a dialog's message is a paragraph, which holds no block.
  const element = el("span", "folder-access");
  const line = el("span", "folder-access-line");
  const button = el("button", "form-input settings-select");
  const note = el("span", "folder-access-note caption", "Includes subfolders and files added later.");
  note.hidden = true;
  line.append(el("span", "", "Read access"), button);
  element.append(line, note);

  const choices: PickerChoice[] = [
    { value: FILES, label: keys.length === 1 ? "Only this file" : `Only these ${keys.length} files` },
    ...folders.map((folder) => ({
      value: folder,
      label: folderTitle(folder),
      group: "folders",
      ...(parseRootedPath(folder).path === "" ? { pill: "Library" } : {}),
    })),
  ];
  const picker = wireChoicePicker(button, choices, {
    role: "Read access",
    contextMenu,
    align: "end",
    pick(value) {
      note.hidden = value === FILES;
      // Two folders on the way up can share a name; the whole path tells
      // which one this is.
      if (value === FILES) delete button.dataset.tooltip;
      else button.dataset.tooltip = treePath(value);
    },
  });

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
