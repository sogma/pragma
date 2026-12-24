// Save frame…, in the More options of a player with a frame on screen: the
// frame taken as the item is picked, saved as a PNG named after its clip and
// timecode, never over a file. The folder offered first is the one a frame
// seen in the same context went to last (the server's frameFolders.ts), the
// context being the one the menu was opened in.
import type { SpaceTreeNode } from "../../src/protocol/api.ts";
import { entryNameKey, illegalEntryNameReason } from "../../src/protocol/entryName.ts";
import { basenameOf, isLibraryRoot, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { fetchFrameFolder, getVideoFormat, postFrameFolder, postUploadFile } from "../core/apiClient.ts";
import { ensureLibraryPermissions, isLibraryLocated, isWritableRoot, libraryIds } from "../core/libraries.ts";
import { stripExtension } from "../core/paths.ts";
import { findEntry, getTree, loadLibraryTree } from "../core/spaceTree.ts";
import { FALLBACK_FPS, type FrameGrab, timecode } from "../lib/videoPlayer.ts";
import type { DialogService } from "./dialog.ts";
import type { MenuItem } from "./menus.ts";
import { createFolderField, libraryRow, spaceRow } from "./treePicker.ts";
import { menuContext } from "./videoMenu.ts";

const EXTENSION = ".png";

/** A frame's name before its extension: its clip's, an underscore, then the
 * timecode it stands at, with dashes for the colons no name may hold. */
export function frameName(clip: string, seconds: number, fps: number): string {
  return `${stripExtension(basenameOf(clip))}_${timecode(seconds, fps).replaceAll(":", "-")}`;
}

/** The file a typed name saves as: the field shows the extension after it,
 * so one typed as well is not doubled. */
export function frameFileName(typed: string, extension = EXTENSION): string {
  const name = typed.trim();
  const stem = name.toLowerCase().endsWith(extension) ? name.slice(0, -extension.length).trimEnd() : name;
  return stem ? `${stem}${extension}` : "";
}

/** Why `name` can't be saved in a folder whose entries are `taken`, or
 * undefined when it can. A name is never stepped around here: the user
 * typed it, so they choose another. */
export function frameNameRefusal(name: string, taken: readonly string[]): string | undefined {
  if (!name) return "Enter a name.";
  if (/[\\/]/.test(name)) return "A name can't contain a slash.";
  const illegal = illegalEntryNameReason(name);
  if (illegal) return `${illegal}.`;
  const key = entryNameKey(name);
  if (taken.some((entry) => entryNameKey(entry) === key)) return `"${name}" is already in that folder.`;
  return undefined;
}

/** What is already in `folder`, by its root's tree. */
export async function namesIn(folder: string): Promise<string[]> {
  const { root, path } = parseRootedPath(folder);
  const tree = isLibraryRoot(root) ? await loadLibraryTree(root.library) : getTree();
  const entries = path === "" ? tree : findEntry(path, tree)?.children;
  return (entries ?? []).map((entry) => entry.name);
}

/** Each of the space's libraries, and whether a picture can go to it: this
 * computer has its folder, and Pragma may write there. */
export async function pictureLibraries(): Promise<{ id: string; writable: boolean }[]> {
  await ensureLibraryPermissions();
  return libraryIds().map((id) => ({ id, writable: isLibraryLocated(id) && isWritableRoot({ library: id }) }));
}

/** The libraries a picture can go to, as a picker's rows. */
export async function writableLibraryRows(): Promise<SpaceTreeNode[]> {
  const libraries = (await pictureLibraries()).filter(({ writable }) => writable);
  return Promise.all(libraries.map(async ({ id }) => libraryRow(id, await loadLibraryTree(id))));
}

/** The roots a picture can go to: the space, then those libraries. */
export async function writableRoots(): Promise<SpaceTreeNode[]> {
  return [spaceRow(), ...(await writableLibraryRows())];
}

function pngOf(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The frame couldn't be drawn."))), "image/png");
  });
}

export interface SaveFrameDeps {
  dialog(): DialogService;
  /** The editor group a player's ⋮ sits in, which the dialog opens over;
   * none for one outside every group, as the stage preview's is. */
  hostOf(node: Node): HTMLElement | undefined;
}

async function saveFrame(
  deps: SaveFrameDeps,
  clip: string,
  frame: FrameGrab,
  context: string,
  host: HTMLElement | undefined,
): Promise<void> {
  // A dialog opens in the page, under a player's full screen, where it would
  // wait unseen.
  if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
  const [folder, fps] = await Promise.all([
    fetchFrameFolder(clip, context).catch(() => ""),
    getVideoFormat(clip).then(
      (format) => format.frameRate,
      () => null,
    ),
  ]);
  const field = createFolderField({
    value: folder,
    roots: writableRoots,
    label: "Choose a folder",
  });
  await deps.dialog().form({
    host,
    title: "Save frame",
    figure: frame.canvas,
    fields: [
      { id: "name", label: "Name", value: frameName(clip, frame.seconds, fps ?? FALLBACK_FPS), suffix: EXTENSION },
      { id: "folder", label: "Folder", control: field },
    ],
    submitLabel: "Save",
    busyLabel: "Saving…",
    submit: async (values) => {
      const name = frameFileName(values.name);
      const refusal = frameNameRefusal(name, await namesIn(values.folder));
      if (refusal) return refusal;
      await postUploadFile(values.folder, name, await pngOf(frame.canvas));
      await postFrameFolder(context, values.folder).catch(() => undefined);
      return undefined;
    },
  });
}

// The clip a media menu's argument names, and the frame its player offers.
function frameArg(arg: unknown): { clip: string; take: () => FrameGrab; anchor?: Node } | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  const { file, frame, anchor } = arg as { file?: unknown; frame?: unknown; anchor?: unknown };
  if (typeof file !== "string" || typeof frame !== "function") return undefined;
  return { clip: file, take: frame as () => FrameGrab, ...(anchor instanceof Node ? { anchor } : {}) };
}

/** Save frame… in a media file's More options, shown only where a player
 * offers the frame it shows: never for a still, nor a clip still loading. */
export function saveFrameMenuItem(deps: SaveFrameDeps): MenuItem {
  return {
    label: "Save frame…",
    group: "guides",
    glyph: "var(--icon-image)",
    when: (_, arg) => frameArg(arg) !== undefined,
    run: (_, arg) => {
      const offered = frameArg(arg);
      if (!offered) return undefined;
      const host = offered.anchor ? deps.hostOf(offered.anchor) : undefined;
      return saveFrame(deps, offered.clip, offered.take(), menuContext(arg), host);
    },
  };
}
