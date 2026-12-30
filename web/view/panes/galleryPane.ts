// The gallery pane: one folder's entries as a grid of tiles or cards, in the
// space or a library (docs/architecture.md's Workspace and UI ownership section). A folder of
// thousands stays light: only the rows on screen exist, and a thumbnail is
// made once, by whichever browser first shows it, then kept by the host.
//
// A click on a picture, video or note previews it over the grid, a note as
// its reading view, and on anything else selects it; a double-click or Enter
// opens it in this tab, and Back comes back here. A tile's right-click menu
// is its tree row's, with any name it asks for typed on the tile; the space
// around the tiles has the toolbar's. A card is a tile in all of this.
//
// Tiles come in the order the folder shows, the tree's, which a drag
// arranges while that is manual order. A drop on the gallery or a folder
// tile does what one on that folder's tree row does: entries from the tree
// or another gallery move in, files from outside Pragma are copied in.

import type { AudioFormatResponse } from "../../../src/protocol/api.ts";
import { type GalleryLayout, isGalleryLayout } from "../../../src/protocol/api.ts";
import {
  basenameOf,
  dirnameOf,
  formatRootedPath,
  isLibraryRoot,
  isWithin,
  type PathRoot,
  parseRootedPath,
  sameRoot,
} from "../../../src/protocol/rootedPath.ts";
import { documentTypeFor, hasKnownKind, isFlowFile } from "../../../src/protocol/types.ts";
import type { Waveform } from "../../../src/protocol/waveform.ts";
import {
  type ClipFactsResponse,
  type ClipHeaderResponse,
  canvasCopyUrl,
  canvasPictureUrl,
  type FileInfoResponse,
  type FileResponse,
  type FolderEntry,
  type FolderListingResponse,
  type FolderOrder,
  fetchFile,
  fetchFileRaw,
  fetchFolder,
  getAudioFormat,
  getCanvasProblem,
  getFileInfo,
  getPixelFormat,
  getVideoFormat,
  heldCanvasTileUrl,
  type PixelFormatResponse,
  postClipFacts,
  postCreateEntry,
  postUploadFile,
  putThumbnail,
  rawFileUrl,
  thumbnailUrl,
} from "../../core/apiClient.ts";
import { shownSort, showsManualOrder } from "../../core/folderOrder.ts";
import { isWritableRoot } from "../../core/libraries.ts";
import {
  CANT_OPEN,
  type ChatImageRef,
  carriesChatImage,
  carriesDesktopFiles,
  carriesEntries,
  desktopFiles,
  displayName,
  draggedPathInFlight,
  droppedChatImage,
  type EntryIcon,
  extensionOf,
  folderContentsLabel,
  folderTitle,
  joinSpacePath,
  OPEN_FOLDER,
  OPEN_IN_NEW_TAB,
  pendingFileType,
  stripExtension,
  wireEntryDrag,
} from "../../core/paths.ts";
import { entryIconAt, findEntry, folderTotalsAt, readingResolvers } from "../../core/spaceTree.ts";
import { scopeOfTab } from "../../core/tabContext.ts";
import { createFilePreview, createSelectedSection, type PreviewKind, previewKind } from "../../filePreview.ts";
import { flowTile } from "../../flow/flowTile.ts";
import type { ContextView } from "../../lib/contextView.ts";
import { setEntryIcon } from "../../lib/dom.ts";
import {
  attachEditInputHandlers,
  createPlaceholder,
  type NamingSurface,
  type PendingCreate,
} from "../../lib/inlineEdit.ts";
import { createInlineError } from "../../lib/inlineError.ts";
import { type ThumbnailHud, thumbnailHud } from "../../lib/mediaHud.ts";
import { type OpenPlace, openPlaceOf } from "../../lib/openPlace.ts";
import { createTilePlayer } from "../../lib/tilePlayer.ts";
import type { LoopChoice, VolumeChoice } from "../../lib/videoPlayer.ts";
import { createWaveformSvg, drawWaveform } from "../../lib/waveformView.ts";
import { type CanvasCopyUrls, canvasPreviewCopies, showCanvasTile } from "../../services/canvasTiles.ts";
import { saveChatImageCopy } from "../../services/chatImageCopies.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import { type ContextGalleryLayout, contextGalleryLayout, contextView } from "../../services/contextPicks.ts";
import { type DialogService, dialogsOver } from "../../services/dialog.ts";
import type { EditorPane, EditorPaneDescriptor } from "../../services/editorPanes.ts";
import { createFlowTiles, type FlowTiles } from "../../services/flowTiles.ts";
import { type SortByTarget, setLocalSort, sortByItems } from "../../services/folderSorts.ts";
import type { FormatRegistry } from "../../services/formats.ts";
import { type DroppedImportResult, describeImportProblems, importDroppedFiles } from "../../services/mediaImport.ts";
import type { ContextMenuService, MenuItem, MenuRegistry } from "../../services/menus.ts";
import type { Setting } from "../../services/settings.ts";
import * as settings from "../../services/settings.ts";
import type { OpenSource, Tabs } from "../../services/tabs.ts";
import {
  createThumbnailRenderer,
  type RenderedThumbnail,
  type ThumbnailJob,
  type ThumbnailRenderer,
} from "../../services/thumbnails.ts";
import type { TreeActions, TreeTarget } from "../../services/treeActions.ts";
import { audioWaveforms, type Waveforms } from "../../services/waveforms.ts";

// The narrowest a tile may get at each size; the columns that fit are then
// widened to fill the row, so a resize never leaves a ragged gap at the right.
const TILE_WIDTHS: Record<Exclude<GalleryLayout, "cards">, number> = {
  "tiles-small": 112,
  "tiles-medium": 168,
  "tiles-large": 248,
};

// The narrowest a card may get, widened to fill the row as tiles are.
const CARD_WIDTH = 286;

// Keep the number of hidden cards independent of the folder's size.
const CARD_BATCH = 64;

// What a context shows until a layout is picked there.
const DEFAULT_LAYOUT: GalleryLayout = "tiles-medium";

/** The Layout menu's entries, one pick for every gallery seen in a context. */
const LAYOUT_MENU: readonly { id: GalleryLayout; label: string; group: string }[] = [
  { id: "tiles-small", label: "Small tiles", group: "tiles" },
  { id: "tiles-medium", label: "Medium tiles", group: "tiles" },
  { id: "tiles-large", label: "Large tiles", group: "tiles" },
  { id: "cards", label: "Cards", group: "cards" },
];

/** The same entries in the same order, each at the same version, each note
 * showing the same picture at the same version, and each canvas's picture
 * at the same version. */
function sameListing(a: readonly FolderEntry[], b: readonly FolderEntry[]): boolean {
  const samePicture = (x: FolderEntry, y: FolderEntry) =>
    x.notePicture?.path === y.notePicture?.path &&
    x.notePicture?.version === y.notePicture?.version &&
    x.canvasPicture === y.canvasPicture;
  return (
    a.length === b.length &&
    a.every((entry, i) => entry.path === b[i].path && entry.version === b[i].version && samePicture(entry, b[i]))
  );
}

const GAP = 12;
const PADDING = 16;
const LABEL_HEIGHT = 22;
// Rows drawn beyond each edge of the viewport, so a scroll shows tiles that
// already exist rather than ones being built.
const OVERSCAN_ROWS = 2;

export interface GridLayout {
  columns: number;
  /** A tile's width, which is also its picture's height. */
  tile: number;
  rowHeight: number;
  height: number;
}

/** `height` is an item's own, a card's; a tile's is its square and name. */
export function gridLayout(width: number, count: number, minTile: number, height?: number): GridLayout {
  const inner = Math.max(minTile, width - PADDING * 2);
  const columns = Math.max(1, Math.floor((inner + GAP) / (minTile + GAP)));
  const tile = Math.floor((inner - GAP * (columns - 1)) / columns);
  const rowHeight = (height ?? tile + LABEL_HEIGHT) + GAP;
  const rows = Math.ceil(count / columns);
  return { columns, tile, rowHeight, height: rows === 0 ? 0 : PADDING * 2 + rows * rowHeight - GAP };
}

/** The entries whose tiles should exist for this scroll position:
 * `[start, end)` in the sorted list. */
export function visibleRange(
  layout: GridLayout,
  scrollTop: number,
  viewportHeight: number,
  count: number,
): { start: number; end: number } {
  const firstRow = Math.max(0, Math.floor((scrollTop - PADDING) / layout.rowHeight) - OVERSCAN_ROWS);
  const lastRow = Math.ceil((scrollTop + viewportHeight - PADDING) / layout.rowHeight) + OVERSCAN_ROWS;
  return { start: Math.min(count, firstRow * layout.columns), end: Math.min(count, (lastRow + 1) * layout.columns) };
}

type TileKind = "directory" | PreviewKind | "other";

function tileKind(entry: FolderEntry): TileKind {
  if (entry.type === "directory") return "directory";
  return previewKind(entry.path) ?? "other";
}

