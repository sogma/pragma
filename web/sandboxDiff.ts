// What a page pending in the sandbox changes of the space's copy, marked over
// the live text, which stays editable. The document already holds the new
// text, so the marks run opposite to a proposal's: what was added is text of
// the document, and what was removed is drawn, never typed into or saved.
//
// Nothing is decided here: Keep and Discard act on the whole thread.
import { EditorState, type Extension, type Range, StateEffect, StateField, type Text } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import {
  createShowSwitch,
  drawInserted,
  hasProposal,
  type InsertLook,
  NARROW_WIDTH,
  type ProposalShowing,
  proposalField,
  proposalInsertLook,
  stacksUnder,
} from "./editProposal.ts";
import { countText, el } from "./lib/dom.ts";
import { reviewHunks, type TextHunk } from "./lineDiff.ts";

/** The space's copy of the open page, cut as the editor holds the page. */
export interface SpaceCopy {
  /** The thread's pending set. A new one starts from Result again. */
  setId: string;
  text: string;
  /** Changes outside the editor's text, the title's and the properties'. */
  outside: readonly string[];
  /** The space's copy has changed since the thread first changed it. */
  outdated: boolean;
}

interface Comparison extends SpaceCopy {
  showing: ProposalShowing;
  // What was added, as ranges of the document; `insert` is what was removed.
  hunks: readonly TextHunk[];
}

const setCopy = StateEffect.define<SpaceCopy | undefined>();
const showAs = StateEffect.define<ProposalShowing>();
const compareAgain = StateEffect.define<null>();

// How long typing pauses before the text is compared again. Until then the
// marks follow the edits, so a keystroke in a long page never waits on it.
const COMPARE_DELAY_MS = 200;

const comparisonField = StateField.define<Comparison | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    let compare = false;
    for (const effect of tr.effects) {
      if (effect.is(setCopy)) {
        const copy = effect.value;
        const held = copy && next?.setId === copy.setId ? next : undefined;
        compare ||= held?.text !== copy?.text;
        next = copy ? { ...copy, showing: held?.showing ?? "result", hunks: held?.hunks ?? [] } : null;
      } else if (effect.is(showAs) && next) next = { ...next, showing: effect.value };
      else if (effect.is(compareAgain)) compare = true;
    }
    if (!next) return next;
    if (compare) return { ...next, hunks: reviewHunks(tr.newDoc.toString(), next.text) };
    if (!tr.docChanged) return next;
    // Text typed at the edge of an addition is part of it.
    const hunks = next.hunks.map((hunk) => ({
      ...hunk,
      from: tr.changes.mapPos(hunk.from, -1),
      to: tr.changes.mapPos(hunk.to, 1),
    }));
    return { ...next, hunks };
  },
});

/** Compares the document with the space's copy, or with undefined stops. */
export function compareWithSpace(view: EditorView, copy: SpaceCopy | undefined): void {
  if (copy || view.state.field(comparisonField, false)) view.dispatch({ effects: setCopy.of(copy) });
}

/** The pending set the document is compared for. */
export function comparedSet(state: EditorState): string | undefined {
  return state.field(comparisonField, false)?.setId;
}

const NONE: readonly TextHunk[] = [];

/** The changes marked over the text, in document order: none in Result, in a
 * read-only editor, or while a proposal draws its own. */
export function markedChanges(state: EditorState): readonly TextHunk[] {
  const comparison = state.field(comparisonField, false);
  if (comparison?.showing !== "changes" || state.readOnly || hasProposal(state)) return NONE;
  return comparison.hunks;
}

// Removed lines, and the side of the line at `at` they stood on. Drawn as a
// block of their own: inside a line that stayed, they would take its looks
// and push its first words onto a second row.
function removedLines(doc: Text, hunk: TextHunk): { text: string; at: number; side: 1 | -1 } | undefined {
  if (hunk.to > hunk.from) return undefined;
  const line = doc.lineAt(hunk.from);
  if (hunk.from === line.from && hunk.insert.endsWith("\n")) {
    return { text: hunk.insert.slice(0, -1), at: hunk.from, side: -1 };
  }
  if (hunk.from === line.to && hunk.insert.startsWith("\n")) {
    return { text: hunk.insert.slice(1), at: hunk.from, side: 1 };
  }
  return undefined;
}

/** Where a formatted view shows the syntax it hides, so an added `**` reads
 * as added. Removed lines touch no syntax of the text that stayed. */
export function markedSpans(state: EditorState): { from: number; to: number }[] {
  return markedChanges(state).flatMap((hunk) =>
    removedLines(state.doc, hunk) ? [] : [{ from: hunk.from, to: hunk.to }],
  );
}

class RemovedWidget extends WidgetType {
  constructor(
    readonly text: string,
    readonly placed: "inline" | "stacked" | "lines",
    readonly look: InsertLook | undefined,
  ) {
    super();
  }

