// The one menu every chip naming a file or folder opens: a Flow node's path,
// a prompt's image, a thread's attachment, a path boxed in running text. Its
// rows are the editor's (editorArea.ts); this names what it opens on.
//
// A chip names its entry as the space tree spells it. One that can be taken
// off says how: `clear` empties its slot, `remove` takes the chip away. A
// chip naming nothing in the space, a file picked from the computer, opens
// no menu.

import type { ContextMenuService } from "../services/menus.ts";
import { type Disposable, listen } from "./disposable.ts";

export const FILE_CHIP_MENU = "fileChip";
export const CLEAR_CHIP = "chip.clear";
export const REMOVE_CHIP = "chip.remove";

export type ChipTarget = ({ file: string } | { folder: string }) & { clear?: () => void; remove?: () => void };

export const chipClearOf = (arg: unknown) => actionOf(arg, "clear");
export const chipRemoveOf = (arg: unknown) => actionOf(arg, "remove");

function actionOf(arg: unknown, key: "clear" | "remove"): (() => void) | undefined {
  if (typeof arg !== "object" || arg === null || !(key in arg)) return undefined;
  const action: unknown = (arg as Record<string, unknown>)[key];
  return typeof action === "function" ? (action as () => void) : undefined;
}

export function openChipMenu(
  menu: Pick<ContextMenuService, "open">,
  at: { x: number; y: number },
  target: ChipTarget,
): void {
  menu.open({ menu: FILE_CHIP_MENU, arg: target, at, ariaLabel: "file" in target ? "File" : "Folder" });
}

/** The menu on a right-click at a path boxed in running text that nothing
 * nearer took. A standalone label is a value, not a chip, and gets none. */
export function installPathChipMenu(menu: Pick<ContextMenuService, "open">): Disposable {
  return listen(document, "contextmenu", (event) => {
    if (!(event instanceof MouseEvent) || event.defaultPrevented) return;
    const target = event.target instanceof Element ? event.target : (event.target as Node | null)?.parentElement;
    const label = target?.closest<HTMLElement>(".path-label:not(.path-label-standalone)");
    const path = label?.dataset.path;
    if (!label || !path) return;
    event.preventDefault();
    const folder = label.dataset.pathType === "directory";
    openChipMenu(menu, { x: event.clientX, y: event.clientY }, folder ? { folder: path } : { file: path });
  });
}
