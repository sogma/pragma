// Where a drop on a tree row lands, and the mark the row shows for it: one
// split for every list drawn with the tree's rows.

export type DropZone = "before" | "after" | "into";

// Directories get a 25/50/25 split (top/bottom quarters reorder as a
// sibling, the big middle band reparents into the folder, the conventional
// tree behavior). Files have nothing meaningful an
// "into" drop could mean, so they get a plain 50/50 before/after split.
export function dropZoneFor(event: DragEvent, label: HTMLElement, targetIsDirectory: boolean): DropZone {
  const rect = label.getBoundingClientRect();
  const ratio = rect.height === 0 ? 0.5 : (event.clientY - rect.top) / rect.height;
  if (targetIsDirectory) {
    if (ratio < 0.25) return "before";
    if (ratio > 0.75) return "after";
    return "into";
  }
  return ratio < 0.5 ? "before" : "after";
}

export function dropZoneClass(zone: DropZone): string {
  return zone === "before" ? "drag-over-top" : zone === "after" ? "drag-over-bottom" : "drag-over";
}

export const DROP_ZONE_CLASSES = ["drag-over", "drag-over-top", "drag-over-bottom"];
