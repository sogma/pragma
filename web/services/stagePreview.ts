// Files shown over the editor, from a side panel that lacks the room: the
// gallery's preview, with its keys, zoom, guides and look, its arrows
// stepping through the files it was shown with. It covers every group and
// their tab strips, as what it shows belongs to none of them.
//
// A thread's images are no root's entries, so the preview names each by its
// name, gives it no ⋮, and drags it as the thread's own. A picture still on
// this computer drags nowhere: nothing keeps it yet.
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import { chatImageUrl } from "../core/apiClient.ts";
import { type ChatImageRef, writeChatImageDrag } from "../core/paths.ts";
import {
  createFilePreview,
  type FilePreview,
  type FilePreviewDeps,
  type PreviewFile,
  servedPreviewSources,
} from "../filePreview.ts";
import type { RegionEditing } from "../lib/regionLayer.ts";

export interface StagePreviewDeps
  extends Pick<FilePreviewDeps, "loadFile" | "formats" | "contextMenu" | "dialog" | "openPath"> {
  /** Holds the preview: inside the editor, whose styles a previewed page
   * takes. */
  host: HTMLElement;
  /** What the preview covers, as one box: the editor's tab strips and its
   * groups. */
  covers: readonly HTMLElement[];
  /** The context a file is seen in when its caller names none: the focused
   * tab's. */
  context(): string;
}

/** The regions the preview may edit on the file at an index of the list it
 * was shown with, if any. */
export type RegionsAt = (index: number) => RegionEditing | undefined;

export interface StagePreview {
  /** Shows `paths[index]` over the editor, the arrows stepping through
   * `paths`, each a root's entry, seen in `context`. */
  showFiles(paths: readonly string[], index: number, context?: string, regions?: RegionsAt): void;
  /** Shows `images[index]` over the editor, the arrows stepping through
   * `images`, all of one thread. */
  showChatImages(images: readonly ChatImageRef[], index: number, context?: string, regions?: RegionsAt): void;
  /** Shows `pictures[index]` over the editor, the arrows stepping through
   * `pictures`, each still on this computer. */
  showPictures(pictures: readonly LocalPicture[], index: number, context?: string, regions?: RegionsAt): void;
  /** Closes the preview if it shows `file`, saying whether it did. */
  closeIfShowing(file: StageFile): boolean;
}

/** One thing the preview shows: a root's entry by its path, one of a thread's
 * images, or a picture still on this computer by its address. */
export type StageFile = { path: string } | ChatImageRef | { url: string };

/** A picture still on this computer: its file's name, and the address the
 * browser shows it from. */
export interface LocalPicture {
  name: string;
  url: string;
}

type Source = "files" | "thread" | "pictures";

