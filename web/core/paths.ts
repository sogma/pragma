// Space paths as the interface shows them: an entry's name, file type and
// icon, whether a tab is foreign or read-only, and what a dragged entry
// carries.
import { isUserSkillAddress, parseSkillAddress } from "../../src/protocol/agentsAddress.ts";
import { type FolderEntry, TRASH_FOLDER } from "../../src/protocol/api.ts";
import type { PragmaFileRole } from "../../src/protocol/pragmaFiles.ts";
import {
  basenameOf,
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  type PathRoot,
  parseRootedPath,
  type RootedPath,
} from "../../src/protocol/rootedPath.ts";
import { isAgentsFile, isReadme } from "../../src/protocol/scopes.ts";
import { SKILL_FILE } from "../../src/protocol/skills.ts";
import {
  audioMediaTypeForPath,
  documentTypeFor,
  fileKindForPath,
  fileMediaTypeForPath,
  hasKnownKind,
  imageMediaTypeForPath,
  isFontFile,
  isLutFile,
  isMarkdownFile,
  isTableFile,
  pdfMediaTypeForPath,
  rasterImageMediaTypeForPath,
  splitDocumentName,
  vectorImageMediaTypeForPath,
  videoMediaTypeForPath,
} from "../../src/protocol/types.ts";
import { countText } from "../lib/dom.ts";
import type { PendingCreate } from "../lib/inlineEdit.ts";
import { downloadFileUrl, type SpaceTreeNode, type Tab, tabPath } from "./apiClient.ts";
import { documentLockOf } from "./documentLocks.ts";
import { isWritableRoot, libraryName } from "./libraries.ts";

// The whole extension comes off, compound ones included — the tree's icon
// already says what kind of document this is, so a stranded ".table" or
// ".applet" on the displayed name would be redundant as well as wrong.
export function stripExtension(name: string): string {
  return splitDocumentName(name).stem;
}

/** A skill's file as its tab names it: SKILL.md by its skill, any other by
 * its own name. */
export function skillFileLabel(address: string): string {
  const { skill, path } = parseSkillAddress(address);
  return path === SKILL_FILE ? skill : stripExtension(basenameOf(path));
}

/** The icon a skill's file wears, and what it says: its skill's for
 * SKILL.md, its own kind's for any other. */
export function skillFileIcon(address: string): { glyph?: EntryGlyph; label?: string } {
  const { path } = parseSkillAddress(address);
  if (path === SKILL_FILE) return { glyph: "skill", label: "Skill" };
  const type = fileTypeClass(path);
  return { glyph: type, label: fileTypeLabel(type) };
}

/** What a row, tile or menu says of a file Pragma can't open. */
export const CANT_OPEN = "Pragma can't open this file";

/** What a folder's menu calls opening it in the focused tab's place, where
 * Open in new tab and Open to the side follow it. */
export const OPEN_FOLDER = "Open";

/** The same action on a folder row's Open button. Alone on the row, "Open"
 * wouldn't say what opens, so the two labels differ on purpose. */
export const OPEN_GALLERY = "Open gallery";

/** What a menu calls opening a file or folder in a new tab after the
 * focused one, and a gallery preview's open button, which does the same. */
export const OPEN_IN_NEW_TAB = "Open in new tab";

/** The `{ file }` or `{ folder }` the open commands read, for a path as a
 * link writes it: a folder's ends in `/`, which the folder commands' path
 * doesn't. */
export function linkedEntry(path: string): { file: string } | { folder: string } {
  return path.endsWith("/") ? { folder: path.slice(0, -1) } : { file: path };
}

/** What a menu calls removing an entry, which Settings → Files → Move to
 * Trash sends to the Trash or deletes. */
export function removalLabel(trash: boolean): string {
  return trash ? "Move to trash" : "Delete";
}

/** A removal dialog's title, buttons and failure, for `target` as the title
 * names it: `"notes" folder`, `3 Items`, `"review" skill`. What the removal
 * takes and warns of is the caller's to say. */
