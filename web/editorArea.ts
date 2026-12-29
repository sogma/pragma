// The editor region (docs/architecture.md, Workspace and UI ownership): its groups side by side,
// each a strip in the app header, a host for one pane, and its own chrome,
// title bar and status bar. Composed here, outside view/, because those are
// separate views that may not import one another.
//
// Which group has focus is the tab session's; a press or focus inside a
// group's frame or strip is what moves it, so a toolbar or pill in the other
// group retargets every command before its own click runs.
import { foldedRanges, unfoldEffect, unfoldAll as unfoldView } from "@codemirror/language";
import type { StateEffect } from "@codemirror/state";
import { isSkillAddress, isSpaceSkillAddress, isUserSkillAddress } from "../src/protocol/agentsAddress.ts";
import type { ProposedFileEdit, RecentEntry } from "../src/protocol/api.ts";
import { isNamed } from "../src/protocol/entryName.ts";
import { basenameOf, dirnameOf, parseRootedPath } from "../src/protocol/rootedPath.ts";
import { isAppletFile, isFlowFile, isMarkdownFile } from "../src/protocol/types.ts";
import { type FileResponse, isCarriedTab, putFile, type Tab, tabCopyKey, tabPath } from "./core/apiClient.ts";
import type { PaneSelection } from "./core/chatContext.ts";
import { onDocumentLocks } from "./core/documentLocks.ts";
import { onLibraryNames } from "./core/libraries.ts";
import {
  displayName,
  extensionOf,
  isReadOnlyTab,
  OPEN_IN_NEW_TAB,
  pendingFileType,
  removalLabel,
  trashedPath,
} from "./core/paths.ts";
import * as spaceTree from "./core/spaceTree.ts";
import { scopeOfTab } from "./core/tabContext.ts";
import type { Direction } from "./core/tabHistory.ts";
import type { EditorGroup } from "./core/workspace.ts";
import * as workspace from "./core/workspace.ts";
import type { ProposalLines, ProposalOutcome } from "./editProposal.ts";
import { PREVIEW_PAGE_MENU } from "./filePreview.ts";
import { registerFlowKeys } from "./flow/flowKeys.ts";
import type { OpenFlow } from "./flow/flowReader.ts";
import type { FlowView } from "./flow/xyflowAdapter.ts";
import { GRAPH_NODE_MENU } from "./graph/graphView.ts";
import { type AwayFade, createAwayFade } from "./lib/awayFade.ts";
import type { OpenCanvas } from "./lib/canvasReader.ts";
import { copyPathItem } from "./lib/copyPath.ts";
import { ROW_MENU } from "./lib/dataGrid.ts";
import { DisposableStore, listen } from "./lib/disposable.ts";
import { EMBEDDED_IMAGE_MENU } from "./lib/embeddedImageMenu.ts";
import { Emitter } from "./lib/emitter.ts";
import { CLEAR_CHIP, chipClearOf, chipRemoveOf, FILE_CHIP_MENU, REMOVE_CHIP } from "./lib/fileChip.ts";
import { flash } from "./lib/flash.ts";
import { createPlaceholder, createTitle, type NamingSurface } from "./lib/inlineEdit.ts";
import { LINKED_FILE_MENU, LINKED_FROM_MENU, LINKED_NAME_MENU } from "./lib/linkMenus.ts";
import { LINKS_POPOVER_MENU } from "./lib/linksPopover.ts";
import { NEW_TAB_CLICKS, NEW_TAB_CLICKS_WHERE_CLICK_DOES, SIDE_CLICKS } from "./lib/openPlace.ts";
import { pixelToken, wirePanelResize } from "./lib/panelResize.ts";
import { createTabDrag, type TabDragStrip } from "./lib/tabDrag.ts";
import { PREVIEW_OPEN_MENU } from "./notePreview.ts";
import { ROW_CARD_MENU } from "./rowCard.ts";
import { createScrollSync } from "./scrollSync.ts";
import { restoreCanvasVersion, withCanvasRelease } from "./services/canvasSave.ts";
import type { CommandContext, CommandRegistry } from "./services/commands.ts";
import { type DialogService, dialogsOver } from "./services/dialog.ts";
import type { EditorPane, EditorPaneRegistry, PaneGroup } from "./services/editorPanes.ts";
import type { FileNotices } from "./services/fileNotices.ts";
import type { FileWork } from "./services/fileWork.ts";
import type { FormatRegistry } from "./services/formats.ts";
import type { KeybindingRegistry } from "./services/keybindings.ts";
import { COMMAND_PALETTE, type MenuItem, type MenuRegistry } from "./services/menus.ts";
import { saveFrameMenuItem } from "./services/saveFrame.ts";
import { SaveCancelled, type SaveQueue } from "./services/saveQueue.ts";
import { formatColumn, type Setting } from "./services/settings.ts";
import { createStagePreview, type StagePreview } from "./services/stagePreview.ts";
import { inOneGroupOnly, type Tabs } from "./services/tabs.ts";
import { channelsMenuItem, guidesMenuItem, lutsMenuItem, MEDIA_MENU, TRASH_MEDIA_MENU } from "./services/videoMenu.ts";
import { bindingIn } from "./toolkitTargets.ts";
import { CHAT_LINK_MENU } from "./view/chat.ts";
import type { ContextMenu } from "./view/contextMenu.ts";
import { createEditorChrome, type EditorChrome, registerEditorChromeCommands } from "./view/editorChrome.ts";
import { createEditorGroupView, type EditorGroupView, pillContent } from "./view/editorGroup.ts";
import { createEditorTitleBar } from "./view/editorTitleBar.ts";
import { type CanvasPane, isCanvasPane } from "./view/panes/canvasPane.ts";
import { type DocumentPane, type DocumentPaneKind, isDocumentPane } from "./view/panes/documentPane.ts";
import { EMPTY_TAB_MENU } from "./view/panes/emptyPane.ts";
import { type FlowPane, isFlowPane } from "./view/panes/flowPane.ts";
import { isGalleryPane, treeRowTarget } from "./view/panes/galleryPane.ts";
import { lutPane } from "./view/panes/lutPane.ts";
import { trashedMediaPanes } from "./view/panes/mediaPane.ts";
import { createTrashedPdfPane } from "./view/panes/pdfPane.ts";
import { proposalPane } from "./view/panes/proposalPane.ts";
import { isTablePane, type TablePane } from "./view/panes/tablePane.ts";
import { trashPane } from "./view/panes/trashPane.ts";
import { versionPane } from "./view/panes/versionPane.ts";
import type { Inspector } from "./view/rightSidebar.ts";
import {
  type AppIndicators,
  createStatusbar,
  PATH_FOLDER_MENU,
  type Statusbar,
  type StatusbarDeps,
} from "./view/statusbar.ts";
import { installTabPreview } from "./view/tabPreview.ts";
import { TOOLKIT_FILE_MENU } from "./view/toolkitPanel.ts";

// A pane whose file's change is taken or left whole.
const drawsWhole = (pane: EditorPane): pane is FlowPane | TablePane | CanvasPane =>
  isFlowPane(pane) || isTablePane(pane) || isCanvasPane(pane);

export interface EditorAreaDeps {
  // The row the groups sit in, and the header's tab area their strips go in.
  root: HTMLElement;
  stripHost: HTMLElement;
  panes: EditorPaneRegistry;
  // Each format's actions, which the toolbar's commands run, and what draws
  // a document of its type on a tab's preview.
  formats: FormatRegistry;
  // A file as a document route reads it, for a tab's preview.
  loadFile(path: string): Promise<FileResponse>;
  saveQueue: Pick<SaveQueue, "flush" | "state" | "settledRevision">;
  commands: CommandRegistry;
  menus: MenuRegistry;
  keybindings: KeybindingRegistry;
  contextMenu: ContextMenu;
  dialog(): DialogService;
  // The save warning, which one group's status bar holds, and the active
  // sandbox, which any of them shows beside a file with a pending change.
  indicators: AppIndicators;
  // What each open file has to say for itself, each status bar counting its
  // own file's, and each pane adding its own.
  notices: Pick<FileNotices, "subscribe" | "reveal" | "begin" | "add">;
  // The work going in each file, on the bar of every group it's open in.
  fileWork: FileWork;
  // What threads have changed and nobody has kept, on each status bar's path.
  reviews: StatusbarDeps["reviews"];
  inspector: Pick<Inspector, "setPane" | "show">;
  tabs: Tabs;
  // Where the divider between two groups was left.
  split: Setting<number | undefined>;
  // Whether a name shows its extension, as a tab's rename field follows.
  showExtensions: Pick<Setting<boolean>, "get">;
  // Whether a removal goes to the Trash, which a tab's names: Move to trash
  // or Delete.
  moveToTrash: Pick<Setting<boolean>, "get">;
}

