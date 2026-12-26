// What a tree's rows take besides opening: create, from scratch or from a
// template, duplicate, rename, drag to move or reorder, drop files in from
// the desktop, and delete with its confirmation, with the commands and
// right-click menu that run them, for every root. Each tree's owner draws its
// rows and answers what it lists; one name field and one drag are held here.
import type { CreateEntryResponse, LinkedFromResponse, MoveEntryResponse } from "../../src/protocol/api.ts";
import { suggestedFields, THIS_FOLDER } from "../../src/protocol/class.ts";
import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { entryNameForTitle, illegalEntryNameReason, isNamed } from "../../src/protocol/entryName.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  isWithin,
  type PathRoot,
  parseRootedPath,
  sameRoot,
} from "../../src/protocol/rootedPath.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import {
  CANVAS_EXTENSION,
  CLASS_EXTENSION,
  type ClassRule,
  emptyClass,
  emptyTable,
  FLOW_EXTENSION,
  isCanvasFile,
  isClassFile,
  isFlowFile,
  isMarkdownFile,
  isTableFile,
  TABLE_EXTENSION,
} from "../../src/protocol/types.ts";
import {
  fetchFolderRows,
  fetchLinkedFrom,
  fetchTemplateStartingName,
  postCreateEntry,
  postCreateFromTemplate,
  postDeleteEntry,
  postDuplicateEntry,
  postUploadFile,
  type SpaceTreeNode,
  tabPath,
} from "../core/apiClient.ts";
import { isWritableRoot } from "../core/libraries.ts";
import {
  type ChatImageRef,
  desktopFiles,
  droppedChatImage,
  type EntryGlyph,
  flattenTreeFilePaths,
  folderTitle,
  joinSpacePath,
  pathTitle,
  removalDialog,
  removalLabel,
  stripExtension,
  treeDropEffect,
} from "../core/paths.ts";
import { isPresetPath } from "../core/presets.ts";
import { clampCanvasSide } from "../lib/canvasSides.ts";
import { copyPathItem } from "../lib/copyPath.ts";
import { countText, SLOT_SIZED } from "../lib/dom.ts";
import { createEntryDrag, type EntryDrag } from "../lib/entryDrag.ts";
import type { CreateKind, NamingSurface, PendingCreate } from "../lib/inlineEdit.ts";
import {
  NEW_TAB_CLICKS,
  NEW_TAB_CLICKS_WHERE_MOD_SELECTS,
  NEW_TAB_KEYS,
  SIDE_CLICKS,
  SIDE_KEYS,
} from "../lib/openPlace.ts";
import { readPictureSize } from "../lib/pictureSize.ts";
import type { DropZone, TreeRenderContext } from "../view/fileTreeView.ts";
import { openNewCanvasDialog } from "./canvasSizeDialog.ts";
import { saveChatImageCopy } from "./chatImageCopies.ts";
import type { CommandContext, CommandRegistry } from "./commands.ts";
import type { ContextCanvasMode } from "./contextPicks.ts";
import type { DialogService } from "./dialog.ts";
import type { EntryMove, MoveOptions, TakenAnswer, TakenMove } from "./entryMove.ts";
import { currentPlatform, type KeybindingRegistry } from "./keybindings.ts";
import { describeImportProblems, importDroppedFiles as importDropped } from "./mediaImport.ts";
import { COMMAND_PALETTE, type MenuItem, type MenuRegistry } from "./menus.ts";
import { createMoveUndo, type MoveDirection } from "./moveUndo.ts";
import { MANAGE_PRESETS, type PresetRow, type PresetSource, presetMenuItems, presetSearch } from "./presetMenu.ts";
import { lastCanvasSize, type Setting } from "./settings.ts";
import type { PlacedOpenOptions } from "./tabs.ts";

/** What a tree's owner answers for the actions on its rows. Every path is
 * rooted, which for the space is the bare path. */
export interface TreeHost {
  findEntry(path: string): SpaceTreeNode | undefined;
  /** A folder's entries, in the order its tree lists them. */
  children(path: string): SpaceTreeNode[] | undefined;
  /** Whether the tree drew a row for the entry: one in a collapsed folder has none. */
  hasRow(path: string): boolean;
  render(): void;
  /** Lists the tree again after a write, and redraws it. */
  refresh(): Promise<void>;
  /** Shows the tree with the folders above `path` open, for a name typed
   * into a row there by a command started away from it. */
  bringIntoView(path: string): void;
  /** Opens a folder, so a create row drawn in it shows. */
  expand(path: string): void;
  /** Whether every folder's entries are listed, so a folder's files can be
   * counted and an entry the listing lacks isn't there. A tree listed a
   * folder at a time can say neither. */
  listsWhole: boolean;
  /** How many files a folder holds, everything inside counted, for a tree
   * that doesn't list whole: what its delete confirmation counts. */
  countFiles?(folder: string): Promise<number>;
  /** Where a trashed entry goes, as the delete confirmation says it. */
  trashName: string;
  /** A drop only this tree takes: true once it has taken it. */
  takeDrop?(event: DragEvent, folder: string): boolean;
  /** Rows dropped before or after a row of the folder they are already in. */
  reorder?(dragged: readonly SpaceTreeNode[], target: SpaceTreeNode, position: "before" | "after"): void;
  /** A line the delete confirmation warns with, or undefined for none. */
  removalWarning?(nodes: readonly SpaceTreeNode[], trash: boolean): Promise<string | undefined>;
}

export interface TreeActionsDeps {
  commands: CommandRegistry;
  menus: MenuRegistry;
  keybindings: KeybindingRegistry;
  /** Read at use, not construction: the dialog service is built later. */
  dialog(): DialogService;
  /** Whether Delete offers the trash, read as each menu and confirmation opens. */
  moveToTrash: Pick<Setting<boolean>, "get">;
  open(path: string, options?: PlacedOpenOptions): Promise<void>;
  /** Where a file just made opens: a new tab after the current one, so the
   * file the user was in stays open (docs/architecture.md, Files and views).
   * `edit` opens it in Edit mode with the keyboard in it. */
  openBeside(path: string, edit?: boolean): Promise<void>;
  /** Moves the rail to the Canvas app, for a canvas the user just made. */
  showCanvasApp(): void;
  /** The whole move of each entry, as one action — the server rename, and
   * every tab and model displaced by it. Resolves once `refreshTree` has
   * run, to each move's response, or undefined for one that didn't move. */
  move(
    moves: readonly EntryMove[],
    refreshTree: () => Promise<unknown>,
    options?: MoveOptions,
  ): Promise<(MoveEntryResponse | undefined)[]>;
  /** Says what an action on the tree did, in the focused group's status bar. */
  announce(text: string): void;
  /** After `path` is gone from disk and the tree: whatever the editor has to
   * do about tabs that pointed at it. */
  onDeleted(path: string): void;
  /** The templates New ▸ Template offers. */
  templateSources(): PresetSource[];
  /** The sizes New Canvas offers. */
  sizeSources(): PresetSource[];
  /** The mode a canvas made in `folder` starts in: its context's. */
  canvasMode(folder: string): ContextCanvasMode;
}

