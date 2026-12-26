// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { SpaceTreeNode } from "../../../web/core/apiClient.ts";
import {
  DRAGGED_ENTRY_TYPE,
  linkDropEffect,
  noteDragInFlight,
  SELECTION_DRAG_TYPE,
  writeEntryDrag,
} from "../../../web/core/paths.ts";
import { createEntryDrag } from "../../../web/lib/entryDrag.ts";
import { fakeDrag } from "../support/drag.ts";

const entry = (path: string, type: SpaceTreeNode["type"] = "file"): SpaceTreeNode => ({
  name: path.split("/").at(-1) ?? path,
  path,
  type,
});

const dragOf = (data: Record<string, string>) => fakeDrag("dragover", { data }).event;
const selection = () => dragOf({ [SELECTION_DRAG_TYPE]: "3" });

// As a gallery tile or a bookmark starts one.
function tile(path: string, type: SpaceTreeNode["type"]): DragEvent {
  const event = dragOf({});
  writeEntryDrag(event.dataTransfer as DataTransfer, path, type);
  return event;
}

afterEach(() => noteDragInFlight(undefined));

describe("the images a drag carries", () => {
  it("are a selection's, its notes and folders left out, and the drop takes them once", () => {
    const drag = createEntryDrag();
    drag.start([entry("art/b.png"), entry("a.md"), entry("shots.png", "directory"), entry("lib:one/a.svg")]);
    expect(drag.carriesImages(selection())).toBe(true);
    expect(drag.droppedImages(selection())).toEqual(["art/b.png", "lib:one/a.svg"]);
    expect(drag.droppedImages(selection())).toEqual([]);

    drag.start([entry("a.md"), entry("shots.png", "directory")]);
    expect(drag.carriesImages(selection())).toBe(false);
  });

  it("are another surface's one entry, never a folder's or text that only reads as a path", () => {
    const drag = createEntryDrag();
    const image = tile("art/b.png", "file");
    expect(drag.carriesImages(image)).toBe(true);
    expect(drag.droppedImages(image)).toEqual(["art/b.png"]);
    expect(drag.droppedImages(tile("b.png", "directory"))).toEqual([]);
    noteDragInFlight(undefined);
    expect(drag.droppedImages(dragOf({ "text/plain": "art/b.png" }))).toEqual([]);
  });

  it("are none of a drag from elsewhere while a tree's rows are left over", () => {
    const drag = createEntryDrag();
    drag.start([entry("art/b.png")]);
    const files = fakeDrag("dragover", { files: [new File([], "c.png")] }).event;
    expect(drag.carriesImages(files)).toBe(false);
    expect(drag.droppedImages(files)).toEqual([]);
  });
});

it("asks for a move of rows dragged together, the one effect their drag allows, and else a copy", () => {
  expect(linkDropEffect(selection())).toBe("move");
  expect(linkDropEffect(dragOf({ [DRAGGED_ENTRY_TYPE]: "file" }))).toBe("copy");
});
