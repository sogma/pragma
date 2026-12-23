// Where a format's formatted view shows the syntax it otherwise hides, one
// rule for every format: each selection range while the editor has focus,
// changes marked as changes, a proposal's or a pending page's, so a removed
// `**` reads as removed (Original and Edited mark none), and find's matches
// while its card is open, so a match inside hidden syntax shows.
import { getSearchQuery, searchPanelOpen } from "@codemirror/search";
import type { EditorState } from "@codemirror/state";
import { Decoration, type EditorView, type ViewUpdate } from "@codemirror/view";
import { drawnChanges } from "./editProposal.ts";
import type { TextHunk } from "./lineDiff.ts";
import { markedChanges, markedSpans } from "./sandboxDiff.ts";

export interface Span {
  from: number;
  to: number;
}

/** Syntax a formatted view shows, drawn faint the same way in every format. */
export const syntaxMark = Decoration.mark({ class: "cm-shown-syntax" });

// Find's matches past this many on screen show no syntax of their own.
const MATCH_LIMIT = 1000;

/** Where syntax shows whatever the selection: changes drawn as changes, and
 * find's matches within `ranges`. */
export function revealedSpans(state: EditorState, ranges: readonly Span[]): Span[] {
  const spans: Span[] = [...drawnChanges(state).map(({ from, to }) => ({ from, to })), ...markedSpans(state)];
  const query = getSearchQuery(state);
  if (searchPanelOpen(state) && query.valid) {
    for (const { from, to } of ranges) {
      const matches = query.getCursor(state, from, to);
      for (let match = matches.next(), count = 0; !match.done && count < MATCH_LIMIT; match = matches.next(), count++) {
        spans.push(match.value);
      }
    }
  }
  return spans;
}

/** Where syntax shows on screen, the selection left out when `selection`
 * is false and in a read-only editor, where no selection edits it. */
export function shownSpans(view: EditorView, selection = true): Span[] {
  const { state } = view;
  const selected =
    selection && view.hasFocus && !state.readOnly ? state.selection.ranges.map(({ from, to }) => ({ from, to })) : [];
  return [...selected, ...revealedSpans(state, view.visibleRanges)];
}

const sameHunks = (a: readonly TextHunk[], b: readonly TextHunk[]) => a === b || (!a.length && !b.length);

/** Whether `update` may have moved what `shownSpans` finds. */
export function shownSpansChanged(update: ViewUpdate): boolean {
  const { startState: before, state } = update;
  const searching = searchPanelOpen(before) || searchPanelOpen(state);
  return (
    update.selectionSet ||
    update.focusChanged ||
    !sameHunks(drawnChanges(before), drawnChanges(state)) ||
    !sameHunks(markedChanges(before), markedChanges(state)) ||
    (searching &&
      (searchPanelOpen(before) !== searchPanelOpen(state) || getSearchQuery(before) !== getSearchQuery(state)))
  );
}
