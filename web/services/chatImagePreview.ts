// A chat's images shown over the open tab, where there is the room the chat
// lacks: the gallery's preview, with its keys, zoom, guides and look, its
// arrows stepping through the chat's images. The images are no root's
// entries, so the preview names each by its name, gives it no ⋮, and drags
// it as the chat's own.
import { chatImageUrl } from "../core/apiClient.ts";
import { type ChatImageRef, writeChatImageDrag } from "../core/paths.ts";
import { createFilePreview, type FilePreview, type FilePreviewDeps, servedPreviewSources } from "../filePreview.ts";

export interface ChatImagePreviewDeps
  extends Pick<FilePreviewDeps, "loadFile" | "formats" | "contextMenu" | "dialog" | "openPath"> {
  /** Where the open tab's pane shows, and the context its tab is seen in. */
  stage(): { host: HTMLElement; context: string };
}

export interface ChatImagePreview {
  /** Shows `images[index]` over the open tab, the arrows stepping through
   * `images`, all of one chat. */
  show(images: readonly ChatImageRef[], index: number): void;
}

export function createChatImagePreview(deps: ChatImagePreviewDeps): ChatImagePreview {
  let images: readonly ChatImageRef[] = [];
  let context = "";
  // What had focus as the preview opened, which a close hands it back to.
  let back: HTMLElement | undefined;
  // One preview to each group's host, made the first time it shows one; the
  // host goes with its group, and the preview with it.
  const previews = new WeakMap<HTMLElement, FilePreview>();
  let shown: FilePreview | undefined;
  const chat = () => images[0]?.chat ?? "";

  function previewIn(host: HTMLElement): FilePreview {
    const kept = previews.get(host);
    if (kept) return kept;
    // Over the pane and takes no press itself, so the pane is never covered
    // but by the backdrop; it holds focus for the preview's keys.
    const box = document.createElement("div");
    box.className = "chat-image-preview";
    box.tabIndex = -1;
    host.append(box);
    const preview = createFilePreview({
      ...servedPreviewSources(),
      loadFile: deps.loadFile,
      formats: deps.formats,
      contextMenu: deps.contextMenu,
      dialog: deps.dialog,
      openPath: deps.openPath,
      rawFileUrl: (name) => chatImageUrl(chat(), name),
      host: box,
      context: () => context,
      count: () => images.length,
      fileAt: (index) => {
        const image = images[index];
        return image && { path: image.name, name: image.name };
      },
      shown: () => box.focus({ preventScroll: true }),
      refocus: () => {
        if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
        else box.blur();
      },
      outsideRoots: {
        drag: (file, transfer) =>
          writeChatImageDrag(transfer, { chat: chat(), name: file.path }, chatImageUrl(chat(), file.path)),
      },
    });
    box.addEventListener("keydown", (event) => {
      if (event.target !== box || event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "Escape" && preview.shownIndex() !== undefined) preview.close();
      else if (!preview.key(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
    });
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => preview.fit()).observe(host);
    previews.set(host, preview);
    return preview;
  }

  return {
    show(list, index) {
      const stage = deps.stage();
      images = list;
      context = stage.context;
      const active = document.activeElement;
      back = active instanceof HTMLElement ? active : undefined;
      const preview = previewIn(stage.host);
      if (shown !== preview) shown?.close(false);
      shown = preview;
      preview.show(index);
    },
  };
}
