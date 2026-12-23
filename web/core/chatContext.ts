import { isSpaceSkillAddress } from "../../src/protocol/agentsAddress.ts";
import type { ChatEditorHint, SelectedRange, ThreadAllowance } from "../../src/protocol/api.ts";
import { isAssistantRulesFile } from "../../src/protocol/assistantRules.ts";
import { illegalEntryNameReason } from "../../src/protocol/entryName.ts";
import { formatRootedPath, isLibraryPath, isWithinAddress, parseRootedPath } from "../../src/protocol/rootedPath.ts";
import { formatSelectedRange } from "../../src/protocol/selectedRange.ts";
import { isFountainFile, isMarkdownFile } from "../../src/protocol/types.ts";
import { type ChatViewContext, isCarriedTab, type SelectedFile, type Tab, tabPath } from "./apiClient.ts";
import { scopeOfTab } from "./tabContext.ts";
import { activeTabOf, type EditorGroup } from "./workspace.ts";

// What the assistant is told the user is looking at. `activePath` is only
// meaningful for a document or an applet in Source mode; every other tab that shows a
// file is named from the tab itself. Falling through to activePath for media
// or a running applet would let the assistant's edit tool treat it as a
// document and overwrite a file's binary bytes with text.
//
// A tab with no file of its own is "none", never undefined: the turn is
// still sent, so the thread never swallows a message without a word.
export function chatViewContext(
  activeTab: Tab,
  activePath: string | undefined,
  selection: PaneSelection | undefined,
): ChatViewContext {
  const view = paneView(activeTab, activePath, selection);
  return selection?.file ? { ...view, file: selection.file } : view;
}

// A library's tab is named as a space's is, by its address: what the assistant
// may see of each library is the server's to decide.
function paneView(
  activeTab: Tab,
  activePath: string | undefined,
  selection: PaneSelection | undefined,
): ChatViewContext {
  if (activeTab.kind === "gallery") return { view: "folder", path: activeTab.path };
  if (activeTab.kind === "image") return { view: "image", path: activeTab.path };
  if (activeTab.kind === "video") return { view: "video", path: activeTab.path };
  if (activeTab.kind === "audio") return { view: "audio", path: activeTab.path };
  if (activeTab.kind === "lut") return { view: "lut", path: activeTab.path };
  if (activeTab.kind === "pdf") return { view: "pdf", path: activeTab.path };
  if (activeTab.kind === "applet") return { view: "applet", path: activeTab.path };
  if (activeTab.kind === "flow") return { view: "flow", path: activeTab.path, node: selection?.node };
  if (activeTab.kind === "table") return { view: "table", path: activeTab.path };
  if (activeTab.kind === "class") return { view: "class", path: activeTab.path };
  if (activeTab.kind === "canvas") return { view: "canvas", path: activeTab.path };
  // A space skill's file reads as a document, by its address; a user skill's
  // is only read in Pragma, so the assistant is told of none.
  if (activeTab.kind === "skill") {
    return isSpaceSkillAddress(activeTab.address)
      ? { view: "document", path: activeTab.address, selection: selection?.range }
      : { view: "none" };
  }
  return activePath !== undefined
    ? { view: "document", path: activePath, selection: selection?.range }
    : { view: "none" };
}

/** What the focused pane has selected, which the assistant is told of: a
 * document's text, the node a Flow's graph has selected, or a file the pane
 * points at. */
export interface PaneSelection {
  range?: SelectedRange;
  node?: string;
  file?: SelectedFile;
}

/** The editor groups, as the workspace holds them. */
export interface ScreenGroups {
  groups(): readonly EditorGroup[];
  focusedGroup(): EditorGroup;
}

/** The scope the focused tab sits in, none for a tab with no file of a root,
 * and the scope of every group's tab. */
export interface ScopesOnScreen {
  focused: string | undefined;
  shown: readonly string[];
}

/** What the user sees, as the assistant is told it: the focused group's tab, the
 * other group's while it shows another file the assistant is told of, the
 * other tabs open in either, by path, and the scopes shown. */
export interface ChatScreen {
  focused: ChatViewContext;
  beside?: ChatViewContext;
  tabs: readonly string[];
  scopes: ScopesOnScreen;
}