const plays = (entry: FolderEntry) => tileKind(entry) === "audio";
const previewable = (entry: FolderEntry) => entry.type === "file" && previewKind(entry.path) !== undefined;

const cantOpen = (entry: FolderEntry) => entry.type === "file" && !hasKnownKind(entry.name);

// The tooltip a tile or card carries: its full name, a description under it
// (a card shows its own instead), and for a file Pragma can't open, that it
// can't.
const tileTooltip = (entry: FolderEntry, description?: string) =>
  [entry.name, description, cantOpen(entry) ? CANT_OPEN : undefined].filter(Boolean).join("\n");

/** The folder above, in the same root; undefined at a root itself. */
export function parentFolder(folderPath: string): string | undefined {
  const { root, path } = parseRootedPath(folderPath);
  return path ? formatRootedPath({ root, path: dirnameOf(path) }) : undefined;
}

/** A tile's square, holding the entry's icon until a thumbnail covers it.
 * A plain file draws a page: a tile has nothing else to show. */
function tileFrame(icon: EntryIcon): HTMLElement {
  const frame = document.createElement("div");
  frame.className = "gallery-tile-frame";
  const glyph = document.createElement("span");
  glyph.className = "gallery-tile-icon";
  setEntryIcon(glyph, { ...icon, glyph: icon.glyph ?? "file" });
  frame.append(glyph);
  return frame;
}

/** What a tile shows a thumbnail of: its own file, or a picture its note
 * embeds. */
interface ThumbnailSource {
  path: string;
  version: string;
  kind: "image" | "svg" | "video" | "canvas";
  thumbnail: boolean;
}

interface ThumbnailOutcome {
  made?(rendered: RenderedThumbnail): void;
  failed(kind: "image" | "video"): void;
}

/** A document's tile: a page with the first picture its note embeds across
 * the top, where it has one, over its opening, which `tileText` lays out
 * where its format lays out a page. */
function documentPage(
  entry: FolderEntry,
  tileText: ((opening: string) => HTMLElement) | undefined,
): { page: HTMLElement; picture?: HTMLImageElement } {
  const page = document.createElement("div");
  page.className = "gallery-tile-page";
  let picture: HTMLImageElement | undefined;
  if (entry.notePicture) {
    picture = document.createElement("img");
    picture.className = "gallery-tile-page-picture";
    picture.alt = "";
    picture.decoding = "async";
    page.append(picture);
  }
  if (entry.excerpt) {
    const text = document.createElement("div");
    text.className = "gallery-tile-page-text";
    if (tileText) text.append(tileText(entry.excerpt));
    else {
      for (const line of entry.excerpt.split("\n")) {
        const paragraph = document.createElement("p");
        paragraph.textContent = line;
        text.append(paragraph);
      }
    }
    page.append(text);
  }
  return { page, picture };
}

interface CardText {
  text: string;
  excerpt: boolean;
}

interface CardListing {
  texts: (CardText | undefined)[];
  distinct: (CardText | undefined)[];
  heights: Map<number, number>;
}

/** A card's text: the entry's description, else a document's opening, which
 * `cardText` turns into plain lines where its format does. */
function cardText(entry: FolderEntry, plain: ((opening: string) => string) | undefined): CardText | undefined {
  if (entry.description) return { text: entry.description, excerpt: false };
  if (!entry.excerpt) return undefined;
  return { text: plain ? plain(entry.excerpt) : entry.excerpt, excerpt: true };
}

/** A card: the entry's icon and name over its description, or a document's
 * opening where it has none. */
function cardElement(icon: EntryIcon, name: HTMLElement, about: CardText | undefined): HTMLElement {
  const card = document.createElement("div");
  card.className = "card gallery-tile is-card";
  const head = document.createElement("div");
  head.className = "gallery-card-head";
  const glyph = document.createElement("span");
  glyph.className = "gallery-card-icon";
  setEntryIcon(glyph, { ...icon, glyph: icon.glyph ?? "file" });
  head.append(glyph, name);
  card.append(head);
  if (about) {
    const text = document.createElement("p");
    text.className = "gallery-card-description";
    text.classList.toggle("is-excerpt", about.excerpt);
    text.textContent = about.text;
    card.append(text);
  }
  return card;
}

// Only the visible rows are drawn, but every row has the tallest card's
// height. Let the browser wrap and clamp the text at the real card width.
// Fill a batch before reading any heights so it takes a single layout.
function tallestCard(canvas: HTMLElement, width: number, texts: readonly (CardText | undefined)[]): number {
  const probes = Array.from({ length: Math.min(CARD_BATCH, texts.length) }, () => {
    const name = document.createElement("div");
    name.className = "caption ellipsis gallery-tile-name";
    name.textContent = "\u00a0";
    const card = cardElement({}, name, { text: "", excerpt: false });
    card.style.visibility = "hidden";
    card.style.width = `${width}px`;
    return { card, description: card.querySelector<HTMLElement>(".gallery-card-description") };
  });
  canvas.append(...probes.map(({ card }) => card));
  let height = 0;
  for (let start = 0; start < texts.length; start += CARD_BATCH) {
    const count = Math.min(CARD_BATCH, texts.length - start);
    for (let i = 0; i < count; i++) {
      const { description } = probes[i];
      if (!description) continue;
      const about = texts[start + i];
      description.hidden = about === undefined;
      description.textContent = about?.text ?? "";
      description.classList.toggle("is-excerpt", about?.excerpt === true);
    }
    for (let i = 0; i < count; i++) height = Math.max(height, probes[i].card.offsetHeight);
  }
  for (const { card } of probes) card.remove();
  return height;
}

export interface GalleryPaneDeps extends CanvasCopyUrls {
  listFolder(path: string): Promise<FolderListingResponse>;
  flowTiles: FlowTiles;
  /** Where a pane-scoped prompt is anchored: the pane's editor group, which
   * outlives every redraw of this view and leaves the sidebar live beside it. */
  dialogHost: HTMLElement;
  thumbnailUrl(path: string): string;
  rawFileUrl(path: string): string;
  /** A canvas's flattened image. */
  canvasPictureUrl(path: string): string;
  /** Why the host can't draw a canvas. */
  canvasProblem(path: string): Promise<string>;
  /** A GET against the raw-file route, for an SVG's own text. */
  fetchFile(path: string): Promise<Response>;
  /** For a clip the browser couldn't decode, its facts from its header, kept
   * by the host in place of a thumbnail. */
  clipFacts(path: string, version: string): Promise<ClipFactsResponse>;
  /** A previewed clip's header, read by the server. */
  videoFormat(path: string): Promise<ClipHeaderResponse>;
  /** An audio file's header, read by the server, for one listed without it. */
  audioFormat(path: string): Promise<AudioFormatResponse>;
  /** Audio files' waveforms: the host's, else made here and handed to it. */
  waveforms: Waveforms;
  /** For a still listed without its header's facts, as one whose thumbnail
   * this browser made is: its color mode, bit depth and source, read from
   * its header by the server when the Info tab first shows it. */
  pixelFormat(path: string): Promise<PixelFormatResponse>;
  /** A file's size and date, which the Info tab and a previewed clip's bar
   * read only for an entry listed without them. */
  fileInfo(path: string): Promise<FileInfoResponse>;
  /** What a selected folder holds, all the way down, in its tree row's
   * words: undefined where the tree counts nothing. */
  folderTotals(path: string): string | undefined;
  /** A file as a document route reads it, for its page. */
  loadFile(path: string): Promise<FileResponse>;
  /** Where the links and embeds in a previewed note at `docPath` lead. */
  readingResolvers: typeof readingResolvers;
  /** What draws a previewed document of another type on its page. */
  formats: Pick<FormatRegistry, "get">;
  renderer: ThumbnailRenderer;
  /** A file, shown in this tab in place of the folder, or where `place`
   * asks. */
  openEntry(path: string, from?: OpenSource, place?: OpenPlace): void;
  /** A space link, a path cell or a picture clicked on a previewed page,
   * opened as reading view opens a link. */
  openPath(path: string, place?: OpenPlace): void;
  /** A folder, shown in this tab in place of the one it shows now, or where
   * `place` asks. */
  openFolder(path: string, place?: OpenPlace): void;
  /** A right-click: on a tile, the menu its tree row has, with any name it
   * asks for typed through `naming`; on the space around them, the
   * toolbar's. */
  openMenu(at: { x: number; y: number }, tile?: { entry: FolderEntry; naming: NamingSurface }): void;
  /** Draws the menu of a preview's open button, and those a page opens. */
  contextMenu: ContextMenuService;
  /** Where a previewed Table's picture that has gone says why. */
  dialog: DialogService;
  showExtensions: Pick<Setting<boolean>, "get" | "subscribe">;
  interfaceFont: Pick<Setting<string>, "subscribe">;
  /** Settings → Editor's, which a previewed note is laid out by. */
  readableLineLength: Pick<Setting<boolean>, "subscribe">;
  /** The Loop a previewed clip's player shares with every other. */
  videoLoop: LoopChoice;
  /** The volume a previewed clip's player shares with every other. */
  videoVolume: VolumeChoice;
  /** Each context's guides and look; a previewed still or clip shows the
   * ones of the context the gallery's tab is seen in. */
  views: (context: string) => ContextView;
  /** Each context's layout, which every gallery seen in it draws: this one
   * draws the one of the context its tab is seen in. */
  layouts: (context: string) => ContextGalleryLayout;
  /** Copies files dropped from outside Pragma into `dir`, as a tree drop
   * does, with its progress dialog. */
  importFiles(files: readonly File[], dir: string): Promise<DroppedImportResult>;
  /** Saves a copy of a thread's image in `folder`, answering with its path. */
  saveChatImage(image: ChatImageRef, folder: string): Promise<string>;
  /** The rooted paths of the entries a drag in flight carries: a tree's rows,
   * a tile, a bookmark. */
  draggedPaths(): readonly string[] | undefined;
  /** Moves the entries a drop carries into `folder`, as a drop on its tree
   * row does, resolving once they have moved. */
  moveDropped(event: DragEvent, folder: string): Promise<void>;
  /** Whether files may be added to `folder`: a read-only library's refuses. */
  writable(folder: string): boolean;
  /** The pane shows a new folder: its title is placed again. */
  onRendered(): void;
  /** Its line in the status bar, where a document's count goes. */
  reportReadout(text: string): void;
}