export function removalDialog(target: string, trash: boolean) {
  return {
    title: trash ? `Move ${target} to trash` : `Delete ${target}`,
    confirmLabel: removalLabel(trash),
    busyLabel: trash ? "Moving…" : "Deleting…",
    danger: true,
    failureMessage: trash ? "Failed to move to the Trash." : "Failed to delete.",
  };
}

// Extensions are hidden by default, with no per-file override — only a
// document-type distinction. A file Pragma can't open keeps its extension,
// which is all that says what it is.
export function displayName(node: Pick<SpaceTreeNode, "name" | "type">, showExtensions: boolean): string {
  if (showExtensions || node.type === "directory" || !hasKnownKind(node.name)) return node.name;
  return stripExtension(node.name);
}

// The suffix the displayed name drops, e.g. ".md" or the compound
// ".table.html" — reattached after an extension-hidden rename.
export function extensionOf(name: string): string {
  return splitDocumentName(name).extension;
}

export function joinSpacePath(parentPath: string, name: string): string {
  return parentPath ? `${parentPath}/${name}` : name;
}

/** What a root is called in text, as the status bar names it: a library by
 * its display name, the id standing in until that is read, the space as
 * "Space". */
export function rootName(root: PathRoot): string {
  return isLibraryRoot(root) ? (libraryName(root.library) ?? root.library) : "Space";
}

/** A rooted path in text, as the window title names it: a library file by its
 * library's name and the path inside it ("Art: shots/a.jpg"), since `lib:<id>`
 * is for storage and the wire, and a root by its name, as its tab is. */
export function pathTitle(path: string): string {
  if (!isLibraryPath(path)) return path || rootName("space");
  const { root, path: inside } = parseRootedPath(path);
  return inside ? `${rootName(root)}: ${inside}` : rootName(root);
}

/** A folder view's title: the folder's own name, whole, since a folder has no
 * extension to drop, or a root's name. */
export function folderTitle(dirPath: string): string {
  const { root, path } = parseRootedPath(dirPath);
  return path ? basenameOf(path) : rootName(root);
}

/** What a folder view says it shows, in the status bar: "2 folders · 7
 * files", a part with none left out. Empty for an empty folder, which the
 * view says itself. */
export function folderContentsLabel(entries: readonly { type: "file" | "directory" }[]): string {
  const folders = entries.filter((entry) => entry.type === "directory").length;
  const files = entries.length - folders;
  return [folders > 0 && countText(folders, "folder"), files > 0 && countText(files, "file")]
    .filter(Boolean)
    .join(" · ");
}

/** A Table's size, wherever one is said: "3 columns · 12 rows", its shape
 * before its length, an empty one's "0 rows" included. */
export function tableContentsLabel(columns: number, rows: number): string {
  return `${countText(columns, "column")} · ${countText(rows, "row")}`;
}

/** Everything listed under `entries`, all the way down, as a folder's tree
 * row counts it in its tooltip: "3 files, 2 folders". */
export function treeTotalsLabel(entries: readonly SpaceTreeNode[]): string {
  const { files, folders } = treeTotals(entries);
  return `${countText(files, "file")}, ${countText(folders, "folder")}`;
}

// Kept per entries array: a refresh brings new ones, and a redraw against
// the same tree never walks a folder twice.
const totalsOf = new WeakMap<readonly SpaceTreeNode[], { files: number; folders: number }>();

function treeTotals(entries: readonly SpaceTreeNode[]): { files: number; folders: number } {
  const known = totalsOf.get(entries);
  if (known) return known;
  const totals = { files: 0, folders: 0 };
  for (const entry of entries) {
    if (entry.type === "file") {
      totals.files += 1;
      continue;
    }
    const below = treeTotals(entry.children ?? []);
    totals.files += below.files;
    totals.folders += 1 + below.folders;
  }
  totalsOf.set(entries, totals);
  return totals;
}

// Flattens a space tree into every file's space-relative path, in tree order.
export function flattenTreeFilePaths(nodes: SpaceTreeNode[]): string[] {
  const paths: string[] = [];
  for (const node of nodes) {
    if (node.type === "file") paths.push(node.path);
    else if (node.children) paths.push(...flattenTreeFilePaths(node.children));
  }
  return paths;
}

