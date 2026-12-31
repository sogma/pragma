// The line a permission prompt draws for the files a run asks to read, where
// the user may allow a folder holding them instead, so the files a later read
// names there aren't asked for (docs/protocol.md, Capabilities and grants).
// It is a picker, and shows what Allow grants.
import { folderChoices } from "../../src/protocol/folderGrants.ts";
import { parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { flowCapabilityKey, hasKnownKind } from "../../src/protocol/types.ts";
import { type EntryIcon, folderTitle, treePath } from "../core/paths.ts";
import { entryIconAt, pathNames, rootIconAt } from "../core/spaceTree.ts";
import { el } from "../lib/dom.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { type PickerChoice, type PickerMenus, wireChoicePicker } from "../lib/picker.ts";

// The files' own choice; no folder's address is empty.
const FILES = "";

interface AskedFile {
  key: string;
  path: string;
  /** Why it is asked for, where its path doesn't say. */
  description?: string;
}

type Asked = Pick<AskedFile, "key" | "description"> & { type: string; path?: string };

export interface FolderAccess {
  /** The reads its line stands for, in the order asked. */
  readonly keys: readonly string[];
  readonly element: HTMLElement;
  /** The folder's grant, unless the files alone are picked. */
  readonly picked: { key: string; type: string; path: string } | undefined;
  /** Closes the line's menu where it is open. */
  closeMenu(): void;
}

/** A line for each group of files asked for that one folder could stand for:
 * a library's, or those under one top folder of the space. A folder a node
 * names is left out, since it is asked for once already. */
export function offerFolders(asked: readonly Asked[], contextMenu: PickerMenus): FolderAccess[] {
  const groups = new Map<string, AskedFile[]>();
  for (const { key, type, path, description } of asked) {
    if (type !== "readFile" || path === undefined || !hasKnownKind(path)) continue;
    const widest = folderChoices([path]).at(-1);
    if (widest === undefined) continue;
    const group = groups.get(widest) ?? [];
    groups.set(widest, group);
    group.push({ key, path, description });
  }
  return [...groups.values()].map((files) => folderAccess(files, contextMenu));
}

const isWholeLibrary = (folder: string): boolean => parseRootedPath(folder).path === "";

function folderIcon(folder: string): EntryIcon {
  const path = treePath(folder);
  return rootIconAt(path) ?? entryIconAt(path, "directory");
}

const pathValue = (address: string, type: "file" | "directory"): HTMLElement =>
  createPathLabel(treePath(address), pathNames, { type, standalone: true });

const described = (name: string, { description }: AskedFile): string =>
  description ? `${name} (${description})` : name;

// Each file by its path from the folder, so the line and its note together
// give the whole of it. Three of many say why the folder is asked for.
function filesUnder(folder: string, files: readonly AskedFile[]): string {
  const start = treePath(folder).length + 1;
  const names = files.map((file) => described(treePath(file.path).slice(start), file));
  const shown = names.length > 4 ? [...names.slice(0, 3), `${names.length - 3} more`] : names;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}` : shown[0];
}

function folderAccess(files: readonly AskedFile[], contextMenu: PickerMenus): FolderAccess {
  const folders = folderChoices(files.map(({ path }) => path));
  const [file, ...others] = files;
  // Spans, since a dialog's message is a paragraph, which holds no block.
  const element = el("span", "folder-access");
  const button = el("button", "form-input settings-select");
  const note = el("span", "folder-access-note caption");
  element.append(button, note);

  // The menu draws them as the tree does, each folder over the one it holds,
  // down to the files. The line gives the whole path: two folders on the way
  // down can share a name.
  const choices: PickerChoice[] = [
    ...folders.toReversed().map((folder, depth) => ({
      value: folder,
      label: folderTitle(folder),
      entryIcon: folderIcon(folder),
      depth,
      shownAs: pathValue(folder, "directory"),
    })),
    {
      value: FILES,
      depth: folders.length,
      ...(others.length === 0
        ? {
            label: "Only this file",
            entryIcon: entryIconAt(treePath(file.path), "file"),
            shownAs: pathValue(file.path, "file"),
          }
        : { label: `Only these ${files.length} files`, entryIcon: { glyph: "file" } }),
    },
  ];

  // Nothing Allow would grant goes unnamed: several files picked alone are
  // each listed, as the line can only count them.
  const describe = (value: string) => {
    if (value !== FILES) {
      const reach = isWholeLibrary(value) ? "The whole library." : "Includes subfolders.";
      note.replaceChildren(`${reach} This Flow needs ${filesUnder(value, files)}.`);
      return;
    }
    const alone = "Asks again for any other file.";
    if (others.length === 0) {
      const { description: why } = file;
      note.replaceChildren(why ? `${why.charAt(0).toUpperCase()}${why.slice(1)}. ${alone}` : alone);
      return;
    }
    const list = el("span", "folder-access-files");
    for (const each of files) {
      const line = el("span", "");
      line.append(pathValue(each.path, "file"), described("", each));
      list.append(line);
    }
    note.replaceChildren(list, alone);
  };
  const picker = wireChoicePicker(button, choices, {
    role: "Read access",
    contextMenu,
    hugsRows: true,
    pick: describe,
  });
  // The closest folder starts picked, so a Flow asks once for what it reads
  // there. A whole library never does: Allow has focus as the prompt opens,
  // and one Enter would be too little to say for that much.
  const start = isWholeLibrary(folders[0]) ? FILES : folders[0];
  picker.show(start);
  describe(start);

  return {
    keys: files.map(({ key }) => key),
    element,
    get picked() {
      if (picker.value === FILES) return undefined;
      const folder = { type: "readFolder", path: picker.value } as const;
      return { key: flowCapabilityKey(folder), ...folder };
    },
    closeMenu() {
      if (contextMenu.isOpen(button)) contextMenu.close();
    },
  };
}