export interface GalleryPane extends EditorPane {
  readonly kind: "gallery";
  /** Lists the folder again, keeping the place in it. */
  refresh(): void;
  /** The folder shown, for its Sort by; undefined until it is listed. */
  sortTarget(): SortByTarget | undefined;
  /** The tree's argument for the space around the tiles: what it makes
   * lands in the folder shown, its name typed on a tile. */
  createTarget(): TreeTarget | undefined;
}

export function isGalleryPane(pane: EditorPane): pane is GalleryPane {
  return pane.kind === "gallery";
}

/** Where a sound plays, in seconds, and its length where it is known. */
interface PlayedAt {
  current: number;
  duration: number | undefined;
}

interface TileView {
  element: HTMLElement;
  /** A sound's tile shows where its file plays, or that it doesn't. */
  showPlaying?(at: PlayedAt | undefined): void;
  dispose(): void;
}

// A name the tree's menu asked this gallery for: a listed entry's new name,
// or a new entry's, whose tile is a stand-in (`slot`) until the listing has it.
type Asked =
  | { kind: "rename"; path: string; submit(name: string): void }
  | { kind: "create"; pending: PendingCreate; submit(name: string): void; slot: FolderEntry };

export function createGalleryPane(deps: GalleryPaneDeps): GalleryPane {
  const element = document.createElement("div");
  element.className = "editor-gallery";
  element.tabIndex = 0;

  const scroller = document.createElement("div");
  scroller.className = "gallery-scroll";
  const canvas = document.createElement("div");
  canvas.className = "gallery-canvas";
  const status = document.createElement("div");
  status.className = "gallery-status";
  status.hidden = true;
  scroller.append(status, canvas);
  element.append(scroller);

  const details = createSelectedSection(deps);

  let folderPath: string | undefined;
  let context = "";
  let listed: FolderEntry[] = [];
  let order: FolderOrder | undefined;
  let entries: FolderEntry[] = [];
  let selected: number | undefined;
  let layout: GridLayout | undefined;
  // The layout the tiles are drawn in, which follows the context's pick.
  let shownLayout: GalleryLayout = DEFAULT_LAYOUT;
  let stopLayout: (() => void) | undefined;
  let loadToken = 0;
  const tiles = new Map<number, TileView>();
  // Where each folder was left, for the session: stepping into another
  // folder and back should land where the browsing stopped.
  const places = new Map<string, { scrollTop: number; selectedPath?: string }>();
  // The name being typed on a tile, and what waited for its field to close.
  let asked: Asked | undefined;
  let field: { input: HTMLInputElement; whole(value: string): string } | undefined;
  let refreshWanted = false;
  let redrawWanted = false;
  // What a drop just copied in, selected once a listing has it.
  let revealWanted: string[] | undefined;

  // A click on a sound's tile plays it, one at a time, where any other file's
  // previews.
  const player = createTilePlayer({
    url: deps.rawFileUrl,
    volume: deps.videoVolume,
    changed: showPlaying,
    progressed: showPlaying,
  });

  // Over the grid, stepping through the folder's entries; the one shown is
  // the selected tile.
  const preview = createFilePreview({
    host: element,
    refocus: () => element.focus(),
    count: () => entries.length,
    fileAt: (index) => {
      const entry = entries[index];
      if (!entry || !previewable(entry)) return undefined;
      const copies = canvasPreviewCopies(entry, deps);
      return copies ? { ...entry, copies } : entry;
    },
    rawFileUrl: deps.rawFileUrl,
    canvasPictureUrl: deps.canvasPictureUrl,
    canvasProblem: deps.canvasProblem,
    fetchFile: deps.fetchFile,
    fileInfo: deps.fileInfo,
    videoFormat: deps.videoFormat,
    audioFormat: deps.audioFormat,
    waveform: (path) => deps.waveforms.load(path, entries.find((entry) => entry.path === path)?.version),
    loadFile: deps.loadFile,
    readingResolvers: deps.readingResolvers,
    formats: deps.formats,
    contextMenu: deps.contextMenu,
    dialog: deps.dialog,
    readableLineLength: deps.readableLineLength,
    videoLoop: deps.videoLoop,
    videoVolume: deps.videoVolume,
    views: deps.views,
    context: () => context,
    openPath: deps.openPath,
    openInPlace: (index) => open(index),
    shown: (index) => {
      // The preview plays the file itself.
      player.stop();
      select(index);
    },
  });

  function playedAt(entry: FolderEntry | undefined): PlayedAt | undefined {
    if (!entry || !player.playing() || player.path() !== entry.path) return undefined;
    const { current, duration } = player.position();
    return { current, duration: duration ?? entry.duration };
  }

  function showPlaying(): void {
    for (const [index, tile] of tiles) tile.showPlaying?.(playedAt(entries[index]));
  }

  function remember(): void {
    if (folderPath === undefined) return;
    places.set(folderPath, {
      scrollTop: scroller.scrollTop,
      selectedPath: selected === undefined ? undefined : entries[selected]?.path,
    });
  }

  function showStatus(message: string | undefined, failed = false): void {
    if (failed && message !== undefined) status.replaceChildren(createInlineError({ message }));
    else status.textContent = message ?? "";
    status.hidden = message === undefined;
  }

  function renderDetails(): void {
    details.show(selected === undefined ? undefined : entries[selected]);
  }

  // ---- tiles ------------------------------------------------------------

  function placeTile(tile: HTMLElement, index: number): void {
    if (!layout) return;
    const column = index % layout.columns;
    const row = Math.floor(index / layout.columns);
    tile.style.width = `${layout.tile}px`;
    tile.style.transform = `translate(${PADDING + column * (layout.tile + GAP)}px, ${PADDING + row * layout.rowHeight}px)`;
    if (shownLayout === "cards") tile.style.height = `${layout.rowHeight - GAP}px`;
    else tile.style.setProperty("--gallery-tile-size", `${layout.tile}px`);
  }

  function nameLine(entry: FolderEntry): HTMLElement {
    const name = document.createElement("div");
    name.className = "caption ellipsis gallery-tile-name";
    name.classList.toggle("cant-open", cantOpen(entry));
    name.textContent = displayName(entry, deps.showExtensions.get());
    return name;
  }

  // A new entry's stand-in: its kind's glyph over the field its name is typed
  // in. It leaves with the field; the listing then has the real one.
  function buildSlotTile(pending: PendingCreate, input: HTMLInputElement, index: number): TileView {
    const icon: EntryIcon = { glyph: pending.type === "directory" ? "folder" : pendingFileType(pending) };
    let tile: HTMLElement;
    if (shownLayout === "cards") tile = cardElement(icon, input, undefined);
    else {
      tile = document.createElement("div");
      tile.className = "gallery-tile";
      tile.append(tileFrame(icon), input);
    }
    tile.dataset.index = String(index);
    return { element: tile, dispose: () => tile.remove() };
  }

  // Parsing a document's opening depends on the listing alone. Only wrapping
  // it depends on the width, which a pane resize can visit more than once.
  const cards = new WeakMap<FolderEntry[], CardListing>();
  function cardListing() {
    const cached = cards.get(entries);
    if (cached) return cached;
    const distinct = new Map<string, CardText | undefined>();
    const texts = entries.map((entry) => {
      const format = entry.excerpt ? deps.formats.get(documentTypeFor(entry.path)) : undefined;
      const about = cardText(entry, format?.cardText?.bind(format));
      distinct.set(about ? `${about.excerpt}\n${about.text}` : "", about);
      return about;
    });
    const listing = { texts, distinct: [...distinct.values()], heights: new Map<number, number>() };
    cards.set(entries, listing);
    return listing;
  }

  function buildCard(entry: FolderEntry, index: number): TileView {
    const renaming = field && asked?.kind === "rename" && asked.path === entry.path ? field.input : undefined;
    const card = cardElement(
      entryIconAt(entry.path, entry.type),
      renaming ?? nameLine(entry),
      cardListing().texts[index],
    );
    card.classList.toggle("is-selected", index === selected);
    card.dataset.index = String(index);
    card.dataset.tooltip = tileTooltip(entry);
    card.draggable = renaming === undefined;
    return { element: card, dispose: () => card.remove() };
  }

  function cardHeight(width: number): number {
    const { heights, distinct } = cardListing();
    const cached = heights.get(width);
    if (cached !== undefined) return cached;
    const height = tallestCard(canvas, width, distinct);
    heights.set(width, height);
    return height;
  }

  function buildTile(entry: FolderEntry, index: number): TileView {
    const kind = tileKind(entry);
    const tile = document.createElement("div");
    tile.className = "gallery-tile";
    tile.classList.toggle("is-selected", index === selected);
    tile.dataset.index = String(index);
    tile.dataset.tooltip = tileTooltip(entry, entry.description);
    const renaming = field && asked?.kind === "rename" && asked.path === entry.path ? field.input : undefined;
    tile.draggable = renaming === undefined;

    const frame = tileFrame(entryIconAt(entry.path, entry.type));
    tile.append(frame, renaming ?? nameLine(entry));

    let job: ThumbnailJob | undefined;
    let made: string | undefined;
    let disposed = false;
    let image: HTMLImageElement | undefined;
    let hud: ThumbnailHud | undefined;
    let shownCanvas: ReturnType<typeof showCanvasTile> | undefined;
    // Made here when the host has none for this version — or had one the
    // listing promised and has since lost — shown at once, and handed to
    // the host by the renderer for every later visit.
    const showThumbnail = (img: HTMLImageElement, source: ThumbnailSource, on: ThumbnailOutcome) => {
      image = img;
      // A thumbnail's bytes would pass for the file's in an app outside
      // Pragma, so the tile drags as its entry alone.
      img.draggable = false;
      const make = (thumbnailKind: "image" | "video") => {
        if (job || disposed) return;
        job = deps.renderer.render({ path: source.path, version: source.version, kind: thumbnailKind });
        job.result.then(
          (rendered) => {
            on.made?.(rendered);
            if (disposed) return;
            made = URL.createObjectURL(rendered.image);
            img.src = made;
          },
          () => on.failed(thumbnailKind),
        );
      };
      const thumbnailKind = source.kind;
      if (thumbnailKind === "svg" || thumbnailKind === "canvas") {
        img.addEventListener("error", () => on.failed("image"), { once: true });
        img.src =
          thumbnailKind === "svg"
            ? deps.rawFileUrl(source.path)
            : deps.canvasCopyUrl(source.path, "tile", source.version);
      } else if (!source.thumbnail) make(thumbnailKind);
      else {
        img.addEventListener("error", () => make(thumbnailKind), { once: true });
        // The version rides along so a file changed in this session gets a
        // new URL, never the image the page already holds for the old one.
        img.src = `${deps.thumbnailUrl(source.path)}&v=${encodeURIComponent(source.version)}`;
      }
    };
    if (kind === "image" || kind === "svg" || kind === "video") {
      const img = document.createElement("img");
      img.className = "gallery-tile-thumb";
      img.alt = "";
      img.decoding = "async";
      img.addEventListener("load", () => tile.classList.add("has-thumbnail"));
      showThumbnail(
        img,
        { ...entry, kind },
        {
          made({ width, height, duration }) {
            // Kept on the entry, so the tile drawn for it after a scroll, and
            // the Info tab, know what this one learned.
            Object.assign(entry, { width, height, ...(duration === undefined ? {} : { duration }) });
            if (disposed) return;
            hud?.fill(entry);
            if (selected !== undefined && entries[selected] === entry) renderDetails();
          },
          failed(thumbnailKind) {
            tile.classList.add("no-thumbnail");
            // A clip the browser can't decode gets its facts from its header
            // instead, kept by the host for the folder's next listing.
            if (disposed || thumbnailKind !== "video" || entry.clip) return;
            deps.clipFacts(entry.path, entry.version).then(
              (facts) => {
                Object.assign(entry, facts);
                if (disposed) return;
                hud?.fill(entry);
                if (selected !== undefined && entries[selected] === entry) renderDetails();
              },
              () => undefined,
            );
          },
        },
      );
      frame.append(img);
    }
    let stopFlow: (() => void) | undefined;
    if (entry.type === "file" && isFlowFile(entry.path)) {
      stopFlow = deps.flowTiles.watch(entry.path, entry.version, (graph) => {
        if (!graph) return;
        const svg = flowTile(graph);
        svg.classList.add("gallery-tile-thumb");
        frame.append(svg);
        tile.classList.add("has-thumbnail");
      });
    }
    if (entry.canvasPicture !== undefined) {
      const img = document.createElement("img");
      img.className = "gallery-tile-thumb";
      img.alt = "";
      img.decoding = "async";
      img.draggable = false;
      img.addEventListener("load", () => tile.classList.add("has-thumbnail"));
      image = img;
      shownCanvas = showCanvasTile(img, entry, deps, () => {
        tile.classList.remove("has-thumbnail");
        tile.classList.add("no-thumbnail");
      });
      frame.append(img);
    }
    if (entry.excerpt || entry.notePicture) {
      const format = deps.formats.get(documentTypeFor(entry.path));
      const { page, picture } = documentPage(entry, format.tileText?.bind(format));
      frame.append(page);
      tile.classList.add("has-page");
      const shown = entry.notePicture;
      if (picture && shown) {
        const drawn = previewKind(shown.path);
        const pictureKind = drawn === "canvas" || drawn === "svg" ? drawn : "image";
        // A picture that can't be shown leaves the page its text.
        showThumbnail(
          picture,
          { ...shown, kind: pictureKind },
          {
            failed() {
              picture.remove();
              if (entry.excerpt) return;
              page.remove();
              tile.classList.remove("has-page");
            },
          },
        );
      }
    }
    let stopWave: (() => void) | undefined;
    if (kind === "audio")
      stopWave = showWaveform(
        entry,
        frame,
        () => !disposed,
        () => hud?.fill(entry),
      );
    if (kind === "video" || kind === "audio") {
      const badge = document.createElement("span");
      badge.className = kind === "audio" ? "gallery-tile-badge gallery-tile-play" : "gallery-tile-badge";
      frame.append(badge);
    }
    // Last in the square, over the picture and the badge. Its scale is
    // measured as the pointer enters the tile, whose hover shows the bars:
    // the square follows the pane's width.
    if (kind === "image" || kind === "svg" || kind === "canvas" || kind === "video" || kind === "audio") {
      hud = thumbnailHud(frame);
      hud.fill(entry);
      tile.addEventListener("pointerenter", () => hud?.measure());
    }
    // Asked every frame while a sound plays, so a tile that isn't playing and
    // wasn't does nothing.
    let shownPlaying = false;
    const showPlaying = (at: PlayedAt | undefined) => {
      if (!at && !shownPlaying) return;
      shownPlaying = at !== undefined;
      tile.classList.toggle("is-playing", shownPlaying);
      tile.style.setProperty("--played", String(at?.duration ? Math.min(1, at.current / at.duration) : 0));
      hud?.played(at?.current);
    };
    if (kind === "audio") showPlaying(playedAt(entry));

    return {
      element: tile,
      showPlaying: kind === "audio" ? showPlaying : undefined,
      dispose() {
        disposed = true;
        stopFlow?.();
        stopWave?.();
        job?.cancel();
        shownCanvas?.dispose();
        image?.removeAttribute("src");
        if (made) URL.revokeObjectURL(made);
        tile.remove();
      },
    };
  }

  // An audio tile's waveform frame: a strip shaped as a clip's frame, the
  // file's waveform merged at true level across it, or its icon where none
  // can be made. A file listed without its header's facts reads them, for
  // its bars and the Info tab.
  function showWaveform(entry: FolderEntry, frame: HTMLElement, live: () => boolean, filled: () => void) {
    const strip = document.createElement("div");
    strip.className = "gallery-tile-wave";
    const svg = createWaveformSvg();
    // While the tile plays, its played part is this copy, cut off at the
    // line that shows where the play is.
    const played = createWaveformSvg("gallery-tile-wave-played");
    const head = document.createElement("span");
    head.className = "gallery-tile-wave-head";
    strip.append(svg, played, head);
    frame.append(strip);
    frame.closest(".gallery-tile")?.classList.add("has-thumbnail");
    let waveform: Waveform | undefined;
    const draw = () => {
      if (!waveform || svg.clientWidth === 0) return;
      drawWaveform(svg, waveform);
      played.setAttribute("viewBox", svg.getAttribute("viewBox") ?? "");
      played.firstElementChild?.setAttribute("d", svg.firstElementChild?.getAttribute("d") ?? "");
    };
    const resize = new ResizeObserver(draw);
    resize.observe(svg);
    const none = () => strip.classList.add("is-none");
    if (entry.waveform === "none") none();
    else {
      deps.waveforms.load(entry.path, entry.version).then(
        (made) => {
          if (!live()) return;
          waveform = made;
          if (made) draw();
          else none();
        },
        () => {
          if (live()) none();
        },
      );
    }
    if (!entry.audio) {
      deps.audioFormat(entry.path).then(
        (format) => {
          entry.audio = format;
          if (entry.duration === undefined && format.duration !== null) entry.duration = format.duration;
          if (!live()) return;
          filled();
          if (selected !== undefined && entries[selected] === entry) renderDetails();
        },
        () => undefined,
      );
    }
    return () => resize.disconnect();
  }

  function clearTiles(): void {
    for (const tile of tiles.values()) tile.dispose();
    tiles.clear();
  }

  // The title scrolls in the same region, above the canvas, so the grid's
  // own offset is the region's less the canvas's top. Tile coordinates are
  // the grid's.
  const gridScroll = () => scroller.scrollTop - canvas.offsetTop;

  // The tile the field is on, which stays while scrolled away: what was
  // typed lives in it.
  function fieldIndex(): number {
    const ask = asked;
    if (!field || !ask) return -1;
    return ask.kind === "create" ? entries.indexOf(ask.slot) : entries.findIndex((entry) => entry.path === ask.path);
  }

  function renderWindow(): void {
    if (!layout) return;
    const { start, end } = visibleRange(layout, gridScroll(), scroller.clientHeight, entries.length);
    const pinned = fieldIndex();
    for (const [index, tile] of tiles) {
      if ((index < start || index >= end) && index !== pinned) {
        tile.dispose();
        tiles.delete(index);
      }
    }
    for (let index = start; index < end; index++) {
      if (tiles.has(index)) continue;
      const entry = entries[index];
      const tile =
        asked?.kind === "create" && entry === asked.slot && field
          ? buildSlotTile(asked.pending, field.input, index)
          : shownLayout === "cards"
            ? buildCard(entry, index)
            : buildTile(entry, index);
      placeTile(tile.element, index);
      canvas.append(tile.element);
      tiles.set(index, tile);
    }
  }

  // A change of columns keeps the first row on screen at the top, rather
  // than the scroll offset, which would land on unrelated rows. The grid's
  // first row goes back to the very top, title and all.
  function relayout(): void {
    if (folderPath === undefined || scroller.clientWidth === 0) return;
    const before = layout;
    const anchor = before ? Math.round(Math.max(0, gridScroll()) / before.rowHeight) * before.columns : 0;
    const width = scroller.clientWidth;
    layout =
      shownLayout === "cards"
        ? gridLayout(width, entries.length, CARD_WIDTH, cardHeight(gridLayout(width, entries.length, CARD_WIDTH).tile))
        : gridLayout(width, entries.length, TILE_WIDTHS[shownLayout]);
    canvas.style.height = `${layout.height}px`;
    if (
      before &&
      (before.columns !== layout.columns || before.tile !== layout.tile || before.rowHeight !== layout.rowHeight)
    ) {
      const row = Math.floor(anchor / layout.columns);
      scroller.scrollTop = row === 0 ? 0 : canvas.offsetTop + row * layout.rowHeight;
    }
    for (const [index, tile] of tiles) placeTile(tile.element, index);
    renderWindow();
  }

  const selectedPath = (): string | undefined => (selected === undefined ? undefined : entries[selected]?.path);

  // A new entry's stand-in goes where the listing will put it: last in a
  // manual or property order, which list what they don't name or value
  // last; else first among its kind, folders leading.
  function withSlot(listing: FolderEntry[]): FolderEntry[] {
    if (!field || asked?.kind !== "create" || asked.pending.parentPath !== folderPath) return listing;
    const mixed = order !== undefined && ["manual", "property"].includes(shownSort(order).by);
    const folders = listing.filter((entry) => entry.type === "directory").length;
    const at = mixed ? listing.length : asked.pending.type === "directory" ? 0 : folders;
    return [...listing.slice(0, at), asked.slot, ...listing.slice(at)];
  }

  /** Redraws every tile, with the selection on `keep`'s entry. */
  function rebuild(keep = selectedPath()): void {
    const previewIndex = preview.shownIndex();
    const previewed = previewIndex === undefined ? undefined : entries[previewIndex]?.path;
    entries = withSlot(listed);
    const index = keep === undefined ? -1 : entries.findIndex((entry) => entry.path === keep);
    selected = index === -1 ? undefined : index;
    // The preview follows its entry to wherever the listing put it, and goes
    // with it, leaving focus where it was: a refresh is nobody's keypress.
    const shown = previewed === undefined ? -1 : entries.findIndex((entry) => entry.path === previewed);
    if (shown !== -1) preview.moved(shown);
    else if (previewed !== undefined) preview.close(false);
    const played = player.path();
    if (played !== undefined && !entries.some((entry) => entry.path === played)) player.stop();
    clearTiles();
    deps.reportReadout(folderContentsLabel(listed));
    renderDetails();
    showStatus(entries.length === 0 ? "Nothing in this folder to show." : undefined);
    relayout();
  }

  let frameRequested = false;
  scroller.addEventListener("scroll", () => {
    if (frameRequested) return;
    frameRequested = true;
    requestAnimationFrame(() => {
      frameRequested = false;
      renderWindow();
    });
  });
  const resize = new ResizeObserver(() => {
    relayout();
    preview.fit();
  });
  resize.observe(scroller);

  // ---- selection and opening --------------------------------------------

  function select(index: number | undefined): void {
    if (selected !== undefined) tiles.get(selected)?.element.classList.remove("is-selected");
    selected = index === undefined ? undefined : Math.max(0, Math.min(entries.length - 1, index));
    if (selected !== undefined) {
      tiles.get(selected)?.element.classList.add("is-selected");
      revealIndex(selected);
    }
    renderDetails();
  }

  // The first row comes into view with the title above it, as it opened.
  function revealIndex(index: number): void {
    if (!layout) return;
    const row = Math.floor(index / layout.columns);
    const top = canvas.offsetTop + PADDING + row * layout.rowHeight;
    const bottom = top + layout.rowHeight - GAP;
    if (top < scroller.scrollTop) scroller.scrollTop = row === 0 ? 0 : top - PADDING;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = bottom - scroller.clientHeight + PADDING;
    }
  }

  function open(index: number, place?: OpenPlace): void {
    const entry = entries[index];
    if (!entry) return;
    // Its tab plays the file itself.
    if (player.path() === entry.path) player.stop();
    const tile = tiles.get(index)?.element;
    if (entry.type === "directory") deps.openFolder(entry.path, place);
    else deps.openEntry(entry.path, tile ? { anchor: tile, marked: true } : undefined, place);
  }

  function goUp(): void {
    const parent = folderPath === undefined ? undefined : parentFolder(folderPath);
    if (parent !== undefined) deps.openFolder(parent);
  }

  // ---- naming -----------------------------------------------------------
  //
  // A rename or a create from a tile's menu is typed on the tile. While the
  // field is up, a refresh or a redraw waits for it to close: rebuilt, the
  // tile would take what was typed with it.

  function nameField(value: string, placeholder: string, whole: (value: string) => string) {
    const input = document.createElement("input");
    input.type = "text";
    input.className = "form-input gallery-tile-field";
    input.value = value;
    input.placeholder = placeholder;
    input.spellcheck = false;
    attachEditInputHandlers(
      input,
      () => {
        if (field?.input === input) closeField(true);
      },
      () => {
        if (field?.input === input) closeField(false);
      },
    );
    // A double-click in the field selects a word; on its tile it would open.
    input.addEventListener("dblclick", (event) => event.stopPropagation());
    return { input, whole };
  }

  // Draws the field once its tile can exist: a rename's entry listed (a
  // duplicate's copy lists a moment after it is asked for), a create's
  // folder shown. With `relist`, a rename whose entry isn't listed yet asks
  // for a listing; without, it is dropped.
  function showAsked(relist: boolean): void {
    const ask = asked;
    if (!ask || field || folderPath === undefined) return;
    let index: number;
    if (ask.kind === "create") {
      if (ask.pending.parentPath !== folderPath) return;
      // A tab's right-click offers the creates while a preview covers the
      // tiles, which would hide the field.
      if (preview.shownIndex() !== undefined) preview.close(false);
      field = nameField(ask.pending.initialName ?? "", createPlaceholder(ask.pending), (value) => value);
      rebuild();
      index = entries.indexOf(ask.slot);
    } else {
      index = entries.findIndex((entry) => entry.path === ask.path);
      if (index === -1) {
        if (relist) void load(true);
        else asked = undefined;
        return;
      }
      const entry = entries[index];
      const full = deps.showExtensions.get() || entry.type === "directory" || cantOpen(entry);
      const extension = full ? "" : extensionOf(entry.name);
      field = nameField(full ? entry.name : stripExtension(entry.name), "", (value) => value + extension);
      select(index);
    }
    revealIndex(index);
    renderWindow();
    const tile = tiles.get(index)?.element;
    tile?.querySelector(".gallery-tile-name")?.replaceWith(field.input);
    if (tile) tile.draggable = false;
    field.input.focus();
    field.input.select();
  }

  // Puts the tile back and runs what waited, then hands a committed name to
  // whoever asked. Focus returns to the grid only when the field still had
  // it (Enter, Escape), never taken from wherever a click put it.
  function closeField(commit: boolean): void {
    const ask = asked;
    const shown = field;
    if (!ask || !shown) return;
    const refocus = document.activeElement === shown.input;
    asked = undefined;
    field = undefined;
    if (ask.kind === "create" || redrawWanted) {
      shownLayout = pickedLayout();
      rebuild();
    } else {
      const index = entries.findIndex((entry) => entry.path === ask.path);
      const tile = tiles.get(index)?.element;
      if (tile?.contains(shown.input)) {
        shown.input.replaceWith(nameLine(entries[index]));
        tile.draggable = true;
      }
      renderWindow();
    }
    redrawWanted = false;
    if (refocus) element.focus({ preventScroll: true });
    if (refreshWanted) {
      refreshWanted = false;
      void load(true);
    }
    if (commit) ask.submit(shown.whole(shown.input.value));
  }

  const naming: NamingSurface = {
    rename(path, submit) {
      closeField(true);
      asked = { kind: "rename", path, submit };
      showAsked(true);
    },
    // Asked for inside a folder tile, it steps into that folder first, as the
    // tree opens a folder to show its new row; the field waits for the listing.
    create(pending, submit) {
      closeField(true);
      const slot: FolderEntry = {
        name: "",
        path: "",
        type: pending.type,
        size: 0,
        modified: "",
        version: "",
        thumbnail: false,
      };
      asked = { kind: "create", pending, submit, slot };
      if (pending.parentPath === folderPath) showAsked(true);
      else deps.openFolder(pending.parentPath);
    },
  };

  // ---- input ------------------------------------------------------------

  // The listed entry a tile event is on: never a new entry's stand-in, nor a
  // tile the press that began the event already redrew away.
  const tileIndexOf = (event: Event): number | undefined => {
    const tile = (event.target as HTMLElement | null)?.closest<HTMLElement>(".gallery-tile");
    if (!tile?.isConnected || tile.dataset.index === undefined) return undefined;
    const index = Number(tile.dataset.index);
    return asked?.kind === "create" && entries[index] === asked.slot ? undefined : index;
  };

  // A click asking for a new tab or the side opens the tile there, as the
  // middle button does a new tab, whose press starts no autoscroll.
  canvas.addEventListener("click", (event) => {
    const index = tileIndexOf(event);
    const place = index === undefined ? undefined : openPlaceOf(event);
    if (index !== undefined && place) {
      select(index);
      open(index, place);
    } else if (index !== undefined && plays(entries[index])) {
      select(index);
      // A double-click's second click leaves the play to its open.
      if (event.detail < 2) player.toggle(entries[index].path);
    } else if (index !== undefined && previewable(entries[index])) preview.show(index);
    else select(index);
  });
  canvas.addEventListener("mousedown", (event) => {
    if (event.button === 1 && tileIndexOf(event) !== undefined) event.preventDefault();
  });
  canvas.addEventListener("auxclick", (event) => {
    const index = event.button === 1 ? tileIndexOf(event) : undefined;
    if (index === undefined) return;
    event.preventDefault();
    open(index, "tab");
  });
  canvas.addEventListener("dblclick", (event) => {
    const index = tileIndexOf(event);
    if (index !== undefined) open(index);
  });
  // A tile's menu is its tree row's, the tile selected first so the Info tab
  // shows what the menu acts on; the browser's would offer to save the
  // thumbnail as if it were the file. The space around the tiles has the
  // toolbar's menu, and the name field gets the text menu.
  // A click beside the tiles pauses a sound playing from one.
  scroller.addEventListener("click", (event) => {
    if (tileIndexOf(event) === undefined) player.pause();
  });
  scroller.addEventListener("contextmenu", (event) => {
    if (event.target instanceof HTMLInputElement) return;
    event.preventDefault();
    const at = { x: event.clientX, y: event.clientY };
    const index = tileIndexOf(event);
    if (index === undefined) deps.openMenu(at);
    else {
      select(index);
      deps.openMenu(at, { entry: entries[index], naming });
    }
  });
  // A tile drags like the tree row for the same file: into a note, a media
  // field or a Load Image node, onto a folder of its root's tree, or onto a
  // folder tile, which moves it. One of this folder's own entries, its tile
  // or its tree row, arranges a folder shown in manual order.
  wireEntryDrag(canvas, (event) => {
    const index = tileIndexOf(event);
    return index === undefined ? undefined : entries[index];
  });

  let marked: HTMLElement | undefined;
  function mark(tile: HTMLElement | undefined, after = false): void {
    marked?.classList.remove("drop-before", "drop-after");
    marked = tile;
    tile?.classList.add(after ? "drop-after" : "drop-before");
  }

  // Before or after the tile under the pointer, by the half it is over. A
  // folder tile arranges only from its outer quarters, as a folder's tree
  // row does: its middle moves the entry into it.
  function dropAt(
    event: DragEvent,
  ): { dragged: FolderEntry; target: FolderEntry; after: boolean; tile: HTMLElement } | undefined {
    const inFlight = draggedPathInFlight();
    if (!order || !showsManualOrder(order) || !inFlight) return undefined;
    const path = formatRootedPath(inFlight);
    const dragged = listed.find((entry) => entry.path === path);
    const index = tileIndexOf(event);
    const target = index === undefined ? undefined : entries[index];
    const tile = (event.target as HTMLElement).closest<HTMLElement>(".gallery-tile");
    if (!dragged || !target || target === dragged || !tile) return undefined;
    const box = tile.getBoundingClientRect();
    const x = event.clientX - box.left;
    if (target.type === "directory" && x > box.width / 4 && x < (box.width * 3) / 4) return undefined;
    return { dragged, target, after: x > box.width / 2, tile };
  }

  canvas.addEventListener("dragover", (event) => {
    const drop = dropAt(event);
    mark(drop?.tile, drop?.after);
    if (!drop) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
  });
  canvas.addEventListener("dragleave", (event) => {
    if (!canvas.contains(event.relatedTarget as Node | null)) mark(undefined);
  });
  canvas.addEventListener("drop", (event) => {
    const drop = dropAt(event);
    mark(undefined);
    if (!drop || folderPath === undefined) return;
    event.preventDefault();
    const names = listed.filter((entry) => entry !== drop.dragged).map((entry) => entry.name);
    names.splice(names.indexOf(drop.target.name) + (drop.after ? 1 : 0), 0, drop.dragged.name);
    // On this install only, until the folder's Sort by sets it as default.
    setLocalSort(folderPath, { by: "manual" }, names).catch((error: unknown) =>
      window.alert(error instanceof Error ? error.message : "Failed to reorder."),
    );
  });
  canvas.addEventListener("dragend", () => mark(undefined));

  // Files from outside Pragma and a thread's image are copied, and entries
  // moved, into the folder tile under the pointer, else into this folder.
  // Held on the scroll region, not the canvas: an empty folder's canvas has
  // no height to drop on. Nothing opens after; the first tile to land is
  // selected, which scrolls to it.
  let lit: HTMLElement | undefined;
  function light(tile: HTMLElement | undefined): void {
    lit?.classList.remove("drag-over");
    lit = tile;
    tile?.classList.add("drag-over");
  }

  // Entries move only as a drop on the folder's tree row moves them: within
  // their own root, never into themselves, and only when one would leave the
  // folder it is in.
  function moves(paths: readonly string[], folder: string): boolean {
    const { root } = parseRootedPath(folder);
    return (
      paths.every((path) => sameRoot(parseRootedPath(path).root, root) && !isWithin(path, folder)) &&
      paths.some((path) => dirnameOf(path) !== folder)
    );
  }

  function dropTarget(
    event: DragEvent,
  ): { folder: string; tile?: HTMLElement; effect: "copy" | "move" | "none" } | undefined {
    if (folderPath === undefined) return undefined;
    const copies = carriesDesktopFiles(event) || carriesChatImage(event);
    const paths = !copies && carriesEntries(event) ? deps.draggedPaths() : undefined;
    if (!copies && !paths?.length) return undefined;
    const index = tileIndexOf(event);
    const entry = index === undefined ? undefined : entries[index];
    const into = entry?.type === "directory";
    const folder = into ? entry.path : folderPath;
    const takes = deps.writable(folder) && (copies || moves(paths ?? [], folder));
    return {
      folder,
      tile: into ? ((event.target as HTMLElement).closest<HTMLElement>(".gallery-tile") ?? undefined) : undefined,
      effect: takes ? (copies ? "copy" : "move") : "none",
    };
  }

  async function moveIn(event: DragEvent, folder: string): Promise<void> {
    const shown = folderPath;
    const moving = (deps.draggedPaths() ?? []).filter((path) => dirnameOf(path) !== folder);
    await deps.moveDropped(event, folder);
    if (folderPath !== shown) return;
    revealWanted = folder === shown ? moving.map((path) => joinSpacePath(folder, basenameOf(path))) : [folder];
    void load(true);
  }

  async function copyIn(folder: string, files: readonly File[], image: ChatImageRef | undefined): Promise<void> {
    const shown = folderPath;
    let landed: string[] = [];
    let problems: string | undefined;
    if (files.length > 0) {
      const result = await deps.importFiles(files, folder);
      landed = result.imported;
      problems = describeImportProblems(result);
    } else if (image) {
      try {
        landed = [await deps.saveChatImage(image, folder)];
      } catch (error) {
        problems = error instanceof Error ? error.message : "Failed to save the image.";
      }
    }
    if (landed.length > 0 && folderPath === shown) {
      revealWanted = folder === shown ? landed : [folder];
      void load(true);
    }
    if (problems) window.alert(problems);
  }

  // A drag the canvas took arranges this folder, and is no drop into one.
  scroller.addEventListener("dragover", (event) => {
    const target = event.defaultPrevented ? undefined : dropTarget(event);
    light(target?.effect === "none" ? undefined : target?.tile);
    if (!target) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = target.effect;
  });
  scroller.addEventListener("dragleave", (event) => {
    if (!scroller.contains(event.relatedTarget as Node | null)) light(undefined);
  });
  scroller.addEventListener("drop", (event) => {
    const target = event.defaultPrevented ? undefined : dropTarget(event);
    light(undefined);
    if (!target || target.effect === "none") return;
    event.preventDefault();
    // Read now: a drop's data is gone once its handlers return.
    if (target.effect === "move") {
      void moveIn(event, target.folder);
      return;
    }
    const files = desktopFiles(event);
    void copyIn(target.folder, files, files.length > 0 ? undefined : droppedChatImage(event));
  });

  element.addEventListener("keydown", (event) => {
    if (event.target !== element) return;
    const place = event.key === "Enter" ? openPlaceOf(event) : undefined;
    if (place && selected !== undefined && preview.shownIndex() === undefined) {
      event.preventDefault();
      open(selected, place);
      return;
    }
    if (event.metaKey || event.ctrlKey) return;
    const columns = layout?.columns ?? 1;
    const last = entries.length - 1;
    const from = selected ?? -1;
    let handled = true;
    if (preview.shownIndex() !== undefined) handled = preview.key(event.key);
    else if (event.key === "ArrowRight") select(Math.min(last, from + 1));
    else if (event.key === "ArrowLeft") select(Math.max(0, from - 1));
    else if (event.key === "ArrowDown" && !event.altKey) select(Math.min(last, from + columns));
    else if (event.key === "ArrowUp" && event.altKey) goUp();
    else if (event.key === "ArrowUp") select(Math.max(0, from - columns));
    else if (event.key === "Home") select(0);
    else if (event.key === "End") select(last);
    else if (event.key === "Enter" && selected !== undefined) open(selected);
    else if (event.key === " " && selected !== undefined && plays(entries[selected]))
      player.toggle(entries[selected].path);
    else if (event.key === " " && selected !== undefined) preview.show(selected);
    else if (event.key === "Backspace") goUp();
    else handled = false;
    if (handled) event.preventDefault();
  });

  // Each fires once on subscribe, before any folder is shown; relayout and
  // rebuild do nothing until one is.
  const unsubscribe = [
    deps.interfaceFont.subscribe(() => {
      // A new entry's temporary slot has its own listing until naming ends.
      cards.get(listed)?.heights.clear();
      cards.get(entries)?.heights.clear();
      if (shownLayout === "cards") relayout();
    }),
    deps.showExtensions.subscribe(() => {
      if (field) redrawWanted = true;
      else {
        clearTiles();
        renderWindow();
      }
    }),
  ];

  const pickedLayout = (): GalleryLayout => deps.layouts(context).layout.get() ?? DEFAULT_LAYOUT;

  // A pick here or in another gallery of the context. Tiles and cards are
  // different elements, so a switch between them redraws, once a name being
  // typed is in; before the first listing, that listing draws in it.
  function showLayout(next: GalleryLayout): void {
    if (next === shownLayout) return;
    const redraw = (next === "cards") !== (shownLayout === "cards");
    if (order !== undefined && redraw && field) {
      redrawWanted = true;
      return;
    }
    shownLayout = next;
    if (order === undefined) return;
    if (redraw) rebuild();
    else relayout();
  }

  /** Lists the folder and draws it, in its context's layout once that is
   * read. A fresh open lands where this session last left the folder; a
   * refresh stays where it is. */
  async function load(keepPlace: boolean): Promise<void> {
    if (folderPath === undefined) return;
    const path = folderPath;
    const token = ++loadToken;
    if (!keepPlace) showStatus("Loading…");
    let listing: FolderListingResponse;
    try {
      [listing] = await Promise.all([deps.listFolder(path), deps.layouts(context).read]);
    } catch (error) {
      if (token !== loadToken) return;
      listed = [];
      entries = [];
      clearTiles();
      canvas.style.height = "0";
      deps.reportReadout("");
      showStatus(error instanceof Error ? error.message : "Failed to list this folder.", true);
      return;
    }
    if (token !== loadToken) return;
    if (keepPlace && field) {
      refreshWanted = true;
      return;
    }
    order = listing.order;
    const relaid = pickedLayout() !== shownLayout;
    shownLayout = pickedLayout();
    // A refresh runs on every window focus and space change. One that finds
    // the folder unchanged keeps its tiles, or every thumbnail redraws. An
    // empty listing still redraws, to clear a failed load's message.
    if (!keepPlace || relaid || listed.length === 0 || !sameListing(listed, listing.entries)) {
      const place = keepPlace ? { scrollTop: scroller.scrollTop, selectedPath: selectedPath() } : places.get(path);
      listed = listing.entries;
      rebuild(place?.selectedPath);
      scroller.scrollTop = place?.scrollTop ?? 0;
      renderWindow();
    }
    if (revealWanted) {
      const wanted = new Set(revealWanted);
      revealWanted = undefined;
      const index = entries.findIndex((entry) => wanted.has(entry.path));
      if (index !== -1) select(index);
    }
    // A create asked for inside a folder tile waited for that folder; any
    // other folder opening means the user went elsewhere instead.
    if (!keepPlace && asked?.kind === "create" && asked.pending.parentPath !== path) asked = undefined;
    showAsked(false);
  }

  function clearInput(): void {
    // Leaving the folder is a click away from a field, which commits it.
    refreshWanted = false;
    redrawWanted = false;
    revealWanted = undefined;
    closeField(true);
    remember();
    preview.close();
    player.stop();
    loadToken++;
    clearTiles();
    folderPath = undefined;
    listed = [];
    order = undefined;
    entries = [];
    selected = undefined;
    layout = undefined;
    stopLayout?.();
    stopLayout = undefined;
    shownLayout = DEFAULT_LAYOUT;
    details.show(undefined);
  }

  return {
    kind: "gallery",
    element,
    inspector: details.section,
    async setInput(tab) {
      if (tab.kind !== "gallery") throw new Error(`the gallery pane can't show a "${tab.kind}" tab`);
      clearInput();
      folderPath = tab.path;
      context = scopeOfTab(tab) ?? "";
      stopLayout = deps.layouts(context).layout.subscribe((picked) => showLayout(picked ?? DEFAULT_LAYOUT));
      canvas.style.height = "0";
      deps.onRendered();
      await load(false);
    },
    clearInput,
    title: () => (folderPath === undefined ? undefined : folderTitle(folderPath)),
    titleHost: () => scroller, // scrolls away with the tiles
    refresh: () => void load(true),
    spaceChanged: () => void load(true),
    sortTarget() {
      if (folderPath === undefined || !order) return undefined;
      return {
        path: folderPath,
        name: folderTitle(folderPath),
        order,
        shown: () => listed.map((entry) => entry.name),
        keepsOrder: !isLibraryRoot(parseRootedPath(folderPath).root),
        dialogHost: deps.dialogHost,
      };
    },
    createTarget() {
      if (folderPath === undefined) return undefined;
      const { root } = parseRootedPath(folderPath);
      return { ...(isLibraryRoot(root) ? { root } : {}), node: null, top: folderPath, naming };
    },
    layout: {
      current: pickedLayout,
      available: () => LAYOUT_MENU,
      set(id) {
        if (folderPath !== undefined && isGalleryLayout(id)) deps.layouts(context).layout.set(id);
      },
    },
    hasTransient: () => preview.shownIndex() !== undefined,
    dismissTransient: () => preview.close(),
    // The preview selects each file it shows, so the tile is the file either way.
    selectedFile() {
      const path = selectedPath();
      return path ? { path, previewing: preview.shownIndex() !== undefined } : undefined;
    },
    dispose() {
      clearInput();
      preview.dispose();
      player.dispose();
      for (const stop of unsubscribe) stop();
      resize.disconnect();
      element.remove();
    },
  };
}

