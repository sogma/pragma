import { selectedCompletionIndex, setSelectedCompletion } from "@codemirror/autocomplete";
import { ViewPlugin } from "@codemirror/view";

/** The completion list's highlight follows the pointer, as a menu's does, so
 * the row that looks picked is the row Enter takes. Only a real move counts:
 * the list scrolling under a still pointer leaves the keys' row alone. An
 * option's index is its id's tail, as the list's own click reads it. */
export const completionFollowsPointer = ViewPlugin.define((view) => {
  let pointerAt = "";
  const onMove = (event: PointerEvent): void => {
    const at = `${event.clientX},${event.clientY}`;
    if (at === pointerAt) return;
    pointerAt = at;
    const option = (event.target as Element).closest(".cm-tooltip-autocomplete li[id]");
    const index = Number(/-(\d+)$/.exec(option?.id ?? "")?.[1] ?? Number.NaN);
    if (Number.isNaN(index) || index === selectedCompletionIndex(view.state)) return;
    view.dispatch({ effects: setSelectedCompletion(index) });
  };
  view.dom.addEventListener("pointermove", onMove);
  return { destroy: () => view.dom.removeEventListener("pointermove", onMove) };
});