export interface EditorArea {
  /** The tab session's outlets into a group. */
  mount(group: EditorGroup, tab: Tab, prefetched?: FileResponse): Promise<void>;
  renderStrip(group: EditorGroup): void;
  /** The focused group's mounted pane, and the typed views behind it. */
  focusedPane(): EditorPane | undefined;
  focusedDocumentPane(): DocumentPane | undefined;
  /** What the focused group's pane has selected: a document's text, a Flow's
   * node, or a file the pane points at. */
  focusedSelection(): PaneSelection;
  /** Puts the keyboard in the focused group's document, as a launch does,
   * unless something already holds it or the document is read: typing into
   * an editor hidden under reading view would change text out of sight. */
  focusDocumentIfIdle(): void;
  /** Puts the focused group in Edit mode and the keyboard in its document,
   * as the reading toggle does. A read-only tab stays read. */
  editFocused(): void;
  /** Says what an action taken outside the editor did, in the focused
   * group's status bar, where nothing else on screen shows it. */
  announce(text: string): void;
  /** Lists every gallery on screen again: a library's files changed, which
   * nothing else on screen draws. */
  refreshGalleries(): void;
  /** Tells every pane on screen, in either group, that the space's files
   * changed: a gallery lists its folder again, a screenplay re-resolves its
   * names. */
  noteSpaceChanged(): void;
  /** Refreshes a gallery beside a saved Flow or a note whose properties
   * can change the local sort order. */
  noteSaved(path: string): void;
  /** Draws a proposed edit over the document it is for, in the focused group
   * when that shows it, else the other; undefined when neither does. With
   * `apply`, accepts it there at once. A Flow tells `onLines` its lines. */
  propose(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
    onLines?: (lines: ProposalLines) => void,
  ): number | undefined;
  /** Accepts or rejects what is left of the proposal drawn over `path` in
   * either group; false when neither shows one there. */
  decideProposal(path: string, accept: boolean): boolean;
  /** Shows a line of the change to the Flow or Table at `path` in the
   * group showing it; false when neither does. */
  showProposalLine(path: string, index: number, target?: string): boolean;
  /** Unfolds every open tab of one kind, notes and screenplays or Edit
   * code: the views on screen directly, every other tab through its cached
   * state. */
  unfoldAll(kind: DocumentPaneKind): void;
  /** The other group, while its active tab and `group`'s scroll as one. */
  scrollPartner(group: EditorGroup): EditorGroup | undefined;
  /** The canvas on screen, the focused group's when both show one; undefined
   * while neither does, or while one is still opening. */
  readonly canvasOnScreen: Pick<Emitter<OpenCanvas | undefined>, "get" | "subscribe">;
  /** The Flow on screen, the same way. */
  readonly flowOnScreen: Pick<Emitter<OpenFlow | undefined>, "get" | "subscribe">;
  /** What a side panel shows over the editor, every group and its tab strip,
   * in the guides and look of the context its caller names, else the focused
   * tab's. */
  readonly stagePreview: StagePreview;
}

/** Back and Forward in the focused tab, as commands. */
const GO_COMMANDS: Record<Direction, string> = { back: "editor.goBack", forward: "editor.goForward" };

// A mouse's back and forward buttons, by MouseEvent.button.
const MOUSE_GO: Record<number, Direction> = { 3: "back", 4: "forward" };
// Glyphs more than one row wears across the tab menu, the ⋮ and the link menus.
// Glyphs more than one of the tab menu's and the ⋮'s rows wear.
const BOOKMARK = "var(--icon-bookmark)";
const CLOSE = "var(--icon-x)";
const FILE_PEN = "var(--icon-file-pen)";
const FOLDER = "var(--icon-folder)";
const HISTORY = "var(--icon-history)";
const OPEN = "var(--icon-square-arrow-out)";
const TAB = "var(--icon-panel-top)";
const SIDE = "var(--icon-columns)";
const REVEAL_TEXT = "var(--icon-scan-text)";
const SPACE = "var(--icon-space)";
const LIBRARY = "var(--icon-library)";

// What a pill's menu acts on: a tab, by its place in its group.
interface TabTarget {
  groupId: string;
  index: number;
}

interface GroupParts {
  readonly element: HTMLElement;
  // Where the group's pane shows, under its strip and over its status bar.
  readonly host: HTMLElement;
  readonly view: EditorGroupView;
  readonly chrome: EditorChrome;
  readonly statusbar: Statusbar;
  readonly fade: AwayFade;
  readonly store: DisposableStore;
  // The strip as the tab drag sees it.
  readonly dragStrip: TabDragStrip;
  // What the strip was last drawn from, so a redraw that would change
  // nothing keeps its pills.
  stripShows: string | undefined;
}

// Everything a strip's pills are drawn from.
function stripContent(group: EditorGroup): string {
  return `${group.activeTabIndex}\n${group.tabs.map(pillContent).join("\n")}`;
}

/** The file a tree menu's argument names: a file row of the space's tree, a
 * site's, or a library's. Undefined for a folder or empty area, which hides
 * the item. */
// A tree row's `{ node }`, its path rooted, or `{ file }`, a rooted path
// named some other way: a link in the text or a reply, a row in Links.
function fileOf(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  if ("file" in arg && typeof arg.file === "string") return arg.file;
  if (!("node" in arg)) return undefined;
  const { node } = arg as { node?: { type: string; path: string } | null };
  return node?.type === "file" ? node.path : undefined;
}

// A Backlinks row's `{ file, target }`: the document the note links to.
function targetOf(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null || !("target" in arg)) return undefined;
  return typeof arg.target === "string" ? arg.target : undefined;
}