/** The tab kind a media file opens as, or undefined for anything that is
 * not one. These are the kinds with no text to fetch: a click hands the path
 * straight to a pane, which reads the bytes from the raw-file route. The
 * tree's icon names the same kind, or a vector image for an SVG, so the two
 * can never disagree about what a given extension is. */
export function mediaTabKind(path: string): "image" | "video" | "audio" | "pdf" | undefined {
  if (imageMediaTypeForPath(path)) return "image";
  if (videoMediaTypeForPath(path)) return "video";
  if (audioMediaTypeForPath(path)) return "audio";
  if (pdfMediaTypeForPath(path)) return "pdf";
  return undefined;
}

/** The tab kind a file opens as when its pane reads it from the raw-file
 * route itself: media, or a LUT. */
export function rawTabKind(path: string): "image" | "video" | "audio" | "pdf" | "lut" | undefined {
  return mediaTabKind(path) ?? (isLutFile(path) ? "lut" : undefined);
}

/** What a preview draws on a page: a note rendered, a Table, or a document of
 * another type in its format's locked editor. */
export type PageKind = "note" | "table" | "editor";

/** How the file at `path` shows on a page, or undefined for a kind that
 * doesn't. */
export function pageKind(path: string): PageKind | undefined {
  if (isMarkdownFile(path)) return "note";
  if (isTableFile(path)) return "table";
  if (documentTypeFor(path) !== "note") return "editor";
  return undefined;
}

/** What a link to the file at `path` says while the pointer rests on it: its
 * path, unless a page of the file shows instead, which the hint would open
 * over, or the link's `text` says it already. */
export function pathHint(path: string, text: string): string | undefined {
  return pageKind(path) !== undefined || text === path ? undefined : path;
}

export type FileType =
  | "image"
  | "vector-image"
  | "video"
  | "audio"
  | "pdf"
  | "lut"
  | "font"
  | "markdown"
  | "readme"
  | "fountain"
  | "table"
  | "class"
  | "flow"
  | "applet"
  | "canvas"
  | "agents"
  | "scope"
  | "json"
  | "pragma-file";

// The per-extension class that drives a file's icon, shared by every surface
// that draws one so none can drift on which extension maps to which glyph.
// An AGENTS.md or README is known by its name.
//
// An AGENTS.md opening a scope and a JSON file Pragma reads wear Pragma's
// colours instead, which only the tree knows: a surface holding a tree node
// asks below, any other through core/spaceTree.ts.
export function fileTypeClass(path: string): FileType | undefined {
  if (isAgentsFile(path)) return "agents";
  if (isReadme(path)) return "readme";
  const kind = fileKindForPath(path);
  if (kind === "note") return "markdown";
  if (kind === "screenplay") return "fountain";
  if (kind === "image" && vectorImageMediaTypeForPath(path)) return "vector-image";
  return kind ?? (isFontFile(path) ? "font" : isJsonFile(path) ? "json" : undefined);
}

/** Whether `path` names a JSON file, which Pragma lists with every file type
 * shown but never opens. */
export function isJsonFile(path: string): boolean {
  return path.toLowerCase().endsWith(".json");
}

/** The class a listed file's icon wears. */
export function nodeFileType(node: SpaceTreeNode): FileType | undefined {
  if (node.pragmaFile) return "pragma-file";
  return node.opensScope ? "scope" : fileTypeClass(node.path);
}

/** The class a file being created wears before it has a name: its
 * template's, else its kind's. A note is Markdown, the extension the server
 * gives a file named without one. */
export function pendingFileType(pending: PendingCreate): FileType | undefined {
  if (pending.template) return fileTypeClass(pending.template.path);
  const kind = pending.kind ?? "note";
  return kind === "note" ? "markdown" : kind;
}

/** Whether a listed folder is a scope's: its AGENTS.md opens one over it. */
export function hasScope(node: SpaceTreeNode): boolean {
  return node.children?.some((child) => child.opensScope === true) ?? false;
}

/** The glyph an entry's icon draws (web/styles/entry-icons.css): a file
 * kind, a folder, a site root's globe, the folder a scope's World setting
 * names, a library's root, the space (in its own colors as a thread's
 * context) or Pragma beside libraries, the Bookmarks list, a skill, or a
 * plain file's page, for a surface that must show something for one. */
