// An app on the rail for one kind of document: its own sections for the one on
// screen, over the space's edited last, which are all it shows with none on
// screen. That one is the focused group's, or the other group's while the
// focused one shows something else.
import { type Tab, tabPath } from "../core/apiClient.ts";
import type { EntryGlyph } from "../core/paths.ts";
import * as workspace from "../core/workspace.ts";
import { createButton, el } from "../lib/dom.ts";
import { Emitter } from "../lib/emitter.ts";
import { takeDrops } from "../lib/folderCrumbs.ts";
import { createSection } from "../lib/section.ts";
import type { RecentFile, RecentFiles, RecentFilesDeps, RecentState } from "./recentFiles.ts";
import type { Setting } from "./settings.ts";
import type { RegisteredApp, SidebarApp, SidebarViewsService } from "./sidebarViews.ts";
import type { Tabs } from "./tabs.ts";

export interface DocumentAppDeps {
  tabs: Pick<Tabs, "onActivate" | "onGroupClosed" | "openSpacePath">;
  // Says when the view shows and hides, the whole sidebar included.
  sidebar: Pick<SidebarViewsService, "subscribe">;
}

/** What the app hands its list of the documents edited last. */
export interface RecentListHost extends Pick<RecentFilesDeps<RecentFile>, "open" | "isShowing" | "onState"> {
  /** Whether a document shows in either group. */
  isOnScreen(path: string): boolean;
}

export interface DocumentAppSpec<D extends { readonly path: string }> {
  id: string;
  label: string;
  icon: string;
  className: string;
  /** The tabs its documents show in. */
  kind: Tab["kind"];
  /** The one on screen, once it has opened. */
  document: { subscribe(listener: (document: D | undefined) => void): () => void };
  rail: Omit<SidebarApp, "onScreen">;
  /** The app's own, over the recent ones. Which of them show is its to say. */
  sections: readonly HTMLElement[];
  onDocument(document: D | undefined): void;
  onShowing(showing: boolean): void;
  /** The button that makes a document, with its icon, and what a drag may
   * drop on it. */
  create: {
    label: string;
    glyph: EntryGlyph;
    run(): void;
    drops?: { over(event: DragEvent): void; land(event: DragEvent): void };
  };
  recent: {
    title: string;
    /** Its fold with none on screen, and the one under a document. */
    open: Setting<boolean>;
    underOpen: Setting<boolean>;
    none: string;
    failed: string;
    list(host: RecentListHost): RecentFiles;
  };
}

export interface DocumentApp extends RegisteredApp {
  /** A file of the space came, went or was saved. */
  noteSpaceChanged(): void;
  /** The launch has shown its tabs: a document that hasn't opened by now
   * doesn't count as on screen until it does. */
  noteLaunched(): void;
}

export function createDocumentApp<D extends { readonly path: string }>(
  spec: DocumentAppSpec<D>,
  { tabs, sidebar }: DocumentAppDeps,
): DocumentApp {
  const { create, recent } = spec;
  let current: D | undefined;
  let showing = false;
  // Until the first document has opened, a tab shows something else or the
  // launch is over: a launch on one starts on this app, with nothing in it
  // before its own sections.
  const launching = new Emitter(true);
  function endLaunch(): void {
    if (!launching.get()) return;
    launching.set(false);
    arrange();
  }

  // Read from the tabs, so the rail is right before any pane has opened.
  const pathsShowing = () =>
    workspace.groups().flatMap((group) => {
      const tab = workspace.activeTabOf(group);
      return tab?.kind === spec.kind ? (tabPath(tab) ?? []) : [];
    });

  // ---- Recent ----

  const recentBody = el("div", "document-app-recent");
  const message = el("p", "section-message");
  let state: RecentState;
  const recentOpen = () => (current ? recent.underOpen : recent.open);
  const list = recent.list({
    open: (path, place) => void tabs.openSpacePath(path, { place }),
    isShowing: () => showing && recentOpen().get(),
    isOnScreen: (path) => pathsShowing().includes(path),
    onState(next) {
      state = next;
      arrange();
    },
  });
  recentBody.append(message, list.element);
  const recentSection = createSection({
    title: recent.title,
    glyph: "clock",
    body: recentBody,
    open: { get: () => recentOpen().get(), set: (open) => recentOpen().set(open) },
    onToggle: read,
  });

  // Folded under an open document, the list is not read: each read walks the
  // whole space, and every save of the document would ask for one.
  const reads = () => showing && (!current || recentOpen().get());

  function read(): void {
    if (!reads()) return;
    list.writeTimes();
    list.refresh();
  }

  // ---- The panel ----

  const panel = el("section", `sidebar-panel document-app ${spec.className}`);
  panel.hidden = true;
  const sections = el("div", "document-app-sections scroll-end-fade");
  const createOver = newButton();
  createOver.classList.add("document-app-new");
  sections.append(createOver, ...spec.sections, recentSection.element);
  const empty = el("div", "sidebar-panel-empty");
  empty.append(el("p", undefined, recent.none), newButton());
  panel.append(el("h2", "sidebar-title", spec.label), sections, empty);

  function newButton(): HTMLButtonElement {
    const button = createButton(create.label, { glyph: create.glyph });
    button.addEventListener("click", () => create.run());
    if (create.drops) takeDrops(button, create.drops.over, create.drops.land);
    return button;
  }

  // With none on screen, neither the list nor its empty state shows before the
  // first read ends.
  function arrange(): void {
    const lists = state === "listed" || state === "failed";
    createOver.hidden = current !== undefined || !lists;
    recentSection.element.hidden = !current && !lists;
    message.hidden = state !== "failed" && state !== "empty";
    message.textContent = state === "empty" ? recent.none : recent.failed;
    empty.hidden = current !== undefined || state !== "empty";
    sections.hidden = !empty.hidden;
    if (launching.get() && !current && pathsShowing().length > 0) sections.hidden = empty.hidden = true;
  }

  spec.document.subscribe((next) => {
    const was = current;
    current = next;
    if (next) endLaunch();
    spec.onDocument(next);
    recentSection.refresh();
    arrange();
    list.follow(next?.path);
    if (was && !next) read();
  });
  sidebar.subscribe(({ activeId, hidden }) => {
    const now = activeId === spec.id && !hidden;
    if (now === showing) return;
    showing = now;
    spec.onShowing(now);
    read();
  });
  tabs.onActivate(() => {
    if (pathsShowing().length === 0) endLaunch();
  });

  // A document counts once it has opened, not as its tab is picked: the rail
  // would come here first, and show the recent ones until its sections arrive.
  const onScreen: SidebarApp["onScreen"] = {
    get: () => pathsShowing().length > 0 && (current !== undefined || launching.get()),
    onChange(listener) {
      const offs = [
        tabs.onActivate(listener),
        tabs.onGroupClosed(listener),
        spec.document.subscribe(() => listener()),
        launching.subscribe(() => listener()),
      ];
      return () => {
        for (const off of offs) off();
      };
    },
  };
  // One leaving the group beside is no change of the document read here.
  onScreen.onChange(() => list.follow(current?.path));

  return {
    id: spec.id,
    label: spec.label,
    icon: spec.icon,
    panel,
    app: { ...spec.rail, onScreen },
    noteSpaceChanged() {
      if (reads()) list.refresh();
    },
    noteLaunched: endLaunch,
  };
}
