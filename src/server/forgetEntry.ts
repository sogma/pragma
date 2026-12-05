// What the space and this install keep of an entry once it is gone from its
// root, deleted or turned into a skill: its place in its folder's order, its
// sort, Table layout, App mode and media looks, the folder the tree is
// zoomed into, its bookmarks and presets, and a page queued by its path.
// Best effort, as each was where it lived: the entry has already gone.
import path from "node:path";
import { bookmarksAfterDelete } from "../protocol/bookmarks.ts";
import { presetsAfterDelete } from "../protocol/presets.ts";
import { forgottenContexts, isAtOrUnder } from "./contextMemory.ts";
import { forgottenFrameFolders } from "./frameFolders.ts";
import {
  updateContextViews,
  updateFlowAppModes,
  updateFrameFolders,
  updateLocalSorts,
  updateTableLayouts,
  updateZoomedFolder,
} from "./layout.ts";
import { forgottenByPath, forgottenLocalSorts } from "./localSorts.ts";
import { keepSpacePresets } from "./presets.ts";
import { formatWithinRoot, isSpaceTarget, type ResolvedRootedPath } from "./rootedFiles.ts";
import { forgetPendingPaths } from "./sites.ts";
import { keepSpaceBookmarks } from "./spaceBookmarks.ts";
import { removeStructureEntry } from "./structure.ts";

async function bestEffort(task: () => unknown): Promise<void> {
  try {
    await task();
  } catch {
    // the entry has already gone
  }
}

export async function forgetEntry(spaceRoot: string, target: ResolvedRootedPath): Promise<void> {
  const { filePath } = target;
  const gone = formatWithinRoot(target, filePath);
  const inSpace = isSpaceTarget(target);
  if (inSpace) removeStructureEntry(path.dirname(filePath), path.basename(filePath));
  await bestEffort(() => updateLocalSorts(spaceRoot, (sorts) => forgottenLocalSorts(sorts, gone)));
  await bestEffort(() => updateTableLayouts(spaceRoot, (layouts) => forgottenByPath(layouts, gone)));
  await bestEffort(() => updateFlowAppModes(spaceRoot, (modes) => forgottenByPath(modes, gone)));
  await bestEffort(() => updateFrameFolders(spaceRoot, (folders) => forgottenFrameFolders(folders, gone)));
  await bestEffort(() => updateContextViews(spaceRoot, (views) => forgottenContexts(views, gone)));
  await bestEffort(() =>
    updateZoomedFolder(spaceRoot, (folder) => (folder && isAtOrUnder(folder, gone) ? "" : undefined)),
  );
  await keepSpaceBookmarks(spaceRoot, (file) => bookmarksAfterDelete(file, gone));
  await keepSpacePresets(spaceRoot, (file) => presetsAfterDelete(file, gone));
  if (inSpace) await bestEffort(() => forgetPendingPaths(spaceRoot, gone));
}
