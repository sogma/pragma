// The copy of a LUT file Pragma ships that a space is given: a viewer reads
// Pragma's own, but a canvas or a Flow links a LUT by its path, which only a
// file of the space's has.

import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { CopyLutResponse } from "../protocol/api.ts";
import { lutsIn, PRAGMA_LUTS, type PresetFolder, presetAddRefusal } from "../protocol/presets.ts";
import { basenameOf, dirnameOf, formatRootedPath, isLibraryRoot } from "../protocol/rootedPath.ts";
import { contentFiles } from "./contentFiles.ts";
import { pragmaLutFile } from "./pragmaLuts.ts";
import {
  changeSpacePresets,
  listedPresetFolders,
  PresetRefusal,
  presetFolderView,
  readPresetsFile,
} from "./presets.ts";
import { formatWithinRoot, PathAccessError, resolveHeldPath } from "./rootedFiles.ts";
import { foldersToMake, uniqueEntryName, withFileLock, writeFileAtomic } from "./spaceFiles.ts";
import { type EditorSandbox, writeKeptEntries } from "./workArea/editorSandbox.ts";
import { recordWrite } from "./writtenPaths.ts";

// Made and listed for a space with no LUT folder of its own.
const NEW_FOLDER: PresetFolder = {
  kind: "luts",
  written: "presets/luts/",
  folder: { root: "space", path: "presets/luts" },
};

/** The space's copy of the LUT at `address`: the one its LUT folders already
 * hold, else one made in the first of them. A library is never written to. */
export async function copyPragmaLut(
  spaceRoot: string,
  address: string,
  sandbox?: EditorSandbox,
): Promise<CopyLutResponse> {
  const source = await pragmaLutFile(address);
  if (source === undefined) throw new PathAccessError(404, "Pragma ships no such LUT");
  // One at a time, so a second ask finds the first one's copy.
  return withFileLock(`pragma-lut\0${spaceRoot}`, async () => {
    const listed = listedPresetFolders(spaceRoot);
    const own = listed.filter(({ kind, folder }) => kind === "luts" && !isLibraryRoot(folder.root));
    if (own.length === 0) {
      // Asked before anything is made, so a refusal leaves nothing behind.
      const refusal = readPresetsFile(spaceRoot).problem ?? presetAddRefusal(listed, "luts", NEW_FOLDER.folder);
      if (refusal !== undefined) throw new PresetRefusal(refusal);
    }
    const folders = own.length > 0 ? own : [NEW_FOLDER];
    const views = await Promise.all(folders.map((preset) => presetFolderView(spaceRoot, preset)));
    const held = views.flatMap((view) => lutsIn(view.luts ?? [])).find((lut) => lut.copyOf === address);
    const into = views.find((view) => !view.missing) ?? views[0];
    const copy =
      held?.path ??
      (await writeCopy(
        spaceRoot,
        into.path,
        address.slice(PRAGMA_LUTS.length),
        await contentFiles.readBytes(source),
        sandbox,
      ));
    if (own.length === 0) await changeSpacePresets(spaceRoot, { add: "luts", folder: NEW_FOLDER.written });
    return { path: copy, made: held === undefined };
  });
}

// Writes the LUT `inside` names, `Photo/Name.cube`, into `folder`, stepping
// around another LUT by that name.
async function writeCopy(
  spaceRoot: string,
  folder: string,
  inside: string,
  bytes: Buffer,
  sandbox: EditorSandbox | undefined,
): Promise<string> {
  // A step at a time, each in whatever case the folder there is spelled.
  const home = formatRootedPath(resolveHeldPath(spaceRoot, folder, "write").rooted);
  const parent = resolveHeldPath(spaceRoot, path.posix.join(home, dirnameOf(inside)), "write");
  const above = foldersToMake(parent.rootDir, parent.filePath);
  if ("blocked" in above) {
    throw new PresetRefusal(`"${formatWithinRoot(parent, above.blocked)}" is in the way of the LUT's folder`);
  }
  const made = above.make.length > 0;
  if (made) recordWrite(formatWithinRoot(parent, above.make[0]), above.make[0]);
  const name = basenameOf(inside);
  const file = contentFiles.path(parent.filePath, made ? name : uniqueEntryName(parent.filePath, name));
  const copy = formatWithinRoot(parent, file);
  await writeKeptEntries(sandbox, [copy], async () => {
    await mkdir(parent.filePath, { recursive: true });
    await writeFileAtomic(file, bytes);
  });
  return copy;
}