// ---- wiring ---------------------------------------------------------------

/** What a menu's argument names as a folder to open as a gallery: a tree
 * row that is a folder (the space's, a site's, a library's), the space
 * tree's empty area for the space itself, a Libraries row for that
 * library's root, or the `{ folder }` of a Flow chip or the status bar's
 * path. Undefined for anything else, which hides the item. */
export function galleryFolderOf(arg: unknown): string | undefined {
  if (typeof arg !== "object" || arg === null) return undefined;
  if ("folder" in arg && typeof arg.folder === "string") return arg.folder;
  const target = arg as {
    kind?: string;
    id?: string;
    missing?: boolean;
    root?: PathRoot;
    node?: { type: string; path: string } | null;
  };
  if (target.kind === "library" && target.id !== undefined) {
    return target.missing ? undefined : formatRootedPath({ root: { library: target.id }, path: "" });
  }
  if (!("node" in target)) return undefined;
  const { node, root = "space" } = target;
  if (node === null || node === undefined) return isLibraryRoot(root) ? undefined : "";
  return node.type === "directory" ? node.path : undefined;
}

export interface GalleryWiring {
  commands: CommandRegistry;
  menus: MenuRegistry;
  contextMenu: ContextMenuService;
  /** The trees' drop into a folder, which a drop on a gallery is, and their
   * creates, which the toolbar's menu offers for the folder shown. */
  treeActions: Pick<TreeActions, "draggedPaths" | "dropInto" | "createItems">;
  /** A getter: the tab session is built after the panes are registered. */
  tabs(): Pick<Tabs, "openEntry" | "openFolder" | "openFolderToSide" | "openSpacePath">;
  /** For Sort by's property picker. */
  dialog(): DialogService;
  formats: Pick<FormatRegistry, "get">;
}

