// A file at the top of the trash, drawn as a link's preview draws it: a note
// rendered, a Table in its layout, a screenplay in its locked editor. It is
// there to look at before moving it out, so nothing on it edits, and a link
// on it opens nothing: the trash keeps no record of the folder its links
// were written from.
import { fetchTrashFile, type Tab } from "../../core/apiClient.ts";
import { pageKind, trashedPath } from "../../core/paths.ts";
import { el } from "../../lib/dom.ts";
import { createInlineError } from "../../lib/inlineError.ts";
import { createPage, loadPage, type PageSource, releasePage } from "../../notePreview.ts";
import type { EditorPane, EditorPaneDescriptor, PaneGroup } from "../../services/editorPanes.ts";

export type TrashPaneDeps = Omit<PageSource, "loadFile" | "openPath">;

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

  function clear(): void {
    if (page) releasePage(page);
    page = undefined;
    element.replaceChildren();
  }

  return {
    kind: "trash",
    element,
    async setInput(tab: Tab, ctx) {
      if (tab.kind !== "trash") throw new Error(`the trash pane can't show a "${tab.kind}" tab`);
      clear();
      const kind = pageKind(tab.name);
      if (kind === undefined) {
        const line = el("div", "editor-reading-content");
        line.append(createInlineError({ message: "Only a note, a Table or a screenplay shows from the trash" }));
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
    dispose: clear,
  };
}
