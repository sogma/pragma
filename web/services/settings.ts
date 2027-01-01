import { CHAT_MODES, type ChatMode } from "../../src/protocol/api.ts";
import { BRUSH_DEFAULTS, CLONE_STAMP_DEFAULTS, ERASER_DEFAULTS, readBrush } from "../lib/brushSettings.ts";
import type { ColorScope } from "../lib/colorScopes.ts";
import { Emitter } from "../lib/emitter.ts";
import { readPen } from "../lib/penSettings.ts";
import { readSelectionBrush } from "../lib/selectionBrushSettings.ts";
import type { Volume } from "../lib/videoPlayer.ts";
import { readWand } from "../lib/wandSettings.ts";

// Typed get/set/subscribe per `pragma:*` localStorage key — the one owner of
// each preference's value, never a DOM attribute read back. A subscriber
// fires immediately, then on every change (see lib/emitter.ts). Applying a
// value's *effect* (a class, a CodeMirror reconfigure) stays with the view
// that owns it.

export interface Setting<T> {
  get(): T;
  set(value: T): void;
  subscribe(listener: (value: T) => void): () => void;
}

// Also how a module keeps an on/off preference of its own, as createSetting
// below is for one with named values.
export function createBooleanSetting(key: string, parse: (stored: string | null) => boolean): Setting<boolean> {
  const emitter = new Emitter<boolean>(parse(localStorage.getItem(key)));
  return {
    get: () => emitter.get(),
    set(value: boolean): void {
      localStorage.setItem(key, String(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// Hidden by default.
export const showExtensions = createBooleanSetting("pragma:show-extensions", (stored) => stored === "true");

// On by default: the link suggester writes [[wikilinks]], or Markdown links
// once this is off.
export const useWikilinks = createBooleanSetting("pragma:use-wikilinks", (stored) => stored !== "false");

// On by default: reading view keeps a paragraph's line breaks, or joins its
// lines as Markdown does once this is off.
export const singleLineBreaks = createBooleanSetting("pragma:single-line-breaks", (stored) => stored !== "false");

// On by default: a note's or a screenplay's syntax stays hidden where the
// selection touches it too, as in a rich text editor. Off, it shows there.
export const hideFormatSyntax = createBooleanSetting("pragma:hide-format-syntax", (stored) => stored !== "false");

// On by default: the editor underlines misspelled words in a note or a
// screenplay, and text fields keep the browser's own checking. Off stops both.
export const spellcheck = createBooleanSetting("pragma:spellcheck", (stored) => stored !== "false");

// On by default: a menu row whose action a click or a key also does names
// it in a hint beside it. Read as each menu opens.
export const menuHints = createBooleanSetting("pragma:menu-hints", (stored) => stored !== "false");

export const sidebarHidden = createBooleanSetting("pragma:sidebar-hidden", (stored) => stored === "true");

// Documents share one column for Format and Tools. Tables have their own
// Tools preference. Each applies across editor groups.
export const formatColumn = createBooleanSetting("pragma:format-column", (stored) => stored === "true");
export const documentTools = createBooleanSetting("pragma:document-tools", (stored) => stored === "true");
export const tableTools = createBooleanSetting("pragma:table-tools", (stored) => stored === "true");

// The Tools column beside a canvas, in every group, as the Format column is.
// Off until turned on in ⋮.
export const canvasToolsColumn = createBooleanSetting("pragma:canvas-tools", (stored) => stored === "true");

// Measure a drag from the usual number of buttons so new tools still show.
// Shortening a long Format column must leave a Table's tools visible.
function columnExtra(key: string): Setting<number> {
  const emitter = new Emitter(Number.parseInt(localStorage.getItem(key) ?? "", 10) || 0);
  return {
    get: () => emitter.get(),
    set(value) {
      localStorage.setItem(key, String(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

export const formatColumnExtra = columnExtra("pragma:format-column-extra");
export const tableToolsExtra = columnExtra("pragma:table-tools-extra");

function createStringSetting(key: string): Setting<string> {
  const emitter = new Emitter<string>(localStorage.getItem(key) ?? "");
  return {
    get: () => emitter.get(),
    set(value: string): void {
      localStorage.setItem(key, value);
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// A preference a module keeps for itself, such as a text format's, under its
// own `pragma:*` key. The module's parser reads the stored value, so one this
// build doesn't know falls back to the module's default rather than failing.
export function createSetting<T extends string>(key: string, parse: (stored: string | null) => T): Setting<T> {
  const emitter = new Emitter<T>(parse(localStorage.getItem(key)));
  return {
    get: () => emitter.get(),
    set(value: T): void {
      localStorage.setItem(key, value);
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// Where the sidebar was left: the active rail view and, for the Libraries
// view, which library was open in it. Per browser like the collapsed flag
// above, not in the space's workspace file: the Libraries view is the same
// panel whichever space is open, and "where was I" belongs to the device that
// was there. "" means nothing remembered.
export const sidebarView = createStringSetting("pragma:sidebar-view");
// The app picked over that one while no document of its kind was on screen;
// "" once a view of the space is picked.
export const sidebarApp = createStringSetting("pragma:sidebar-app");
// Which apps stay on the rail with none of their documents on screen, each on
// by default.
export const canvasOnRail = createBooleanSetting("pragma:canvas-on-rail", (stored) => stored !== "false");
export const flowsOnRail = createBooleanSetting("pragma:flows-on-rail", (stored) => stored !== "false");
export const sidebarLibrary = createStringSetting("pragma:sidebar-library");

export const rightSidebarHidden = createBooleanSetting("pragma:right-sidebar-hidden", (stored) => stored === "true");

// The right sidebar inspector's selected tab ("" means the default) and whether
// it is folded down to its tab strip.
export const inspectorView = createStringSetting("pragma:inspector-view");
export const inspectorCollapsed = createBooleanSetting("pragma:inspector-collapsed", (stored) => stored === "true");

// Whether the assistant's thread is folded down to its header and composer.
// Folded until opened, as a new thread has nothing to show, unless the
// inspector is folded: only one of the two can be, and the thread's fold would
// open the inspector and save over that choice.
export const threadCollapsed = createBooleanSetting("pragma:thread-collapsed", (stored) =>
  stored === null ? !inspectorCollapsed.get() : stored === "true",
);

// The inspector's tabs as the user ordered them, by id: empty until one is
// moved. Ids of tabs not registered now stay listed, so a tab that comes
// back takes its place again. A stored value of another shape reads as empty.
export const inspectorTabOrder = createListSetting("pragma:inspector-tab-order");
export const stackSectionOrder = createListSetting("pragma:stack-section-order");

// The Generate cards whose Prompt section is open, by Flow path and node id.
// Kept here and not in the Flow: an open one reads files on each edit, which
// is one user's choice, and a new key would change the file's format.
export const openPromptSections = createListSetting("pragma:flow-prompts-open");

function createListSetting(key: string): Setting<readonly string[]> {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(key) ?? "[]");
  } catch {
    stored = [];
  }
  const list = Array.isArray(stored) && stored.every((each) => typeof each === "string") ? stored : [];
  const emitter = new Emitter<readonly string[]>(list);
  return {
    get: () => emitter.get(),
    set(value: readonly string[]): void {
      if (value.length) localStorage.setItem(key, JSON.stringify(value));
      else localStorage.removeItem(key);
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// Off until a player's Loop turns it on: one choice for every player, video
// and audio, the gallery's preview and the media tabs alike.
export const videoLoop = createBooleanSetting("pragma:video-loop", (stored) => stored === "true");

// An audio tab draws one merged waveform until its ⋮ turns this on: then each
// channel in its own lane, in every audio tab.
export const audioChannels = createBooleanSetting("pragma:audio-channels", (stored) => stored === "true");

// One volume for every player too, full and unmuted until a player
// changes it. A stored level outside 0 to 1 reads as full: a player hands
// the level to its clip, which refuses one out of range.
const VIDEO_VOLUME_KEY = "pragma:video-volume";
const VIDEO_MUTED_KEY = "pragma:video-muted";
const storedVideoLevel = Number.parseFloat(localStorage.getItem(VIDEO_VOLUME_KEY) ?? "");
const videoVolumeEmitter = new Emitter<Volume>({
  level: storedVideoLevel >= 0 && storedVideoLevel <= 1 ? storedVideoLevel : 1,
  muted: localStorage.getItem(VIDEO_MUTED_KEY) === "true",
});
export const videoVolume: Setting<Volume> = {
  get: () => videoVolumeEmitter.get(),
  set(value: Volume): void {
    localStorage.setItem(VIDEO_VOLUME_KEY, String(value.level));
    localStorage.setItem(VIDEO_MUTED_KEY, String(value.muted));
    videoVolumeEmitter.set(value);
  },
  subscribe: (listener) => videoVolumeEmitter.subscribe(listener),
};

// Where a panel's drag left it, in px, or for the split editor the left
// group's share of the row, below `max`. Absent until the first drag, which
// leaves the stylesheet's default in charge. Per browser like the flags
// above, not in the space's workspace file: a size fits a screen.
function createSizeSetting(key: string, max = Number.POSITIVE_INFINITY): Setting<number | undefined> {
  const stored = Number.parseFloat(localStorage.getItem(key) ?? "");
  const emitter = new Emitter<number | undefined>(stored > 0 && stored < max ? stored : undefined);
  return {
    get: () => emitter.get(),
    set(value: number | undefined): void {
      if (value === undefined) localStorage.removeItem(key);
      else localStorage.setItem(key, String(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

export const sidebarWidth = createSizeSetting("pragma:sidebar-width");
export const rightSidebarWidth = createSizeSetting("pragma:right-sidebar-width");
export const inspectorHeight = createSizeSetting("pragma:inspector-height");
export const consoleHeight = createSizeSetting("pragma:console-height");
export const editorSplit = createSizeSetting("pragma:editor-split", 1);

// The size the last canvas was given, which a blank canvas opens at. Per
// browser, as a panel's size is; absent until a canvas is sized.
const CANVAS_SIZE_KEY = "pragma:canvas-size";
const storedCanvasSize = /^([1-9]\d*)x([1-9]\d*)$/.exec(localStorage.getItem(CANVAS_SIZE_KEY) ?? "");
const canvasSizeEmitter = new Emitter<{ width: number; height: number } | undefined>(
  storedCanvasSize ? { width: Number(storedCanvasSize[1]), height: Number(storedCanvasSize[2]) } : undefined,
);
export const lastCanvasSize: Setting<{ width: number; height: number } | undefined> = {
  get: () => canvasSizeEmitter.get(),
  set(value): void {
    if (value === undefined) localStorage.removeItem(CANVAS_SIZE_KEY);
    else localStorage.setItem(CANVAS_SIZE_KEY, `${value.width}x${value.height}`);
    canvasSizeEmitter.set(value);
  },
  subscribe: (listener) => canvasSizeEmitter.subscribe(listener),
};

// A canvas tool's settings, stored together, as `read` makes them out.
function createToolSetting<T>(key: string, read: (stored: string | null) => T): Setting<T> {
  const emitter = new Emitter<T>(read(localStorage.getItem(key)));
  return {
    get: () => emitter.get(),
    set(value) {
      localStorage.setItem(key, JSON.stringify(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// Each Canvas tool keeps its own settings across groups.
export const canvasBrush = createToolSetting("pragma:canvas-brush", (stored) => readBrush(stored, BRUSH_DEFAULTS));
export const canvasEraser = createToolSetting("pragma:canvas-eraser", (stored) => readBrush(stored, ERASER_DEFAULTS));
export const canvasCloneStamp = createToolSetting("pragma:canvas-clone-stamp", (stored) =>
  readBrush(stored, CLONE_STAMP_DEFAULTS),
);
export const canvasSelectionBrush = createToolSetting("pragma:canvas-selection-brush", readSelectionBrush);
export const canvasWand = createToolSetting("pragma:canvas-wand", readWand);
// The last line and path on a Canvas, as web/lib/lastLook.ts writes and reads
// them.
export const canvasLastLine = createStringSetting("pragma:canvas-line");
export const canvasLastPath = createStringSetting("pragma:canvas-path");
export const gradingPresets = createStringSetting("pragma:color-grading-presets");
export const canvasPen = createToolSetting("pragma:canvas-pen", readPen);
// Whether a pen that reports pressure was ever used here: no browser says
// that one is there before it touches.
export const penPressure = createBooleanSetting("pragma:pen-pressure", (stored) => stored === "true");

// The Space panel's sections under the tree: whether each is open, and the
// height a drag left it at. Closed by default.
export const tagsSectionOpen = createBooleanSetting("pragma:tags-section-open", (stored) => stored === "true");
export const tagsSectionHeight = createSizeSetting("pragma:tags-section-height");
export const trashSectionOpen = createBooleanSetting("pragma:trash-section-open", (stored) => stored === "true");
export const trashSectionHeight = createSizeSetting("pragma:trash-section-height");
export const closedThreadsOpen = createBooleanSetting("pragma:closed-threads-open", (stored) => stored === "true");
export const closedThreadsHeight = createSizeSetting("pragma:closed-threads-height");
export const presetsSectionOpen = createBooleanSetting("pragma:presets-section-open", (stored) => stored === "true");
export const presetsSectionHeight = createSizeSetting("pragma:presets-section-height");
export const skillsSectionOpen = createBooleanSetting("pragma:skills-section-open", (stored) => stored === "true");
export const skillsSectionHeight = createSizeSetting("pragma:skills-section-height");
export const historySectionOpen = createBooleanSetting("pragma:history-section-open", (stored) => stored === "true");
export const historySectionHeight = createSizeSetting("pragma:history-section-height");

// Leave the layers room by opening only Layers and Navigator. With no canvas
// open the recent ones are all there is, so they start open.
export const canvasLayersOpen = createBooleanSetting("pragma:canvas-layers-open", (stored) => stored !== "false");
export const canvasHistoryOpen = createBooleanSetting("pragma:canvas-history-open", (stored) => stored === "true");
export const canvasNavigatorOpen = createBooleanSetting("pragma:canvas-navigator-open", (stored) => stored !== "false");
export const canvasScopesOpen = createBooleanSetting("pragma:canvas-scopes-open", (stored) => stored === "true");
export const canvasColorOpen = createBooleanSetting("pragma:canvas-color-open", (stored) => stored === "true");
export const canvasRecentOpen = createBooleanSetting("pragma:canvas-recent-open", (stored) => stored !== "false");
export const canvasRecentUnderOpen = createBooleanSetting(
  "pragma:canvas-recent-under-open",
  (stored) => stored === "true",
);
export const canvasScope = createSetting<ColorScope>("pragma:canvas-scope", (stored) =>
  stored === "waveform" || stored === "parade" || stored === "vectorscope" ? stored : "histogram",
);
export const canvasScopesAll = createBooleanSetting("pragma:canvas-scopes-all", (stored) => stored === "true");

// The Flows view's sections, the recent Flows as the recent canvases.
export const flowNodesOpen = createBooleanSetting("pragma:flow-nodes-open", (stored) => stored !== "false");
export const flowNavigatorOpen = createBooleanSetting("pragma:flow-navigator-open", (stored) => stored !== "false");
export const flowRecentOpen = createBooleanSetting("pragma:flow-recent-open", (stored) => stored !== "false");
export const flowRecentUnderOpen = createBooleanSetting("pragma:flow-recent-under-open", (stored) => stored === "true");

export const showLineNumbers = createBooleanSetting("pragma:show-line-numbers", (stored) => stored === "true");

// Fold markers and readable-line-length default *on* — anything other than
// the literal string "false" (including an absent key) counts as enabled.
export const showFoldMarkers = createBooleanSetting("pragma:show-fold-markers", (stored) => stored !== "false");

export const readableLineLength = createBooleanSetting("pragma:readable-line-length", (stored) => stored !== "false");

/** How an editor lays out its text: kept to the readable line length or not,
 * and which gutter columns show. A pane follows the one it was given. */
export interface EditorLayout {
  readableLineLength: Setting<boolean>;
  lineNumbers: Setting<boolean>;
  foldMarkers: Setting<boolean>;
  // Absent where an editor draws no indentation guides.
  indentGuides?: Setting<boolean>;
}

// Settings → Editor's, for notes and screenplays.
export const editorLayout: EditorLayout = {
  readableLineLength,
  lineNumbers: showLineNumbers,
  foldMarkers: showFoldMarkers,
};

export const showConsole = createBooleanSetting("pragma:show-console", (stored) => stored === "true");

// Frames per second and the longest frame, on a Flow's graph, on a canvas
// and in the Graph tab (Settings → Advanced → Show stats).
export const showStats = createBooleanSetting("pragma:show-stats", (stored) => stored === "true");

// "system" follows the OS's light or dark mode, and is what an absent or
// unknown stored value reads as. index.html's inline script reads the key the
// same way before first paint.
export type Theme = "system" | "light" | "dark";

const THEME_KEY = "pragma:theme";
export function parseTheme(stored: string | null): Theme {
  return stored === "light" || stored === "dark" ? stored : "system";
}
const themeEmitter = new Emitter<Theme>(parseTheme(localStorage.getItem(THEME_KEY)));
export const theme: Setting<Theme> = {
  get: () => themeEmitter.get(),
  set(value: Theme): void {
    localStorage.setItem(THEME_KEY, value);
    themeEmitter.set(value);
  },
  subscribe: (listener) => themeEmitter.subscribe(listener),
};

// The theme overlays the color scheme. An absent or unknown pick leaves
// the scheme untouched, as the attribute set before first paint does.
export const COLOR_THEMES = ["default", "focus", "paper", "cyber", "pastel", "bubblegum", "midnight"] as const;
export type ColorTheme = (typeof COLOR_THEMES)[number];
export function parseColorTheme(stored: string | null): ColorTheme {
  return COLOR_THEMES.find((name) => name === stored) ?? "default";
}
export const colorTheme = createSetting("pragma:color-theme", parseColorTheme);

/** A zoom as a percentage, picked from its own steps: the desktop window's,
 * or a module's own, such as a screenplay's page zoom. A stored value off
 * the steps reads as 100. */
export interface ZoomSetting extends Setting<number> {
  // Every picker's choices for it, smallest first.
  readonly levels: readonly number[];
}

export function createZoomSetting(key: string, levels: readonly number[]): ZoomSetting {
  const stored = Number(localStorage.getItem(key));
  const emitter = new Emitter<number>(levels.includes(stored) ? stored : 100);
  return {
    levels,
    get: () => emitter.get(),
    set(value: number): void {
      localStorage.setItem(key, String(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

// The window's steps: its Settings picker's choices and the steps Zoom In
// and Zoom Out move between, so the two never disagree.
export const ZOOM_LEVELS: readonly number[] = [80, 90, 100, 110, 125, 150, 175, 200];
export const zoom = createZoomSetting("pragma:zoom", ZOOM_LEVELS);

// A PDF's steps: PDF.js's own viewer's, wider than a screenplay's, since a
// page's print can be small and a whole page can be wanted at once.
export const PDF_ZOOM_LEVELS: readonly number[] = [50, 75, 100, 125, 150, 200, 300, 400];

/** Fit to width, or a percentage from the PDF's steps. */
export type PdfZoom = "fit" | number;

/** The zoom every PDF opens at, per browser as a screenplay's is: Fit to
 * width, adapting to each PDF, unless a step was picked. A stored value off
 * the steps reads as Fit to width. */
function createPdfZoomSetting(key: string): Setting<PdfZoom> {
  const stored = Number(localStorage.getItem(key));
  const emitter = new Emitter<PdfZoom>(PDF_ZOOM_LEVELS.includes(stored) ? stored : "fit");
  return {
    get: () => emitter.get(),
    set(value: PdfZoom): void {
      localStorage.setItem(key, String(value));
      emitter.set(value);
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
}

export const pdfZoom = createPdfZoomSetting("pragma:pdf-zoom");

// Off by default: a PDF's pages take the theme's page and ink colors, their
// pictures left as printed.
export const pdfAdaptToTheme = createBooleanSetting("pragma:pdf-adapt-to-theme", (stored) => stored === "true");

// The image model a thread's image card last generated on, which the next card
// starts on: a "<providerId>/<model>" ref, or "" to follow the default image
// model.
const CHAT_IMAGE_MODEL_KEY = "pragma:chat-image-model";
const chatImageModelEmitter = new Emitter<string>(localStorage.getItem(CHAT_IMAGE_MODEL_KEY) ?? "");
export const chatImageModel: Setting<string> = {
  get: () => chatImageModelEmitter.get(),
  set(value: string): void {
    localStorage.setItem(CHAT_IMAGE_MODEL_KEY, value);
    chatImageModelEmitter.set(value);
  },
  subscribe: (listener) => chatImageModelEmitter.subscribe(listener),
};

// The image model a canvas's Generative fill was last switched to: a
// "<providerId>/<model>" ref, or "" for the default image model where it can
// fill an area, else the first that can.
const CANVAS_FILL_MODEL_KEY = "pragma:canvas-fill-model";
const canvasFillModelEmitter = new Emitter<string>(localStorage.getItem(CANVAS_FILL_MODEL_KEY) ?? "");
export const canvasFillModel: Setting<string> = {
  get: () => canvasFillModelEmitter.get(),
  set(value: string): void {
    localStorage.setItem(CANVAS_FILL_MODEL_KEY, value);
    canvasFillModelEmitter.set(value);
  },
  subscribe: (listener) => canvasFillModelEmitter.subscribe(listener),
};

// What the assistant may do in a turn, Suggesting by default. A stored value
// this build doesn't know reads as Suggesting, never as a mode that grants
// more.
const CHAT_MODE_KEY = "pragma:chat-mode";
function parseChatMode(stored: string | null): ChatMode {
  return CHAT_MODES.find((mode) => mode === stored) ?? "suggesting";
}
const chatModeEmitter = new Emitter<ChatMode>(parseChatMode(localStorage.getItem(CHAT_MODE_KEY)));
export const chatMode: Setting<ChatMode> = {
  get: () => chatModeEmitter.get(),
  set(value: ChatMode): void {
    localStorage.setItem(CHAT_MODE_KEY, value);
    chatModeEmitter.set(value);
  },
  subscribe: (listener) => chatModeEmitter.subscribe(listener),
};

const EDITOR_FONT_SIZE_KEY = "pragma:editor-font-size";
export const DEFAULT_EDITOR_FONT_SIZE = 16;
const MIN_EDITOR_FONT_SIZE = 10;
const MAX_EDITOR_FONT_SIZE = 24;

function readEditorFontSize(): number {
  const raw = localStorage.getItem(EDITOR_FONT_SIZE_KEY);
  const parsed = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_EDITOR_FONT_SIZE;
  return Math.min(MAX_EDITOR_FONT_SIZE, Math.max(MIN_EDITOR_FONT_SIZE, parsed));
}

const editorFontSizeEmitter = new Emitter<number>(readEditorFontSize());
export const editorFontSize: Setting<number> = {
  get: () => editorFontSizeEmitter.get(),
  set(size: number): void {
    localStorage.setItem(EDITOR_FONT_SIZE_KEY, String(size));
    editorFontSizeEmitter.set(size);
  },
  subscribe: (listener) => editorFontSizeEmitter.subscribe(listener),
};

// The Editor's Font, for notes: one of its built-in fonts' values, or an
// installed font's family name.
export const DEFAULT_EDITOR_FONT = "sans-serif";
export const editorFont = createSetting("pragma:editor-font", (stored) =>
  stored?.trim() ? stored : DEFAULT_EDITOR_FONT,
);

// Appearance's Interface font, stored as the Editor's Font is. index.html's
// first-paint script reads this key too.
export const DEFAULT_INTERFACE_FONT = "sans-serif";
export const interfaceFont = createSetting("pragma:interface-font", (stored) =>
  stored?.trim() ? stored : DEFAULT_INTERFACE_FONT,
);

// A user's own shortcuts: chords by command id, each list replacing that
// command's defaults, an empty one unbinding it. A stored value of any other
// shape reads as none set.
export type ShortcutOverrides = Readonly<Record<string, readonly string[]>>;

const SHORTCUTS_KEY = "pragma:shortcuts";

function readShortcuts(): ShortcutOverrides {
  let parsed: unknown;
  try {
    parsed = JSON.parse(localStorage.getItem(SHORTCUTS_KEY) ?? "{}");
  } catch {
    return {};
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string[]] =>
        Array.isArray(entry[1]) && entry[1].every((chord) => typeof chord === "string"),
    ),
  );
}

const shortcutsEmitter = new Emitter<ShortcutOverrides>(readShortcuts());
export const shortcuts: Setting<ShortcutOverrides> = {
  get: () => shortcutsEmitter.get(),
  set(value: ShortcutOverrides): void {
    localStorage.setItem(SHORTCUTS_KEY, JSON.stringify(value));
    shortcutsEmitter.set(value);
  },
  subscribe: (listener) => shortcutsEmitter.subscribe(listener),
};
