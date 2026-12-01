// A tree entry dropped into a Flow node's text: a Text writes a link to it
// where it lands (docs/flow-nodes.md, text), and a Prompt its image's
// mention. Both space what they write from the words beside it.
import type { EditorState, Extension } from "@codemirror/state";
import { dropCursor, EditorView } from "@codemirror/view";
import { rootLink } from "../../src/protocol/promptImages.ts";
import { DRAGGED_ENTRY_TYPE, draggedPathInFlight, readDraggedPath } from "../core/paths.ts";

/** `text` as written at `at`: a space before it and after it, each where a
 * word would otherwise run into it. */
export function spacedAt(state: EditorState, at: number, text: string): string {
  const before = at > 0 ? state.sliceDoc(at - 1, at) : "";
  const after = state.sliceDoc(at, at + 1);
  return `${before && !/\s/.test(before) ? " " : ""}${text}${after && !/\s/.test(after) ? " " : ""}`;
}

/** A Text's drop: any entry from a tree goes in as a link by its path from
 * the root, an image as an embed. It reads nothing, so it asks nothing. */
export function textDrop(): Extension {
  return [
    dropCursor(),
    EditorView.domEventHandlers({
      dragover: (event) => {
        if (!draggedPathInFlight()) return false;
        event.preventDefault();
        return false;
      },
      drop: (event, view) => {
        const dragged = readDraggedPath(event);
        if (!dragged) return false;
        event.preventDefault();
        const folder = event.dataTransfer?.getData(DRAGGED_ENTRY_TYPE) === "directory";
        const at = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? view.state.selection.main.head;
        const insert = spacedAt(view.state, at, rootLink(dragged, folder));
        view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
        view.focus();
        return true;
      },
    }),
  ];
}