export type EntryGlyph =
  | FileType
  | "folder"
  | "site"
  | "world"
  | "library"
  | "space"
  | "space-color"
  | "pragma"
  | "bookmarks"
  | "file"
  | "skill";

export interface EntryIcon {
  // Absent for a plain file, which most surfaces leave bare.
  glyph?: EntryGlyph;
  // A folder a scope opens over.
  scope?: boolean;
}

/** A listed entry's icon, the one every surface that shows it draws. */
export function entryIcon(node: SpaceTreeNode): EntryIcon {
  if (node.type === "file") return { glyph: nodeFileType(node) };
  return { glyph: node.site ? "site" : node.world ? "world" : "folder", scope: hasScope(node) };
}

const FILE_TYPE_LABELS: Record<FileType, string> = {
  image: "Image",
  "vector-image": "Vector image",
  video: "Video",
  audio: "Audio",
  pdf: "PDF",
  lut: "LUT",
  font: "Font",
  markdown: "Note",
  readme: "Readme",
  fountain: "Script",
  table: "Table",
  class: "Class",
  flow: "Flow",
  applet: "Applet",
  canvas: "Canvas",
  agents: "Agent instructions",
  scope: "Pragma scope",
  json: "JSON",
  "pragma-file": "Pragma file",
};

const PRAGMA_FILE_LABELS: Record<PragmaFileRole, string> = {
  order: "Pragma order",
  properties: "Pragma folder properties",
  tags: "Pragma tags",
  libraries: "Pragma libraries",
  presets: "Pragma presets",
  site: "Pragma site",
  queue: "Pragma publishing queue",
};

/** What one of Pragma's files does, named for its icon's tooltip. */
export function pragmaFileLabel(role: PragmaFileRole): string {
  return PRAGMA_FILE_LABELS[role];
}

/** What a file's icon stands for, named for its tooltip. Undefined exactly
 * when the file has no glyph to explain: a plain file. */
export function fileTypeLabel(type: FileType | undefined): string | undefined {
  return type && FILE_TYPE_LABELS[type];
}

/** Info's Type row: what Pragma reads a file as, then its media type
 * ("Table (text/html)"). A plain file gets its media type alone, and none
 * where its extension names none. */
export function fileTypeText(type: FileType | undefined, path: string): string | undefined {
  const label = fileTypeLabel(type);
  const mediaType = fileMediaTypeForPath(path);
  return label && mediaType ? `${label} (${mediaType})` : (label ?? mediaType);
}

/** Whether a tab's file lives under a root that isn't the space. Root
 * identity, and nothing else: it stays the same answer whether or not that
 * root is writable, which is why the tab accent keyed to it can't start
 * lying once a library becomes writable.
 *
 * Structural on purpose: every Tab shape satisfies it, including the ones
 * with no path at all (an empty tab, which is in no root) — hence the
 * `kind`, which every variant has and this never reads. */
export function isForeignRootTab(tab: { kind: string; path?: string }): boolean {
  // An unparseable path is the server's to reject, not this function's to
  // guess about — the library check answers false for one, and guessing
  // otherwise would mislabel a space file.
  return tab.path !== undefined && isLibraryPath(tab.path);
}

/** Where a file in the trash sits, for a user to read: no operation takes
 * it as a path, since the trash names its entries bare. */
export function trashedPath(name: string): string {
  return `${TRASH_FOLDER}/${name}`;
}

/** Whether a file at the top of the trash opens to be looked at: a note, a
 * Table or a screenplay on its page, or a picture, a clip or a PDF. */
export function opensFromTrash(name: string): boolean {
  return pageKind(name) !== undefined || mediaTabKind(name) !== undefined;
}

export function isTrashedPath(path: string): boolean {
  return path.startsWith(`${TRASH_FOLDER}/`);
}

/** Whether the file behind a tab can be edited — read from the root's
 * registry entry, not assumed from its identity. Unlike the foreign-root
 * accent, this flips the moment a library's permission does, so it is derived
 * on every render, never captured at open. An unparseable path is the
 * server's to reject, so it reads as editable.
 *
 * A user skill's file and a trashed one are only ever read. */