/** The fields of a tree's render context that write. */
export type TreeEditing = Pick<
  TreeRenderContext,
  | "onDragStart"
  | "onDrop"
  | "selectsMany"
  | "onDelete"
  | "editingPath"
  | "onRenameSubmit"
  | "onRenameCancel"
  | "pendingCreate"
  | "onCreateSubmit"
  | "onCreateCancel"
>;

/** What a canvas made for images holds. */
export interface NewCanvasImages {
  /** Their rooted paths. The first gives the canvas its name, its size and,
   * in the space, its folder. */
  images: readonly string[];
  /** Puts them in, once the canvas has opened. */
  opened(path: string): void;
}

export interface TreeActions extends EntryDrag {
  /** The tree listing every root `owns` answers true for: its rows' writes,
   * and the commands run on them, go through `host`. */
  attach(owns: (root: PathRoot) => boolean, host: TreeHost): void;
  /** For a tree of `root`, which hands over its nodes with their paths rooted. */
  editing(root?: PathRoot): TreeEditing;
  startCreate(parentPath: string, type: "file" | "directory", kind?: CreateKind): void;
  startRename(node: SpaceTreeNode): void;
  /** Refreshes and opens the new file — only if the refreshed tree actually
   * drew a row for it: a create into a collapsed folder draws none, and that
   * file isn't pulled onto screen behind the user's back. */
  revealCreated(created: CreateEntryResponse): Promise<void>;
  confirmDelete(nodes: readonly SpaceTreeNode[]): Promise<void>;
  /** Moves `path` to the Trash for an action whose own click was the
   * confirmation: the chat's Undo of something the assistant created. It asks
   * first only when the move would also unpublish or break links, since the
   * click named the Trash, not those, and resolves undefined when the user
   * says no. */
  trash(path: string): Promise<{ unpublishNote?: string } | undefined>;
  /** The empty area below the rows, which takes a drop into `folder`. */
  acceptDrag(event: DragEvent): void;
  /** Resolves once what the drop brought has landed. */
  dropInto(event: DragEvent, folder: string): Promise<void>;
  /** Opens New Canvas, for one beside the document in front or for images.
   * Resolves once the dialog has closed. */
  newCanvas(context: CommandContext, holding?: NewCanvasImages): Promise<void>;
  /** The tree menu's New Note, New Folder and New rows. `arg` names where
   * they make for a menu whose own argument names something else, as a
   * gallery's ⋮ does. `icons` for a menu whose every row wears one. */
  createItems(options?: { arg?: TreeTarget; icons?: boolean }): MenuItem[];
}

// The argument is the row under the pointer — null for empty tree space. A
// document can't contain children, so the create actions give way to
// Duplicate and Rename; only a directory sorts or has properties; only an
// actual row renames or deletes. The disruptive actions sit last:
// a rename can break links into a note, and the other two destroy.
//
// `naming` is set when another surface opened this menu on its own drawing
// of the entry (a gallery tile): a name asked for is typed there.
// `selection` is set when the row is one of several selected together.
// `root` is the tree's, absent for the space; every path is rooted.
export type TreeTarget = {
  root?: PathRoot;
  node: SpaceTreeNode | null;
  /** The folder the empty space around the rows stands for: a zoomed tree's
   * top, or the folder a gallery shows. */
  top?: string;
  naming?: NamingSurface;
  /** Set when that surface sits in an editor group: a dialog the command
   * asks opens over the group. */
  dialogHost?: HTMLElement;
  selection?: SpaceTreeNode[];
};

// A directory is its own target; a file's is its parent, so right-clicking
// a file acts on the folder it is already in.
function parentPathOf(node: SpaceTreeNode | null, root: PathRoot = "space"): string {
  if (!node) return formatRootedPath({ root, path: "" });
  return node.type === "directory" ? node.path : dirnameOf(node.path);
}

const rootOf = (arg?: TreeTarget): PathRoot => arg?.root ?? "space";

// A folder never goes into itself or one below it, and such a drop is
// refused whole, never moving the rest of what was dragged without it.
function intoItself(dragged: readonly SpaceTreeNode[], folder: string): boolean {
  return dragged.some((entry) => entry.type === "directory" && isWithin(entry.path, folder));
}

