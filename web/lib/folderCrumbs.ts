// A trail of folders down to the one a view shows: each folder above it a
// button, the shown one last under its icon. As the room narrows, the
// folders above fold into one "…", the middle ones from the top down and the
// top one last, so the shown folder's name is cut short only once nothing is
// left to fold. The "…" goes to the folder just above the shown one.
import type { EntryIcon } from "../core/paths.ts";
import { createEntryIcon, el } from "./dom.ts";

export interface FolderCrumb {
  /** The folder's rooted path. */
  path: string;
  name: string;
}

export interface FolderCrumbsOptions {
  /** A crumb was picked: a folder above, or the "…" for the one just above. */
  go(path: string): void;
  /** What a crumb going to the folder `name` says on hover. */
  goLabel(name: string): string;
  /** A drag over a crumb, accepted by preventing its default; then `drop`
   * takes it into the crumb's folder. */
  dragOver?(event: DragEvent): void;
  drop?(event: DragEvent, path: string): void;
}

export interface FolderCrumbs {
  readonly element: HTMLElement;
  /** Draws the trail down to the last of `folders`, which wears `icon`. */
  show(folders: readonly FolderCrumb[], icon: EntryIcon): void;
  dispose(): void;
}

/** Marks `target` while a drag `dragOver` accepts is over it, and hands a
 * drop on it to `drop`. */
export function takeDrops(
  target: HTMLElement,
  dragOver: (event: DragEvent) => void,
  drop: (event: DragEvent) => void,
): void {
  target.addEventListener("dragover", (event) => {
    dragOver(event);
    target.classList.toggle("drag-over", event.defaultPrevented);
  });
  // A drag crossing into one of its own children leaves only the child, and
  // the next dragover can come late: a browser may fire none on the move
  // that changes element, so the mark would blink off at every row line.
  target.addEventListener("dragleave", (event) => {
    if (event.relatedTarget instanceof Node && target.contains(event.relatedTarget)) return;
    target.classList.remove("drag-over");
  });
  target.addEventListener("drop", (event) => {
    target.classList.remove("drag-over");
    drop(event);
  });
}

export function createFolderCrumbs(options: FolderCrumbsOptions): FolderCrumbs {
  const element = el("div", "folder-crumbs");
  let folders: readonly FolderCrumb[] = [];
  // One per folder, the shown one's last, made once per trail; the room
  // decides which of them show.
  let crumbs: HTMLElement[] = [];
  let drawn = "";
  const more = el("button", "flat-button ellipsis folder-crumb", "…");
  more.type = "button";
  // The folder the "…" goes to, as its click and its drop do.
  const aboveShown = (): FolderCrumb | undefined => folders.at(-2);

  function accepting(target: HTMLElement, path: () => string | undefined): void {
    const { dragOver, drop } = options;
    if (!dragOver || !drop) return;
    takeDrops(target, dragOver, (event) => {
      const folder = path();
      if (folder !== undefined) drop(event, folder);
    });
  }

  function crumbFor(folder: FolderCrumb): HTMLButtonElement {
    const button = el("button", "flat-button ellipsis folder-crumb", folder.name);
    button.type = "button";
    button.dataset.tooltip = options.goLabel(folder.name);
    button.addEventListener("click", () => options.go(folder.path));
    accepting(button, () => folder.path);
    return button;
  }

  function shownFor(folder: FolderCrumb, icon: EntryIcon): HTMLElement {
    const shown = el("span", "folder-crumb-current");
    const name = el("span", "ellipsis folder-crumb-name", folder.name);
    name.dataset.tooltipOverflow = "";
    shown.append(createEntryIcon(icon), name);
    accepting(shown, () => folder.path);
    return shown;
  }

  // The "…" stands for `hidden`, the folders above the shown one it holds.
  function arrange(hidden: readonly number[]): void {
    const items: HTMLElement[] = [];
    for (const [index, crumb] of crumbs.entries()) {
      const folded = hidden.includes(index);
      if (folded && items.includes(more)) continue;
      if (items.length) items.push(el("span", "folder-crumb-separator"));
      items.push(folded ? more : crumb);
    }
    element.replaceChildren(...items);
  }

  function describeMore(hidden: readonly number[]): void {
    const above = aboveShown();
    if (!above) return;
    const label = options.goLabel(above.name);
    const names = [...hidden].sort((a, b) => a - b).map((index) => folders[index].name);
    more.setAttribute("aria-label", label);
    more.dataset.tooltip = names.length > 1 ? `${label}\n${names.join(" / ")}` : label;
  }

  // Measured with the shown folder at its whole width, so the trail
  // overflows while anything is left to fold. Without layout every folder
  // shows.
  function foldToRoom(): void {
    const order = [...crumbs.keys()].slice(1, -1).concat(crumbs.length > 1 ? [0] : []);
    let hidden: number[] = [];
    element.classList.add("measuring");
    arrange(hidden);
    for (const index of order) {
      if (element.scrollWidth <= element.clientWidth) break;
      hidden = [...hidden, index];
      arrange(hidden);
    }
    element.classList.remove("measuring");
    describeMore(hidden);
  }

  // Its own width comes from the line it sits in, never from the crumbs, so
  // folding can't resize what is watched. Still folded on the next frame: work
  // inside the observer's callback is a loop the browser reports.
  let frame = 0;
  const observer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(foldToRoom);
        })
      : undefined;
  observer?.observe(element);

  more.addEventListener("click", () => {
    const above = aboveShown();
    if (above) options.go(above.path);
  });
  accepting(more, () => aboveShown()?.path);

  return {
    element,
    show(next, icon) {
      const key = JSON.stringify([next, icon]);
      if (key === drawn) return;
      drawn = key;
      folders = next;
      crumbs = next.map((folder, index) => (index === next.length - 1 ? shownFor(folder, icon) : crumbFor(folder)));
      foldToRoom();
    },
    dispose() {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    },
  };
}
