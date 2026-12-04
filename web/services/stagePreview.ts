// Files shown over the open tab, from a side panel that lacks the room: the
// gallery's preview, with its keys, zoom, guides and look, its arrows
// stepping through the files it was shown with. A chat's images are no
// root's entries, so the preview names each by its name, gives it no ⋮, and
// drags it as the chat's own.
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

export interface StagePreviewDeps
  extends Pick<FilePreviewDeps, "loadFile" | "formats" | "contextMenu" | "dialog" | "openPath"> {
  /** Where the open tab's pane shows, and the context its tab is seen in. */
  stage(): { host: HTMLElement; context: string };
}

export interface StagePreview {
  /** Shows `paths[index]` over the open tab, the arrows stepping through
   * `paths`, each a root's entry. */
  showFiles(paths: readonly string[], index: number): void;
  /** Shows `images[index]` over the open tab, the arrows stepping through
   * `images`, all of one chat. */
  showChatImages(images: readonly ChatImageRef[], index: number): void;
}

type Source = "files" | "chat";

export function createStagePreview(deps: StagePreviewDeps): StagePreview {
  const lists: Record<Source, readonly PreviewFile[]> = { files: [], chat: [] };
  let chat = "";
  let context = "";
  // What had focus as the preview opened, which a close hands it back to.
  let back: HTMLElement | undefined;
  // One preview to each group's host and source, made the first time it
  // shows one: the preview reads a file's URL and drag from its deps, which
  // differ by source. The host goes with its group, and its previews with it.
  const previews = new WeakMap<HTMLElement, Map<Source, FilePreview>>();
  let shown: FilePreview | undefined;

  function previewIn(host: HTMLElement, source: Source): FilePreview {
    const byHost = previews.get(host) ?? new Map<Source, FilePreview>();
    previews.set(host, byHost);
    const kept = byHost.get(source);
    if (kept) return kept;
    // Over the pane and takes no press itself, so the pane is never covered
    // but by the backdrop; it holds focus for the preview's keys.
    const box = document.createElement("div");
    box.className = "stage-preview";
    box.tabIndex = -1;
    host.append(box);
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
      shown: () => box.focus({ preventScroll: true }),
      refocus: () => {
        if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
        else box.blur();
      },
      ...(source === "chat"
        ? {
            rawFileUrl: (name: string) => chatImageUrl(chat, name),
            outsideRoots: {
              drag: (file: PreviewFile, transfer: DataTransfer) =>
                writeChatImageDrag(transfer, { chat, name: file.path }, chatImageUrl(chat, file.path)),
            },
          }
        : {}),
    });
    box.addEventListener("keydown", (event) => {
      if (event.target !== box || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape" && preview.shownIndex() !== undefined) preview.close();
      else if (!preview.key(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
    });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => preview.fit()).observe(host);
    byHost.set(source, preview);
    return preview;
  }

  function show(source: Source, list: readonly PreviewFile[], index: number): void {
    const stage = deps.stage();
    lists[source] = list;
    context = stage.context;
    const active = document.activeElement;
    back = active instanceof HTMLElement ? active : undefined;
    const preview = previewIn(stage.host, source);
    if (shown !== preview) shown?.close(false);
    shown = preview;
    preview.show(index);
  }

  return {
    showFiles(paths, index) {
      show(
        "files",
        paths.map((path) => ({ path, name: basenameOf(path) })),
        index,
      );
    },
    showChatImages(images, index) {
      chat = images[0]?.chat ?? "";
      show(
        "chat",
        images.map((image) => ({ path: image.name, name: image.name })),
        index,
      );
    },
  };
}
