// The More options menu of a media file, the one every ⋮ over a clip or a
// still opens: in the preview, the video and image tabs and a Flow's clips.
// One registered menu, so no surface's list drifts from another's: the ways
// to open the file, Guides and Looks, then the file's bookmark, where it
// sits and its path.
//
// The argument names the file twice, as a Bookmarks row's does: `file` for
// the open commands, `bookmark` for the bookmark ones. A command that finds
// no file in it hides its item. `looks: false` comes from a viewer with no
// LOOK badge, whose picture shows no look, and leaves Looks out, and
// `guides: false` from one that draws no guides, leaving Guides out.
//
// `context` is the one the viewer's tab is seen in: Guides and Looks set
// that context's, and Save frame offers its folder. A player adds `frame`
// once a frame is on screen, for Save frame to take. An audio tab passes
// `lanes: true` for its channel checkbox.
import { isCanvasFile, vectorImageMediaTypeForPath } from "../../src/protocol/types.ts";
import type { ContextView, LookChoice } from "../lib/contextView.ts";
import type { BadgeMenu } from "../lib/mediaHud.ts";
import {
  FILM_FRAMES,
  type FrameChoice,
  type GuideFrame,
  type Guides,
  type GuidesChoice,
  MAX_PROTECTION,
  SOCIAL_FRAMES,
  toggleFrame,
} from "../lib/videoGuides.ts";
import { lookLabel, NO_LOOK } from "../lib/videoLut.ts";
import type { FrameGrab } from "../lib/videoPlayer.ts";
import type { CommandContext } from "./commands.ts";
import { contextView } from "./contextPicks.ts";
import type { ContextMenuService, MenuItem, MenuRange, MenuTile, MenuTileSection } from "./menus.ts";
import {
  managePresetsItem,
  PRAGMA_LOOK_ROWS,
  type PresetRow,
  presetMenuItems,
  presetSearch,
  presetSources,
} from "./presetMenu.ts";
import { audioChannels, type Setting } from "./settings.ts";

// Each frame's glyph: its shape cut from a wider box. 1.77 is 16:9.
const FRAME_GLYPHS: Record<GuideFrame, string> = {
  "1:1": "var(--icon-frame-1-1)",
  "4:5": "var(--icon-frame-4-5)",
  "9:16": "var(--icon-frame-9-16)",
  "1.91:1": "var(--icon-frame-1-91)",
  "16:9": "var(--icon-frame-16-9)",
  "1.33": "var(--icon-frame-1-33)",
  "1.77": "var(--icon-frame-16-9)",
  "1.85": "var(--icon-frame-1-85)",
  "2.39": "var(--icon-frame-2-39)",
};

interface GuideTile {
  key: "extents" | "action" | "title" | "center" | "social" | "cross" | "level" | "thirds" | "root3";
  label: string;
  glyph: string;
  tooltip: string;
}

const SAFE_AREAS: GuideTile[] = [
  { key: "extents", label: "Extents", glyph: "var(--icon-safe-extents)", tooltip: "The frame's edge" },
  {
    key: "social",
    label: "Social",
    glyph: "var(--icon-safe-social)",
    tooltip: "Social safe, clear of a feed's buttons and captions",
  },
  { key: "action", label: "Action", glyph: "var(--icon-safe-action)", tooltip: "Action safe, 93% of the frame" },
  { key: "title", label: "Title", glyph: "var(--icon-safe-title)", tooltip: "Title safe, 90% of the frame" },
  { key: "center", label: "Center", glyph: "var(--icon-safe-center)", tooltip: "The frame's center" },
];

// Marks of the whole picture, whatever frames are cut from it.
const FRAME_MARKERS: GuideTile[] = [
  {
    key: "cross",
    label: "Cross",
    glyph: "var(--icon-marker-cross)",
    tooltip: "Lines across the whole picture, through its center",
  },
  {
    key: "level",
    label: "Angles",
    glyph: "var(--icon-marker-level)",
    tooltip: "A camera's level display: horizon line, tilt marks and focus area",
  },
  {
    key: "thirds",
    label: "3x3",
    glyph: "var(--icon-marker-thirds)",
    tooltip: "Rule of thirds: lines a third of the way across the whole picture, each way",
  },
  {
    key: "root3",
    label: "Root 3",
    glyph: "var(--icon-marker-root3)",
    tooltip: "Root 3 dynamic symmetry: diagonals and reciprocals across the whole picture",
  },
];

/** The context a media menu was opened in, the space's own where its
 * argument names none. */
export function menuContext(arg: unknown): string {
  if (typeof arg !== "object" || arg === null) return "";
  const { context } = arg as { context?: unknown };
  return typeof context === "string" ? context : "";
}

