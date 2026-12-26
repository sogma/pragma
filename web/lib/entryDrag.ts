// The entries a drag inside the app carries, for whatever takes them: the
// rows a tree's own drag holds, else the one entry another surface's drag
// names, such as a gallery tile or a bookmark.
import { basenameOf, formatRootedPath } from "../../src/protocol/rootedPath.ts";
import { imageMediaTypeForPath } from "../../src/protocol/types.ts";
import type { SpaceTreeNode } from "../core/apiClient.ts";
import {
  carriesEntries,
  DRAGGED_ENTRY_TYPE,
  draggedPathInFlight,
  isEntryDrop,
  readDraggedPath,
} from "../core/paths.ts";
import { createDragHold } from "./dragHold.ts";

export interface EntryDrag {
  /** What a drop outside the trees takes. */
  draggedEntries(event: DragEvent): SpaceTreeNode[] | undefined;
  /** The rooted paths of those same entries, read during `dragover` and
   * left for the drop to take. */
  draggedPaths(): string[] | undefined;
  /** Whether an image a canvas can draw is among them, asked during
   * `dragover`. */
  carriesImages(event: DragEvent): boolean;
  /** What a drop on a canvas takes: the images' rooted paths, the rest of a
   * selection left out. */
  droppedImages(event: DragEvent): string[];
}

/** What targets take a drag of the app's images through. */
export type ImageDrag = Pick<EntryDrag, "carriesImages" | "droppedImages">;

const isImage = ({ path, type }: Pick<SpaceTreeNode, "path" | "type">) =>
  type === "file" && imageMediaTypeForPath(path) !== undefined;

export function createEntryDrag(): EntryDrag & {
  /** Holds the rows a tree's drag starts with. */
  start(rows: SpaceTreeNode[]): void;
} {
  const held = createDragHold<SpaceTreeNode[]>();

  function draggedEntries(event: DragEvent): SpaceTreeNode[] | undefined {
    const dragged = held.take() ?? entryDragged(event);
    return dragged?.length ? dragged : undefined;
  }

  function draggedPaths(): string[] | undefined {
    const rows = held.peek();
    if (rows?.length) return rows.map((node) => node.path);
    const inFlight = draggedPathInFlight();
    return inFlight ? [formatRootedPath(inFlight)] : undefined;
  }

  function entryDragged(event: DragEvent): SpaceTreeNode[] | undefined {
    const named = isEntryDrop(event) ? readDraggedPath(event) : undefined;
    if (!named?.path) return undefined;
    const type = event.dataTransfer?.getData(DRAGGED_ENTRY_TYPE) === "directory" ? "directory" : "file";
    return [{ name: basenameOf(named.path), path: formatRootedPath(named), type }];
  }

  return {
    start: (rows) => held.start(rows),
    draggedEntries,
    draggedPaths,
    // Asked of the drag's types too: a tree redrawn under its own drag never
    // hears it end, and its rows would answer for the next one.
    carriesImages: (event) =>
      carriesEntries(event) &&
      (held.peek() ?? (draggedPaths() ?? []).map((path) => ({ path, type: "file" as const }))).some(isImage),
    droppedImages: (event) =>
      ((carriesEntries(event) && draggedEntries(event)) || []).filter(isImage).map(({ path }) => path),
  };
}
