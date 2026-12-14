// A file at the top of the trash, there to be looked at before moving it out,
// so nothing on it edits. A note, a Table or a screenplay is drawn as a link's
// preview draws it, and a link on it opens nothing: the trash keeps no record
// of the folder its links were written from. A picture, a clip, a sound or a
// PDF shows in its own kind's pane, handed in already reading the trash.
import { fetchTrashFile, type Tab } from "../../core/apiClient.ts";
import { mediaTabKind, pageKind, trashedPath } from "../../core/paths.ts";
import { el } from "../../lib/dom.ts";
import { createInlineError } from "../../lib/inlineError.ts";
import { createPage, loadPage, type PageSource, releasePage } from "../../notePreview.ts";
import type { EditorPane, EditorPaneDescriptor, PaneGroup } from "../../services/editorPanes.ts";

type MediaKind = "image" | "video" | "audio" | "pdf";

export interface TrashPaneDeps extends Omit<PageSource, "loadFile" | "openPath"> {
  /** Each media kind's pane, reading a file at the top of the trash by the
   * name it is handed as its tab's path. Never the panes reading by path: a
   * trashed file's name would read the space's file of that name. */
  media: Record<MediaKind, (group: PaneGroup) => EditorPane>;
}

export function trashPane(deps: TrashPaneDeps): EditorPaneDescriptor {
  return {
    kind: "trash",
    chrome: { toolbar: false, readingView: false, statusbar: true, actions: [] },
    create: (group) => createTrashPane(deps, group),
  };
}

export function createTrashPane(deps: TrashPaneDeps, group: PaneGroup): EditorPane {
  const element = el("div", "editor-trash");
  let page: HTMLElement | undefined;
  const media = new Map<MediaKind, EditorPane>();
  let shownMedia: EditorPane | undefined;

  function clear(): void {
    if (page) releasePage(page);
    page = undefined;
    shownMedia?.clearInput();
    shownMedia = undefined;
    element.replaceChildren();
  }

  function mediaPane(kind: MediaKind): EditorPane {
    let pane = media.get(kind);
    if (!pane) {
      pane = deps.media[kind](group);
      media.set(kind, pane);
    }
    return pane;
  }

  return {
    kind: "trash",
    element,
    async setInput(tab: Tab, ctx) {
      if (tab.kind !== "trash") throw new Error(`the trash pane can't show a "${tab.kind}" tab`);
      clear();
      const mediaKind = mediaTabKind(tab.name);
      if (mediaKind) {
        const pane = mediaPane(mediaKind);
        shownMedia = pane;
        element.append(pane.element);
        await pane.setInput({ kind: mediaKind, path: tab.name }, ctx);
        if (ctx.isCurrent()) group.rendered();
        return;
      }
      const kind = pageKind(tab.name);
      if (kind === undefined) {
        const line = el("div", "editor-reading-content");
        line.append(createInlineError({ message: "This kind of file doesn't show from the trash" }));
        element.append(line);
        return;
      }
      const shown = createPage(kind);
      page = shown;
      element.append(shown);
      const source: PageSource = { ...deps, loadFile: () => fetchTrashFile(tab.name), openPath: () => undefined };
      const stale = () => !ctx.isCurrent() || page !== shown;
      const count = await loadPage(shown, trashedPath(tab.name), kind, source, stale);
      if (stale()) return;
      if (count !== undefined) group.reportReadout(count);
      group.rendered();
    },
    clearInput: clear,
    title: () => undefined,
    dispose() {
      clear();
      for (const pane of media.values()) pane.dispose();
      media.clear();
    },
  };
}