/** The Guides row above Bookmark in the More options of a player that draws
 * guides: tiles setting the guides of the context it was opened in. A pick
 * shows the guides again if G hid them. Each frame turns on and off by
 * itself; None, lit while no frame is on, turns them all off. Protection,
 * under the frames, keeps a share of every frame around its framing.
 *
 * A menu whose argument names no context, as a canvas's ⋮ is opened with,
 * reads it through `contextOf`. */
export function guidesMenuItem(
  views: (context: string) => ContextView = contextView,
  contextOf: (context: CommandContext, arg: unknown) => string = (_, arg) => menuContext(arg),
): MenuItem {
  return {
    label: "Guides",
    group: "guides",
    glyph: "var(--icon-safe-action)",
    when: (_, arg) => drawsGuides(arg),
    tiles: (context, arg) => guideTiles(views(contextOf(context, arg)).guides),
  };
}

function guideTiles(guides: GuidesChoice): MenuTileSection[] {
  const change = (patch: Partial<Guides>) => guides.set({ ...guides.get(), ...patch, shown: true });
  const frameTiles = (frames: readonly FrameChoice[]): MenuTile[] =>
    frames.map((frame) => ({
      label: frame.label,
      glyph: FRAME_GLYPHS[frame.id],
      checked: () => guides.get().frames.includes(frame.id),
      pick: () => change({ frames: toggleFrame(guides.get().frames, frame.id) }),
    }));
  const none: MenuTile = {
    label: "None",
    glyph: "var(--icon-frame)",
    radio: true,
    checked: () => guides.get().frames.length === 0,
    pick: () => change({ frames: [] }),
  };
  const protection: MenuRange = {
    label: "Protection",
    min: 0,
    max: Math.round(MAX_PROTECTION * 100),
    step: 1,
    tooltip: "Room kept around each frame",
    value: () => Math.round(guides.get().protection * 100),
    format: (percent) => `${percent}%`,
    change: (percent) => change({ protection: percent / 100 }),
  };
  const toggleTiles = (list: readonly GuideTile[]): MenuTile[] =>
    list.map((guide) => ({
      label: guide.label,
      glyph: guide.glyph,
      tooltip: guide.tooltip,
      checked: () => guides.get()[guide.key],
      pick: () => {
        const next: Guides = { ...guides.get(), shown: true };
        next[guide.key] = !next[guide.key];
        guides.set(next);
      },
    }));
  return [
    { label: "Social media", tiles: frameTiles(SOCIAL_FRAMES) },
    { label: "Broadcast and film", tiles: [none, ...frameTiles(FILM_FRAMES)], range: protection },
    { label: "Safe area", tiles: toggleTiles(SAFE_AREAS) },
    { label: "Frame markers", tiles: toggleTiles(FRAME_MARKERS) },
  ];
}

/** The Looks row under Guides: None, the LUTs a LOOK badge's picture shows
 * through as its context's look, searched by name, and Manage Presets. Pointing
 * at one tries it; picking the one on turns it off but keeps it for the badge,
 * where None forgets it. A vector image has no pixels to grade, so its menu
 * leaves the row out, as does a viewer with no badge. */
export function lutsMenuItem(views: (context: string) => ContextView = contextView): MenuItem {
  const sources = () => presetSources("luts", PRAGMA_LOOK_ROWS);
  const look = (arg: unknown) => views(menuContext(arg)).look;
  return {
    label: "Looks",
    group: "guides",
    glyph: "var(--icon-sliders)",
    when: (_, arg) => showsLooks(arg),
    search: (_, arg) => presetSearch(sources(), "Search looks", lookLeaf(look(arg))),
    submenu: (_, arg) => [
      noLook(look(arg)),
      ...missingLook(look(arg)),
      ...presetMenuItems(sources(), lookLeaf(look(arg))),
      managePresetsItem("luts"),
    ],
  };
}

function lookLeaf(lut: LookChoice): (row: PresetRow) => MenuItem {
  const kept = () => lut.kept?.() ?? lut.get();
  const isOn = (name: string) => kept().on && kept().lut === name;
  return (row) => ({
    label: row.label,
    checked: () => isOn(row.path),
    run: () => lut.set({ lut: row.path, on: !isOn(row.path) }),
    preview: { show: () => lut.tryLook(row.path), end: () => lut.endTry() },
    ...(row.pragma ? {} : { tooltip: row.path }),
  });
}

