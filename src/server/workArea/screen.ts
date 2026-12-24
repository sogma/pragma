// What the user had on screen as they sent a turn, for a thread whose changes
// wait in the sandbox. The editor names it; everything here is checked again
// as the model reaches for it.
import type { SpaceTreeNode } from "../../protocol/api.ts";
import { illegalEntryNameReason } from "../../protocol/entryName.ts";
import { isHiddenPath } from "../../protocol/relativeReference.ts";
import { formatRootedPath, isLibraryPath, parseRootedPath } from "../../protocol/rootedPath.ts";
import { type CanvasPictureStore, createDiskCanvasPictureStore } from "../canvasPictureStore.ts";
import { contentFiles } from "../contentFiles.ts";
import type { InlinePicture } from "../imageProcessor.ts";
import { isClosedLibraryPath } from "../libraries.ts";
import { resolveRootedPath } from "../rootedFiles.ts";
import { createLooks, type FolderFilter, folderEntries, type LookItem, type Looks } from "../shownPictures.ts";
import { readRootedFile } from "../spaceFiles.ts";
import type { ThumbnailStore } from "../thumbnailStore.ts";
import type { SandboxEditor } from "./editorContext.ts";
import type { EditorSandbox } from "./editorSandbox.ts";

export interface AgentScreen {
  /** The editor's own words, less every address the assistant can't be told. */
  readonly editor: SandboxEditor;
  /** What the panes show or point at, by address. A thread may read these
   * files wherever they sit, since the user put them in front of it. That
   * never lets it change one. */
  readonly shown: readonly string[];
  /** What each pane shows, whose pictures count as on screen when it's a
   * folder of the space. */
  readonly panes: readonly string[];
  /** Whether an address belongs to a library the assistant can't see. */
  closed(address: string): boolean;
  /** A library file's text, which a private one refuses. */
  readLibrary(address: string): Promise<string>;
  /** Whether a library address is a folder, or undefined with nothing there. */
  libraryEntry(address: string): Promise<"folder" | "file" | undefined>;
  /** A folder's entries in the order the gallery look numbers them. */
  entries(folder: string, listed: FolderFilter): Promise<SpaceTreeNode[]>;
  picture(address: string): Promise<InlinePicture>;
  /** Absent when nothing keeps thumbnails. */
  thumbnails?(folder: string, from: number, listed: FolderFilter): Promise<LookItem[]>;
  /** The turn's looks, for a picture attached to it and for the reply to name
   * what it was sent. They see the kept files unless run in a view. */
  looks: Looks;
}

export interface ScreenPictures {
  thumbnails?: ThumbnailStore;
  canvasPictures?: CanvasPictureStore;
}

export function openScreen(
  root: string,
  sandbox: Pick<EditorSandbox, "viewing" | "assistantViewing">,
  { focused, beside, selectedFile, selection, node, tabs }: SandboxEditor,
  { thumbnails, canvasPictures = createDiskCanvasPictureStore() }: ScreenPictures = {},
): AgentScreen {
  const closed = (address: string) => isClosedLibraryPath(root, address);
  // Only the exact address counts: another spelling could name a file under
  // a rule it doesn't fall under itself.
  const named = (address: string | undefined): string | undefined => {
    if (address === undefined) return undefined;
    try {
      const rooted = parseRootedPath(address);
      const exact = formatRootedPath(rooted) === address && !rooted.path.split("/").some(illegalEntryNameReason);
      return exact && !isHiddenPath(rooted.path) && !closed(address) ? address : undefined;
    } catch {
      return undefined;
    }
  };
  const on = { focused: named(focused), beside: named(beside), selectedFile: named(selectedFile) };
  const listOf = (...addresses: (string | undefined)[]) =>
    [...new Set(addresses)].filter((address) => address !== undefined);
  const looks = createLooks(root, { closed, thumbnails, canvasPictures });
  const { gallery } = looks;
  return {
    editor: {
      ...on,
      // A range or node belongs to the focused file alone.
      ...(on.focused !== undefined && { selection, node }),
      tabs: listOf(...(tabs ?? []).map(named)),
    },
    shown: listOf(on.focused, on.beside, on.selectedFile),
    panes: listOf(on.focused, on.beside),
    closed,
    readLibrary: (address) => readRootedFile(root, address),
    async libraryEntry(address) {
      try {
        const entry = await contentFiles.stat(resolveRootedPath(root, address, "read").filePath);
        return entry.isDirectory() ? "folder" : "file";
      } catch {
        return undefined;
      }
    },
    entries: (folder, listed) => {
      // A library can point inside the space, where a pending edit could
      // hide a kept file's privacy from a library-relative listing.
      const library = isLibraryPath(folder);
      const viewing = library ? sandbox.assistantViewing : sandbox.viewing;
      return viewing(async () => {
        const { rootDir, filePath } = resolveRootedPath(root, folder, "read");
        return listed(await folderEntries(rootDir, filePath, library));
      });
    },
    picture: (address) => sandbox.viewing(() => looks.image(address)),
    thumbnails:
      gallery &&
      ((folder, from, listed) => sandbox.viewing(() => gallery(resolveRootedPath(root, folder, "read"), from, listed))),
    looks,
  };
}