export function createEditorArea(deps: EditorAreaDeps): EditorArea {
  const { panes, tabs } = deps;
  const parts = new Map<string, GroupParts>();
  // Every group's hearers of what its other group shows, all told at once.
  const besideListeners = new Set<() => void>();
  const besideChanged = () => {
    for (const listener of [...besideListeners]) listener();
  };

  const isFocused = (group: EditorGroup) => group === workspace.focusedGroup();
  const isLive = (group: EditorGroup) => workspace.groupById(group.id) === group;
  const declaresStatusbar = (tab: Tab) => panes.get(tab.kind)?.chrome.statusbar ?? false;

  // The left group's share of the row. Kept and saved as a share, not px, so
  // a split left in one window keeps its proportions in another.
  let leftShare = deps.split.get() ?? 0.5;
  const divider = document.createElement("div");
  divider.className = "resize-handle ew editor-group-divider";
  // The divider's part in the header, between the two strips. The divider
  // can't reach up there itself: #editor clips what overflows it.
  const headerDivider = document.createElement("div");
  headerDivider.className = "resize-handle ew editor-group-header-divider";

  const shownParts = () => workspace.groups().flatMap((group) => parts.get(group.id) ?? []);
  // The editor group a dialog asked from `node` opens over; none for a node
  // outside every group, such as the stage preview's.
  const groupHostOf = (node: Node | undefined) =>
    node ? shownParts().find((record) => record.element.contains(node))?.element : undefined;
  const groupOfStrip = (strip: TabDragStrip) =>
    workspace.groups().find((group) => parts.get(group.id)?.dragStrip === strip);

  // A tab is picked up and carried across the strips in the header, and the
  // model moves it once it has landed: along its own strip, or into the
  // other one. Its pill goes with it, handed from view to view, so neither
  // strip redraws it when the model catches up.
  const tabDrag = createTabDrag({
    host: deps.stripHost,
    parts: { pill: "editor-tab", close: "editor-tab-close", gap: "editor-tab-gap", layer: "editor-tab-drag-layer" },
    strips: () => shownParts().map((record) => record.dragStrip),
    onPress: (strip, index) => {
      const group = groupOfStrip(strip);
      if (group) void tabs.switchTo(group.id, index);
    },
    onDrop: ({ from, index, to, at }) => {
      const source = groupOfStrip(from);
      const target = groupOfStrip(to);
      if (!source || !target) return;
      if (source === target) {
        // Counted with the moved tab in the row, as reorder takes it.
        tabs.reorder(source.id, index, at > index ? at + 1 : at);
        return;
      }
      const { tab, pill } = partsFor(source).view.detach(index);
      partsFor(target).view.attach(tab, pill, at);
      void tabs.moveToOtherGroup(source.id, index, at);
    },
  });

  // A tab whose file isn't on screen shows it while the pointer rests on its
  // pill, in the pill's own group.
  installTabPreview(deps.stripHost, {
    loadFile: deps.loadFile,
    readingResolvers: spaceTree.readingResolvers,
    formats: deps.formats,
    dialog: deps.dialog(),
    contextMenu: deps.contextMenu,
    pathNames: spaceTree.pathNames,
    areaOf: (pill) => shownParts().find((record) => record.view.strip.contains(pill))?.host,
  });

  // One for every side panel, so a second shown closes the first.
  const stagePreview = createStagePreview({
    host: deps.root,
    covers: [deps.stripHost, deps.root],
    context: () => scopeOfTab(workspace.activeTab()) ?? "",
    loadFile: deps.loadFile,
    formats: deps.formats,
    contextMenu: deps.contextMenu,
    dialog: deps.dialog(),
    openPath: (path, place) => void tabs.openSpacePath(path, { place }),
  });

  // The two tabs of a file that scrolls as one wear a mark; the pointer on
  // one side's mark lights the other side's tab and pane. The tab session
  // asks for the pair too: a note opened on one side opens on the other.
  let scrollPair: readonly DocumentPane[] = [];
  const inScrollPair = (group: EditorGroup) => {
    const pane = parts.get(group.id)?.view.activePane();
    return pane !== undefined && scrollPair.some((side) => side === pane);
  };
  const scrollSync = createScrollSync(
    () =>
      workspace.groups().flatMap((group) => {
        const pane = parts.get(group.id)?.view.activePane();
        return pane && isDocumentPane(pane) ? [pane] : [];
      }),
    (paired) => {
      scrollPair = paired;
      for (const { view } of parts.values()) {
        const pane = view.activePane();
        view.setScrollSynced(paired.some((side) => side === pane));
      }
    },
  );

  function layout(): void {
    const shown = shownParts();
    const shares = shown.length === 2 ? [leftShare, 1 - leftShare] : [1];
    shown.forEach((record, index) => {
      record.element.style.flexGrow = String(shares[index] ?? 1);
    });
    if (shown.length === 2) {
      shown[1].element.before(divider);
      shown[1].view.strip.before(headerDivider);
    } else {
      divider.remove();
      headerDivider.remove();
    }
    alignStrips();
  }

  // A strip can't take its group's share of its own row: the header's tab
  // area and the groups' row needn't share an edge, with a hidden right
  // sidebar's toggle at one end and, on macOS, the traffic lights at the
  // other. The first strip runs to its group's end, so the second starts where
  // its group does; it may shrink, but never pushes into the header's controls.
  function alignStrips(): void {
    const shown = shownParts();
    const start = deps.stripHost.getBoundingClientRect().left;
    shown.forEach((record, index) => {
      const end = index === 0 && shown.length > 1 ? record.element.getBoundingClientRect().right : undefined;
      record.view.strip.style.flex = end === undefined ? "" : `0 1 ${Math.max(0, end - start)}px`;
    });
  }
  // The tab area's own edge moves without any group resizing when the traffic
  // lights come and go with fullscreen.
  const resizes = new ResizeObserver(alignStrips);
  resizes.observe(deps.stripHost);

  // The save warning is the app's, not a file's, so one bar holds it: the
  // rightmost that shows, else the rightmost, which then shows while a save
  // is failing.
  function placeSaveWarning(): void {
    const shown = workspace.groups().filter((group) => parts.has(group.id));
    const holder = shown.findLast((group) => declaresStatusbar(workspace.activeTabOf(group))) ?? shown.at(-1);
    for (const group of shown) parts.get(group.id)?.statusbar.holdSaveWarning(group === holder);
  }

  let rowWidth = 1;
  wirePanelResize({
    handle: [divider, headerDivider],
    axis: "ew",
    minSize: pixelToken("--editor-group-min-width"),
    beginDrag: () => {
      const row = deps.root.getBoundingClientRect();
      rowWidth = row.width || 1;
      const max = row.width - pixelToken("--editor-group-min-width");
      return (moveEvent) => Math.min(max, moveEvent.clientX - row.left);
    },
    apply: (width) => {
      leftShare = Math.min(1, width / rowWidth);
      layout();
    },
    commit: () => deps.split.set(leftShare),
  });

  // Whether a page opened before is one to open again from `group`'s bar: not
  // the one it shows, nor one gone from the space since.
  const reopensIn =
    (group: EditorGroup) =>
    ({ path }: RecentEntry): boolean =>
      path !== tabCopyKey(workspace.activeTabOf(group)) && (isSkillAddress(path) || !spaceTree.listedAsGone(path));

  function createParts(group: EditorGroup): GroupParts {
    const element = document.createElement("div");
    element.className = "editor-group";
    const host = document.createElement("div");
    host.className = "editor-pane-host";
    host.id = `editor-pane-${group.id}`;
    host.setAttribute("role", "tabpanel");
    host.hidden = true;

    const chrome = createEditorChrome({
      panes,
      contextMenu: deps.contextMenu,
      titleBar: createEditorTitleBar(),
      activeTab: () => workspace.activeTabOf(group),
      activePane: () => view.activePane(),
      activeFlowView: () => flowViewOf(view.activePane()),
      readingView: () => group.readingView,
      setReadingView: (on) => tabs.setReadingView(group.id, on),
      sourceMode: () => group.sourceMode,
      setSourceMode: (on) => tabs.setSourceMode(group.id, on),
      focusEditor: () => {
        const pane = view.activePane();
        if (pane && isDocumentPane(pane)) pane.view.focus();
      },
      showRuns: () => deps.inspector.show("tools"),
      announce: (text) => statusbar.announce(text),
    });
    // A bar acts on its own group. A press in it has already focused the
    // group; focusing it here too covers a click no press came before.
    const statusbar = createStatusbar(
      {
        go: (direction) => {
          tabs.focusGroup(group.id);
          void deps.commands.run(GO_COMMANDS[direction], { tab: workspace.activeTab(), pane: focusedPane() });
        },
        shortcutFor: (direction) => deps.keybindings.labelFor(GO_COMMANDS[direction]),
        showNotices: (path, level) => deps.notices.reveal(path, level),
        openFolder: (path, place) => {
          tabs.focusGroup(group.id);
          void tabs.openFolder(path, place);
        },
        recent: () => tabs.recentEntries().filter(reopensIn(group)),
        openRecent: ({ path, type }, place) => {
          tabs.focusGroup(group.id);
          void (type === "directory" ? tabs.openFolder(path, place) : tabs.openEntry(path, { place }));
        },
        contextMenu: deps.contextMenu,
        reviews: deps.reviews,
      },
      deps.indicators,
    );
    const paneGroup: PaneGroup = {
      element,
      isReadingView: () => chrome.isReadingView(),
      // A read-only tab stays in reading view whatever the mode says, so
      // setting the mode for it would only turn reading view off for the
      // group's next file.
      leaveReadingView: () => {
        if (chrome.isReadingView() && !isReadOnlyTab(workspace.activeTabOf(group))) chrome.setMode("edit");
      },
      canLeaveReadingView: () => !isReadOnlyTab(workspace.activeTabOf(group)),
      isSourceMode: () => chrome.isSourceMode(),
      rendered: () => {
        chrome.refreshTitle();
        chrome.refreshFlowRun();
      },
      setFlowRuns: (count) => chrome.setFlowRuns(count),
      showRuns: () => deps.inspector.show("tools"),
      showInfo: () => deps.inspector.show("info"),
      showControls: () => deps.inspector.show("controls"),
      setAddPropertyAvailable: (available) => chrome.setAddPropertyAvailable(available),
      reportWordCount: (count) => statusbar.setWordCount(count),
      reportReadout: (text, action) => statusbar.setReadout(text, action),
      announce: (text) => statusbar.announce(text),
      notices: deps.notices,
      fileWork: deps.fileWork,
      placeChanged: () => tabs.placeChanged(),
      viewChanged: () => chrome.viewChanged(),
      openToSide: (path) => tabs.openBeside(path, group.id),
      besideDocument: () => {
        const other = workspace.groups().find((each) => each.id !== group.id);
        const bound = other && bindingIn(other.id, parts.get(other.id)?.view.activePane(), tabs);
        return bound && { ...bound, openToSide: (path) => tabs.openBeside(path, bound.group) };
      },
      onBesideChange: (listener) => {
        besideListeners.add(listener);
        return () => besideListeners.delete(listener);
      },
      fileRemoval: (path) => fileRemoval(path, element),
    };
    const view = createEditorGroupView({
      stripHost: deps.stripHost,
      host,
      panes,
      paneGroup,
      tabs: {
        onSwitch: (index) => void tabs.switchTo(group.id, index),
        onClose: (index) => void tabs.close(group.id, index),
        onNew: () => void tabs.openNew(group.id),
        onMenu: (index, event) => openTabMenu({ groupId: group.id, index }, event),
      },
      // What shows the pane's own sections in the inspector follows the
      // focused group's pane, not any group's.
      onPaneMounted: (pane) => {
        chrome.mountPane(pane);
        if (isFocused(group)) deps.inspector.setPane(pane);
        scrollSync.refresh();
      },
      onScrollMarkHover: (over) => {
        for (const other of parts.values()) if (other.view !== view) other.view.lightScrollPartner(over);
      },
    });
    element.append(chrome.toolbar, host, statusbar.element);
    deps.root.append(element);
    resizes.observe(element);

    const store = new DisposableStore();
    store.add(() => resizes.unobserve(element));
    store.add(statusbar);
    const fade = store.add(createAwayFade(element));
    store.add(deps.notices.subscribe(statusbar.renderNotices));
    store.add(deps.fileWork.subscribe(statusbar.renderWork));
    for (const target of [element, view.strip]) {
      store.add(listen(target, "pointerdown", () => tabs.focusGroup(group.id), { capture: true }));
      store.add(listen(target, "focusin", () => tabs.focusGroup(group.id)));
    }
    const dragStrip: TabDragStrip = {
      strip: view.strip,
      pills: () => view.pills(),
      indexOf: (pill) => view.indexOf(pill),
      settle: () => view.settle(),
    };
    return { element, host, view, chrome, statusbar, fade, store, dragStrip, stripShows: undefined };
  }

  function partsFor(group: EditorGroup): GroupParts {
    let record = parts.get(group.id);
    if (!record) {
      record = createParts(group);
      parts.set(group.id, record);
      layout();
      placeSaveWarning();
    }
    return record;
  }

  function flowViewOf(pane: EditorPane | undefined): FlowView | undefined {
    return pane && isFlowPane(pane) ? pane.flowView : undefined;
  }

  function focusedPane(): EditorPane | undefined {
    return partsFor(workspace.focusedGroup()).view.activePane();
  }

  function focusedDocumentPane(): DocumentPane | undefined {
    const pane = focusedPane();
    return pane && isDocumentPane(pane) ? pane : undefined;
  }

  // Restore lands on the file's own tab, beside the version rather than over
  // it, so the version stays to compare again. An open document takes the
  // text as one edit Undo takes back; a deleted file, or a kind with no text
  // editor, is written whole and read again.
  const writeVersion = withCanvasRelease(putFile, (options) => deps.dialog().confirm(options));
  async function restoreVersion(path: string, text: string, gone: boolean, canvasVersion?: string): Promise<void> {
    try {
      const write = () =>
        canvasVersion === undefined
          ? putFile(path, text, undefined, { source: "restored" })
          : restoreCanvasVersion(deps.saveQueue, writeVersion, { path, content: text, canvasVersion, gone });
      if (gone) await write();
      await (isSpaceSkillAddress(path) ? tabs.openSkill(path, "tab") : tabs.openEntryBeside(path));
      const pane = focusedDocumentPane();
      if (gone || (pane?.path() === path && pane.restore(text))) return;
      await write();
      await tabs.reloadPath(path);
    } catch (error) {
      if (error instanceof SaveCancelled) return;
      window.alert(error instanceof Error ? error.message : "Failed to restore this version.");
    }
  }
  panes.register(versionPane({ restore: restoreVersion }));
  panes.register(proposalPane());
  panes.register(lutPane());
  panes.register(
    trashPane({
      readingResolvers: spaceTree.readingResolvers,
      formats: deps.formats,
      dialog: deps.dialog(),
      contextMenu: deps.contextMenu,
      media: { ...trashedMediaPanes(deps.contextMenu), pdf: createTrashedPdfPane },
    }),
  );

  // The focused group's pane first, so a document open on both sides takes
  // a proposal where the user is working.
  function visiblePanes(): EditorPane[] {
    return visibleGroups().flatMap((group) => parts.get(group.id)?.view.activePane() ?? []);
  }
  function visibleGroups(): EditorGroup[] {
    return [workspace.focusedGroup(), ...workspace.groups().filter((group) => !isFocused(group))];
  }

  // The pane of a kind on screen, the focused group's before the other's. One
  // whose file is gone shows none, and doesn't hide the other group's.
  function paneOnScreen<P extends EditorPane & { path(): string | undefined }>(
    isKind: (pane: EditorPane | undefined) => pane is P,
  ) {
    for (const { id } of visibleGroups()) {
      const pane = parts.get(id)?.view.activePane();
      const path = isKind(pane) ? pane.path() : undefined;
      if (isKind(pane) && path !== undefined) return { pane, path, focus: () => tabs.focusGroup(id) };
    }
    return undefined;
  }

  const canvasOnScreen = new Emitter<OpenCanvas | undefined>(undefined);
  function followCanvas(): void {
    const shown = paneOnScreen(isCanvasPane);
    const read = shown?.pane.isOpen() ? shown.pane : undefined;
    const was = canvasOnScreen.get();
    if (shown?.path === was?.path && read?.reader === was?.reader) return;
    canvasOnScreen.set(
      shown && {
        path: shown.path,
        reader: read?.reader,
        layers: read?.layers,
        focus: shown.focus,
      },
    );
  }

  const flowOnScreen = new Emitter<OpenFlow | undefined>(undefined);
  function followFlow(): void {
    const shown = paneOnScreen(isFlowPane);
    const reader = shown?.pane.flowView.reader;
    const was = flowOnScreen.get();
    if (shown?.path === was?.path && reader === was?.reader) return;
    flowOnScreen.set(shown && reader && { path: shown.path, reader, focus: shown.focus });
  }

  function dropGroup(group: EditorGroup): void {
    const record = parts.get(group.id);
    if (!record) return;
    parts.delete(group.id);
    record.store.dispose();
    record.view.dispose();
    record.element.remove();
    layout();
    placeSaveWarning();
    scrollSync.refresh();
  }

  registerEditorChromeCommands({
    commands: deps.commands,
    keybindings: deps.keybindings,
    menus: deps.menus,
    panes,
    dialog: () => dialogsOver(deps.dialog(), partsFor(workspace.focusedGroup()).element),
    focused: () => partsFor(workspace.focusedGroup()).chrome,
    activeFlowView: () => flowViewOf(focusedPane()),
    activeDocumentPane: focusedDocumentPane,
    openAppletCode: (path) => tabs.openAppletCode(path),
    runApplet: (path) => tabs.runApplet(path),
    formats: deps.formats,
    formatColumn,
  });
  registerFlowKeys(deps.commands, deps.keybindings, () => flowViewOf(focusedPane()));

  // The keyboard goes with the split: typing lands in the new view, which is
  // the group every command now acts on.
  deps.commands.register({
    id: "editor.split",
    label: "Split Editor",
    run: async () => {
      await tabs.split();
      focusedDocumentPane()?.view.focus();
    },
  });
  deps.commands.register({
    id: "editor.focusOtherGroup",
    label: "Focus Other Side",
    when: () => workspace.groups().length > 1,
    run: () => {
      const other = workspace.groups().find((group) => !isFocused(group));
      if (other) tabs.focusGroup(other.id);
    },
  });
  deps.commands.register({
    id: "editor.open",
    label: "Open",
    when: (_, arg) => fileOf(arg) !== undefined,
    run: (_, arg) => {
      const path = fileOf(arg);
      if (path !== undefined) void tabs.openSpacePath(path);
    },
  });
  deps.commands.register({
    id: "editor.openInNewTab",
    label: OPEN_IN_NEW_TAB,
    when: (_, arg) => fileOf(arg) !== undefined,
    run: (_, arg) => {
      const path = fileOf(arg);
      if (path !== undefined) void tabs.openEntryBeside(path);
    },
  });
  deps.commands.register({
    id: "editor.openToSide",
    label: "Open to the side",
    when: (_, arg) => fileOf(arg) !== undefined,
    run: (_, arg) => {
      const path = fileOf(arg);
      if (path !== undefined) void tabs.openToSide(path);
    },
  });
  // A row or link names its Applet; the toolbar's menu and the palette name
  // none, and take the focused tab while it runs one.
  const appletOf = (context: CommandContext, arg: unknown): string | undefined => {
    const path = arg === undefined ? (context.tab.kind === "applet" ? context.tab.path : undefined) : fileOf(arg);
    return path !== undefined && isAppletFile(path) ? path : undefined;
  };
  // The note or screenplay the toolbar's menu or the palette acts on, as the
  // focused group reads it or edits it, which `reading` asks: shown in the
  // other mode on the side. A read-only file is only ever read.
  const documentIn = (context: CommandContext, arg: unknown, reading: boolean): string | undefined => {
    const { tab, pane } = context;
    if (arg !== undefined || tab.kind !== "document" || isReadOnlyTab(tab)) return undefined;
    return pane && isDocumentPane(pane) && pane.isReading() === reading ? tab.path : undefined;
  };
  // The keyboard goes to whichever side edits: reading on the side leaves it
  // in the editor, and editing on the side brings it to the new editor, with
  // the cursor at the place being read.
  async function showBeside(path: string, reading: boolean): Promise<void> {
    const from = workspace.focusedGroup();
    const place = focusedDocumentPane()?.topLine();
    await tabs.openToSide(path);
    const side = workspace.focusedGroup();
    if (side === from) return;
    partsFor(side).chrome.setMode(reading ? "read" : "edit");
    if (reading) tabs.focusGroup(from.id);
    else if (place !== undefined) focusedDocumentPane()?.scrollToLine(place, true);
    focusedDocumentPane()?.view.focus();
  }
  deps.commands.register({
    id: "editor.editToSide",
    label: "Edit on the side",
    when: (context, arg) => appletOf(context, arg) !== undefined || documentIn(context, arg, true) !== undefined,
    // The keyboard goes with the code, past the closing menu handing focus back.
    run: async (context, arg) => {
      const docPath = documentIn(context, arg, true);
      if (docPath !== undefined) return showBeside(docPath, false);
      const path = appletOf(context, arg);
      if (path === undefined) return;
      await tabs.openToSide(path, { view: "code" });
      focusedDocumentPane()?.view.focus();
    },
  });
  deps.commands.register({
    id: "editor.readToSide",
    label: "Read on the side",
    when: (context, arg) => documentIn(context, arg, false) !== undefined,
    run: (context, arg) => {
      const docPath = documentIn(context, arg, false);
      return docPath === undefined ? undefined : showBeside(docPath, true);
    },
  });
  // Reveals the focused pane's row: a right-click focused that pane's group.
  deps.commands.register({
    id: "editor.revealInLinks",
    label: "Reveal in links",
    when: (_, arg) => fileOf(arg) !== undefined && focusedDocumentPane() !== undefined,
    run: (_, arg) => {
      const path = fileOf(arg);
      const pane = focusedDocumentPane();
      if (path === undefined || !pane) return;
      deps.inspector.show("links");
      pane.revealLink(path);
      // The closing menu took focus with it; the user goes on typing.
      pane.view.focus();
    },
  });
  // From a Links row, which is the focused pane's. Reading view has no text
  // to select, so it gives way to editing; a read-only tab never can.
  deps.commands.register({
    id: "editor.revealInEditor",
    label: "Reveal in editor",
    when: (context, arg) =>
      fileOf(arg) !== undefined && focusedDocumentPane() !== undefined && !isReadOnlyTab(context.tab),
    run: (_, arg) => {
      const path = fileOf(arg);
      const pane = focusedDocumentPane();
      if (path === undefined || !pane) return;
      const { chrome } = partsFor(workspace.focusedGroup());
      if (chrome.isReadingView()) chrome.setMode("edit");
      pane.revealMention(path);
    },
  });
  // From a row in a canvas's Links: the layer using the file.
  deps.commands.register({
    id: "canvas.revealFile",
    label: "Reveal in canvas",
    when: (_, arg) => fileOf(arg) !== undefined && isCanvasPane(focusedPane()),
    run: (_, arg) => {
      const path = fileOf(arg);
      const pane = focusedPane();
      if (path !== undefined && isCanvasPane(pane)) pane.revealFile(path);
    },
  });
  // From a Backlinks row: the linking note opens in place of the document
  // that listed it, with its first mention of that document selected.
  deps.commands.register({
    id: "editor.revealLinkingMention",
    label: "Reveal in editor",
    when: (_, arg) => fileOf(arg) !== undefined && targetOf(arg) !== undefined,
    run: async (_, arg) => {
      const path = fileOf(arg);
      const target = targetOf(arg);
      if (path === undefined || target === undefined) return;
      await tabs.openSpacePath(path);
      const group = workspace.focusedGroup();
      const { chrome } = partsFor(group);
      if (chrome.isReadingView() && !isReadOnlyTab(workspace.activeTabOf(group))) chrome.setMode("edit");
      focusedDocumentPane()?.revealMention(target);
    },
  });
  // A file's or a folder's three ways to open, which every menu on a link or
  // a graph node lists alike: each command offers itself only for its own
  // kind of argument, `{ file }` or `{ folder }`.
  const opens: MenuItem[] = [
    { command: "editor.open", group: "open", glyph: OPEN },
    { command: "editor.openInNewTab", group: "open", glyph: TAB },
    { command: "editor.openToSide", group: "open", glyph: SIDE },
    { command: "gallery.openFolder", group: "open", glyph: OPEN },
    { command: "gallery.openFolderInNewTab", group: "open", glyph: TAB },
    { command: "gallery.openFolderToSide", group: "open", glyph: SIDE },
  ];
  // Where a click opens a new tab or the side, the menu names it.
  const clicking = (newTab: MenuItem["clicks"], side: MenuItem["clicks"] = SIDE_CLICKS): MenuItem[] =>
    opens.map((item) => {
      if (item.command === "editor.openInNewTab" || item.command === "gallery.openFolderInNewTab") {
        return { ...item, clicks: newTab };
      }
      const toSide = item.command === "editor.openToSide" || item.command === "gallery.openFolderToSide";
      return toSide ? { ...item, clicks: side } : item;
    });
  const linkOpens = clicking(NEW_TAB_CLICKS);
  // A screenplay's names open nothing on a click while it is edited.
  const editingScreenplay = ({ tab, pane }: CommandContext) =>
    tab.kind === "document" && tab.documentType === "screenplay" && !!pane && isDocumentPane(pane) && !pane.isReading();
  const nameClicks = (clicks: readonly string[]) => (context: CommandContext) =>
    editingScreenplay(context) ? undefined : clicks;
  deps.menus.register(LINKED_FILE_MENU, [
    ...linkOpens,
    { command: "editor.editToSide", group: "open", glyph: FILE_PEN },
    { command: "editor.revealInEditor", group: "links", glyph: REVEAL_TEXT },
    { command: "canvas.revealFile", group: "links", glyph: "var(--icon-layers)" },
  ]);
  deps.menus.register(LINKED_FROM_MENU, [
    ...linkOpens,
    { command: "editor.editToSide", group: "open", glyph: FILE_PEN },
    { command: "editor.revealLinkingMention", group: "links", glyph: REVEAL_TEXT },
  ]);
  deps.menus.register(LINKED_NAME_MENU, [
    ...clicking(nameClicks(NEW_TAB_CLICKS), nameClicks(SIDE_CLICKS)),
    { command: "editor.editToSide", group: "open", glyph: FILE_PEN },
    { command: "editor.revealInLinks", group: "links", glyph: "var(--icon-link)" },
  ]);
  deps.menus.register(CHAT_LINK_MENU, clicking(NEW_TAB_CLICKS_WHERE_CLICK_DOES));
  // A click on an embedded image opens nothing, so its menu names no clicks.
  deps.menus.register(EMBEDDED_IMAGE_MENU, opens);
  deps.menus.register(LINKS_POPOVER_MENU, linkOpens);
  deps.menus.register(TOOLKIT_FILE_MENU, linkOpens);
  deps.commands.register({
    id: CLEAR_CHIP,
    label: "Clear",
    when: (_, arg) => chipClearOf(arg) !== undefined,
    run: (_, arg) => chipClearOf(arg)?.(),
  });
  deps.commands.register({
    id: REMOVE_CHIP,
    label: "Remove",
    when: (_, arg) => chipRemoveOf(arg) !== undefined,
    run: (_, arg) => chipRemoveOf(arg)?.(),
  });
  // No chip's click opens its entry in a tab, so the menu names no clicks.
  deps.menus.register(FILE_CHIP_MENU, [
    ...opens,
    { command: "editor.editToSide", group: "open", glyph: FILE_PEN },
    { command: "space.reveal", group: "show", glyph: SPACE },
    { command: "library.reveal", group: "show", glyph: LIBRARY },
    copyPathItem({ group: "copy", icons: true }),
    { command: CLEAR_CHIP, group: "clear", glyph: CLOSE },
    { command: REMOVE_CHIP, group: "clear", glyph: CLOSE },
  ]);
  deps.menus.register(PREVIEW_OPEN_MENU, opens);
  // A shown file's bookmark, where it sits and its path, in the tab menu's
  // order.
  const previewedFileItems: MenuItem[] = [
    { command: "bookmarks.add", group: "file", glyph: BOOKMARK },
    { command: "bookmarks.edit", group: "file", glyph: BOOKMARK },
    { command: "space.reveal", group: "file", glyph: SPACE },
    { command: "library.reveal", group: "file", glyph: LIBRARY },
    copyPathItem({ group: "file", icons: true }),
  ];
  // In the file's own tab, Open and Open in new tab would leave it where it
  // is, as a group holds one tab per file, so they hide there. Open to the
  // side still shows it in the other group.
  const elsewhere = (context: CommandContext, arg: unknown) => tabPath(context.tab) !== fileOf(arg);
  deps.menus.register(MEDIA_MENU, [
    { command: "editor.open", group: "open", glyph: OPEN, when: elsewhere },
    { command: "editor.openInNewTab", group: "open", glyph: TAB, when: elsewhere },
    { command: "editor.openToSide", group: "open", glyph: SIDE },
    guidesMenuItem(),
    lutsMenuItem(),
    channelsMenuItem(),
    saveFrameMenuItem({ dialog: deps.dialog, hostOf: groupHostOf }),
    ...previewedFileItems,
  ]);
  deps.menus.register(TRASH_MEDIA_MENU, [guidesMenuItem(), lutsMenuItem(), channelsMenuItem()]);
  deps.menus.register(PREVIEW_PAGE_MENU, [
    { command: "editor.open", group: "open", glyph: OPEN },
    { command: "editor.openInNewTab", group: "open", glyph: TAB },
    { command: "editor.openToSide", group: "open", glyph: SIDE },
    ...previewedFileItems,
  ]);
  deps.menus.register(GRAPH_NODE_MENU, linkOpens);
  // A click already opens the folder in place, so the menu holds the other
  // two ways; a library's folder adds the way to it in the Libraries view.
  deps.menus.register(PATH_FOLDER_MENU, [
    { command: "gallery.openFolderInNewTab", group: "open", glyph: TAB, clicks: NEW_TAB_CLICKS },
    { command: "gallery.openFolderToSide", group: "open", glyph: SIDE, clicks: SIDE_CLICKS },
    { command: "library.reveal", group: "library", glyph: LIBRARY },
  ]);
  deps.keybindings.register({ key: "Mod+\\", command: "editor.split" });
  const runsApplet = (context: CommandContext) => context.tab.kind === "applet";
  const showsDocument = (context: CommandContext) => context.tab.kind === "document";
  deps.menus.register(COMMAND_PALETTE, [
    { command: "editor.split" },
    { command: "editor.focusOtherGroup" },
    { command: "editor.editToSide", label: "Applet: Edit on the side", when: runsApplet },
    { command: "editor.readToSide" },
    { command: "editor.editToSide", when: showsDocument },
  ]);

  // Not Alt+arrow, a browser's own: in a document CodeMirror takes it first
  // and moves the cursor, so it would never arrive here.
  for (const [direction, label, key] of [
    ["back", "Go Back", "Mod+Alt+ArrowLeft"],
    ["forward", "Go Forward", "Mod+Alt+ArrowRight"],
  ] as const) {
    const id = GO_COMMANDS[direction];
    deps.commands.register({ id, label, when: () => tabs.canGo(direction), run: () => tabs.go(direction) });
    deps.keybindings.register({ key, command: id });
    deps.menus.register(COMMAND_PALETTE, [{ command: id }]);
  }
  // The press already focused the group under the pointer. Every phase's
  // default is prevented, or a browser leaves the app for its previous page.
  for (const type of ["mousedown", "mouseup"]) {
    listen(document, type, (event) => {
      const direction = MOUSE_GO[(event as MouseEvent).button];
      if (!direction) return;
      event.preventDefault();
      if (type === "mouseup") {
        void deps.commands.run(GO_COMMANDS[direction], { tab: workspace.activeTab(), pane: focusedPane() });
      }
    });
  }

  // A gallery lists its folder from disk, and nothing watches the disk, so a
  // file added outside the app shows once the window is back in front.
  const refreshGalleries = () => {
    for (const pane of visiblePanes()) if (isGalleryPane(pane)) pane.refresh();
  };
  listen(window, "focus", refreshGalleries);
  listen(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") refreshGalleries();
  });

  // A pill's own menu acts on that tab, wherever it sits in its strip.
  const pillTab = (arg: unknown) => {
    const { groupId, index } = arg as TabTarget;
    const group = workspace.groupById(groupId);
    const tab = group?.tabs[index];
    return group && tab ? { group, tab } : undefined;
  };
  deps.commands.register({
    id: "tab.split",
    label: "Split",
    when: (_, arg) => {
      const tab = pillTab(arg)?.tab;
      return tab !== undefined && tab.kind !== "empty" && !inOneGroupOnly(tab);
    },
    run: async (_, arg) => {
      await tabs.split(arg as TabTarget);
      focusedDocumentPane()?.view.focus();
    },
  });
  deps.commands.register({
    id: "tab.moveToOtherGroup",
    label: "Move to the side",
    when: (_, arg) => {
      const pill = pillTab(arg);
      if (!pill || pill.tab.kind === "empty") return false;
      return workspace.groups().length > 1 || pill.group.tabs.length > 1;
    },
    run: (_, arg) => tabs.moveToOtherGroup((arg as TabTarget).groupId, (arg as TabTarget).index),
  });
  // A key or the palette names no pill, so Close takes the focused group's
  // active tab.
  const closeTarget = (arg: unknown): TabTarget | undefined => {
    if (arg !== undefined) return pillTab(arg) ? (arg as TabTarget) : undefined;
    const group = workspace.focusedGroup();
    return { groupId: group.id, index: group.activeTabIndex };
  };
  deps.commands.register({
    id: "tab.close",
    label: "Close",
    when: (_, arg) => closeTarget(arg) !== undefined,
    run: (_, arg) => {
      const target = closeTarget(arg);
      return target && tabs.close(target.groupId, target.index);
    },
  });
  // The strip's own +, in the focused group.
  deps.commands.register({ id: "tab.new", label: "New Tab", run: () => tabs.openNew(workspace.focusedGroup().id) });
  deps.menus.register(COMMAND_PALETTE, [{ command: "tab.close", label: "Close Tab" }, { command: "tab.new" }]);
  // A browser keeps Mod+T and Mod+W for its own tabs and never hands them to
  // the page, so only the desktop app binds them.
  if (window.pragmaElectron) {
    deps.keybindings.register({ key: "Mod+T", command: "tab.new" });
    deps.keybindings.register({ key: "Mod+W", command: "tab.close" });
  }
  deps.commands.register({
    id: "tab.closeOthers",
    label: "Close others",
    when: (_, arg) => (pillTab(arg)?.group.tabs.length ?? 0) > 1,
    run: (_, arg) => tabs.closeOthers((arg as TabTarget).groupId, (arg as TabTarget).index),
  });
  deps.commands.register({
    id: "tab.closeAll",
    label: "Close all",
    when: (_, arg) => (pillTab(arg)?.group.tabs.length ?? 0) > 1,
    run: (_, arg) => tabs.closeAll((arg as TabTarget).groupId),
  });
  // A tab's entry as its tree row has it, for Rename and Move to trash, the
  // name typed in a dialog: a pill can't hold a field, and the sidebar may be
  // hidden. A root has no name of its own to change, nor a trash.
  const rowOf = (tab: Tab, host?: HTMLElement) => {
    const path = isCarriedTab(tab) ? undefined : tabPath(tab);
    if (path === undefined || !parseRootedPath(path).path) return undefined;
    const type = tab.kind === "gallery" ? "directory" : "file";
    const entry = { name: basenameOf(path), path, type } as const;
    return { type, arg: treeRowTarget(entry, renameDialog(type, host), host) };
  };
  // The name shows as the entry's row shows it, and a hidden extension goes
  // back on. The path renamed is the one asked for, not the target's: a
  // Duplicate names its copy here.
  const renameDialog = (type: "file" | "directory", host?: HTMLElement): NamingSurface => ({
    rename(path, submit) {
      const entry = { name: basenameOf(path), type };
      const shown = displayName(entry, deps.showExtensions.get());
      const extension = shown === entry.name ? "" : extensionOf(entry.name);
      releasePill();
      void deps
        .dialog()
        .prompt({
          host,
          title: type === "directory" ? "Rename folder" : "Rename file",
          value: shown,
          submitLabel: "Rename",
          validate: (value) => (value.trim() ? undefined : "Enter a name."),
        })
        .then((value) => {
          if (value !== null) submit(value + extension);
        });
    },
    // A tab's menu creates nothing.
    create: () => undefined,
  });
  // The right-click focused the pill, and a dialog hands focus back to it,
  // ringed by Chrome after the key that closed it. The text takes it before
  // the dialog opens, or with no text on screen, nothing holds it.
  const releasePill = () => {
    const pill = document.activeElement;
    if (!(pill instanceof HTMLElement) || ![...parts.values()].some((part) => part.view.strip.contains(pill))) return;
    focusedDocumentPane()?.view.focus();
    if (document.activeElement === pill) pill.blur();
  };
  // A file as its tree row's menu acts on it, from a surface with no field to
  // type its name in.
  const fileRowTarget = (path: string, host?: HTMLElement) =>
    treeRowTarget({ name: basenameOf(path), path, type: "file" }, renameDialog("file", host), host);
  // A file's trash as its tree row's menu offers it, on its tab's menu.
  const removalCommand = (path: string, host?: HTMLElement): { command: string; arg: unknown } => ({
    command: "tree.delete",
    arg: fileRowTarget(path, host),
  });
  const removalOf = (path: string, host?: HTMLElement, icons = false): MenuItem => ({
    ...removalCommand(path, host),
    group: "trash",
    label: () => removalLabel(deps.moveToTrash.get()),
    danger: true,
    ...(icons && { glyph: "var(--icon-trash)" }),
  });
  // The same trash for a pane's own button, a Class card's. The command and
  // the tree's node are looked up at the press, as a menu looks them up when
  // it opens: a listing draws a button on every card.
  function fileRemoval(path: string, host?: HTMLElement): { label: string; run(): void } {
    return {
      label: removalLabel(deps.moveToTrash.get()),
      run: () => {
        const { command, arg } = removalCommand(path, host);
        void deps.commands.run(command, { tab: workspace.activeTab(), pane: focusedPane() }, arg);
      },
    };
  }
  // A Class row's note, on the row's right-click and its card's ⋮: Open, as
  // only the row's title opens it on a click, then its tree row's menu, the
  // one a Gallery tile shows. The ⋮ is a button's menu, so it names no click.
  const rowFileItems =
    (hints: boolean) =>
    (context: CommandContext, arg: unknown): MenuItem[] => {
      const file = fileOf(arg);
      if (file === undefined) return [];
      const target = fileRowTarget(file, groupHostOf(context.pane?.element));
      return [
        { command: "editor.open", group: "open", glyph: OPEN },
        { menu: "tree", arg: target, hints },
      ];
    };
  deps.menus.register(ROW_CARD_MENU, rowFileItems(false));
  deps.menus.register(ROW_MENU, rowFileItems(true));
  // The tab's file or folder: its name, its bookmark, where it sits, its
  // history and its path, then its trash. Both views' Reveal get it, each
  // offering itself only for what its own view lists. A folder's tab never
  // offers the folder's trash, as no key or palette entry does.
  //
  // Every row wears an icon: the tab menu and the ⋮ hold only these, the
  // Close rows and the chrome's, each with its own, so labels share an edge.
  const fileItems = (target: TabTarget): MenuItem[] => {
    const tab = pillTab(target)?.tab;
    // A user skill is edited outside Pragma, so its folder is a click away;
    // a space skill's file keeps History, as a space file does.
    if (tab?.kind === "skill") {
      return [
        isUserSkillAddress(tab.address)
          ? { command: "file.revealInFolder", arg: { file: tab.address }, group: "file", glyph: FOLDER }
          : { command: "history.reveal", arg: { file: tab.address }, group: "file", glyph: HISTORY },
        copyPathItem({ group: "file", arg: { file: tab.address }, icons: true }),
      ];
    }
    if (!tab || tab.kind === "empty" || tab.kind === "trash" || isCarriedTab(tab)) return [];
    const entry = tab.kind === "gallery" ? { folder: tab.path } : { file: tab.path };
    const group = workspace.groupById(target.groupId);
    const host = group ? partsFor(group).element : undefined;
    const row = rowOf(tab, host);
    return [
      ...(row ? [{ command: "tree.rename", arg: row.arg, group: "file", glyph: "var(--icon-text-cursor)" }] : []),
      { command: "bookmarks.add", arg: target, group: "file", glyph: BOOKMARK },
      { command: "bookmarks.edit", arg: target, group: "file", glyph: BOOKMARK },
      { command: "space.reveal", arg: entry, group: "file", glyph: SPACE },
      { command: "library.reveal", arg: entry, group: "file", glyph: LIBRARY },
      { command: "history.reveal", arg: entry, group: "file", glyph: HISTORY },
      { command: "file.revealInFolder", arg: entry, group: "file", glyph: FOLDER },
      // The space's own top has no path to copy.
      ...(tab.path ? [copyPathItem({ group: "file", arg: entry, icons: true })] : []),
      ...(row?.type === "file" ? [removalOf(tab.path, host, true)] : []),
    ];
  };
  const keepsToItsFile = (target: TabTarget): boolean => {
    const kind = pillTab(target)?.tab.kind;
    return kind === "skill" || kind === "trash";
  };
  // What the tab menu and the ⋮ share, in that order, for the tab `target`
  // names. Read on the side and Find act on the focused group's showing tab,
  // so they come only with it; the rest name the tab itself.
  //
  // A skill's tab and a trashed file's keep to their own file, never split
  // or read beside: a skill's offers Find, then Copy path.
  const sharedItems = (target: TabTarget, showing: boolean): MenuItem[] => {
    const own = keepsToItsFile(target);
    return [
      ...(own
        ? []
        : [
            { command: "tab.split", arg: target, group: "split", glyph: SIDE },
            { command: "tab.moveToOtherGroup", arg: target, group: "split", glyph: "var(--icon-arrow-right-to-line)" },
          ]),
      ...(showing && !own
        ? [
            { command: "editor.readToSide", group: "split", glyph: "var(--icon-book-open)" },
            { command: "editor.editToSide", group: "split", when: showsDocument, glyph: FILE_PEN },
          ]
        : []),
      ...(showing
        ? [
            { command: "document.find", group: "find", glyph: "var(--icon-search)" },
            { command: "document.replace", group: "find", glyph: "var(--icon-replace)" },
          ]
        : []),
      ...fileItems(target),
    ];
  };
  // An Applet's Edit on the side follows the chrome's Source mode with no line
  // between; a document's sits with Split, the other way to a side.
  deps.menus.register("editor.toolbar", () => {
    const group = workspace.focusedGroup();
    return [
      { command: "editor.editToSide", when: runsApplet, glyph: FILE_PEN },
      ...sharedItems({ groupId: group.id, index: group.activeTabIndex }, true),
    ];
  });
  // A tab's menu: its Close items, then what the ⋮ holds, whole for the tab
  // showing in the focused group, since the ⋮ acts on that tab; a right-click
  // on a pill focuses its group. A tab behind gets what names its own file.
  function openTabMenu(target: TabTarget, event: MouseEvent): void {
    const group = workspace.groupById(target.groupId);
    const showing = group === workspace.focusedGroup() && group.activeTabIndex === target.index;
    if (keepsToItsFile(target)) {
      const items: MenuItem[] = [
        { command: "tab.close", arg: target, group: "close", glyph: CLOSE },
        ...fileItems(target),
      ];
      deps.contextMenu.open({ items, at: { x: event.clientX, y: event.clientY }, ariaLabel: "Tab actions" });
      return;
    }
    const close: MenuItem[] = [
      { command: "tab.close", arg: target, group: "close", glyph: CLOSE },
      { command: "tab.closeOthers", arg: target, group: "close", glyph: "var(--icon-copy-x)" },
      { command: "tab.closeAll", arg: target, group: "close", glyph: "var(--icon-square-x)" },
    ];
    deps.contextMenu.open({
      items: showing ? close : [...close, ...sharedItems(target, false)],
      ...(showing ? { menu: "editor.toolbar" } : {}),
      at: { x: event.clientX, y: event.clientY },
      ariaLabel: "Tab actions",
    });
  }
  // An empty tab offers the tree's document creates, made at the space's
  // top (the tree's argument for the space around its rows) and
  // opened in the tab's place. The name is typed in a dialog, as a tab's
  // Rename is: an empty tab draws no entry to type it on.
  const createDialog: NamingSurface = {
    // An empty tab renames nothing.
    rename: () => undefined,
    create(pending, submit) {
      // Nothing holds focus while the name is asked for. The dialog hands it
      // back on close: to a caret in the other group, where a press doesn't
      // focus a button, which would move the open there; or to the pressed
      // button, ringed by Chrome until the new file takes its place.
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      void deps
        .dialog()
        .prompt({
          title: createTitle(pending),
          icon: { glyph: pendingFileType(pending) },
          placeholder: createPlaceholder(pending),
          submitLabel: "Create",
          validate: (value) => (value.trim() ? undefined : "Enter a name."),
        })
        .then((value) => {
          if (value !== null) submit(value);
        });
    },
  };
  const spaceTop = { node: null, naming: createDialog };
  deps.menus.register(EMPTY_TAB_MENU, [
    { command: "tree.newNote", arg: spaceTop, entryIcon: { glyph: "markdown" } },
    { command: "tree.newTable", arg: spaceTop, entryIcon: { glyph: "table" } },
    { command: "tree.newFlow", arg: spaceTop, entryIcon: { glyph: "flow" } },
    { command: "tree.newCanvas", arg: spaceTop, entryIcon: { glyph: "canvas" } },
    { command: "tree.newClass", arg: spaceTop, entryIcon: { glyph: "class" } },
  ]);

  // A group's chrome and status bar follow its own tab; the inspector's pane
  // sections follow the focused one.
  tabs.onActivate((group, tab) => {
    if (!isLive(group)) return;
    const record = partsFor(group);
    record.chrome.activate(tab);
    record.statusbar.setDeclared(declaresStatusbar(tab));
    record.statusbar.clearWordCount();
    record.fade.enable(panes.get(tab.kind)?.chrome.fadeAway ?? false);
    placeSaveWarning();
  });
  tabs.onGroupClosed(dropGroup);
  // A pane binds what its group shows only once it has opened it: an
  // activation says what is leaving, the open after it what came.
  tabs.onActivate(besideChanged);
  tabs.onGroupClosed(besideChanged);
  for (const follow of [followCanvas, followFlow]) {
    tabs.onGroupClosed(follow);
    tabs.onFocus(follow);
  }
  // A run put the file there, not the user, so its tab flashes
  // (architecture.md, Feedback and interaction).
  tabs.onOpenedBeside((group) => {
    if (!isLive(group)) return;
    const pill = partsFor(group).view.pills()[group.activeTabIndex];
    if (pill) flash(pill);
  });
  tabs.onHistoryChange(() => {
    for (const group of workspace.groups()) {
      parts.get(group.id)?.statusbar.setNavigation({
        back: tabs.canGo("back", group.id),
        forward: tabs.canGo("forward", group.id),
        recent: tabs.recentEntries().some(reopensIn(group)),
      });
    }
  });
  tabs.onFocus(() => {
    const record = partsFor(workspace.focusedGroup());
    deps.inspector.setPane(record.view.activePane());
    // Focus moved by a command or a closed group rather than by a press in
    // the group: a caret left in the other group would keep taking keys
    // that every command now sends here.
    const active = document.activeElement;
    if (!(active instanceof HTMLElement) || record.element.contains(active)) return;
    for (const other of parts.values()) {
      if (other !== record && (other.element.contains(active) || other.view.strip.contains(active))) active.blur();
    }
  });

  for (const group of workspace.groups()) partsFor(group);

  // Redrawn only when its tabs changed: a move of focus alone has nothing
  // to draw. The status bar's path follows the list rather than activation,
  // since a move re-points a tab without activating it.
  function renderStrip(group: EditorGroup): void {
    if (!isLive(group)) return;
    const record = partsFor(group);
    const shows = stripContent(group);
    if (shows !== record.stripShows) {
      // A list changed under a drag ends it first, the carried tab back in
      // its place; a drop that landed is written to the model here.
      if (!record.view.showing(group.tabs)) tabDrag.release(record.view.strip);
      record.view.renderTabs(group.tabs, group.activeTabIndex);
    }
    record.stripShows = shows;
    record.view.strip.classList.toggle("unfocused", workspace.groups().length > 1 && !isFocused(group));
    record.statusbar.setOpenPaths(group.tabs.flatMap((tab) => (isCarriedTab(tab) ? [] : (tabCopyKey(tab) ?? []))));
    const active = workspace.activeTabOf(group);
    const key = active.kind === "trash" ? trashedPath(active.name) : tabCopyKey(active);
    if (key !== undefined) record.statusbar.setPath(key);
  }

  function noteSpaceChanged(): void {
    for (const pane of visiblePanes()) pane.spaceChanged?.();
    for (const group of workspace.groups()) renderStrip(group);
  }

  // A folder's place in its parent goes by its index.md's value. A sort the
  // folder keeps is the tree's to check, whose relist reaches galleries too.
  function noteSaved(path: string): void {
    const flow = isFlowFile(path);
    if (!flow && !isMarkdownFile(path)) return;
    const folders = [dirnameOf(path)];
    if (isNamed(basenameOf(path), "index.md")) folders.push(dirnameOf(folders[0]));
    for (const pane of visiblePanes()) {
      if (!isGalleryPane(pane)) continue;
      const target = pane.sortTarget();
      if (target && (flow || target.order.local?.by === "property") && folders.includes(target.path)) pane.refresh();
    }
  }
  // A library's file list lands after its document is already showing,
  // and only then do that document's links resolve.
  spaceTree.onLibraryTreeLoaded(noteSpaceChanged);
  // A renamed library keeps its paths, so its tab and its top folder's title
  // are told rather than finding out from a tab change.
  // A Table found locked, or no longer, as it is read.
  onDocumentLocks(() => {
    for (const group of workspace.groups()) renderStrip(group);
  });
  onLibraryNames(() => {
    for (const group of workspace.groups()) {
      renderStrip(group);
      partsFor(group).chrome.refreshTitle();
    }
  });

  return {
    async mount(group, tab, prefetched) {
      if (!isLive(group)) return;
      try {
        await partsFor(group).view.open(tab, prefetched);
      } finally {
        besideChanged();
        followCanvas();
        followFlow();
      }
    },
    renderStrip,
    focusedPane,
    focusedDocumentPane,
    focusedSelection: () => ({
      range: focusedDocumentPane()?.selectedRange(),
      node: flowViewOf(focusedPane())?.selectedNode()?.id,
      file: focusedPane()?.selectedFile?.(),
    }),
    focusDocumentIfIdle() {
      const pane = focusedDocumentPane();
      const idle = document.activeElement === null || document.activeElement === document.body;
      if (idle && pane && !pane.isReading()) pane.view.focus();
    },
    editFocused() {
      const group = workspace.focusedGroup();
      if (isReadOnlyTab(workspace.activeTabOf(group))) return;
      const { chrome } = partsFor(group);
      if (chrome.isReadingView()) chrome.setMode("edit");
      focusedDocumentPane()?.view.focus();
    },
    announce(text) {
      partsFor(workspace.focusedGroup()).statusbar.announce(text);
    },
    refreshGalleries,
    noteSpaceChanged,
    noteSaved,
    scrollPartner: (group) =>
      inScrollPair(group) ? workspace.groups().find((other) => other !== group && inScrollPair(other)) : undefined,
    canvasOnScreen,
    flowOnScreen,
    stagePreview,
    propose(edit, onSettled, apply, onLines) {
      for (const pane of visiblePanes()) {
        const shown = drawsWhole(pane)
          ? pane.propose(edit, onSettled, apply, onLines)
          : isDocumentPane(pane)
            ? pane.propose(edit, onSettled, apply)
            : undefined;
        if (shown !== undefined) return shown;
      }
      return undefined;
    },
    decideProposal(path, accept) {
      return visiblePanes().some(
        (pane) =>
          (isDocumentPane(pane) && pane.decideProposal(path, accept)) ||
          (drawsWhole(pane) && pane.decideProposal(path, accept)),
      );
    },
    showProposalLine(path, index, target) {
      return visiblePanes().some((pane) => drawsWhole(pane) && pane.showProposalLine(path, index, target));
    },
    unfoldAll(kind) {
      for (const group of workspace.groups()) {
        const pane = parts.get(group.id)?.view.activePane();
        // The view on screen holds the live state; the tab's cached copy is
        // written back from it on the next switch.
        const live = workspace.activeTabOf(group).kind === kind && pane && isDocumentPane(pane);
        if (live) unfoldView(pane.view);
        group.tabs = group.tabs.map((tab, index) => {
          if (tab.kind !== kind || !tab.state) return tab;
          if (live && index === group.activeTabIndex) return tab;
          const folded = foldedRanges(tab.state);
          if (!folded.size) return tab;
          const effects: StateEffect<unknown>[] = [];
          folded.between(0, tab.state.doc.length, (from, to) => {
            effects.push(unfoldEffect.of({ from, to }));
          });
          return { ...tab, state: tab.state.update({ effects }).state };
        });
      }
    },
  };
}