export function isReadOnlyTab(tab: { kind: string; path?: string; address?: string }): boolean {
  return readOnlyReason(tab) !== undefined;
}

/** What a tab's lock says: why its file can't be edited, or for a Table,
 * Class or Flow the last read found locked against saving, why it can't be
 * saved. */
export function tabLockReason(tab: Tab): string | undefined {
  const reason = readOnlyReason(tab);
  if (reason !== undefined || (tab.kind !== "table" && tab.kind !== "class" && tab.kind !== "flow")) return reason;
  const lock = documentLockOf(tab.path);
  if (lock === "unreadable") return "Read only: its markup couldn't be read";
  return lock === "newer-format" ? "Read only: saved in a newer format" : undefined;
}

/** The path of the sidebar row a tab's file has, for its highlight: a
 * trashed file's Trash row too, a skill's file its Skills row by its
 * address, and none for a folder's gallery, which shows a folder. */
export function activeRowPath(tab: Tab): string | undefined {
  if (tab.kind === "trash") return trashedPath(tab.name);
  if (tab.kind === "skill") return tab.address;
  return tab.kind === "gallery" ? undefined : tabPath(tab);
}

/** Why the file behind a tab can't be edited, in the words its tab's lock
 * gives, or undefined when it can. */
export function readOnlyReason(tab: { kind: string; path?: string; address?: string }): string | undefined {
  if (tab.kind === "trash") return "Read only: in the trash";
  if (tab.kind === "skill") {
    return tab.address !== undefined && isUserSkillAddress(tab.address) ? "Read only: a user skill" : undefined;
  }
  if (tab.path === undefined) return undefined;
  try {
    return isWritableRoot(parseRootedPath(tab.path).root) ? undefined : "Read only: in a read-only library";
  } catch {
    return undefined;
  }
}

// ---- What a tree row puts on a drag, and how a drop target reads it back ----

/** The dragged tree row's node type, `"file"` or `"directory"`, set beside
 * its rooted path: the path alone can't say which, and a target that only
 * takes folders has to know. Its presence in `dataTransfer.types` during
 * `dragover` is also what marks a drag as an entry's. */
export const DRAGGED_ENTRY_TYPE = "application/x-pragma-entry-type";

/** What a confined tree's row drag carries in place of a path: no editor,
 * canvas or other tree reads it, so the drag lands only on the tree it came
 * from. */
export const CONFINED_DRAG_TYPE = "application/x-pragma-confined-entry";

/** What a Trash row's drag carries in place of a path. With its path on it,
 * a note would take the drop as a link to a file under `.trash/`, which
 * nothing can name; this way only the space tree takes it, and a confined
 * tree refuses it as it refuses every drag not its own. */
export const TRASH_DRAG_TYPE = "application/x-pragma-trash-entry";

/** What a drag of several selected rows carries in place of their paths. An
 * editor, canvas or field takes one path, so none of them reads it: it lands
 * only on a tree, whose host was handed the rows as the drag started. */
export const SELECTION_DRAG_TYPE = "application/x-pragma-selection";

/** What a thread's image carries beside the browser's own copy of the picture:
 * its thread and name, as JSON. The image is in no root a path can name, so
 * only a tree takes it, saving a copy there; a note or a field refuses it. */
export const CHAT_IMAGE_DRAG_TYPE = "application/x-pragma-chat-image";

/** A thread's image, by its thread's id and the name the thread keeps it under. */
export interface ChatImageRef {
  thread: string;
  name: string;
}

/** Puts a thread's image on a drag, served at `url`: its thread and name for a
 * tree, and for a drop outside the window the browser's copy under the
 * image's own name instead of one taken from its address. */
export function writeChatImageDrag(transfer: DataTransfer, image: ChatImageRef, url: string): void {
  transfer.setData(CHAT_IMAGE_DRAG_TYPE, JSON.stringify(image));
  if (rasterImageMediaTypeForPath(image.name)) writeDownloadDrag(transfer, image.name, url);
  transfer.effectAllowed = "copy";
}