/** The argument an entry's tree row passes to the tree menu, its names typed
 * on `naming`: a command run with it answers for the entry as it does in the
 * tree. */
export function treeRowTarget(
  entry: Pick<FolderEntry, "name" | "path" | "type">,
  naming: NamingSurface,
  dialogHost?: HTMLElement,
): TreeTarget {
  const { root, path } = parseRootedPath(entry.path);
  const node = { name: entry.name, path: entry.path, type: entry.type };
  const over = dialogHost ? { dialogHost } : {};
  if (isLibraryRoot(root)) return { root, node, naming, ...over };
  // The tree's own node where it lists one: Properties and a folder's delete
  // warning read what it carries.
  return { node: findEntry(path) ?? node, naming, ...over };
}

/** What a right-click opens: on a tile, its tree row's menu; on the space
 * around the tiles, the toolbar's. */
export function galleryMenu(
  tile?: { entry: FolderEntry; naming: NamingSurface },
  dialogHost?: HTMLElement,
): {
  menu: string;
  arg?: unknown;
  ariaLabel: string;
} {
  if (!tile) return { menu: "editor.toolbar", ariaLabel: "More options" };
  const arg = treeRowTarget(tile.entry, tile.naming, dialogHost);
  return { menu: "tree", arg, ariaLabel: arg.root === undefined ? "Tree actions" : "Library actions" };
}

