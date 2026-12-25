// The right sidebar: its width drag, its header toggle, and the inspector
// (Controls pinned first, then Tools, Links, Properties, the tabs modules
// contribute and Info in the order the user gives them, tabbed in the app
// header) over the assistant chat. A plain visibility toggle, unlike the
// sidebar's: no rail views compete for it.
//
// Following the active tab changes the inspector's view only to bring up
// Controls for a document that has them, and to leave it after. Any other
// switch the user did not ask for moves the ground under them: only an
// explicit reveal makes one, such as Add property or a toolkit run's result.
import {
  type FileInfoResponse,
  getFileInfo,
  getFileSha256,
  isCarriedTab,
  type Tab,
  tabPath,
} from "../core/apiClient.ts";
import { fileTypeText, isForeignRootTab } from "../core/paths.ts";
import { fileTypeAt, folderTotalsAt } from "../core/spaceTree.ts";
import { dateTimeLabel } from "../lib/dateText.ts";
import {
  appendCodeRow,
  appendMetaRow,
  appendSystemFolderRow,
  createInspectorSection,
  formatFileSize,
  iconButton,
  must,
  showSystemFolder,
} from "../lib/dom.ts";
import { pixelToken, wirePanelResize } from "../lib/panelResize.ts";
import { mergeOrder, sameOrder } from "../lib/savedOrder.ts";
import { createTabDrag, type TabDragStrip } from "../lib/tabDrag.ts";
import type { CommandRegistry } from "../services/commands.ts";
import type { EditorPane } from "../services/editorPanes.ts";
import { type InspectorTab, type InspectorTabsService, inspectorTabs } from "../services/inspectorTabs.ts";
import { currentPlatform, type KeybindingRegistry } from "../services/keybindings.ts";
import { COMMAND_PALETTE, type ContextMenuService, type MenuRegistry } from "../services/menus.ts";
import type { Setting } from "../services/settings.ts";

export type InspectorView = "controls" | "info" | "links" | "properties" | "tools";

const VIEWS: readonly InspectorView[] = ["controls", "tools", "links", "properties", "info"];

// First whatever order is saved, shown only while the focused document has
// controls, and never remembered as the pick: following the focus selects it.
const PINNED = "controls";

export interface InspectorDeps {
  fileInfo(path: string): Promise<FileInfoResponse>;
  // The server's streamed digest of the whole file, as lowercase hex.
  fileSha256(path: string, signal: AbortSignal): Promise<string>;
  // What a folder holds, all the way down, in its tree row's words:
  // undefined where the tree counts nothing.
  folderTotals(path: string): string | undefined;
  // The tab the user last picked, by id; never Controls.
  view: Setting<string>;
  collapsed: Setting<boolean>;
  // Whether the thread below is folded, which gives the inspector its room.
  threadCollapsed: Setting<boolean>;
  // The tabs' order as the user left it, by id; empty for the default.
  order: Setting<readonly string[]>;
  // Where the inspector/chat split was left, as the inspector's height.
  height: Setting<number | undefined>;
  // Un-hides the whole right sidebar, for a reveal.
  showRightSidebar(): void;
  // The tabs modules contribute, drawn by default before Info.
  contributed: InspectorTabsService;
  // For Reset Tab Order, on a right-click on the strip.
  contextMenu: Pick<ContextMenuService, "open">;
}

export interface Inspector {
  // The active tab changed: redraw the facts for it.
  setTab(tab: Tab): void;
  // The editor group mounted a different pane, or none.
  setPane(pane: EditorPane | undefined): void;
  // `path` changed on disk — a save, a publish. Re-reads its facts if it is
  // the one showing.
  refreshFacts(path: string): void;
  // The space's files changed: an open folder's count is taken again.
  noteSpaceChanged(): void;
  // Shows the right sidebar, unfolds the inspector and selects `view`.
  show(view: InspectorView): void;
}

