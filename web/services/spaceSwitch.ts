// The spaces the page offers to switch to, and the switch itself. The space
// switcher's menu and the menu bar's Switch Space list the same spaces.
import { type fetchSpaceList, postSwitchSpace } from "../core/apiClient.ts";
import type { MenuItem } from "./menus.ts";
import { describeUnsaved, type SaveQueueState } from "./saveQueue.ts";

// What a menu row needs, flattened out of SpaceRef: one display name, and
// the path a switch names.
export type SpaceEntry = { name: string; path: string; current: boolean };
// hidden: registered spaces the cap left out, which is what "More…" counts.
export type RecentSpaces = { entries: SpaceEntry[]; hidden: number; failed: boolean };

/** The server's short list (recently opened first, filled and capped there),
 * the one this server serves marked current. Deliberately not the whole
 * registry: this is navigation, and Manage Spaces holds the complete list. */
export async function loadRecentSpaces(fetch: () => ReturnType<typeof fetchSpaceList>): Promise<RecentSpaces> {
  try {
    const { current, recent, spaces } = await fetch();
    const all = recent.some((space) => space.path === current.path) ? recent : [current, ...recent];
    return {
      entries: all.map(({ label, name, path }) => ({ name: label || name, path, current: path === current.path })),
      // Floored at zero: an unregistered served space is prepended to `all`
      // without being in `spaces`, which would otherwise read as -1.
      hidden: Math.max(0, spaces.length - all.length),
      failed: false,
    };
  } catch {
    return { entries: [], hidden: 0, failed: true };
  }
}

/** A space row's icon, gray (styles/sidebar.css) on every row but the open
 * space's. */
export function spaceRowIcon(current: boolean): Pick<MenuItem, "icon" | "entryIcon" | "className"> {
  return { icon: true, entryIcon: { glyph: "space" }, ...(current ? {} : { className: "space-switch-inactive" }) };
}

/** A row per space, the current one checked; picking one switches to it. */
export function recentSpaceRows(spaces: RecentSpaces): MenuItem[] {
  if (spaces.failed) return [{ label: "Failed to load spaces" }];
  return spaces.entries.map((space) => ({
    command: "space.switch",
    label: space.name,
    ...spaceRowIcon(space.current),
    arg: space,
    checked: () => space.current,
    group: "spaces",
  }));
}

/** Flush before the server changes roots. A save started by unloading
 * would arrive at a different space. */
export function createSpaceSwitch(flush: () => Promise<SaveQueueState | undefined>) {
  return async (path: string): Promise<void> => {
    if (document.body.inert) return;
    document.body.inert = true;
    try {
      const unsaved = await flush();
      if (unsaved) return window.alert(describeUnsaved(unsaved, "switching spaces"));
      await postSwitchSpace(path);
      // Reloading a shared link would ask the next space for the previous one's file.
      if (window.location.hash.startsWith("#/")) window.history.replaceState(null, "", "/");
      window.location.reload();
    } catch (error) {
      window.alert(error instanceof Error ? error.message : "Failed to switch space.");
    } finally {
      document.body.inert = false;
    }
  };
}