// Names in a removal's text, quoted as its title quotes one: the first
// ten, then how many more.
function quotedNames(all: readonly string[]): string {
  const names = all.slice(0, 10).map((name) => `"${name}"`);
  const more = all.length - names.length;
  if (more > 0) return `${names.join(", ")} and ${more.toLocaleString()} more`;
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The files left linking to the entries at `paths`, for a removal or a move
 * out of the space to warn which links break. A check that fails warns of
 * nothing: it never holds up the change. */
export async function linksWarning(paths: readonly string[]): Promise<string | undefined> {
  let linked: LinkedFromResponse;
  try {
    linked = await fetchLinkedFrom([...paths]);
  } catch {
    return undefined;
  }
  if (linked.files.length === 0) return undefined;
  const files = quotedNames(linked.files.map(pathTitle));
  const breaking = linked.links === 1 ? "That link" : "Those links";
  return `Linked from ${countText(linked.files.length, "file")}: ${files}. ${breaking} will break.`;
}

/** The folder a create on `arg` lands in. */
export function targetFolder(arg: TreeTarget): string {
  return arg.node === null && arg.top !== undefined ? arg.top : parentPathOf(arg.node, rootOf(arg));
}

export const notFile = (_: CommandContext, arg?: TreeTarget) => arg?.node?.type !== "file";
export const isDirectory = (_: CommandContext, arg: TreeTarget) => arg.node?.type === "directory";
const isRow = (_: CommandContext, arg: TreeTarget) => arg.node !== null;
// Space bookkeeping refuses a library whatever its access, so what only the
// space keeps (New Site, kinds made from a seed) asks this.
export const inSpace = (arg?: TreeTarget) => !isLibraryRoot(rootOf(arg));
// A copy made in a preset folder would count as a preset, never as the
// space's content.
export const amongPresets = (arg?: TreeTarget) => isPresetPath(arg ? targetFolder(arg) : parentPathOf(null));

// The tree menu's glyphs a folder's rows and a file's rows share.
const OPEN = "var(--icon-square-arrow-out)";
const TAB = "var(--icon-panel-top)";
const SIDE = "var(--icon-columns)";
const RENAME = "var(--icon-text-cursor)";
const BOOKMARK = "var(--icon-bookmark)";
const TRASH = "var(--icon-trash)";

// New ▸ Table/Class/Flow/Canvas's seed content. A table gets one starter
// "Name" text column, written by the same serializer every real save uses. A
// Class's depends on its folder, so it is made as the Class is; an empty
// file is already a valid Flow; and a canvas's is written from the size New
// Canvas picks.
function seedForKind(kind: CreateKind | undefined, name: string): { fileName: string; content?: string } {
  if (kind === "table") {
    return {
      fileName: isTableFile(name) ? name : `${name}${TABLE_EXTENSION}`,
      content: serializeTableFile({ ...emptyTable(), columns: [{ id: "name", type: "text", label: "Name" }] }),
    };
  }
  if (kind === "class") return { fileName: isClassFile(name) ? name : `${name}${CLASS_EXTENSION}` };
  if (kind === "flow") {
    return { fileName: isFlowFile(name) ? name : `${name}${FLOW_EXTENSION}` };
  }
  if (kind === "canvas") return { fileName: isCanvasFile(name) ? name : `${name}${CANVAS_EXTENSION}` };
  // A note's typed name that no file can carry (`Part 1: Intro`) is its
  // title: the heading keeps it verbatim and the file takes a name derived
  // from it. Only then — a legal name still makes an empty note titled by its
  // filename, not a heading that repeats it. Nothing derivable leaves the
  // name as typed, for the server to refuse with the rule it broke.
  const derived = illegalEntryNameReason(name) ? entryNameForTitle(name) : "";
  if (derived) return { fileName: `${derived}.md`, content: `# ${name}\n` };
  return { fileName: name };
}

// Undo takes a move back only while a tree's list or a gallery itself has
// focus, never the name field a tree draws inside its list: Undo is an
// editor's or a text field's everywhere else.
export const entriesHaveFocus = (): boolean => document.activeElement?.matches(".tree-list, .editor-gallery") === true;

export function createTreeActions(deps: TreeActionsDeps): TreeActions {
  const hosts: { owns: (root: PathRoot) => boolean; host: TreeHost }[] = [];
  const hostOf = (root: PathRoot): TreeHost | undefined => hosts.find((entry) => entry.owns(root))?.host;
  const hostFor = (path: string): TreeHost | undefined => hostOf(parseRootedPath(path).root);
  // A command runs only where a tree answers for the root, and writes only
  // where the root's access allows it.
  const writable = (arg?: TreeTarget) => hostOf(rootOf(arg)) !== undefined && isWritableRoot(rootOf(arg));
  // A step's moves stay inside one root, so its tree is the one refreshed.
  const undo = createMoveUndo({
    move: (moves, failed) => deps.move(moves, async () => hostFor(moves[0].from)?.refresh(), { failed }),
    announce: (text) => deps.announce(text),
    changed: () => deps.commands.changed(),
  });

  const { start: startDrag, ...drag } = createEntryDrag();
  // Inline-edit state — at most one of these is active at a time, driving
  // the input row the renderer draws in place of a normal label.
  let editingPath: string | undefined;
  let pendingCreate: PendingCreate | undefined;
  // The tree drawing that row, redrawn when it moves to another.
  let fieldHost: TreeHost | undefined;

  function showField(host: TreeHost | undefined, field: { editingPath?: string; pendingCreate?: PendingCreate }) {
    const before = fieldHost;
    editingPath = field.editingPath;
    pendingCreate = field.pendingCreate;
    fieldHost = host;
    if (before && before !== host) before.render();
    host?.render();
  }

  function editing(root: PathRoot = "space"): TreeEditing {
    // Rows are picked together to move or delete them, so a tree whose root
    // takes no writes picks one at a time and takes no Delete key.
    const writes = isWritableRoot(root);
    return {
      onDragStart: startDrag,
      onDrop: (event, node, zone) => handleDrop(event, node, zone, root),
      selectsMany: writes,
      onDelete: writes ? (nodes) => void confirmDelete(nodes) : undefined,
      editingPath,
      onRenameSubmit: commitRename,
      onRenameCancel: cancelRename,
      pendingCreate,
      onCreateSubmit: commitCreate,
      onCreateCancel: cancelCreate,
    };
  }

  // `shown` says whether the user can see where the new file landed: the
  // tree drew a row for it, or another surface drew the name field. Only the
  // user's own create opens in Edit mode: one the assistant made leaves the
  // keyboard in the thread.
  async function revealCreated(
    created: CreateEntryResponse,
    edit: boolean,
    shown?: (path: string) => boolean,
    opened?: (path: string) => void,
  ): Promise<void> {
    const host = hostFor(created.path);
    if (!host) return;
    await host.refresh();
    if (created.type !== "file") return;
    if (!(shown ? shown(created.path) : host.hasRow(created.path))) return;
    void (edit ? openMade(created.path) : deps.openBeside(created.path, false)).then(() => opened?.(created.path));
  }

  // The user's own new file. The rail waits for the tab: with its switch in
  // Settings off, the Canvas app is there only while a canvas is on screen.
  async function openMade(path: string): Promise<void> {
    await deps.openBeside(path, true);
    if (isCanvasFile(path)) deps.showCanvasApp();
  }

  // A name typed on another surface drew no row: the file shows wherever the
  // listing holds it, and a tree listed a folder at a time can't tell.
  const isListed = (path: string) => {
    const host = hostFor(path);
    return host !== undefined && (!host.listsWhole || host.findEntry(path) !== undefined);
  };

  // ---- create ------------------------------------------------------------

  function startCreate(parentPath: string, type: "file" | "directory", kind?: CreateKind): void {
    beginCreate({ parentPath, type, kind });
  }

  function beginCreate(pending: PendingCreate): void {
    const host = hostFor(pending.parentPath);
    if (!host) return;
    // The input row is drawn as a child of `parentPath`'s list, so a
    // collapsed target needs expanding first or the row is created invisibly.
    host.expand(pending.parentPath);
    showField(host, { pendingCreate: pending });
  }

  function cancelCreate(): void {
    showField(undefined, {});
  }

  async function commitCreate(pending: PendingCreate, rawValue: string): Promise<void> {
    const host = hostFor(pending.parentPath);
    showField(undefined, {});
    await createNamed(pending, rawValue, (path) => host?.hasRow(path) ?? false);
  }

  // The write behind a create, whichever surface its name was typed on.
  async function createNamed(
    { parentPath, type, kind, template }: PendingCreate,
    rawValue: string,
    shown: (path: string) => boolean,
  ): Promise<void> {
    const name = rawValue.trim();
    if (!name) return;

    try {
      if (template) {
        const created = await postCreateFromTemplate(template.path, parentPath, name, template.source);
        await hostFor(parentPath)?.refresh();
        // A folder opens at its README, the one file every folder template has.
        const opened = created.type === "file" ? created.path : `${created.path}/README.md`;
        if (shown(created.path)) void openMade(opened);
        return;
      }
      const seeded = type === "file" ? seedForKind(kind, name) : { fileName: name, content: undefined };
      const { fileName } = seeded;
      const content = type === "file" && kind === "class" ? await classSeed(parentPath) : seeded.content;
      const created = await postCreateEntry(parentPath, fileName, type, content);
      await revealCreated(created, true, shown);
    } catch (error) {
      const kindLabel = template ? template.label : (kind ?? (type === "file" ? "note" : "folder"));
      window.alert(error instanceof Error ? error.message : `Failed to create ${kindLabel}.`);
    }
  }

  // New Canvas asks for the name, the folder and the size together, so the
  // file is written where it stays, with its size or as infinite, from the
  // start. `parentPath` is the folder it starts on.
  async function newCanvas(context: CommandContext, parentPath: string, holding?: NewCanvasImages): Promise<void> {
    const [first] = holding?.images ?? [];
    const [format, imageSize] = await Promise.all([
      import("../../src/protocol/canvasFile.ts"),
      first === undefined ? undefined : readPictureSize(first),
    ]);
    const own = imageSize && {
      width: clampCanvasSide(imageSize.width),
      height: clampCanvasSide(imageSize.height),
    };
    await openNewCanvasDialog(deps.dialog(), {
      folder: parentPath,
      name: first === undefined ? undefined : stripExtension(basenameOf(first)),
      sources: () => deps.sizeSources(),
      size: own ?? lastCanvasSize.get() ?? format.DEFAULT_CANVAS_SIZE,
      startsInfinite: (folder) => deps.canvasMode(folder).mode.get() === "infinite",
      modeRead: (folder) => deps.canvasMode(folder).read,
      manage: () => void deps.commands.run(MANAGE_PRESETS, context, { kind: "sizes" }),
      create: async ({ name, folder, width, height, ppi, infinite }) => {
        const { fileName } = seedForKind("canvas", name);
        const canvas = { width, height, ...(ppi ? { ppi } : {}), ...(infinite ? { infinite } : {}), layers: [] };
        const content = format.newCanvasHtml(canvas, joinSpacePath(folder, fileName));
        const created = await postCreateEntry(folder, fileName, "file", content);
        // An image's own size was nobody's pick, so the next canvas doesn't
        // start at it.
        const picked = own?.width !== width || own.height !== height;
        if (!infinite && picked) lastCanvasSize.set({ width, height });
        const { mode } = deps.canvasMode(folder);
        if ((mode.get() === "infinite") !== infinite) mode.set(infinite ? "infinite" : "fixed");
        await revealCreated(created, true, isListed, holding?.opened);
      },
    });
  }

  // An image's own folder, as New Canvas on its row takes, else the folder of
  // the document in front. An image a canvas owns is in a folder that goes
  // when that canvas does, so the new one is made beside it instead.
  function canvasFolder(context: CommandContext, holding?: NewCanvasImages): string {
    const [first] = holding?.images ?? [];
    if (first === undefined || isLibraryPath(first)) return parentPathOf(focusedEntry(context));
    const folder = dirnameOf(first);
    return hostOf("space")?.findEntry(`${folder}.html`) && isCanvasFile(`${folder}.html`) ? dirnameOf(folder) : folder;
  }

  // A Class made in a folder reads its own folder, its fields the keys the
  // folder's notes already use. It names it `this.file.folder`, not by path,
  // so a moved Class or a template's copy reads the folder it lands in. One
  // made at the space's top reads the whole space, so it starts with no
  // field: the top folder's keys say little of it.
  async function classSeed(parentPath: string): Promise<string> {
    const filter: ClassRule[] =
      parentPath === "" ? [] : [{ property: "file.folder", test: "is", values: [THIS_FOLDER] }];
    const fields = parentPath === "" ? [] : suggestedFields(await fetchFolderRows(parentPath).catch(() => []));
    return serializeClassFile({ ...emptyClass(), filter, fields });
  }

  // ---- rename ------------------------------------------------------------

  function startRename(node: SpaceTreeNode): void {
    showField(hostFor(node.path), { editingPath: node.path });
  }

  function cancelRename(): void {
    showField(undefined, {});
  }

  function commitRename(node: SpaceTreeNode, rawValue: string): void {
    // Closes the input immediately rather than waiting on the network — the
    // label reverts to its old name until (if the rename succeeds) the
    // move's own refresh shows the new one.
    showField(undefined, {});
    void renameNamed(node, rawValue);
  }

  // The write behind a rename, whichever surface its name was typed on.
  // Resolves to where the entry is afterwards, moved or not.
  async function renameNamed(node: SpaceTreeNode, rawValue: string): Promise<string> {
    const newName = rawValue.trim();
    if (!newName || newName === node.name) return node.path;

    // Refused here rather than left to the server, whose message can't know
    // the entry is a note — and so can't point at the heading, which takes
    // the characters the name can't.
    const illegal = node.type === "file" && isMarkdownFile(node.name) ? illegalEntryNameReason(newName) : null;
    if (illegal) {
      window.alert(`${illegal}. A note's title can hold any text: edit its heading instead.`);
      return node.path;
    }

    const host = hostFor(node.path);
    if (!host) return node.path;
    const moves = [{ from: node.path, to: joinSpacePath(dirnameOf(node.path), newName) }];
    const [moved] = await deps.move(moves, () => host.refresh());
    undo.record("rename", moves, [moved]);
    return moved?.path ?? node.path;
  }

  // ---- duplicate ---------------------------------------------------------

  // The copy opens straight into rename: the server's `name 2` is a
  // placeholder, and naming the copy is nearly always the next step. The
  // rename starts after the open settles, or the editor takes focus from it.
  //
  // Named on another surface, the copy opens once named instead: opened
  // first, it would hide the field it is being named in.
  async function duplicate(node: SpaceTreeNode, naming?: NamingSurface): Promise<void> {
    const host = hostFor(node.path);
    if (!host) return;
    try {
      const created = await postDuplicateEntry(node.path);
      await host.refresh();
      if (naming) {
        // A tree listed a folder at a time may not hold the copy's folder.
        const copy = host.findEntry(created.path) ?? {
          name: basenameOf(created.path),
          path: created.path,
          type: "file",
        };
        naming.rename(copy.path, (name) => void renameNamed(copy, name).then(deps.openBeside));
        return;
      }
      if (!host.hasRow(created.path)) return;
      await deps.openBeside(created.path);
      const copy = host.children(dirnameOf(created.path))?.find((row) => row.path === created.path);
      if (copy) startRename(copy);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Failed to duplicate.");
    }
  }

  // ---- drag: move, reorder, import ---------------------------------------

  // An entry already in the folder stays where it is.
  async function moveEntries(host: TreeHost, nodes: readonly SpaceTreeNode[], destinationParentPath: string) {
    const moves = nodes
      .filter((node) => dirnameOf(node.path) !== destinationParentPath)
      .map((node) => ({ from: node.path, to: joinSpacePath(destinationParentPath, basenameOf(node.path)) }));
    const settleTaken = (refused: readonly TakenMove[], moved: number) => settleTakenNames(host, nodes, refused, moved);
    undo.record("move", moves, await deps.move(moves, () => host.refresh(), { settleTaken }));
  }

  // A drop's names its folder already has, asked about once for the whole
  // drop. Keep both moves each in under the free name the server found.
  // Replace removes what is in the way first, as Delete would, and is offered
  // only when every entry on both sides is a file: replacing a folder would
  // take everything it holds.
  async function settleTakenNames(
    host: TreeHost,
    nodes: readonly SpaceTreeNode[],
    refused: readonly TakenMove[],
    moved: number,
  ): Promise<TakenAnswer[] | undefined> {
    const trash = deps.moveToTrash.get();
    const isFile = (path: string) => nodes.find((node) => node.path === path)?.type === "file";
    // A canvas can collide on its assets alone. Never remove an unrelated
    // entry in order to free the name of its companion folder.
    const replaceable = refused.every(
      ({ move, taken }) => taken.type === "file" && isFile(move.from) && isNamed(taken.name, basenameOf(move.to)),
    );
    const choice = await deps.dialog().choose({
      ...takenPrompt(host, refused, moved, replaceable ? trash : undefined),
      buttons: [
        { id: "keep", label: "Keep both", primary: true },
        ...(replaceable ? [{ id: "replace", label: "Replace", danger: true }] : []),
      ],
    });
    if (choice === "keep") {
      return refused.map(({ move, free }) => ({ move: { ...move, to: joinSpacePath(dirnameOf(move.to), free) } }));
    }
    if (choice !== "replace") return undefined;
    return refused.map(({ move, taken }) => ({
      move,
      before: async () => {
        const path = joinSpacePath(dirnameOf(move.to), taken.name);
        const result = await postDeleteEntry(path, trash);
        deps.onDeleted(path);
        if (result.companion) deps.onDeleted(result.companion);
        return result.pendingUnpublish > 0 ? queuedUnpublishNote(result.pendingUnpublish) : undefined;
      },
    }));
  }

  // The title names what is in the way as its folder spells it. `replaced`
  // is the Move to trash setting Replace follows, undefined with no Replace.
  function takenPrompt(host: TreeHost, refused: readonly TakenMove[], moved: number, replaced: boolean | undefined) {
    const [first] = refused;
    const folder = `"${folderTitle(dirnameOf(first.move.to))}"`;
    const one = refused.length === 1;
    const title = one
      ? `${folder} already has "${first.taken.name}"`
      : `${folder} already has ${refused.length.toLocaleString()} of these names`;
    const yours = quotedNames(refused.map(({ move }) => basenameOf(move.from)));
    const frees = quotedNames(refused.map(({ free }) => free));
    let message: string;
    if (replaced === undefined) {
      message = one
        ? `Move yours in as ${frees}, keeping both?`
        : `${yours} will be moved in as ${frees}, keeping both.`;
    } else {
      const which = one ? "the one already there, which" : "the ones already there, which";
      const goes = replaced
        ? `${one ? "goes" : "go"} to ${host.trashName}.`
        : `${one ? "is" : "are"} deleted. This cannot be undone.`;
      message = `Keep both, moving ${one ? "yours" : yours} in as ${frees}, or replace ${which} ${goes}`;
    }
    if (moved > 0) message += moved === 1 ? " The other item has moved." : ` The other ${moved} items have moved.`;
    return { title, message };
  }

  // OS-file counterpart to create: a drop from the desktop delivers real
  // `File` objects rather than a tree node's text/plain path. Only `.md` is
  // accepted — the one extension a bare drop can adopt without guessing at
  // frontmatter. A name collision (409) is reported but doesn't abort the
  // rest of the drop.
  async function importDroppedFiles(host: TreeHost, files: readonly File[], parentPath: string): Promise<void> {
    host.expand(parentPath);
    const result = await importDropped(files, parentPath, {
      dialog: deps.dialog(),
      createEntry: postCreateEntry,
      upload: postUploadFile,
    });
    await host.refresh();
    const last = result.imported.at(-1);
    if (last && host.hasRow(last)) void deps.open(last);
    const problems = describeImportProblems(result);
    if (problems) window.alert(problems);
  }

  // A thread's image dropped on a folder: a copy saved there, its own name
  // stepped around a taken one, as a desktop file's is.
  async function saveDroppedImage(host: TreeHost, image: ChatImageRef, folder: string): Promise<void> {
    host.expand(folder);
    try {
      await saveChatImageCopy(image, folder);
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Failed to save the image.");
    }
    await host.refresh();
  }

  // What a drop on a tree of `root` moves: the entries the drag carries, never
  // text that only reads as a path. Entries of another root stay where they
  // are: carried across, a move would be a copy.
  function draggedInto(event: DragEvent, root: PathRoot): SpaceTreeNode[] | undefined {
    const dragged = drag.draggedEntries(event);
    if (!dragged) return undefined;
    return dragged.every((entry) => sameRoot(parseRootedPath(entry.path).root, root)) ? dragged : undefined;
  }

  function handleDrop(event: DragEvent, node: SpaceTreeNode, zone: DropZone, root: PathRoot): void {
    const host = hostOf(root);
    if (!host) return;
    // "into" only ever applies to a directory target — the destination is
    // the directory itself. Otherwise the drop is a sibling placement next
    // to `node`, so the destination is the folder containing `node`, even
    // when `node` is a directory — it is not its own container here.
    const destinationParentPath = zone === "into" ? node.path : dirnameOf(node.path);

    // A drop carrying real OS files is unrelated to the in-tree drag state
    // below, which only the tree's own dragstart ever sets.
    const files = desktopFiles(event);
    if (files.length) {
      void importDroppedFiles(host, files, destinationParentPath);
      return;
    }
    const image = droppedChatImage(event);
    if (image) {
      void saveDroppedImage(host, image, destinationParentPath);
      return;
    }

    if (host.takeDrop?.(event, destinationParentPath)) return;

    const dragged = draggedInto(event, root);
    if (!dragged || dragged.some((entry) => entry.path === node.path)) return;
    if (intoItself(dragged, destinationParentPath)) return;

    if (zone !== "into" && dragged.every((entry) => dirnameOf(entry.path) === destinationParentPath)) {
      host.reorder?.(dragged, node, zone);
      return;
    }

    void moveEntries(host, dragged, destinationParentPath);
  }

  // By the rule the rows follow: the tree's own drags, files and a thread's
  // images.
  function acceptDrag(event: DragEvent): void {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = treeDropEffect(event);
  }

  // Everything the drop carries is read before the first await: its data is
  // gone once the drop's handlers return.
  async function dropInto(event: DragEvent, folder: string): Promise<void> {
    event.preventDefault();
    const { root } = parseRootedPath(folder);
    const host = hostOf(root);
    if (!host) return;
    const files = desktopFiles(event);
    if (files.length) return importDroppedFiles(host, files, folder);
    const image = droppedChatImage(event);
    if (image) return saveDroppedImage(host, image, folder);
    if (host.takeDrop?.(event, folder)) return;
    const dragged = draggedInto(event, root);
    if (dragged && !intoItself(dragged, folder)) await moveEntries(host, dragged, folder);
  }

  // ---- the right-click menu ---------------------------------------------

  // A key, the palette or the menu bar hands no row, so the entry open in the
  // focused group stands in: a create lands in its folder (the space root for
  // a tab outside the space's tree), and Rename and Delete take it when it is
  // a file in a tree that writes. For a name, the tree comes up, since it is
  // typed into a row there.
  const focusedEntry = (context: CommandContext): SpaceTreeNode | null => {
    const path = tabPath(context.tab);
    return (path === undefined ? undefined : hostOf("space")?.findEntry(path)) ?? null;
  };
  // A library's tab may hold a file its tree hasn't listed, so its node is
  // built from the tab, as a gallery tile's is.
  function focusedTarget(context: CommandContext): TreeTarget | undefined {
    const { tab } = context;
    const rooted = tabPath(tab);
    if (rooted === undefined) return undefined;
    if (!isLibraryPath(rooted)) {
      const node = focusedEntry(context);
      return node ? { node } : undefined;
    }
    const { root, path } = parseRootedPath(rooted);
    if (!path) return undefined;
    const type = tab.kind === "gallery" ? "directory" : "file";
    return { root, node: hostOf(root)?.findEntry(rooted) ?? { name: basenameOf(path), path: rooted, type } };
  }
  const focusedFile = (context: CommandContext): SpaceTreeNode | undefined => {
    const target = focusedTarget(context);
    return target?.node?.type === "file" && writable(target) ? target.node : undefined;
  };
  const creates = (type: "file" | "directory", kind?: CreateKind) => (context: CommandContext, arg?: TreeTarget) => {
    const parentPath = arg ? targetFolder(arg) : parentPathOf(focusedEntry(context));
    if (arg?.naming) {
      const pending = { parentPath, type, kind };
      arg.naming.create(pending, (name) => void createNamed(pending, name, isListed));
      return;
    }
    if (!arg) hostFor(parentPath)?.bringIntoView(parentPath);
    startCreate(parentPath, type, kind);
  };
  // New ▸ Template's items, as the templates hold them: a group is a
  // submenu, and each template is made where New was chosen.
  // A template's row in New ▸ Template: a copy of it made where New was
  // chosen, a folder template copied whole.
  function templateLeaf(row: PresetRow, target: TreeTarget): MenuItem {
    const type = row.icon.glyph === "folder" ? "directory" : "file";
    const source = row.pragma ? "pragma" : undefined;
    return {
      label: row.label,
      run: () => void createFromTemplate({ path: row.path, label: row.label, source }, type, target),
    };
  }
  // The name a copy starts with is asked for before the field is drawn, so
  // nothing typed is ever replaced by its arrival.
  async function createFromTemplate(
    template: { path: string; label: string; source?: "pragma" },
    type: "file" | "directory",
    target: TreeTarget,
  ): Promise<void> {
    const initialName = await fetchTemplateStartingName(template.path, template.source).catch(() => "");
    const pending: PendingCreate = { parentPath: targetFolder(target), type, template };
    if (initialName) pending.initialName = initialName;
    if (target.naming) target.naming.create(pending, (name) => void createNamed(pending, name, isListed));
    else beginCreate(pending);
  }
  const { commands, menus } = deps;
  const createsHere = (context: CommandContext, arg?: TreeTarget) => notFile(context, arg) && writable(arg);
  const seedsHere = (context: CommandContext, arg?: TreeTarget) => notFile(context, arg) && inSpace(arg);
  commands.register({ id: "tree.newNote", label: "New Note", when: createsHere, run: creates("file", "note") });
  commands.register({ id: "tree.newFolder", label: "New Folder", when: createsHere, run: creates("directory") });
  commands.register({ id: "tree.newTable", label: "New Table", when: seedsHere, run: creates("file", "table") });
  commands.register({ id: "tree.newFlow", label: "New Flow", when: seedsHere, run: creates("file", "flow") });
  commands.register({
    id: "tree.newCanvas",
    label: "New Canvas",
    when: seedsHere,
    run: (context, arg?: TreeTarget) => void newCanvas(context, arg ? targetFolder(arg) : canvasFolder(context)),
  });
  commands.register({
    id: "tree.newClass",
    label: "New Class",
    when: seedsHere,
    run: creates("file", "class"),
  });
  commands.register({
    id: "tree.duplicate",
    label: "Duplicate",
    when: (_, arg: TreeTarget) => arg.node?.type === "file" && writable(arg),
    run: (_, arg: TreeTarget) => {
      if (arg.node) void duplicate(arg.node, arg.naming);
    },
  });
  commands.register({
    id: "tree.rename",
    label: "Rename…",
    when: (context, arg?: TreeTarget) =>
      arg ? isRow(context, arg) && writable(arg) : focusedFile(context) !== undefined,
    run: (context, arg?: TreeTarget) => {
      const node = arg ? arg.node : focusedFile(context);
      if (!node) return;
      if (arg?.naming) {
        arg.naming.rename(node.path, (name) => void renameNamed(node, name));
        return;
      }
      if (!arg) hostFor(node.path)?.bringIntoView(node.path);
      startRename(node);
    },
  });
  commands.register({
    id: "tree.delete",
    label: "Delete",
    when: (context, arg?: TreeTarget) => {
      if (!arg) return focusedFile(context) !== undefined;
      if (!writable(arg)) return false;
      return arg.selection ? arg.selection.length > 0 : isRow(context, arg);
    },
    run: (context, arg?: TreeTarget) => {
      const node = arg ? arg.node : focusedFile(context);
      void confirmDelete(arg?.selection ?? (node ? [node] : []), arg?.dialogHost);
    },
  });
  const takesBack = (direction: MoveDirection, word: string) => ({
    menuLabel: () => `${word} ${undo.next(direction) === "rename" ? "Rename" : "Move"}`,
    when: () => undo.next(direction) !== undefined,
    run: () => undo.take(direction),
  });
  commands.register({ id: "tree.undoMove", label: "Undo Move or Rename", ...takesBack("undo", "Undo") });
  commands.register({ id: "tree.redoMove", label: "Redo Move or Rename", ...takesBack("redo", "Redo") });
  const isFolderRow = (context: CommandContext, arg: unknown) => isDirectory(context, arg as TreeTarget);
  const notFolderRow = (context: CommandContext, arg: unknown) => !isFolderRow(context, arg);
  // A gallery tile opens this menu too (`naming`), where Mod+click opens a
  // new tab and Alt+click zooms nothing.
  const onTile = (arg: unknown) => (arg as TreeTarget | undefined)?.naming !== undefined;
  const newTabClicks = (_: CommandContext, arg: unknown) =>
    onTile(arg) ? NEW_TAB_CLICKS : NEW_TAB_CLICKS_WHERE_MOD_SELECTS;
  // A flyout's rows run with the menu's argument, not their parent row's, so
  // `arg` rides on every row, the flyout's included.
  function createItems(options: { arg?: TreeTarget; icons?: boolean } = {}): MenuItem[] {
    const { arg, icons = false } = options;
    const on = arg ? { arg } : {};
    const glyph = (token: string) => (icons ? { glyph: token } : {});
    const kind = (entry: EntryGlyph) => (icons ? { className: SLOT_SIZED, entryIcon: { glyph: entry } } : {});
    return [
      { command: "tree.newNote", group: "create", ...glyph("var(--icon-file-plus)"), ...on },
      { command: "tree.newFolder", group: "create", ...glyph("var(--icon-folder-plus)"), ...on },
      {
        label: "New",
        group: "new",
        ...glyph("var(--icon-square-plus)"),
        // No Applet here: an Applet is code, written or copied in, so there is
        // no empty one worth seeding.
        submenu: [
          { command: "tree.newTable", label: "Table", ...kind("table"), ...on },
          { command: "tree.newFlow", label: "Flow", ...kind("flow"), ...on },
          { command: "tree.newCanvas", label: "Canvas", ...kind("canvas"), ...on },
          { command: "tree.newClass", label: "Class", ...kind("class"), ...on },
          {
            label: "Template",
            group: "template",
            ...glyph("var(--icon-template)"),
            ...on,
            when: (context, target) => seedsHere(context, target as TreeTarget) && !amongPresets(target as TreeTarget),
            search: (_, target) =>
              presetSearch(deps.templateSources(), "Search templates", (row) =>
                templateLeaf(row, target as TreeTarget),
              ),
            submenu: (_, target) =>
              presetMenuItems(deps.templateSources(), (row) => templateLeaf(row, target as TreeTarget)),
          },
          { command: "tree.newSite", label: "Site…", group: "site", ...kind("site"), ...on },
        ],
      },
    ];
  }
  // A tile's entry has a row to bring up; a row is already in view.
  const revealItems = (group: string, when: (context: CommandContext, arg: unknown) => boolean): MenuItem[] => [
    { command: "space.reveal", group, glyph: "var(--icon-space)", when: (c, arg) => onTile(arg) && when(c, arg) },
    { command: "library.reveal", group, glyph: "var(--icon-library)", when: (c, arg) => onTile(arg) && when(c, arg) },
  ];
  const showAssets = (node?: SpaceTreeNode | null): MenuItem[] =>
    node?.canvasAssets
      ? [
          {
            command: "gallery.openFolderInNewTab",
            label: "Show assets",
            arg: { folder: node.canvasAssets },
            group: "open",
            glyph: "var(--icon-folder-open)",
          },
        ]
      : [];
  menus.register("editor.toolbar", (context) =>
    context.tab.kind === "canvas" ? showAssets(focusedEntry(context)) : [],
  );
  // Every row wears an icon, so the labels keep one column whichever rows show.
  menus.register("tree", (_, target) => [
    // A click on a row opens its file, where a tile's previews or plays it.
    { command: "editor.open", group: "open", glyph: OPEN, when: (_, arg) => onTile(arg) },
    { command: "editor.openInNewTab", group: "open", glyph: TAB, clicks: newTabClicks, keys: NEW_TAB_KEYS },
    { command: "editor.openToSide", group: "open", glyph: SIDE, clicks: SIDE_CLICKS, keys: SIDE_KEYS },
    { command: "editor.editToSide", group: "open", glyph: "var(--icon-file-pen)" },
    ...showAssets((target as TreeTarget | undefined)?.node),
    // A file's Duplicate, Rename…, Bookmark and Reveal sit after the ways to
    // open it, and a folder's Rename…, Bookmark and Reveal after its own.
    { command: "tree.duplicate", group: "bookmark", glyph: "var(--icon-copy-plus)" },
    { command: "tree.rename", group: "bookmark", glyph: RENAME, when: notFolderRow },
    { command: "bookmarks.add", group: "bookmark", glyph: BOOKMARK, when: notFolderRow },
    { command: "bookmarks.edit", group: "bookmark", glyph: BOOKMARK, when: notFolderRow },
    ...revealItems("bookmark", notFolderRow),
    ...createItems({ icons: true }),
    { command: "site.settings", group: "site", className: SLOT_SIZED, entryIcon: { glyph: "site" } },
    { command: "gallery.openFolder", group: "view", glyph: OPEN, when: isDirectory },
    { command: "gallery.openFolderInNewTab", group: "view", glyph: TAB, clicks: newTabClicks, keys: NEW_TAB_KEYS },
    { command: "gallery.openFolderToSide", group: "view", glyph: SIDE, clicks: SIDE_CLICKS, keys: SIDE_KEYS },
    {
      command: "tree.zoomIn",
      group: "view",
      glyph: "var(--icon-focus)",
      clicks: (_, arg) => (onTile(arg) ? undefined : ["Alt+Click"]),
      // As set in Settings › Shortcuts, which may differ from the default.
      keys: (_, arg) => (onTile(arg) ? undefined : deps.keybindings.chordsFor("tree.zoomIn")),
    },
    { command: "tree.rename", group: "folder-bookmark", glyph: RENAME, when: isFolderRow },
    { command: "bookmarks.add", group: "folder-bookmark", glyph: BOOKMARK, when: isFolderRow },
    { command: "bookmarks.edit", group: "folder-bookmark", glyph: BOOKMARK, when: isFolderRow },
    ...revealItems("folder-bookmark", isFolderRow),
    // A context is set in its AGENTS.md, so the row wears that file's mark.
    { command: "tree.context", group: "folder", className: SLOT_SIZED, entryIcon: { glyph: "scope" } },
    { command: "threads.showContext", group: "folder", glyph: "var(--icon-threads)" },
    {
      command: "search.inFolder",
      group: "folder",
      glyph: "var(--icon-search)",
      when: (_, arg) => inSpace(arg as TreeTarget),
    },
    copyPathItem({ group: "copy", icons: true }),
    {
      command: "tree.delete",
      group: "delete",
      glyph: TRASH,
      label: () => removalLabel(deps.moveToTrash.get()),
      danger: true,
    },
  ]);
  // A right-click on one of several selected rows: only what acts on them all.
  menus.register("tree-selection", [
    {
      command: "tree.delete",
      group: "delete",
      glyph: TRASH,
      label: (_, arg) => {
        const count = (arg as TreeTarget).selection?.length ?? 0;
        const items = countText(count, "Item");
        return deps.moveToTrash.get() ? `Move ${items} to trash` : `Delete ${items}`;
      },
      danger: true,
    },
  ]);
  deps.keybindings.register({ key: "F2", command: "tree.rename" });
  deps.keybindings.register({ key: "Mod+Z", command: "tree.undoMove", when: entriesHaveFocus });
  deps.keybindings.register({ key: "Mod+Shift+Z", command: "tree.redoMove", when: entriesHaveFocus });
  if (currentPlatform() !== "mac")
    deps.keybindings.register({ key: "Ctrl+Y", command: "tree.redoMove", when: entriesHaveFocus });
  // A browser opens a window of its own on Mod+N and never hands it to the
  // page, so only the desktop app binds it.
  if (window.pragmaElectron) deps.keybindings.register({ key: "Mod+N", command: "tree.newNote" });
  menus.register(COMMAND_PALETTE, [
    { command: "tree.newNote" },
    { command: "tree.newFolder" },
    { command: "tree.newTable" },
    { command: "tree.newFlow" },
    { command: "tree.newClass" },
    { command: "tree.rename", label: "Rename File…" },
    { command: "tree.undoMove" },
    { command: "tree.redoMove" },
  ]);

  // ---- delete ------------------------------------------------------------

  // Bumped on every request so a slower, earlier pre-check can't open a
  // dialog for a node the user has since moved on from.
  let deleteConfirmToken = 0;

  // The removal itself already succeeded: Unpublish just didn't go through
  // for some documents, which stay queued in their site's _queue.json.
  function queuedUnpublishNote(pending: number): string {
    return pending === 1
      ? "1 published document couldn't be unpublished from its site yet. It remains queued for later."
      : `${pending} published documents couldn't be unpublished from their sites yet. They remain queued for later.`;
  }

  /** What a removal warns of besides what it takes: links it breaks, and
   * what its owner adds, such as pages it unpublishes. */
  interface RemovalWarnings {
    links?: string;
    owner?: string;
  }

  async function removalWarnings(
    host: TreeHost,
    nodes: readonly SpaceTreeNode[],
    trash: boolean,
  ): Promise<RemovalWarnings> {
    const [links, owner] = await Promise.all([
      linksWarning(nodes.map((node) => node.path)),
      host.removalWarning?.(nodes, trash),
    ]);
    return { links, owner };
  }

  // How many files the folders among `nodes` hold; undefined when the tree
  // can't count them.
  async function filesInside(host: TreeHost, nodes: readonly SpaceTreeNode[]): Promise<number | undefined> {
    const folders = nodes.filter((node) => node.type === "directory");
    if (host.listsWhole) {
      return folders.reduce((sum, folder) => sum + flattenTreeFilePaths(folder.children ?? []).length, 0);
    }
    const { countFiles } = host;
    if (!countFiles) return folders.length === 0 ? 0 : undefined;
    try {
      const counts = await Promise.all(folders.map((folder) => countFiles(folder.path)));
      return counts.reduce((sum, count) => sum + count, 0);
    } catch {
      return undefined;
    }
  }

  // What removing `nodes` asks before they go, the same from the delete
  // dialog and from the chat's Undo. With `files` uncounted, it says what goes
  // without a number.
  function removalPrompt(
    host: TreeHost,
    nodes: readonly SpaceTreeNode[],
    trash: boolean,
    also: RemovalWarnings,
    files: number | undefined,
  ) {
    const [node] = nodes;
    const { trashName } = host;
    const count = `${nodes.length.toLocaleString()} Items`;
    let message: string;
    const warnings: string[] = [];
    if (nodes.length > 1) {
      const names = quotedNames(nodes.map((each) => each.name));
      message = trash
        ? `These ${count.toLowerCase()} will be moved to ${trashName}: ${names}.`
        : `This permanently deletes these ${count.toLowerCase()}: ${names}. This cannot be undone.`;
      const folders = nodes.filter((each) => each.type === "directory");
      if (files !== undefined && files > 0) {
        const holds = folders.length === 1 ? "The folder among them holds" : "The folders among them hold";
        const counted = countText(files, "file");
        warnings.push(`${holds} ${counted}, which will be ${trash ? `moved to ${trashName}` : "deleted"} too.`);
      } else if (files === undefined && folders.length > 0) {
        const inside = folders.length === 1 ? "the folder" : "the folders";
        warnings.push(`Everything inside ${inside} among them will be ${trash ? "moved" : "deleted"} too.`);
      }
    } else if (node.type === "directory") {
      message = trash ? `This folder will be moved to ${trashName}.` : "Are you sure you want to delete this folder?";
      if (files === undefined) {
        warnings.push(trash ? "Everything inside it will be moved too." : "Everything inside it will be deleted.");
      } else if (files > 0) {
        warnings.push(
          trash
            ? `This folder is not empty. If you continue, the ${countText(files, "file")} inside this folder will be moved to ${trashName} too.`
            : `This folder is not empty. If you continue, the ${countText(files, "file")} inside this folder will be deleted.`,
        );
      }
    } else {
      message = trash
        ? `This file will be moved to ${trashName}.`
        : "This permanently deletes the file. This cannot be undone.";
    }
    const owners = nodes.filter((each) => each.canvasAssets);
    if (owners.length) {
      const target = owners.length === 1 ? "the canvas" : "these canvases";
      warnings.push(`Images stored with ${target} will be ${trash ? `moved to ${trashName}` : "deleted"} too.`);
    }
    if (also.links) warnings.push(also.links);
    if (also.owner) warnings.push(also.owner);
    const target = nodes.length > 1 ? count : node.type === "directory" ? `"${node.name}" folder` : `"${node.name}"`;
    return { ...removalDialog(target, trash), message, warning: warnings.join(" ") || undefined };
  }

  // Async only because of the links, published-document and file-count pre-checks.
  async function confirmDelete(nodes: readonly SpaceTreeNode[], dialogHost?: HTMLElement): Promise<void> {
    if (nodes.length === 0) return;
    const host = hostFor(nodes[0].path);
    if (!host) return;
    const token = ++deleteConfirmToken;
    const trash = deps.moveToTrash.get();
    const [also, files] = await Promise.all([removalWarnings(host, nodes, trash), filesInside(host, nodes)]);
    if (token !== deleteConfirmToken) return; // a newer delete request has since started

    let pendingUnpublish = 0;
    let failed: string[] = [];
    const prompt = removalPrompt(host, nodes, trash, also, files);
    const deleted = await deps.dialog().confirm({
      ...prompt,
      host: dialogHost,
      action: async () => {
        pendingUnpublish = 0;
        failed = [];
        const removed: string[] = [];
        for (const node of nodes) {
          try {
            // The setting as read when the dialog opened, so the action is the one its labels name.
            const result = await postDeleteEntry(node.path, trash);
            removed.push(node.path);
            if (result.companion) removed.push(result.companion);
            pendingUnpublish += result.pendingUnpublish;
          } catch (error) {
            if (nodes.length === 1) throw error;
            const reason = error instanceof Error ? error.message : prompt.failureMessage;
            failed.push(`${node.name}: ${reason}`);
          }
        }
        // With nothing gone the dialog stays open on why, to try again; with
        // some gone, it closes and the rest are reported after.
        if (removed.length === 0) throw new Error(failed.join("; "));
        await host.refresh();
        for (const path of removed) deps.onDeleted(path);
      },
    });
    if (!deleted) return;
    const notes: string[] = [];
    if (failed.length > 0) {
      const heading = trash ? "Couldn't move everything to the Trash." : "Couldn't delete everything.";
      notes.push(`${heading}\n\n${failed.join("\n")}`);
    }
    if (pendingUnpublish > 0) {
      notes.push(`${trash ? "Moved to the Trash." : "Deleted."} ${queuedUnpublishNote(pendingUnpublish)}`);
    }
    if (notes.length > 0) window.alert(notes.join("\n\n"));
  }

  async function trash(path: string): Promise<{ unpublishNote?: string } | undefined> {
    const host = hostFor(path);
    const node = host?.findEntry(path);
    if (host && node) {
      const also = await removalWarnings(host, [node], true);
      if (also.links || also.owner) {
        const prompt = removalPrompt(host, [node], true, also, await filesInside(host, [node]));
        if (!(await deps.dialog().confirm(prompt))) return undefined;
      }
    }
    const result = await postDeleteEntry(path, true);
    await host?.refresh();
    deps.onDeleted(path);
    if (result.companion) deps.onDeleted(result.companion);
    return { unpublishNote: result.pendingUnpublish > 0 ? queuedUnpublishNote(result.pendingUnpublish) : undefined };
  }

  return {
    attach: (owns, host) => {
      hosts.push({ owns, host });
    },
    editing,
    startCreate,
    startRename,
    revealCreated: (created) => revealCreated(created, false),
    confirmDelete,
    trash,
    acceptDrag,
    dropInto,
    newCanvas: (context, holding) => newCanvas(context, canvasFolder(context, holding), holding),
    ...drag,
    createItems,
  };
}