export function createInspector(deps: InspectorDeps): Inspector {
  const column = must<HTMLElement>("#right-sidebar");
  const container = must<HTMLElement>("#right-sidebar-inspector");
  // Every tab in the strip's order: the bar steps along it by index.
  let order: string[] = [...VIEWS];
  const tabs: Record<string, HTMLButtonElement> = {
    controls: must("#inspector-tab-controls"),
    info: must("#inspector-tab-info"),
    links: must("#inspector-tab-links"),
    properties: must("#inspector-tab-properties"),
    tools: must("#inspector-tab-tools"),
  };
  const panels: Record<string, HTMLElement> = {
    controls: must("#inspector-controls", container),
    info: must("#inspector-info", container),
    links: must("#inspector-links", container),
    properties: must("#inspector-properties", container),
    tools: must("#inspector-tools", container),
  };
  // Where the mounted pane's own section goes, after the file facts.
  const paneSlot = must<HTMLElement>("#inspector-pane-slot", container);
  // Where the mounted pane's links go.
  const linksSlot = must<HTMLElement>("#inspector-links-slot", container);
  // Where the mounted pane's properties go.
  const propertiesSlot = must<HTMLElement>("#inspector-properties-slot", container);
  // Where the mounted pane's controls go.
  const controlsSlot = must<HTMLElement>("#inspector-controls-slot", container);
  // Where the mounted pane's jobs go, in the Tools tab.
  const toolsSlot = must<HTMLElement>("#inspector-tools-slot", container);
  // The gap between the inspector and the chat, which drags the split.
  const resizeHandle = must<HTMLElement>("#right-sidebar-split-handle");

  const strip = must<HTMLElement>("#inspector-tabs");
  const contributed = new Map<string, InspectorTab>();
  const remembered = deps.view.get();
  // The user's pick, which the selection returns to as Controls goes.
  let picked: string = VIEWS.find((each) => each === remembered && each !== PINNED) ?? "info";
  let view = picked;
  let collapsed = deps.collapsed.get();
  // A contributed tab left selected last time can register after the
  // inspector is built; it takes the selection back when it arrives, unless
  // a tab was picked meanwhile.
  let awaited = VIEWS.some((each) => each === remembered) ? undefined : remembered || undefined;

  // One bar for all the tabs, stepped onto the selected one so a switch
  // slides it there, as the rail's does. .animated waits for the first pick,
  // or launching would slide it onto the restored tab. Folded, no tab is
  // selected and the bar hides, so unfolding shows it in place.
  const bar = document.createElement("div");
  bar.className = "rail-indicator";
  bar.setAttribute("aria-hidden", "true");
  must<HTMLElement>("#inspector-tabs").prepend(bar);
  place();

  function apply(): void {
    for (const each of order) {
      const selected = each === view && !collapsed;
      tabs[each].setAttribute("aria-selected", String(selected));
      tabs[each].classList.toggle("active", selected); // .rail-icon's selected look
      const shown = !panels[each].hidden;
      panels[each].hidden = !selected;
      const tab = contributed.get(each);
      if (tab && shown !== selected) (selected ? tab.onShow : tab.onHide)?.();
    }
    bar.hidden = collapsed;
    const visible = order.filter((each) => !tabs[each].hidden);
    bar.style.transform = `translateX(${visible.indexOf(view) * 100}%)`;
    container.classList.toggle("collapsed", collapsed);
    container.classList.toggle("fills", deps.threadCollapsed.get());
    resizeHandle.hidden = collapsed;
    resizeHandle.toggleAttribute("inert", deps.threadCollapsed.get());
  }

  // For a change that moves the selected tab itself: sliding after it, the
  // bar would read as a second move.
  function jumpBar(): void {
    for (const slide of bar.getAnimations?.() ?? []) slide.finish();
  }

  function select(next: string, fold: boolean): void {
    view = next;
    if (next !== PINNED) {
      picked = next;
      deps.view.set(next);
    }
    collapsed = fold;
    awaited = undefined;
    deps.collapsed.set(collapsed);
    if (collapsed && deps.threadCollapsed.get()) deps.threadCollapsed.set(false);
    bar.classList.add("animated");
    apply();
  }

  for (const each of VIEWS) {
    tabs[each].addEventListener("click", () => select(each, each === view && !collapsed));
  }

  // ---- The tabs' order ----

  // Until the user moves a tab: the inspector's own, with the contributed
  // ones before Info in registration order.
  function defaultOrder(): string[] {
    return ["tools", "links", "properties", ...contributed.keys(), "info"];
  }

  // The tabs the user can move, in the strip's order: all but the pinned one.
  const movable = () => order.filter((each) => each !== PINNED);

  // A tab the saved order lacks goes after the tab it follows by default.
  function place(): void {
    const saved = [...new Set(deps.order.get())].filter((id) => Object.hasOwn(tabs, id) && id !== PINNED);
    order = [PINNED, ...mergeOrder(saved, defaultOrder())];
    strip.append(...order.map((id) => tabs[id]));
  }

  // The saved order keeps the places of tabs not registered now.
  function arrange(next: readonly string[]): void {
    deps.order.set(next.length ? mergeOrder(next, deps.order.get()) : []);
    place();
    apply();
    jumpBar();
  }

  function moveTab(id: string, at: number): void {
    const next = movable().filter((each) => each !== id);
    next.splice(at, 0, id);
    arrange(next);
  }

  // The tab stays in the strip however far the pointer strays: nothing else
  // takes it. A press without a drag is still the click that selects. The
  // pinned tab is no pill, so it never lifts and nothing lands before it.
  const dragStrip: TabDragStrip = {
    strip,
    pills: () =>
      [...strip.querySelectorAll<HTMLButtonElement>(":scope > .inspector-tab")].filter((pill) => pill !== tabs[PINNED]),
    indexOf: (pill) => dragStrip.pills().indexOf(pill),
    settle: () => {},
  };
  const drag = createTabDrag({
    host: strip,
    parts: { pill: "inspector-tab", gap: "inspector-tab-gap", layer: "inspector-tab-drag-layer" },
    strips: () => [dragStrip],
    staysInRow: true,
    onDrop: ({ index, at }) => moveTab(movable()[index], at),
  });

  // Mod+Alt+arrows are the app's Back and Forward, so they pass through.
  // At either end, and on the pinned tab, the key is still taken, or the
  // browser's Back would run.
  strip.addEventListener("keydown", (event) => {
    const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    if (!step || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const id = order.find((each) => tabs[each] === event.target);
    if (id === undefined) return;
    event.preventDefault();
    const list = movable();
    const at = list.indexOf(id) + step;
    if (id === PINNED || at < 0 || at >= list.length) return;
    moveTab(id, at);
    tabs[id].focus();
  });

  strip.addEventListener("contextmenu", (event) => {
    if (sameOrder(movable(), defaultOrder())) return;
    event.preventDefault();
    deps.contextMenu.open({
      items: [{ label: "Reset Tab Order", run: () => arrange([]) }],
      at: { x: event.clientX, y: event.clientY },
      ariaLabel: "Inspector tabs",
    });
  });

  // ---- Contributed tabs ----

  // Marked up as the inspector's own tabs are, so the strip's bar, drag and
  // styles treat them alike.
  function mount(tab: InspectorTab): void {
    const button = iconButton("rail-icon inspector-tab", tab.label);
    button.id = `inspector-tab-${tab.id}`;
    button.setAttribute("role", "tab");
    button.setAttribute("aria-controls", `inspector-${tab.id}`);
    button.innerHTML = tab.icon;
    button.addEventListener("click", () => select(tab.id, tab.id === view && !collapsed));
    tab.panel.id = `inspector-${tab.id}`;
    tab.panel.classList.add("inspector-panel");
    tab.panel.setAttribute("role", "tabpanel");
    tab.panel.setAttribute("aria-labelledby", button.id);
    tab.panel.hidden = true;
    container.append(tab.panel);
    tabs[tab.id] = button;
    panels[tab.id] = tab.panel;
    contributed.set(tab.id, tab);
    if (tab.id === awaited) {
      picked = tab.id;
      if (view !== PINNED) view = tab.id;
      awaited = undefined;
    }
  }

  function unmount(id: string): void {
    tabs[id].remove();
    panels[id].remove();
    delete tabs[id];
    delete panels[id];
    if (picked === id) picked = "info";
    if (view === id) {
      contributed.get(id)?.onHide?.();
      view = picked;
    }
    contributed.delete(id);
  }

  // ---- File facts ----

  // Untitled, ahead of the titled sections a pane adds.
  const facts = createInspectorSection();
  facts.section.classList.add("inspector-facts");
  panels.info.prepend(facts.section);
  const empty = document.createElement("p");
  empty.className = "inspector-empty";
  empty.textContent = "No file open.";
  panels.info.prepend(empty);

  let factsPath: string | undefined;
  let factsToken = 0;
  let entryName: HTMLElement | undefined;
  let systemFolder: HTMLElement | undefined;
  let size: HTMLElement | undefined;
  let contains: HTMLElement | undefined;
  let modified: HTMLElement | undefined;
  let sha256: HTMLElement | undefined;

  // A digest reads the entire file. One request covers a visible visit to
  // Info, until a write changes the file or the row goes out of view.
  let digest: AbortController | undefined;
  function cancelDigest(): void {
    digest?.abort();
    digest = undefined;
  }

  function showDigest(): void {
    if (!sha256 || factsPath === undefined || column.hidden || panels.info.hidden) {
      cancelDigest();
      if (sha256) sha256.textContent = "…";
      return;
    }
    if (digest) return;
    digest = new AbortController();
    const { signal } = digest;
    const row = sha256;
    const show = (value: string) => {
      if (!signal.aborted) row.textContent = value;
    };
    deps.fileSha256(factsPath, signal).then(show, () => show("Unknown"));
  }

  const visibility = new MutationObserver(showDigest);
  for (const part of [column, panels.info]) visibility.observe(part, { attributeFilter: ["hidden"] });

  // Counted from the tree the app holds, not read with the other facts, so
  // it never disagrees with the folder's tree row; hidden while that counts
  // nothing.
  function countContents(): void {
    const row = contains?.parentElement;
    if (!contains || !row || factsPath === undefined) return;
    const totals = deps.folderTotals(factsPath);
    row.hidden = totals === undefined;
    contains.textContent = totals ?? "";
  }

  // Leaves the rows as they are while the lookups run, so a refresh after a
  // save changes a value in place instead of blinking it back to "…".
  function fillFacts(path: string): void {
    const token = ++factsToken;
    const current = () => token === factsToken;
    deps.fileInfo(path).then(
      (info) => {
        if (!current()) return;
        if (entryName) entryName.textContent = info.name;
        if (systemFolder && info.systemFolder !== undefined) {
          showSystemFolder(systemFolder, info.systemFolder);
        } else {
          systemFolder?.parentElement?.remove();
        }
        if (size) size.textContent = formatFileSize(info.size);
        if (modified) modified.textContent = dateTimeLabel(info.modified);
      },
      () => {
        if (!current()) return;
        if (entryName) entryName.textContent = "Unknown";
        if (systemFolder) systemFolder.textContent = "Unknown";
        if (size) size.textContent = "Unknown";
        if (modified) modified.textContent = "Unknown";
      },
    );
  }

  // ---- Links ----

  // Said by the inspector only when the pane lists no links of its own; a
  // pane that does says when its document links nowhere.
  const linksEmpty = document.createElement("p");
  linksEmpty.className = "inspector-empty";
  panels.links.prepend(linksEmpty);
  let paneLinks: HTMLElement | undefined;

  function applyLinksEmpty(): void {
    linksEmpty.hidden = paneLinks !== undefined;
    linksEmpty.textContent =
      factsPath === undefined ? "No file open." : "Links are listed for notes, screenplays and canvases.";
  }
  applyLinksEmpty();

  // ---- Properties ----

  // Shown until the mounted pane shows properties, which the stylesheet
  // decides: the pane hides its own element for a document that can keep none.
  const propertiesEmpty = document.createElement("p");
  propertiesEmpty.className = "inspector-empty";
  panels.properties.prepend(propertiesEmpty);
  let paneProperties: HTMLElement | undefined;

  function applyPropertiesEmpty(): void {
    propertiesEmpty.textContent =
      factsPath === undefined ? "No file open." : "Properties are kept for notes, Tables, Flows and Classes.";
  }
  applyPropertiesEmpty();

  // ---- Controls ----

  let paneControls: HTMLElement | undefined;
  // The focused tab, and whether it changed since Controls last followed it.
  let focusedTab: Tab | undefined;
  let focusMoved = false;

  // ---- Empty tabs ----

  // A tab dims while its panel has nothing to show, and stays clickable. Each
  // part says so on its own element — `hidden`, or `data-empty` — and only
  // the mounted pane's parts are watched, so a pane in an unfocused group
  // never reaches the tabs. Info always has the file's facts.
  const toolsParts = [must<HTMLElement>("#context-panel", container), must<HTMLElement>("#button-list", container)];
  let paneTools: HTMLElement | undefined;
  const shows = (part: HTMLElement | undefined) =>
    part !== undefined && !part.hidden && !part.hasAttribute("data-empty");

  function applyEmptyTabs(): void {
    const open = factsPath !== undefined;
    const shown: Record<Exclude<InspectorView, typeof PINNED>, boolean> = {
      tools: open && (toolsParts.some(shows) || shows(paneTools)),
      links: open && shows(paneLinks),
      properties: open && shows(paneProperties),
      info: open,
    };
    for (const [each, has] of Object.entries(shown)) tabs[each].classList.toggle("empty", !has);
  }

  // Controls hides instead of dimming. The open document's work is done in
  // it, so it is selected whenever its controls appear or a document with
  // controls takes the focus, and the user's pick comes back once they go.
  function followControls(): void {
    const has = factsPath !== undefined && shows(paneControls);
    const toggled = tabs[PINNED].hidden === has;
    const moved = focusMoved;
    focusMoved = false;
    const before = view;
    tabs[PINNED].hidden = !has;
    if (has && (toggled || moved)) view = PINNED;
    else if (!has && view === PINNED) view = picked;
    if (!toggled && view === before) return;
    apply();
    if (view === before) jumpBar();
  }

  // How many runs the Tools tab's parts say are going, a Flow's or a note's
  // toolkit's, on the tab as a rail view's count is: the badge is hidden from
  // assistive tech, and the count joins the tab's name instead.
  function applyToolsBadge(): void {
    const running = [paneTools, ...toolsParts].reduce(
      (sum, part) => sum + Number(part?.getAttribute("data-running") ?? 0),
      0,
    );
    const tab = tabs.tools;
    const detail = running > 0 ? `${running} running` : "";
    if (detail) tab.dataset.tooltip = `Tools\n${detail}`;
    else delete tab.dataset.tooltip;
    tab.setAttribute("aria-label", detail ? `Tools: ${detail}` : "Tools");
    let badge = tab.querySelector<HTMLElement>(".rail-badge");
    if (!detail) {
      badge?.remove();
      return;
    }
    if (!badge) {
      badge = document.createElement("span");
      badge.className = "count-badge rail-badge";
      badge.setAttribute("aria-hidden", "true");
      badge.append(document.createElement("span"));
      tab.append(badge);
    }
    (badge.firstElementChild as HTMLElement).textContent = String(running);
  }

  function applyParts(): void {
    applyEmptyTabs();
    applyToolsBadge();
    followControls();
  }

  const partWatcher = new MutationObserver(applyParts);
  function watchParts(): void {
    partWatcher.disconnect();
    for (const part of [...toolsParts, paneTools, paneLinks, paneProperties, paneControls]) {
      if (part) {
        partWatcher.observe(part, { attributes: true, attributeFilter: ["hidden", "data-empty", "data-running"] });
      }
    }
    applyParts();
  }
  watchParts();

  function setTab(tab: Tab): void {
    for (const each of contributed.values()) each.setTab?.(tab);
    // The bar takes the colour of the tab's stripe, from the same test, so
    // the two never disagree about where the file lives.
    bar.classList.toggle("foreign-root", isForeignRootTab(tab));
    factsToken++;
    cancelDigest();
    facts.body.replaceChildren();
    entryName = systemFolder = size = contains = modified = sha256 = undefined;
    factsPath = isCarriedTab(tab) ? undefined : tabPath(tab);
    facts.section.hidden = factsPath === undefined;
    empty.hidden = factsPath !== undefined;
    applyLinksEmpty();
    applyPropertiesEmpty();
    applyEmptyTabs();
    // Followed after this task, by when the group has mounted the tab's pane.
    // The pane mounted now may be the one being left, whose controls would
    // flash Controls up on the way out of a canvas.
    if (tab !== focusedTab) focusMoved = true;
    focusedTab = tab;
    queueMicrotask(() => {
      followControls();
      showDigest();
    });
    if (factsPath === undefined) return;

    // Name is the whole name, extension included, which the tab and the tree
    // hide unless Show extensions is on; Path is the folder holding it on
    // disk. A folder's byte count is its directory entry's, not its
    // contents', and it has no bytes of its own to hash: in Size's place it
    // says what it holds.
    const isFolder = tab.kind === "gallery";
    entryName = appendMetaRow(facts.body, "Name", "…");
    entryName.classList.add("meta-name");
    systemFolder = appendSystemFolderRow(facts.body);
    const type = isFolder ? undefined : fileTypeText(fileTypeAt(factsPath), factsPath);
    if (type) appendMetaRow(facts.body, "Type", type);
    if (isFolder) contains = appendMetaRow(facts.body, "Contains", "");
    else size = appendMetaRow(facts.body, "Size", "…");
    modified = appendMetaRow(facts.body, "Modified", "…");
    if (!isFolder) sha256 = appendCodeRow(facts.body, "SHA-256", "…");
    countContents();
    fillFacts(factsPath);
  }

  // ---- The inspector/chat split ----

  const minHeight = pixelToken("--inspector-min-height");
  const chatMinHeight = pixelToken("--right-sidebar-chat-min-height");
  const setHeight = (px: number) => container.style.setProperty("--inspector-height", `${px}px`);
  // Restored without a cap: in a shorter window the stylesheet shrinks the
  // inspector, and the chat keeps its floor.
  const savedHeight = deps.height.get();
  if (savedHeight !== undefined) setHeight(Math.max(minHeight, savedHeight));
  wirePanelResize({
    handle: resizeHandle,
    axis: "ns",
    minSize: minHeight,
    beginDrag: (event) => {
      const { top, bottom: edge } = container.getBoundingClientRect();
      const bottom = container.parentElement?.getBoundingClientRect().bottom ?? window.innerHeight;
      const max = bottom - top - resizeHandle.getBoundingClientRect().height - chatMinHeight;
      // The gap can be pressed anywhere in its height, so the edge keeps its
      // distance from the pointer instead of jumping to it.
      const grab = event.clientY - edge;
      return (moveEvent) => Math.min(max, moveEvent.clientY - grab - top);
    },
    apply: setHeight,
    commit: (px) => deps.height.set(px),
  });

  // Folding the thread or the inspector opens the other, so the column never
  // stands empty. Two windows can each save one fold: the thread's wins.
  //
  // The fold slides (web/styles/thread-fold.css), but not as it is restored,
  // nor where the inspector's own fold opens the thread, which is at once.
  // The class comes off as the slide ends: left on, the inspector would grow
  // from nothing each time the whole column shows again.
  let restored = false;
  deps.threadCollapsed.subscribe((folded) => {
    column.classList.toggle("thread-slides", restored && (folded || !collapsed));
    if (folded && collapsed) {
      collapsed = false;
      deps.collapsed.set(false);
    }
    apply();
  });
  restored = true;
  column.addEventListener("transitionend", (event) => {
    if (event.propertyName === "flex-grow") column.classList.remove("thread-slides");
  });

  // Last, so the tabs registered before the inspector mount into a strip
  // whose own state is already set up.
  deps.contributed.subscribe((list) => {
    drag.release(strip);
    for (const id of [...contributed.keys()]) if (!list.some((tab) => tab.id === id)) unmount(id);
    for (const tab of list) if (!contributed.has(tab.id)) mount(tab);
    place();
    apply();
  });

  return {
    setTab,
    setPane(pane) {
      paneSlot.replaceChildren(...(pane?.inspector ? [pane.inspector] : []));
      linksSlot.replaceChildren(...(pane?.links ? [pane.links] : []));
      propertiesSlot.replaceChildren(...(pane?.properties ? [pane.properties] : []));
      toolsSlot.replaceChildren(...(pane?.tools ? [pane.tools] : []));
      controlsSlot.replaceChildren(...(pane?.controls ? [pane.controls] : []));
      paneLinks = pane?.links;
      paneProperties = pane?.properties;
      paneTools = pane?.tools;
      paneControls = pane?.controls;
      applyLinksEmpty();
      watchParts();
    },
    refreshFacts(path) {
      if (path !== factsPath) return;
      fillFacts(path);
      cancelDigest();
      showDigest();
    },
    noteSpaceChanged: countContents,
    show(next) {
      deps.showRightSidebar();
      select(next, false);
    },
  };
}

// Named as the settings module names them: main.ts hands in the module itself.
export interface RightSidebarSettings {
  rightSidebarHidden: Setting<boolean>;
  rightSidebarWidth: Setting<number | undefined>;
  inspectorView: Setting<string>;
  inspectorCollapsed: Setting<boolean>;
  threadCollapsed: Setting<boolean>;
  inspectorTabOrder: Setting<readonly string[]>;
  inspectorHeight: Setting<number | undefined>;
}

export function wireRightSidebar(
  settings: RightSidebarSettings,
  deps: {
    commands: CommandRegistry;
    keybindings: KeybindingRegistry;
    menus: MenuRegistry;
    contextMenu: Pick<ContextMenuService, "open">;
  },
): Inspector {
  const container = must<HTMLElement>("#right-sidebar");
  const resizeHandle = must<HTMLDivElement>("#right-sidebar-resize-handle");
  const headerToggle = must<HTMLButtonElement>("#header-right-sidebar-toggle");
  // The header's share of the column: the inspector's tabs, over it.
  const headerRegion = must<HTMLElement>("#header-right-sidebar");

  // Built before the floor is read, so its contributed tabs are in the strip
  // whose width the floor follows.
  const inspector = createInspector({
    fileInfo: getFileInfo,
    fileSha256: getFileSha256,
    folderTotals: folderTotalsAt,
    view: settings.inspectorView,
    collapsed: settings.inspectorCollapsed,
    threadCollapsed: settings.threadCollapsed,
    order: settings.inspectorTabOrder,
    height: settings.inspectorHeight,
    showRightSidebar: () => setHidden(false),
    contributed: inspectorTabs,
    contextMenu: deps.contextMenu,
  });

  // The floor is --right-sidebar-min-width (web/styles/scale.css), a fixed
  // token, not the panel's own current width — measuring that would stop the
  // panel ever shrinking below its CSS default. The width goes to
  // --right-sidebar-width, not the column's own style, so the header region
  // follows it.
  //
  // It rises to the width the header region needs, its min-width: a column
  // narrower than that leaves the header's line off the column's edge. Read
  // with the region at no width, so its min-width is what lays out, and before
  // the saved state can fold it: folded, its tabs don't count. A hidden tab
  // counts too, as it can show at any time.
  const hiddenTabs = [...headerRegion.querySelectorAll<HTMLElement>(".inspector-tab[hidden]")];
  for (const tab of hiddenTabs) tab.hidden = false;
  headerRegion.style.width = "0";
  const floor = Math.max(pixelToken("--right-sidebar-min-width"), headerRegion.getBoundingClientRect().width);
  headerRegion.style.removeProperty("width");
  for (const tab of hiddenTabs) tab.hidden = true;
  const setWidth = (px: number) => document.documentElement.style.setProperty("--right-sidebar-width", `${px}px`);
  // Restored after the sidebar, so the editor's left edge already sits where
  // the sidebar's restored width put it. A width saved in a wider window gives
  // way to both until the editor keeps its minimum. The stylesheet's default
  // gives way to the floor.
  const saved = settings.rightSidebarWidth.get();
  if (saved !== undefined) {
    const editorLeft = must<HTMLElement>("#editor").getBoundingClientRect().left;
    const room = window.innerWidth - editorLeft - pixelToken("--editor-group-min-width");
    setWidth(Math.max(floor, Math.min(saved, room)));
  } else if (pixelToken("--right-sidebar-width") < floor) {
    setWidth(floor);
  }
  // A width the drag hands back while the column is hidden, put on as it
  // next opens: put on at once, it would jump the slide-out still under way.
  let reopenWidth: number | undefined;
  wirePanelResize({
    handle: resizeHandle,
    axis: "ew",
    minSize: floor,
    beginDrag: () => (moveEvent) => window.innerWidth - moveEvent.clientX,
    apply: (px) => {
      if (container.hidden) reopenWidth = px;
      else setWidth(px);
    },
    commit: (px) => settings.rightSidebarWidth.set(px),
    hide: {
      isHidden: () => Boolean(container.hidden),
      setHidden,
      size: () => pixelToken("--right-sidebar-width"),
    },
  });

  // .animated carries the open/close slide's transitions, and only a toggle
  // adds it: on the state restored at startup it would slide the column into
  // place on every launch.
  function setHidden(hidden: boolean, animate = true): void {
    if (animate) {
      container.classList.add("animated");
      headerRegion.classList.add("animated");
    }
    if (!hidden && reopenWidth !== undefined) {
      setWidth(reopenWidth);
      reopenWidth = undefined;
    }
    container.hidden = hidden;
    resizeHandle.hidden = hidden;
    headerRegion.classList.toggle("collapsed", hidden);
    headerToggle.setAttribute("aria-pressed", String(!hidden));
    settings.rightSidebarHidden.set(hidden);
  }
  headerToggle.addEventListener("click", () => setHidden(!container.hidden));
  setHidden(settings.rightSidebarHidden.get(), false);

  // The header toggle as a command, for the palette, a key and the menu bar.
  deps.commands.register({
    id: "rightSidebar.toggle",
    label: "Toggle Right Sidebar",
    run: () => setHidden(!container.hidden),
  });
  deps.menus.register(COMMAND_PALETTE, [{ command: "rightSidebar.toggle" }]);
  if (currentPlatform() === "mac") deps.keybindings.register({ key: "Alt+Meta+B", command: "rightSidebar.toggle" });

  return inspector;
}