// A file on a drag for a drop outside the window, which saves the bytes at
// `url` under `name`. The browser splits the value at its first two colons,
// into type, name and address, so a colon in the name would cut it short.
function writeDownloadDrag(transfer: DataTransfer, name: string, url: string): void {
  const type = fileMediaTypeForPath(name) ?? "application/octet-stream";
  transfer.setData("DownloadURL", `${type}:${name.replaceAll(":", "-")}:${new URL(url, document.baseURI).href}`);
}

/** What a target that takes paths says to a thread's image dropped on it. */
export const CHAT_IMAGE_NOT_SAVED = "Save the image to a folder first: drag it onto the file tree.";

/** Whether a drag carries a thread's image, told by its types alone, as
 * `dragover` has to. */
export function carriesChatImage(event: DragEvent): boolean {
  return (event.dataTransfer?.types ?? []).includes(CHAT_IMAGE_DRAG_TYPE);
}

/** The thread's image a drop carries, or undefined. */
export function droppedChatImage(event: DragEvent): ChatImageRef | undefined {
  const text = event.dataTransfer?.getData(CHAT_IMAGE_DRAG_TYPE);
  if (!text) return undefined;
  try {
    const { thread, name } = JSON.parse(text) as Partial<ChatImageRef>;
    return typeof thread === "string" && typeof name === "string" ? { thread, name } : undefined;
  } catch {
    return undefined;
  }
}

/** Whether a drag carries entries, told by its types alone, as `dragover`
 * has to: a row's, a tile's or a picture's, or a selection's, whose rows the
 * tree it came from holds for the drop. */
export function carriesEntries(event: DragEvent): boolean {
  const types = event.dataTransfer?.types ?? [];
  return types.includes(DRAGGED_ENTRY_TYPE) || types.includes(SELECTION_DRAG_TYPE);
}

/** The path a drag carries, parsed. A tree row writes its rooted path as
 * `text/plain` on purpose, so a drop into an ordinary text field still pastes
 * something readable. Undefined covers both "no path" and "not a path" — an
 * OS file drag, or App mode's reorder payload, a node id that must keep
 * falling through untouched. */
export function readDraggedPath(event: DragEvent): RootedPath | undefined {
  const text = event.dataTransfer?.getData("text/plain");
  if (!text) return undefined;
  try {
    return parseRootedPath(text);
  } catch {
    return undefined;
  }
}

/** Whether a drag brings files from outside Pragma, told by its types alone,
 * as `dragover` has to. A dragged picture of an entry or of a thread's image
 * carries the browser's copy of its bytes beside it, and the drop is the
 * entry's or the image's: that copy is never a file to import. */
export function carriesDesktopFiles(event: DragEvent): boolean {
  const types = event.dataTransfer?.types ?? [];
  return types.includes("Files") && !types.includes(DRAGGED_ENTRY_TYPE) && !types.includes(CHAT_IMAGE_DRAG_TYPE);
}

/** The files a drop brings from outside Pragma, by that same rule. */
export function desktopFiles(event: DragEvent): File[] {
  return carriesDesktopFiles(event) ? Array.from(event.dataTransfer?.files ?? []) : [];
}

/** Whether a tree takes a drag: a confined drag lands only on a confined
 * tree, and a confined tree takes nothing else but files from the desktop. */
export function treeTakesDrag(event: DragEvent, confined: boolean): boolean {
  const types = event.dataTransfer?.types ?? [];
  return carriesDesktopFiles(event) || types.includes(CONFINED_DRAG_TYPE) === confined;
}

/** What a drop on a tree does: copies in what comes from outside the tree,
 * a desktop file or a thread's image, and moves an entry. A thread's image is
 * dragged as a copy, so a move would leave the drop refused. */
export function treeDropEffect(event: DragEvent): "copy" | "move" {
  return carriesDesktopFiles(event) || carriesChatImage(event) ? "copy" : "move";
}

/** The rooted path of the drag in flight, for a target deciding *whether to
 * accept a drop* during `dragover`, where `dataTransfer.getData` returns ""
 * until the drop itself. Same-document drags only: an OS file drag leaves it
 * undefined. Never the authority on what was dropped — the drop's own payload
 * is — so a stale value can only cost a wrong cursor, never a wrong file. */
