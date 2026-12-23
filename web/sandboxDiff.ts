// What a page pending in the sandbox changes of the space's copy, marked over
// the live text, which stays editable. The document already holds the new
// text, so the marks run opposite to a proposal's: what was added is text of
// the document, and what was removed is drawn, never typed into or saved.
//
// Original shows the space's copy itself, in a read-only editor of its own in
// the page's place: put in the page's own, it would save over the page.
//
// Nothing is decided here: Keep and Discard act on the whole thread.
import { closeSearchPanel } from "@codemirror/search";
import {
  ChangeSet,
  EditorState,
  type Extension,
  type Range,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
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
import { openFindWith, openQuery } from "./findPanel.ts";
import { el } from "./lib/dom.ts";
import { reviewHunks, type TextHunk } from "./lineDiff.ts";

/** The space's copy of the open page, cut as the editor holds the page. */
export interface SpaceCopy {
  /** The thread's pending set. A new one starts from Edited again. */
  setId: string;
  text: string;
  /** Its title, where the page shows one above the text. */
  title: string | undefined;
  /** How many of its file's lines sit above the text. */
  lineOffset: number;
  /** Shown as written, its whole file, as the page is in Source mode. */
  asWritten: boolean;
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
        next = copy ? { ...copy, showing: held?.showing ?? "edited", hunks: held?.hunks ?? [] } : null;
      } else if (effect.is(showAs) && next) next = { ...next, showing: effect.value };
      else if (effect.is(compareAgain)) compare = true;
    }
    if (!next) return next;
    // Once decided, a proposal leaves the page it changed on screen, not the
    // copy from before it.
    if (next.showing === "original" && hasProposal(tr.state)) next = { ...next, showing: "edited" };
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

/** Whether the page shows as Original out of reading view. */
export function picksOriginal(state: EditorState): boolean {
  return state.field(comparisonField, false)?.showing === "original";
}

/** The space's copy while Original shows it in the page's place, which it
 * never does in reading view. */
export function shownOriginal(state: EditorState): SpaceCopy | undefined {
  return picksOriginal(state) && !state.readOnly ? (state.field(comparisonField, false) ?? undefined) : undefined;
}

/** The changes marked over the text, in document order: only in Changes, and
 * none in a read-only editor, or while a proposal draws its own. */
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

// What the switch's count leaves out.
function summarize({ hunks, outside }: Comparison): string {
  return outside.join(" · ") || (hunks.length ? "" : "No changes");
}

interface SandboxDiffOptions {
  /** The change bar its switch fills. */
  controls: HTMLElement;
  /** Takes the group out of reading view, which shows the page as edited. */
  leaveReadingView(): void;
  /** What holds the page's editor. */
  page: HTMLElement;
  /** What takes its place in Original, in the document only then: one editor
   * is found where the page is, whichever shows. */
  original: HTMLElement;
  /** What draws the space's copy as the page's editor draws the page. */
  look(copy: SpaceCopy): Extension;
  /** What scrolls `editor`. */
  scrollerOf(editor: EditorView): HTMLElement;
}

// The editor with the space's copy, by the page's, while Original shows it.
const originals = new WeakMap<EditorView, EditorView>();

/** The editor on screen for the page in `view`: its own, or in Original the
 * one with the space's copy. */
export function shownEditor(view: EditorView): EditorView {
  return originals.get(view) ?? view;
}

/** Takes the page out of Original, for something of its own to be shown. */
export function leaveOriginal(view: EditorView): void {
  if (shownOriginal(view.state)) view.dispatch({ effects: showAs.of("edited") });
}

const sameLook = (a: SpaceCopy, b: SpaceCopy) =>
  a.text === b.text && a.lineOffset === b.lineOffset && a.asWritten === b.asWritten;

