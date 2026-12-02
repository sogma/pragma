// Where a click or Enter opens what it lands on, beside each surface's plain
// open: the middle button or Mod (⌘ on macOS, Ctrl elsewhere) asks for a new
// tab, Mod+Alt for the group beside. Shift asks for neither, since a list's
// Shift extends a selection.
import { currentPlatform } from "../services/keybindings.ts";
import { type Disposable, DisposableStore, listen } from "./disposable.ts";

export type OpenPlace = "tab" | "side";

export function openPlaceOf(
  event: MouseEvent | KeyboardEvent,
  mac = currentPlatform() === "mac",
): OpenPlace | undefined {
  if ("button" in event && event.button === 1) return "tab";
  if (event.shiftKey || !(mac ? event.metaKey : event.ctrlKey)) return undefined;
  return event.altKey ? "side" : "tab";
}

/** Opens what a click inside `root` lands on, as `find` names it: `open`
 * hears where the click asks it to land, undefined for a plain click.
 *
 * The middle button opens on its own release, which a `click` never hears,
 * and its press starts no autoscroll, paste or browser open of a link. */
export function listenForOpens<T>(
  root: HTMLElement,
  find: (target: Element) => T | undefined,
  open: (found: T, place: OpenPlace | undefined, event: MouseEvent) => void,
): Disposable {
  const store = new DisposableStore();
  const at = (event: Event) => (event.target instanceof Element ? find(event.target) : undefined);
  store.add(
    listen(root, "mousedown", (event) => {
      if ((event as MouseEvent).button === 1 && at(event) !== undefined) event.preventDefault();
    }),
  );
  store.add(
    listen(root, "click", (event) => {
      const found = at(event);
      if (found !== undefined) open(found, openPlaceOf(event as MouseEvent), event as MouseEvent);
    }),
  );
  store.add(
    listen(root, "auxclick", (event) => {
      const found = (event as MouseEvent).button === 1 ? at(event) : undefined;
      if (found === undefined) return;
      event.preventDefault();
      open(found, "tab", event as MouseEvent);
    }),
  );
  return store;
}

// The clicks a menu names beside Open in new tab and Open to the side, first
// one first.
// Where Mod+click selects, as in a tree, only the middle button opens a new
// tab; where a plain click already does, as in chat, it is named first.
export const NEW_TAB_CLICKS = ["Mod+Click", "Middle-click"] as const;
export const NEW_TAB_CLICKS_WHERE_MOD_SELECTS = ["Middle-click"] as const;
export const NEW_TAB_CLICKS_WHERE_CLICK_DOES = ["Click", "Middle-click"] as const;
export const SIDE_CLICKS = ["Mod+Alt+Click"] as const;
// The keys a list's focused row opens with, named beside the same rows.
export const NEW_TAB_KEYS = ["Mod+Enter"] as const;
export const SIDE_KEYS = ["Mod+Alt+Enter"] as const;