/** A folder's Open, Open in new tab and Open to the side, which folder menus
 * name by id in their own lists, and the gallery's own item on the toolbar
 * menu, its order. Its layout is the chrome's Layout menu, from the pane. */
function registerGalleryCommands(wiring: GalleryWiring): void {
  const { commands, menus } = wiring;

  // Open is a folder row's Open button: the folder in the focused tab's
  // place, a step Back returns from. The other two carry the labels a file's
  // row has.
  commands.register({
    id: "gallery.openFolder",
    label: OPEN_FOLDER,
    when: (_, arg) => galleryFolderOf(arg) !== undefined,
    run: (_, arg) => {
      const folder = galleryFolderOf(arg);
      if (folder !== undefined) void wiring.tabs().openFolder(folder);
    },
  });
  commands.register({
    id: "gallery.openFolderInNewTab",
    label: OPEN_IN_NEW_TAB,
    when: (_, arg) => galleryFolderOf(arg) !== undefined,
    run: (_, arg) => {
      const folder = galleryFolderOf(arg);
      if (folder !== undefined) void wiring.tabs().openFolder(folder, "tab");
    },
  });
  commands.register({
    id: "gallery.openFolderToSide",
    label: "Open to the side",
    when: (_, arg) => galleryFolderOf(arg) !== undefined,
    run: (_, arg) => {
      const folder = galleryFolderOf(arg);
      if (folder !== undefined) void wiring.tabs().openFolderToSide(folder);
    },
  });

  // Sort by is the folder's, the same as on its tree row. No group: the
  // chrome's Layout follows it with no line between.
  const sortBy: MenuItem = {
    label: "Sort by",
    glyph: "var(--icon-sort)",
    submenu: (context) => {
      const target = context.pane && isGalleryPane(context.pane) ? context.pane.sortTarget() : undefined;
      return target ? sortByItems(target, wiring.dialog) : [];
    },
  };
  // A right-click on the space around the tiles opens this menu too, so the
  // tree's creates lead it, made in the folder shown.
  menus.register("editor.toolbar", (context) => {
    if (context.tab.kind !== "gallery") return [];
    const arg = context.pane && isGalleryPane(context.pane) ? context.pane.createTarget() : undefined;
    return [...(arg ? wiring.treeActions.createItems({ arg, icons: true }) : []), sortBy];
  });
}