function originalEditor({ page, original, look }: SandboxDiffOptions): Extension {
  const shown = ViewPlugin.define((view) => {
    let drawn: { copy: SpaceCopy; editor: EditorView } | undefined;
    const draw = (copy: SpaceCopy | undefined) => {
      if (drawn && !(copy && sameLook(drawn.copy, copy))) {
        drawn.editor.destroy();
        drawn = undefined;
        originals.delete(view);
      }
      page.hidden = !!copy;
      if (!copy) original.remove();
      if (!copy || drawn) return;
      page.after(original);
      const extensions = [look(copy), EditorState.readOnly.of(true), EditorState.changeFilter.of(() => false)];
      const state = EditorState.create({ doc: copy.text, extensions });
      drawn = { copy, editor: new EditorView({ parent: original, state }) };
      originals.set(view, drawn.editor);
    };
    draw(shownOriginal(view.state));
    return { update: (update: ViewUpdate) => draw(shownOriginal(update.state)), destroy: () => draw(undefined) };
  });
  // An open find card goes on over the text now on screen.
  const findFollows = EditorView.updateListener.of(({ view, startState, state }) => {
    const query = shownOriginal(state) && !shownOriginal(startState) ? openQuery(view) : undefined;
    if (!query) return;
    closeSearchPanel(view);
    openFindWith(shownEditor(view), query);
  });
  return [shown, findFollows];
}

interface Place {
  /** The start of a line of the page's text. */
  at: number;
  /** How far below the top of what scrolls the line sits, in pixels. */
  below: number;
}

// A position in the page's text moved to the space's copy, or back.
function moved(state: EditorState, at: number, to: "copy" | "page"): number {
  const hunks = state.field(comparisonField, false)?.hunks ?? NONE;
  const changes = ChangeSet.of(
    hunks.map(({ from, to, insert }) => ({ from, to, insert })),
    state.doc.length,
  );
  const map = to === "copy" ? changes : changes.invertedDesc;
  return map.mapPos(Math.min(at, map.length), -1);
}

/** The line at the top of `scroller`, by the page's text, whichever of the
 * two it shows. */
export function placeAtTop(view: EditorView, scroller: HTMLElement): Place | undefined {
  if (!scroller.clientHeight) return undefined;
  const editor = shownEditor(view);
  const { top } = scroller.getBoundingClientRect();
  const { from } = editor.lineBlockAtHeight(top - editor.documentTop);
  const line = editor.coordsAtPos(from, 1);
  return { at: editor === view ? from : moved(view.state, from, "page"), below: line ? line.top - top : 0 };
}

/** Scrolls the text on screen to `place`. */
export function scrollToPlace(view: EditorView, { at, below }: Place): void {
  const editor = shownEditor(view);
  const to = Math.min(editor === view ? at : moved(view.state, at, "copy"), editor.state.doc.length);
  editor.dispatch({ effects: EditorView.scrollIntoView(to, { y: "start", yMargin: below }) });
}

function diffControls({ controls, leaveReadingView, page, original, scrollerOf }: SandboxDiffOptions): Extension {
  return ViewPlugin.define((view) => {
    const show = createShowSwitch((showing) => {
      if (showing !== "edited" && view.state.readOnly) leaveReadingView();
      const was = shownEditor(view);
      const place = placeAtTop(view, scrollerOf(was));
      const [focused, query] = [was.hasFocus, openQuery(was)];
      view.dispatch({ effects: showAs.of(showing) });
      const now = shownEditor(view);
      if (now === was) return;
      if (place) scrollToPlace(view, place);
      if (focused) now.focus();
      if (query && now === view) openFindWith(view, query);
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

    // By whichever editor shows: a hidden one measures 0, which would read as
    // narrow. In reading view neither shows, and the text stays as it was.
    const fit = () => {
      const width = page.clientWidth || original.clientWidth;
      if (!width) return;
      const narrow = width < NARROW_WIDTH;
      summary.hidden = narrow;
      outdatedText.hidden = narrow;
    };
    // jsdom has no ResizeObserver.
    const resizes = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    for (const editor of [page, original]) resizes?.observe(editor);

    const render = (state: EditorState) => {
      const comparison = state.field(comparisonField, false);
      controls.hidden = !comparison || hasProposal(state);
      if (!comparison || controls.hidden) return;
      show.select(state.readOnly ? "edited" : comparison.showing);
      show.setCount(comparison.hunks.length);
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
  return [comparisonField, marks, settledComparison, originalEditor(options), diffControls(options)];
}