// None, lit while the context keeps no look: picked, it forgets the kept
// one, which the badge then has none to turn back on.
function noLook(lut: LookChoice): MenuItem {
  return {
    label: "None",
    icon: true,
    className: "preset-menu-none",
    group: "none",
    checked: () => (lut.kept?.() ?? lut.get()).lut === null,
    run: () => lut.set(NO_LOOK),
    preview: { show: () => lut.tryLook(null), end: () => lut.endTry() },
  };
}

// A kept look whose file is gone heads the list, saying so.
function missingLook(lut: LookChoice): MenuItem[] {
  const name = (lut.kept?.() ?? lut.get()).lut;
  if (!lut.missing?.() || name === null) return [];
  const row = { label: lookLabel(name), icon: true, entryIcon: { glyph: "lut" as const }, detail: "Missing" };
  return [{ ...row, group: "missing", className: "is-missing" }];
}

/** An audio tab's lanes: one merged waveform, or each channel in its own
 * lane, in every audio tab. */
export function channelsMenuItem(lanes: Setting<boolean> = audioChannels): MenuItem {
  return {
    label: "Show each channel",
    group: "guides",
    glyph: "var(--icon-audio)",
    when: (_, arg) => typeof arg === "object" && arg !== null && (arg as { lanes?: unknown }).lanes === true,
    checked: () => lanes.get(),
    run: () => lanes.set(!lanes.get()),
  };
}

// Whether a menu's argument comes from a viewer that draws guides.
function drawsGuides(arg: unknown): boolean {
  return typeof arg !== "object" || arg === null || (arg as { guides?: unknown }).guides !== false;
}

// Whether a menu's argument comes from a viewer that shows looks, over a
// file with pixels to grade. A canvas has LUT layers of its own.
function showsLooks(arg: unknown): boolean {
  if (typeof arg !== "object" || arg === null) return true;
  const { file, looks } = arg as { file?: unknown; looks?: unknown };
  if (looks === false) return false;
  return typeof file !== "string" || (vectorImageMediaTypeForPath(file) === undefined && !isCanvasFile(file));
}

/** The menu a media file's ⋮ opens, given
 * `{ file, bookmark, context, looks?, guides?, frame? }`. */
export const MEDIA_MENU = "media.more";

/** A trashed picture's or clip's ⋮, given what MEDIA_MENU is: only what acts
 * on the viewer, since nothing takes the file by its path. */
export const TRASH_MEDIA_MENU = "media.trash.more";

interface MoreOptions {
  /** The context the viewer's tab is seen in, read as the menu opens. */
  context: () => string;
  menu?: string;
  looks?: boolean;
  guides?: boolean;
  lanes?: boolean;
}

/** Opens `menu` for the file at `path` under its ⋮, or closes it there; at
 * `at`, a right-click on the media, it opens there, the ⋮ still marked open.
 * A viewer with no LOOK badge passes `looks: false`, and one that draws no
 * guides `guides: false`; a player passes `frame` with each open, which
 * goes with the button, for a dialog it asks to open where the player is. */
export function moreOptionsMenu(
  contextMenu: ContextMenuService,
  path: string,
  { context, menu = MEDIA_MENU, looks = true, guides = true, lanes = false }: MoreOptions,
): (anchor: HTMLElement, frame?: () => FrameGrab, at?: { x: number; y: number }) => void {
  const base = {
    file: path,
    bookmark: path,
    ...(looks ? {} : { looks: false }),
    ...(guides ? {} : { guides: false }),
    ...(lanes ? { lanes: true } : {}),
  };
  return (anchor, frame, at) => {
    if (!at && contextMenu.isOpen(anchor)) contextMenu.close();
    else {
      const arg = { ...base, context: context() };
      contextMenu.open({
        menu,
        arg: frame ? { ...arg, frame, anchor } : arg,
        anchor,
        ...(at ? { at } : {}),
        align: "end",
        ariaLabel: "More options",
      });
    }
  };
}

export interface BadgeMenus {
  guides: BadgeMenu;
  looks: BadgeMenu;
}

/** What a right-click on the HUD's guides switch or LOOK badge opens: the
 * Guides tiles or the Looks list alone, as their rows' flyouts hold them,
 * for the context `context()` names as it opens. */
export function badgeMenus(
  contextMenu: ContextMenuService,
  context: () => string,
  views: (context: string) => ContextView = contextView,
): BadgeMenus {
  const opener =
    (item: MenuItem): BadgeMenu =>
    (anchor, at) => {
      if (at) contextMenu.open({ flyoutOf: item, arg: { context: context() }, anchor, at });
      else if (contextMenu.isOpen(anchor)) contextMenu.close();
    };
  return { guides: opener(guidesMenuItem(views)), looks: opener(lutsMenuItem(views)) };
}