let dragInFlight: string | undefined;

export function noteDragInFlight(rootedPath: string | undefined): void {
  dragInFlight = rootedPath;
}

/** Puts an entry on a drag as its tree row does: its rooted path as text,
 * its type beside it, and the path for targets deciding during `dragover`.
 * Whatever starts the drag clears that on `dragend`.
 *
 * True when the file goes too, for a drop outside the window, which saves a
 * copy: whatever starts the drag then allows "copy" beside any move. A path
 * the file routes can't name, a user skill's, carries no file. */
export function writeEntryDrag(transfer: DataTransfer, rootedPath: string, type: "file" | "directory"): boolean {
  transfer.setData("text/plain", rootedPath);
  transfer.setData(DRAGGED_ENTRY_TYPE, type);
  noteDragInFlight(rootedPath);
  if (type !== "file") return false;
  let rooted: RootedPath;
  try {
    rooted = parseRootedPath(rootedPath);
  } catch {
    return false;
  }
  writeDownloadDrag(transfer, basenameOf(rooted.path), downloadFileUrl(rootedPath));
  return true;
}

/** Makes each drag `source` starts carry the entry `entryAt` finds for it,
 * unless something claimed the drag first, as a zoomed picture's pan does.
 *
 * A picture wired here keeps its own drag, never `draggable = false`: the
 * copy of its bytes a browser adds to it is what an app outside Pragma takes. */
export function wireEntryDrag(
  source: HTMLElement,
  entryAt: (event: DragEvent) => Pick<FolderEntry, "path" | "type"> | undefined,
): void {
  source.addEventListener("dragstart", (event) => {
    const entry = event.defaultPrevented ? undefined : entryAt(event);
    if (!entry || !event.dataTransfer) return;
    writeEntryDrag(event.dataTransfer, entry.path, entry.type);
    event.dataTransfer.effectAllowed = "copyMove";
  });
  source.addEventListener("dragend", () => noteDragInFlight(undefined));
}

export function draggedPathInFlight(): RootedPath | undefined {
  if (!dragInFlight) return undefined;
  try {
    return parseRootedPath(dragInFlight);
  } catch {
    return undefined;
  }
}

/** Whether a drop is one of Pragma's own entry drags, which name a file a
 * user picked from what this window shows, rather than text that only reads
 * as a path: a link dragged out of a note, or a drag from another app. Only
 * the first stands for consent. Read during the drop: its drag end clears it. */
export function isEntryDrop(event: DragEvent): boolean {
  const dropped = readDraggedPath(event);
  const own = draggedPathInFlight();
  return dropped !== undefined && own !== undefined && formatRootedPath(dropped) === formatRootedPath(own);
}

/** What a drop target that only understands the space should say when it is
 * handed a library path. One message in one place, because every such target
 * refuses for the identical reason and a user dragging between panels
 * should not get a different explanation per drop zone. */
export const LIBRARY_DROP_REFUSAL =
  "A library file can only go in a note, a media field, a Load Image node or a Prompt.";

/** Reads a drag for a target that resolves paths against the space only:
 * the space-relative path, or undefined — after passing LIBRARY_DROP_REFUSAL
 * to `refuse` if the drag came from a library. Omitting `refuse` only drops
 * the message; a library path is still never run through space resolution,
 * where it would name a plausible, wrong file. */
export function readDraggedSpacePath(event: DragEvent, refuse?: (message: string) => void): string | undefined {
  const dragged = readDraggedPath(event);
  if (!dragged) return undefined;
  if (isLibraryRoot(dragged.root)) {
    refuse?.(LIBRARY_DROP_REFUSAL);
    return undefined;
  }
  return dragged.path;
}

/** An address as the space tree spells it: a space entry with no `space:`,
 * a library's with its `lib:`. */
export function treePath(stored: string): string {
  try {
    const rooted = parseRootedPath(stored);
    return isLibraryRoot(rooted.root) ? stored : rooted.path;
  } catch {
    return stored;
  }
}