export function createStagePreview(deps: StagePreviewDeps): StagePreview {
  const lists: Record<Source, readonly PreviewFile[]> = { files: [], thread: [], pictures: [] };
  const regionsOf: Partial<Record<Source, RegionsAt>> = {};
  let thread = "";
  // Each local picture's address, by the path its list gives it: its place
  // there before its name, as two pasted pictures can share a name, and the
  // name last, as its extension says what the preview shows.
  const pictureUrls = new Map<string, string>();
  let context = "";
  // What had focus as the preview opened, which a close hands it back to.
  let back: HTMLElement | undefined;

  // One preview to each source, made the first time it shows one: the
  // preview reads a file's URL and drag from its deps, which differ by
  // source.
  const previews = new Map<Source, FilePreview>();
  let shown: FilePreview | undefined;
  let shownSource: Source = "files";

  // Takes no press itself, so nothing is covered but by the backdrop; it
  // holds focus for the preview's keys. Fixed over what it covers, as the
  // editor clips what it holds and the strips lie in the header, outside it.
  const box = document.createElement("div");
  box.className = "stage-preview";
  box.tabIndex = -1;
  deps.host.append(box);
  function place(): void {
    const rects = deps.covers.map((each) => each.getBoundingClientRect());
    if (rects.length === 0) return;
    const left = Math.min(...rects.map((rect) => rect.left));
    const top = Math.min(...rects.map((rect) => rect.top));
    box.style.left = `${left}px`;
    box.style.top = `${top}px`;
    box.style.width = `${Math.max(...rects.map((rect) => rect.right)) - left}px`;
    box.style.height = `${Math.max(...rects.map((rect) => rect.bottom)) - top}px`;
  }
  const refit = () => {
    if (shown?.shownIndex() === undefined) return;
    place();
    shown.fit();
  };
  if (typeof ResizeObserver !== "undefined") {
    const observer = new ResizeObserver(refit);
    for (const each of deps.covers) observer.observe(each);
  }
  window.addEventListener("resize", refit);
  box.addEventListener("keydown", (event) => {
    if (event.target !== box || event.metaKey || event.ctrlKey || event.altKey || !shown) return;
    if (event.key === "Escape" && shown.shownIndex() !== undefined) shown.close();
    else if (!shown.key(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
  });

  function previewOf(source: Source): FilePreview {
    const kept = previews.get(source);
    if (kept) return kept;
    const preview = createFilePreview({
      ...servedPreviewSources(),
      loadFile: deps.loadFile,
      formats: deps.formats,
      contextMenu: deps.contextMenu,
      dialog: deps.dialog,
      openPath: deps.openPath,
      host: box,
      context: () => context,
      count: () => lists[source].length,
      fileAt: (index) => lists[source][index],
      regions: (index) => regionsOf[source]?.(index),
      shown: () => box.focus({ preventScroll: true }),
      refocus: () => {
        if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
        else box.blur();
      },
      ...(source === "thread"
        ? {
            rawFileUrl: (name: string) => chatImageUrl(thread, name),
            outsideRoots: {
              drag: (file: PreviewFile, transfer: DataTransfer) =>
                writeChatImageDrag(transfer, { thread, name: file.path }, chatImageUrl(thread, file.path)),
            },
          }
        : source === "pictures"
          ? {
              rawFileUrl: (path: string) => pictureUrls.get(path) ?? "",
              outsideRoots: {
                drag: (_file: PreviewFile, transfer: DataTransfer) => {
                  transfer.effectAllowed = "none";
                },
              },
            }
          : {}),
    });
    previews.set(source, preview);
    return preview;
  }

  function show(
    source: Source,
    list: readonly PreviewFile[],
    index: number,
    seenIn: string,
    regions: RegionsAt | undefined,
  ): void {
    lists[source] = list;
    regionsOf[source] = regions;
    context = seenIn;
    const active = document.activeElement;
    back = active instanceof HTMLElement ? active : undefined;
    const preview = previewOf(source);
    if (shown !== preview) shown?.close(false);
    shown = preview;
    shownSource = source;
    place();
    preview.show(index);
  }

  return {
    showFiles(paths, index, seenIn = deps.context(), regions) {
      show(
        "files",
        paths.map((path) => ({ path, name: basenameOf(path) })),
        index,
        seenIn,
        regions,
      );
    },
    showChatImages(images, index, seenIn = deps.context(), regions) {
      thread = images[0]?.thread ?? "";
      show(
        "thread",
        images.map((image) => ({ path: image.name, name: image.name })),
        index,
        seenIn,
        regions,
      );
    },
    showPictures(pictures, index, seenIn = deps.context(), regions) {
      pictureUrls.clear();
      const files = pictures.map((picture, at) => {
        const path = `${at}/${picture.name}`;
        pictureUrls.set(path, picture.url);
        return { path, name: picture.name };
      });
      show("pictures", files, index, seenIn, regions);
    },
    closeIfShowing(asked) {
      const index = shown?.shownIndex();
      const file = index === undefined ? undefined : lists[shownSource][index];
      if (!shown || !file) return false;
      const showing =
        "thread" in asked
          ? shownSource === "thread" && thread === asked.thread && file.path === asked.name
          : "url" in asked
            ? shownSource === "pictures" && pictureUrls.get(file.path) === asked.url
            : shownSource === "files" && file.path === asked.path;
      if (showing) shown.close();
      return showing;
    },
  };
}