  eq(other: RemovedWidget): boolean {
    return other.text === this.text && other.placed === this.placed && other.look === this.look;
  }

  toDOM(view: EditorView): HTMLElement {
    // A block takes a line's own class, for its font, padding and width.
    const wrap = el(this.placed === "lines" ? "div" : "span", "sandbox-diff-removed");
    wrap.classList.toggle("cm-line", this.placed === "lines");
    const removed = el("span", "cm-proposal-delete");
    removed.append(drawInserted(this.text, view.state, this.look, true));
    wrap.append(removed);
    if (this.placed === "stacked") wrap.append(el("span", "cm-proposal-break"));
    return wrap;
  }
}

const addedMark = Decoration.mark({ class: "cm-proposal-insert" });

// Direct, not from a plugin, which may draw no block.
const marks = EditorView.decorations.compute(
  [comparisonField, proposalField, proposalInsertLook, EditorState.readOnly],
  (state) => {
    const look = state.facet(proposalInsertLook);
    const ranges: Range<Decoration>[] = [];
    for (const hunk of markedChanges(state)) {
      const lines = removedLines(state.doc, hunk);
      if (lines) {
        const widget = new RemovedWidget(lines.text, "lines", look);
        ranges.push(Decoration.widget({ widget, side: lines.side, block: true }).range(lines.at));
        continue;
      }
      if (hunk.insert) {
        const stacked = hunk.to > hunk.from && stacksUnder(hunk.insert, hunk);
        const widget = new RemovedWidget(hunk.insert, stacked ? "stacked" : "inline", look);
        ranges.push(Decoration.widget({ widget, side: -1 }).range(hunk.from));
      }
      if (hunk.to > hunk.from) ranges.push(addedMark.range(hunk.from, hunk.to));
    }
    return Decoration.set(ranges, true);
  },
);

const settledComparison = ViewPlugin.define((view) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    clearTimeout(timer);
    timer = setTimeout(() => view.dispatch({ effects: compareAgain.of(null) }), COMPARE_DELAY_MS);
  };
  // A tab left within the delay comes back with its last edit uncompared.
  if (view.state.field(comparisonField, false)) schedule();
  return {
    update(update: ViewUpdate) {
      if (update.docChanged && update.state.field(comparisonField, false)) schedule();
    },
    destroy: () => clearTimeout(timer),
  };
});

const OUTDATED =
  "The space's copy of this file has changed since the thread first edited it, so Keep will refuse the thread's changes.";

function summarize({ hunks, outside }: Comparison): string {
  const parts = [...(hunks.length ? [countText(hunks.length, "change")] : []), ...outside];
  return parts.join(" · ") || "No changes";
}

interface SandboxDiffOptions {
  /** The change bar its switch fills. */
  controls: HTMLElement;
  /** Takes the group out of reading view, which marks nothing. */
  leaveReadingView(): void;
}

function diffControls({ controls, leaveReadingView }: SandboxDiffOptions): Extension {
  return ViewPlugin.define((view) => {
    const show = createShowSwitch((showing) => {
      if (showing === "changes" && view.state.readOnly) leaveReadingView();
      view.dispatch({ effects: showAs.of(showing) });
    });
    const summary = el("span", "edit-proposal-summary");
    summary.dataset.tooltipOverflow = "";
    const outdated = el("span", "sandbox-diff-outdated");
    outdated.setAttribute("role", "img");
    outdated.setAttribute("aria-label", OUTDATED);
    outdated.dataset.tooltip = OUTDATED;
    const outdatedText = el("span", "", "Space copy changed");
    outdated.append(outdatedText);
    controls.replaceChildren(show.element, summary, outdated);
    // Keeps the editor's focus and selection where the user left them.
    const keepFocus = (event: Event) => event.preventDefault();
    controls.addEventListener("mousedown", keepFocus);

    const fitWidth = (width: number) => {
      const narrow = width < NARROW_WIDTH;
      show.setCompact(narrow);
      summary.hidden = narrow;
      outdatedText.hidden = narrow;
    };
    // jsdom has no ResizeObserver.
    const resizes =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => fitWidth(view.dom.clientWidth));
    resizes?.observe(view.dom);

    const render = (state: EditorState) => {
      const comparison = state.field(comparisonField, false);
      controls.hidden = !comparison || hasProposal(state);
      if (!comparison || controls.hidden) return;
      show.select(state.readOnly ? "result" : comparison.showing);
      summary.textContent = summarize(comparison);
      outdated.hidden = !comparison.outdated;
    };
    render(view.state);
    return {
      update: (update: ViewUpdate) => render(update.state),
      destroy() {
        resizes?.disconnect();
        controls.removeEventListener("mousedown", keepFocus);
        controls.replaceChildren();
        controls.hidden = true;
      },
    };
  });
}

/** Everything an editor needs to compare its page with the space's copy. */
export function sandboxDiff(options: SandboxDiffOptions): Extension {
  return [comparisonField, marks, settledComparison, diffControls(options)];
}