const CHROME = { toolbar: true, readingView: false, statusbar: true, actions: [] } as const;

/** The gallery's pane and its commands. The routes, the renderer and the
 * settings are bound here; the pane factory still takes them as deps, for
 * tests. */
export function galleryPane(wiring: GalleryWiring): EditorPaneDescriptor {
  registerGalleryCommands(wiring);
  const renderer = createThumbnailRenderer({ rawFileUrl, upload: putThumbnail });
  const deps: Omit<
    GalleryPaneDeps,
    "dialog" | "dialogHost" | "openMenu" | "importFiles" | "onRendered" | "reportReadout"
  > = {
    listFolder: fetchFolder,
    flowTiles: createFlowTiles(),
    thumbnailUrl,
    rawFileUrl,
    canvasPictureUrl: (path) => canvasPictureUrl(path),
    canvasCopyUrl,
    heldCanvasTileUrl,
    canvasProblem: getCanvasProblem,
    fetchFile: fetchFileRaw,
    clipFacts: postClipFacts,
    videoFormat: getVideoFormat,
    audioFormat: getAudioFormat,
    waveforms: audioWaveforms(),
    pixelFormat: getPixelFormat,
    fileInfo: getFileInfo,
    folderTotals: folderTotalsAt,
    loadFile: fetchFile,
    readingResolvers,
    formats: wiring.formats,
    renderer,
    openEntry: (path, from, place) => void wiring.tabs().openEntry(path, { from, place }),
    openPath: (path, place) => void wiring.tabs().openSpacePath(path, { place }),
    openFolder: (path, place) => void wiring.tabs().openFolder(path, place),
    contextMenu: wiring.contextMenu,
    showExtensions: settings.showExtensions,
    interfaceFont: settings.interfaceFont,
    readableLineLength: settings.readableLineLength,
    videoLoop: settings.videoLoop,
    videoVolume: settings.videoVolume,
    views: contextView,
    layouts: contextGalleryLayout,
    saveChatImage: saveChatImageCopy,
    draggedPaths: () => wiring.treeActions.draggedPaths(),
    moveDropped: (event, folder) => wiring.treeActions.dropInto(event, folder),
    writable: (folder) => isWritableRoot(parseRootedPath(folder).root),
  };
  return {
    kind: "gallery",
    chrome: CHROME,
    create: (group) => {
      const dialog = dialogsOver(wiring.dialog(), group.element);
      return createGalleryPane({
        ...deps,
        dialog,
        openMenu: (at, tile) => wiring.contextMenu.open({ ...galleryMenu(tile, group.element), at }),
        importFiles: (files, dir) =>
          importDroppedFiles(files, dir, { dialog, createEntry: postCreateEntry, upload: postUploadFile }),
        dialogHost: group.element,
        onRendered: () => group.rendered(),
        reportReadout: (text) => group.reportReadout(text),
      });
    },
  };
}
