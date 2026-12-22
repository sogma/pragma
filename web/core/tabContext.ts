// The scope a tab is seen in: the one its file or folder sits in. Everything
// shown in the tab takes it as its context, wherever the media it shows
// lives: the guides and look over that media, the folder a frame saved from
// it is offered, and the thread that shows beside it.
import { type Tab, tabPath } from "./apiClient.ts";
import { scopeOfEntry } from "./spaceTree.ts";

/** None for a tab with no file of the space or a library: a blank tab, a
 * skill's. */
export function scopeOfTab(tab: Tab): string | undefined {
  const path = tabPath(tab);
  if (path === undefined) return undefined;
  try {
    return scopeOfEntry(path);
  } catch {
    return undefined;
  }
}