// Every open tab that names a file or folder, but those already told of. A
// version or an assistant's change is no tab of its file's.
function otherTabs(groups: readonly EditorGroup[], shown: readonly (ChatViewContext | undefined)[]): string[] {
  const named = new Set(
    shown.flatMap((view) => [view && view.view !== "none" ? view.path : undefined, view?.file?.path]),
  );
  const paths = groups.flatMap((group) => group.tabs.flatMap((tab) => (isCarriedTab(tab) ? [] : (tabPath(tab) ?? []))));
  return [...new Set(paths)].filter((path) => !named.has(path));
}

export function chatScreen(
  screen: ScreenGroups,
  activePath: (groupId: string) => string | undefined,
  selection: PaneSelection | undefined,
): ChatScreen {
  const group = screen.focusedGroup();
  const focused = chatViewContext(activeTabOf(group), activePath(group.id), selection);
  const scopes = {
    focused: scopeOfTab(activeTabOf(group)),
    shown: screen.groups().flatMap((each) => scopeOfTab(activeTabOf(each)) ?? []),
  };
  const other = screen.groups().find((each) => each !== group);
  const view = other && chatViewContext(activeTabOf(other), activePath(other.id), undefined);
  const again = view?.view === "none" || (focused.view !== "none" && focused.path === view?.path);
  const beside = again ? undefined : view;
  const tabs = otherTabs(screen.groups(), [focused, beside]);
  return { focused, ...(beside && { beside }), tabs, scopes };
}

// An address as the host spells it, in the space or a library.
function exactAddress(address: string): string | undefined {
  try {
    const rooted = parseRootedPath(address);
    if (!rooted.path.split("/").some(illegalEntryNameReason)) return formatRootedPath(rooted);
  } catch {
    return undefined;
  }
}

function spacePath(address: string): string | undefined {
  const exact = exactAddress(address);
  return exact === undefined || isLibraryPath(exact) ? undefined : exact;
}

// The path of a tab a thread could change something in, from the right folder.
function changeablePath(tab: ChatViewContext): string | undefined {
  if (tab.view === "folder") return spacePath(tab.path);
  if (tab.view === "flow" || tab.view === "table" || tab.view === "canvas") return spacePath(tab.path) || undefined;
  if (tab.view !== "document") return;
  const path = spacePath(tab.path);
  if (path && (isMarkdownFile(path) || isFountainFile(path)) && !isAssistantRulesFile(path)) return path;
}

/** Whether a thread can't change the tab for where it sits. Compare the
 * actual path. A parent project can cover a nested scope, and an allowance
 * can cover only part of another project. */
export function outsideThreadFolders(
  tab: ChatViewContext,
  scope: string,
  allowed: readonly ThreadAllowance[],
): boolean {
  const path = changeablePath(tab);
  return (
    path !== undefined &&
    !isWithinAddress(scope, path) &&
    !allowed.some(({ folder, gone }) => !gone && isWithinAddress(folder, path))
  );
}

const viewAddress = (tab: ChatViewContext) => (tab.view === "none" ? undefined : exactAddress(tab.path));

// A selection belongs to the focused tab alone. If that tab names no file,
// its range or node must not attach to the other tab.
export function agentEditorHint({ focused, beside, tabs }: ChatScreen): ChatEditorHint | undefined {
  const editor: ChatEditorHint = {};
  const path = viewAddress(focused);
  if (path !== undefined) {
    editor.focused = path;
    if (focused.view === "document" && focused.selection) editor.selection = formatSelectedRange(focused.selection);
    if (focused.view === "flow" && focused.node) editor.node = focused.node;
  }
  const other = beside && viewAddress(beside);
  if (other !== undefined && other !== path) editor.beside = other;
  const file = focused.file && exactAddress(focused.file.path);
  if (file) editor.selectedFile = file;
  const open = tabs.flatMap((tab) => exactAddress(tab) ?? []);
  if (open.length > 0) editor.tabs = open;
  return Object.keys(editor).length ? editor : undefined;
}

/** A fresh thread follows focus so its first turn has the focused scope's
 * grants. A restored thread stays while its scope is visible, and
 * one the user holds stays even after its scope leaves the screen. */
export function threadScopeFor(
  showing: string,
  { focused, shown }: ScopesOnScreen,
  { held, bound }: { held: boolean; bound: boolean },
): string {
  if (held || (bound && shown.includes(showing))) return showing;
  return focused ?? showing;
}
