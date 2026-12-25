// A proposed edit drawn over a document rather than written into it, so
// autosave, the publish queue, and every other reader of the buffer see
// nothing until a change is accepted. Each change has its own accept and
// reject; controls in the pane's toolbar decide the rest at once, and switch
// between the changes marked and the text as if every one were accepted.
//
// The proposal lives in the editor state, so it maps through every edit like
// a selection and travels with a tab's cached state; a change the user's
// own edit runs into is dropped, never applied over what they typed.
import {
  Annotation,
  ChangeSet,
  EditorState,
  type Extension,
  Facet,
  type Range,
  StateEffect,
  StateField,
  type Text,
} from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import type { ChatCardLine } from "../src/protocol/api.ts";
import { buildProposalAction, countText, el, iconButton } from "./lib/dom.ts";
import { createSegmented, type Segmented } from "./lib/segmented.ts";
import { diffWords, reviewHunks, type TextHunk } from "./lineDiff.ts";

export interface ProposalOutcome {
  accepted: number;
  rejected: number;
  // Changes the user's own edits ran into before they were decided.
  dropped: number;
  // A newer proposal took this one's place before it was decided.
  replaced: boolean;
  // What the model is told in place of the count of dropped changes.
  note?: string;
}

/** A change a document draws in parts the card lists, a Flow's nodes or a
 * Table's entries: a line for each, with what it is about there, and the
 * line shown, -1 for none. */
export interface ProposalLines {
  lines: readonly ProposalLine[];
  current: number;
}

export interface ProposalLine extends ChatCardLine {
  // A Flow's node id, or a Table's row id.
  target?: string;
}

// A change outside the text — a lifted title, a property — decided by the
// bar together with whatever else is left.
export interface ProposalExtra {
  label: string;
  apply(): void;
}

export interface NewProposal {
  // The text the hunks were computed against. A document that has moved on
  // since has them carried onto its current text.
  base: string;
  hunks: readonly TextHunk[];
  extras?: readonly ProposalExtra[];
  onSettled?(outcome: ProposalOutcome): void;
  // Who proposed it; absent is the assistant, on a model it wasn't told.
  by?: ProposedBy;
}

/** Who proposed a change: a Flow by its space path, the assistant by the
 * "<providerId>/<model>" ref its turn ran on, and the operation it came as. */
export interface ProposedBy {
  source: "flow" | "assistant";
  sourceRef?: string;
  operation?: string;
}

/** On an accepted change: who proposed it, which the change's save names so
 * History labels it by them. */
export const proposalBy = Annotation.define<ProposedBy>();

interface PendingHunk extends TextHunk {
  id: number;
}

// Several candidates for one span, decided as a single change.
interface Choice {
  from: number;
  to: number;
  texts: readonly string[];
  index: number;
}

/** Original draws the text with nothing marked; Changes marks each change
 * over it; Edited draws the text as if every change were accepted, a bar
 * beside each changed line. */
export type ProposalShowing = "original" | "changes" | "edited";

interface Proposal {
  serial: number;
  // With a choice, only the candidate showing, marked against the span.
  hunks: readonly PendingHunk[];
  extras: readonly ProposalExtra[];
  outcome: ProposalOutcome;
  onSettled?(outcome: ProposalOutcome): void;
  choice?: Choice;
  by?: ProposedBy;
  showing: ProposalShowing;
  // In Edited, the start of the line whose changes are drawn as changes.
  opened?: number;
}

// What an accepted change of `proposal` carries beside its user event.
function acceptedBy(proposal: Proposal): Annotation<ProposedBy>[] {
  return proposal.by === undefined ? [] : [proposalBy.of(proposal.by)];
}

interface Resolution {
  ids: readonly number[] | "all";
  accept: boolean;
}

const setProposal = StateEffect.define<Proposal>();
const resolveChanges = StateEffect.define<Resolution>();
// Steps the candidate showing by this many, wrapping at either end.
const stepChoice = StateEffect.define<number>();
const showAs = StateEffect.define<ProposalShowing>();
// Opens a changed line in Edited, by its start, or closes the one open.
const openLine = StateEffect.define<number | undefined>();
let nextSerial = 1;

function pendingCount(proposal: Proposal | null | undefined): number {
  if (!proposal) return 0;
  return (proposal.choice ? 1 : proposal.hunks.length) + proposal.extras.length;
}

// Offsets hunks computed against a slice back into document positions.
function hunksAt(from: number, before: string, after: string): PendingHunk[] {
  return reviewHunks(before, after).map((hunk, id) => ({ ...hunk, from: hunk.from + from, to: hunk.to + from, id }));
}

function drawChoice(proposal: Proposal, doc: Text): Proposal {
  const { choice } = proposal;
  if (!choice) return proposal;
  return {
    ...proposal,
    hunks: hunksAt(choice.from, doc.sliceString(choice.from, choice.to), choice.texts[choice.index]),
  };
}

// Text typed exactly at a change's edge lands beside it and leaves it
// standing. An edit inside it, or on the very spot an insertion is proposed,
// has decided that change for the user.
function runsInto(changes: ChangeSet, hunk: TextHunk): boolean {
  let hit = false;
  changes.iterChangedRanges((fromA, toA) => {
    if (hunk.from === hunk.to) hit ||= fromA === toA ? fromA === hunk.from : fromA < hunk.from && toA > hunk.from;
    else hit ||= fromA === toA ? fromA > hunk.from && fromA < hunk.to : fromA < hunk.to && toA > hunk.from;
  });
  return hit;
}

function carry(proposal: Proposal, changes: ChangeSet): Proposal {
  const { choice } = proposal;
  if (choice) {
    if (runsInto(changes, { ...choice, insert: "" })) {
      const outcome = { ...proposal.outcome, dropped: proposal.outcome.dropped + 1 };
      return { ...proposal, choice: undefined, hunks: [], outcome };
    }
    return {
      ...proposal,
      choice: { ...choice, from: changes.mapPos(choice.from, 1), to: changes.mapPos(choice.to, -1) },
      opened: mapOpened(proposal, changes),
    };
  }
  const hunks = proposal.hunks
    .filter((hunk) => !runsInto(changes, hunk))
    .map((hunk) => ({ ...hunk, from: changes.mapPos(hunk.from, 1), to: changes.mapPos(hunk.to, -1) }));
  const dropped = proposal.hunks.length - hunks.length;
  const outcome = { ...proposal.outcome, dropped: proposal.outcome.dropped + dropped };
  return { ...proposal, hunks, outcome, opened: mapOpened(proposal, changes) };
}

// Text accepted at the opened line's start lands after it, so the start
// stays the line's.
function mapOpened(proposal: Proposal, changes: ChangeSet): number | undefined {
  return proposal.opened === undefined ? undefined : changes.mapPos(proposal.opened, -1);
}

function resolve(proposal: Proposal, { ids, accept }: Resolution): Proposal {
  const all = ids === "all";
  // A choice is decided whole, never a hunk of the candidate showing.
  if (proposal.choice && !all) return proposal;
  const decided = all ? pendingCount(proposal) : proposal.hunks.filter((hunk) => ids.includes(hunk.id)).length;
  if (!decided) return proposal;
  const key = accept ? "accepted" : "rejected";
  return {
    ...proposal,
    hunks: all ? [] : proposal.hunks.filter((hunk) => !ids.includes(hunk.id)),
    extras: all ? [] : proposal.extras,
    choice: undefined,
    outcome: { ...proposal.outcome, [key]: proposal.outcome[key] + decided },
  };
}

/** The proposal drawn, for an extension that gives way to one. */
export const proposalField = StateField.define<Proposal | null>({
  create: () => null,
  update(value, tr) {
    let next = value;
    let redraw = false;
    for (const effect of tr.effects) {
      if (effect.is(setProposal)) next = effect.value;
      else if (effect.is(resolveChanges) && next) next = resolve(next, effect.value);
      else if (effect.is(showAs) && next) next = { ...next, showing: effect.value, opened: undefined };
      else if (effect.is(openLine) && next) next = { ...next, opened: effect.value };
      else if (effect.is(stepChoice) && next?.choice) {
        const { choice } = next;
        const index = (choice.index + effect.value + choice.texts.length) % choice.texts.length;
        next = { ...next, choice: { ...choice, index } };
        redraw = true;
      }
    }
    if (next && tr.docChanged) {
      next = carry(next, tr.changes);
      redraw = true;
    }
    return next && redraw ? drawChoice(next, tr.state.doc) : next;
  },
});

/** Draws `proposal` over the view's document, replacing any proposal already
 * there. Returns how many changes it shows: none when it matches the text, or
 * every one of its hunks ran into an edit made since `base`. */
export function proposeEdit(view: EditorView, proposal: NewProposal): number {
  return place(view, proposal.base, {
    serial: nextSerial++,
    hunks: proposal.hunks.map((hunk, id) => ({ ...hunk, id })),
    extras: proposal.extras ?? [],
    outcome: { accepted: 0, rejected: 0, dropped: 0, replaced: false },
    onSettled: proposal.onSettled,
    by: proposal.by,
    showing: "changes",
  });
}

function place(view: EditorView, base: string, proposal: Proposal): number {
  const text = view.state.doc.toString();
  let placed = proposal;
  if (base !== text) placed = carry(placed, ChangeSet.of(diffWords(base, text), base.length));
  if (!pendingCount(placed)) return 0;
  placed = drawChoice(placed, view.state.doc);
  const at = placed.choice?.from ?? placed.hunks[0]?.from;
  view.dispatch({
    effects: [setProposal.of(placed), ...(at === undefined ? [] : [EditorView.scrollIntoView(at, { y: "center" })])],
  });
  return pendingCount(placed);
}

const flowBy = (flow: string | undefined): ProposedBy | undefined =>
  flow === undefined ? undefined : { source: "flow", sourceRef: flow };

/** Proposes a replacement for `[from, to)` of `base`, marked word by word so
 * only what differs from the replaced text shows as a change. Several
 * alternatives make one choice, the first showing. `flow` is the Flow whose
 * run proposed it. Returns how many changes it shows. */
export function proposeReplacement(
  view: EditorView,
  range: { base: string; from: number; to: number },
  alternatives: readonly string[],
  flow?: string,
): number {
  const [only] = alternatives;
  if (alternatives.length === 1) {
    return proposeEdit(view, {
      base: range.base,
      hunks: hunksAt(range.from, range.base.slice(range.from, range.to), only),
      by: flowBy(flow),
    });
  }
  if (!alternatives.length) return 0;
  return place(view, range.base, {
    serial: nextSerial++,
    hunks: [],
    extras: [],
    outcome: { accepted: 0, rejected: 0, dropped: 0, replaced: false },
    choice: { from: range.from, to: range.to, texts: alternatives, index: 0 },
    by: flowBy(flow),
    showing: "changes",
  });
}

/** Settles a proposal whose state is being thrown away — the file reloaded
 * from disk under it — so whoever is waiting on it hears that it went. */
export function abandonProposal(state: EditorState): void {
  const proposal = state.field(proposalField, false);
  if (!pendingCount(proposal) || !proposal) return;
  proposal.onSettled?.({ ...proposal.outcome, dropped: proposal.outcome.dropped + pendingCount(proposal) });
}

/** Whether anything of a proposal still waits on the user. */
export function hasProposal(state: EditorState): boolean {
  return pendingCount(state.field(proposalField, false)) > 0;
}

/** The changes still waiting on the user, in document order. */
export function pendingChanges(state: EditorState): readonly TextHunk[] {
  return state.field(proposalField, false)?.hunks ?? [];
}

/** The text Changes and Edited count, every pending change made to it: all of
 * it, or the `picked` ranges. None where the page's own text counts: in
 * Original, in reading view, and for a selection in Changes, which can hold
 * the words a change takes out. */
export function proposedText(
  state: EditorState,
  picked: readonly { from: number; to: number }[] = [],
): string | undefined {
  const proposal = state.field(proposalField, false);
  if (!proposal?.hunks.length || proposal.showing === "original" || state.readOnly) return undefined;
  if (picked.length > 0 && proposal.showing === "changes") return undefined;
  const changes = ChangeSet.of(
    proposal.hunks.map(({ from, to, insert }) => ({ from, to, insert })),
    state.doc.length,
  );
  const doc = changes.apply(state.doc);
  if (picked.length === 0) return doc.toString();
  return picked.map(({ from, to }) => doc.sliceString(changes.mapPos(from, 1), changes.mapPos(to, -1))).join("\n");
}

// Every change is drawn as a change in Changes and in a read-only editor,
// which decides none and so offers no switch; in Edited, the opened line's;
// in Original, none.
function drawnAsChange(state: EditorState, proposal: Proposal, from: number): boolean {
  return proposal.showing === "changes" || state.readOnly || state.doc.lineAt(from).from === proposal.opened;
}

// One array per proposal and lock, so a caller can tell a change of what is
// drawn by identity.
const drawnCache = new WeakMap<Proposal, { readOnly: boolean; hunks: readonly TextHunk[] }>();

/** The changes drawn over the text, removed and inserted, in document order:
 * each one pending, in Edited only the opened line's, or in Original none. */
export function drawnChanges(state: EditorState): readonly TextHunk[] {
  const proposal = state.field(proposalField, false);
  if (!proposal) return [];
  const cached = drawnCache.get(proposal);
  if (cached?.readOnly === state.readOnly) return cached.hunks;
  const drawn = proposal.hunks.filter((hunk) => drawnAsChange(state, proposal, hunk.from));
  const hunks = drawn.length === proposal.hunks.length ? proposal.hunks : drawn;
  drawnCache.set(proposal, { readOnly: state.readOnly, hunks });
  return hunks;
}

/** How a format draws text a proposal would insert. With `syntax`, its marks
 * show faint, as a removed run's do beside it; without, they hide, as in the
 * text once accepted. With none, inserted text is drawn as written. */
export type InsertLook = (text: string, state: EditorState, syntax: boolean) => Node;

export const proposalInsertLook = Facet.define<InsertLook, InsertLook | undefined>({ combine: (looks) => looks[0] });

/** Text the document doesn't hold, in its format's `look`. */
export function drawInserted(text: string, state: EditorState, look: InsertLook | undefined, syntax: boolean): Node {
  return look ? look(text, state, syntax) : document.createTextNode(text);
}

function acceptChange(view: EditorView, id: number): void {
  const proposal = view.state.field(proposalField, false);
  const hunk = proposal?.hunks.find((pending) => pending.id === id);
  if (!proposal || !hunk || view.state.readOnly) return;
  view.dispatch({
    changes: { from: hunk.from, to: hunk.to, insert: hunk.insert },
    effects: resolveChanges.of({ ids: [id], accept: true }),
    userEvent: "input.proposal",
    annotations: acceptedBy(proposal),
  });
}

function rejectChange(view: EditorView, id: number): void {
  if (view.state.readOnly) return;
  view.dispatch({ effects: resolveChanges.of({ ids: [id], accept: false }) });
}

/** Applies every change still pending as one edit, so one undo reverts it,
 * then the extras. A `userEvent` other than a proposal's names what made the
 * change, which its save carries on: a restore, say. */
export function acceptAll(view: EditorView, userEvent = "input.proposal"): void {
  const proposal = view.state.field(proposalField, false);
  if (!proposal || !pendingCount(proposal) || view.state.readOnly) return;
  const { choice } = proposal;
  view.dispatch({
    changes: choice
      ? { from: choice.from, to: choice.to, insert: choice.texts[choice.index] }
      : proposal.hunks.map(({ from, to, insert }) => ({ from, to, insert })),
    effects: resolveChanges.of({ ids: "all", accept: true }),
    userEvent,
    annotations: acceptedBy(proposal),
  });
  for (const extra of proposal.extras) extra.apply();
}

export function rejectAll(view: EditorView): void {
  if (!pendingCount(view.state.field(proposalField, false)) || view.state.readOnly) return;
  view.dispatch({ effects: resolveChanges.of({ ids: "all", accept: false }) });
}

// Original shows no alternative, so a step there goes to Changes, or it would
// change nothing on screen.
function stepAlternative(view: EditorView, by: number): void {
  const proposal = view.state.field(proposalField, false);
  if (!proposal?.choice) return;
  const step = stepChoice.of(by);
  view.dispatch({ effects: proposal.showing === "original" ? [step, showAs.of("changes")] : step });
}

function showProposalAs(view: EditorView, showing: ProposalShowing): void {
  const proposal = view.state.field(proposalField, false);
  if (proposal && proposal.showing !== showing) view.dispatch({ effects: showAs.of(showing) });
}

function toggleLine(view: EditorView, inLine: HTMLElement): void {
  const proposal = view.state.field(proposalField, false);
  if (!proposal) return;
  const at = view.state.doc.lineAt(view.posAtDOM(inLine)).from;
  view.dispatch({ effects: openLine.of(proposal.opened === at ? undefined : at) });
}

function actionButton(className: string, label: string, run: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  button.dataset.tooltip = label;
  button.setAttribute("aria-label", label);
  // Keeps the editor's focus and selection where the user left them.
  button.addEventListener("mousedown", (event) => event.preventDefault());
  button.addEventListener("click", run);
  return button;
}

// What a change inserts, and its accept and reject, drawn after the text it
// replaces. The insertion is never document text: the caret can't enter it
// and a save can't see it. A choice's hunks carry no buttons of their own:
// the choice is decided whole, by ChoiceWidget.
class ChangeWidget extends WidgetType {
  constructor(
    readonly id: number,
    readonly insert: string,
    readonly decidable: boolean,
    readonly stacked: boolean,
    readonly look: InsertLook | undefined,
  ) {
    super();
  }

  eq(other: ChangeWidget): boolean {
    return (
      other.id === this.id &&
      other.insert === this.insert &&
      other.decidable === this.decidable &&
      other.stacked === this.stacked &&
      other.look === this.look
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement("span");
    wrap.className = "cm-proposal-change";
    const inserted = (content: Node) => {
      const span = document.createElement("span");
      span.className = "cm-proposal-insert";
      span.append(content);
      return span;
    };
    // The buttons go after the inserted words but before any line break that
    // ends them, so an inserted paragraph keeps its buttons on its last line.
    const breaks = /\n*$/.exec(this.insert)?.[0] ?? "";
    const words = this.insert.slice(0, this.insert.length - breaks.length);
    if (this.stacked && words) wrap.append(el("span", "cm-proposal-break"));
    if (words) wrap.append(inserted(drawInserted(words, view.state, this.look, true)));
    if (this.decidable) {
      const actions = document.createElement("span");
      actions.className = "cm-proposal-actions";
      actions.append(
        actionButton("cm-proposal-accept", "Accept this change", () => acceptChange(view, this.id)),
        actionButton("cm-proposal-reject", "Reject this change", () => rejectChange(view, this.id)),
      );
      wrap.append(actions);
    }
    if (breaks) wrap.append(inserted(document.createTextNode(breaks)));
    return wrap;
  }
}

// In Edited, what a change inserts, as plain text of the line.
class EditedWidget extends WidgetType {
  constructor(
    readonly insert: string,
    readonly look: InsertLook | undefined,
  ) {
    super();
  }

  eq(other: EditedWidget): boolean {
    return other.insert === this.insert && other.look === this.look;
  }

  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-proposal-edited";
    span.append(drawInserted(this.insert, view.state, this.look, false));
    return span;
  }
}

// In Edited, the mark in the margin of a changed line, which opens its
// changes in place. Where it sits is read from the DOM when clicked, so a
// widget drawn for one line never acts on another.
class BarWidget extends WidgetType {
  constructor(readonly open: boolean) {
    super();
  }

  eq(other: BarWidget): boolean {
    return other.open === this.open;
  }

  toDOM(view: EditorView): HTMLElement {
    const label = this.open ? "Hide this paragraph's changes" : "Show this paragraph's changes";
    const button = actionButton("cm-proposal-bar", label, () => toggleLine(view, button));
    button.setAttribute("aria-expanded", String(this.open));
    return button;
  }
}

function stepButtons(view: EditorView, count: number, index: number): HTMLElement[] {
  const position = document.createElement("span");
  position.className = "caption cm-proposal-position";
  position.textContent = `${index + 1}/${count}`;
  return [
    actionButton("cm-proposal-prev", "Previous alternative", () => stepAlternative(view, -1)),
    position,
    actionButton("cm-proposal-next", "Next alternative", () => stepAlternative(view, 1)),
  ];
}

// A choice's controls, after its span: step through the alternatives, keep
// the one showing, or turn them all down.
class ChoiceWidget extends WidgetType {
  constructor(
    readonly index: number,
    readonly count: number,
  ) {
    super();
  }

  eq(other: ChoiceWidget): boolean {
    return other.index === this.index && other.count === this.count;
  }

  toDOM(view: EditorView): HTMLElement {
    const actions = document.createElement("span");
    actions.className = "cm-proposal-actions";
    actions.append(
      ...stepButtons(view, this.count, this.index),
      actionButton("cm-proposal-accept", "Accept this alternative", () => acceptAll(view)),
      actionButton("cm-proposal-reject", "Reject every alternative", () => rejectAll(view)),
    );
    return actions;
  }
}

const deletedMark = Decoration.mark({ class: "cm-proposal-delete" });

// A rewritten paragraph's new text starts below the old once the old runs
// this many words: shorter, the two read side by side on one line.
const STACK_WORDS = 8;

/** Whether a change's new text starts on a line below `old`, the text it
 * replaces. */
export function stacksUnder(old: string, hunk: TextHunk): boolean {
  return hunk.rewritten === true && (old.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) >= STACK_WORDS;
}

const changedLine = Decoration.line({ class: "cm-proposal-changed" });
const openedLine = Decoration.line({ class: "cm-proposal-changed cm-proposal-opened" });

// Direct, not from a plugin: a change in Edited may replace a line break.
const proposalDecorations = EditorView.decorations.compute(
  [proposalField, proposalInsertLook, EditorState.readOnly],
  (state) => {
    const proposal = state.field(proposalField, false);
    if (!pendingCount(proposal) || !proposal) return Decoration.none;
    if (proposal.showing === "original" && !state.readOnly) return Decoration.none;
    const { choice } = proposal;
    const look = state.facet(proposalInsertLook);
    const drawn = new Set(drawnChanges(state));
    const ranges: Range<Decoration>[] = [];
    const changedLines = new Set<number>();
    for (const hunk of proposal.hunks) {
      if (drawn.has(hunk)) {
        if (hunk.to > hunk.from) ranges.push(deletedMark.range(hunk.from, hunk.to));
        const widget = new ChangeWidget(
          hunk.id,
          hunk.insert,
          !choice,
          stacksUnder(state.sliceDoc(hunk.from, hunk.to), hunk),
          look,
        );
        ranges.push(Decoration.widget({ widget, side: 1 }).range(hunk.to));
        continue;
      }
      changedLines.add(state.doc.lineAt(hunk.from).from);
      const widget = hunk.insert ? new EditedWidget(hunk.insert, look) : undefined;
      if (hunk.to > hunk.from) ranges.push(Decoration.replace({ widget }).range(hunk.from, hunk.to));
      else if (widget) ranges.push(Decoration.widget({ widget, side: 1 }).range(hunk.from));
    }
    const choiceDrawn = choice !== undefined && drawnAsChange(state, proposal, choice.from);
    if (choice && choiceDrawn) {
      const widget = new ChoiceWidget(choice.index, choice.texts.length);
      ranges.push(Decoration.widget({ widget, side: 2 }).range(choice.to));
    } else if (choice) changedLines.add(state.doc.lineAt(choice.from).from);
    if (proposal.showing === "edited" && !state.readOnly) {
      // In Edited only the opened line's changes are drawn, so any drawn are its.
      if (proposal.opened !== undefined && (choiceDrawn || drawn.size)) changedLines.add(proposal.opened);
      for (const at of changedLines) {
        const open = at === proposal.opened;
        ranges.push((open ? openedLine : changedLine).range(at));
        ranges.push(Decoration.widget({ widget: new BarWidget(open), side: -1 }).range(at));
      }
    }
    return Decoration.set(ranges, true);
  },
);

// What the switch's count leaves out.
function summarize(proposal: Proposal): string {
  const { choice } = proposal;
  const parts = choice ? [`Alternative ${choice.index + 1} of ${choice.texts.length}`] : [];
  return [...parts, ...proposal.extras.map((extra) => extra.label)].join(" · ");
}

// A proposal is settled once nothing of it is pending, or once a newer one
// replaces it. Reported from here, after the transaction, since reporting
// reaches outside the editor.
function reportSettled(update: ViewUpdate): void {
  const was = update.startState.field(proposalField, false);
  if (!was || !pendingCount(was)) return;
  const now = update.state.field(proposalField, false);
  if (!now || now.serial !== was.serial) was.onSettled?.({ ...was.outcome, replaced: true });
  else if (!pendingCount(now)) now.onSettled?.(now.outcome);
}

/** The box a drawn change's controls sit in, left of the toolbar's own
 * (EditorPane.toolbarChange): they come and go with the change, and the
 * file's own controls stay where they were. Hidden until one is drawn. */
export function createChangeBar(className: string): HTMLElement {
  const element = el("div", `floating-toolbar change-bar ${className}`);
  element.hidden = true;
  return element;
}

// Below this editor width the text beside the switch goes.
export const NARROW_WIDTH = 600;

/** The rule between two groups of a change's controls. */
function lineBetween(): HTMLElement {
  const line = el("span", "floating-toolbar-line");
  line.setAttribute("aria-hidden", "true");
  return line;
}

/** A value nothing would show, said in words: blank, or its spaces counted. */
export function inWords(value: unknown): string | undefined {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? "");
  if (!text) return "blank";
  if (/^ +$/.test(text)) return text.length === 1 ? "a space" : countText(text.length, "space");
  return undefined;
}

/** A value as a line or a tooltip quotes it: short, in words where nothing
 * would show, and in quotes when it starts or ends with a space, or a
 * separator of " / " would lose the spaces that make it. */
export function shortValue(value: unknown): string {
  const words = inWords(value);
  if (words) return words;
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const short = text.length > 40 ? `${text.slice(0, 39)}…` : text;
  return text === text.trim() ? short : JSON.stringify(short);
}

const SHOWING = [
  { value: "original" as const, label: "Original", className: "edit-proposal-show-original" },
  { value: "changes" as const, label: "Changes", className: "edit-proposal-show-changes" },
  { value: "edited" as const, label: "Edited", className: "edit-proposal-show-edited" },
];

export interface ShowSwitch extends Pick<Segmented<ProposalShowing>, "element" | "select"> {
  /** How many changes are marked, said in Changes' tooltip. */
  setCount(count: number): void;
}

/** The switch between the text before a change, its marks and the text it
 * leaves. */
export function createShowSwitch(onPick: (showing: ProposalShowing) => void): ShowSwitch {
  const { element, select, setCompact, setTooltip } = createSegmented("Show", SHOWING, onPick);
  setCompact(true);
  return {
    element,
    select,
    setCount: (count) => setTooltip("changes", count ? countText(count, "change") : "Changes"),
  };
}

const OUTDATED =
  "The space's copy of this file has changed since the thread first edited it, so Keep will refuse the thread's changes.";

/** Says that Keep will refuse a pending change, its words apart so a narrow
 * bar can leave them to the tooltip. */
export function createOutdatedMark(): { element: HTMLElement; words: HTMLElement } {
  const element = el("span", "sandbox-diff-outdated");
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", OUTDATED);
  element.dataset.tooltip = OUTDATED;
  const words = el("span", "", "Space copy changed");
  element.append(words);
  return { element, words };
}

/** What a whole change's bar shows beside its switch. */
export interface WholeChangeState {
  /** How many changes are marked, said in Changes' tooltip. */
  count?: number;
  /** A change pending in a thread, which Keep and Discard decide there: the
   * bar has the switch alone. */
  pending?: { outdated: boolean };
}

/** Original, Changes and Edited, Accept and Reject, for a change a pane draws
 * for the user to take or leave whole. Hidden until opened. */
export interface WholeChangeControls {
  readonly element: HTMLElement;
  open(state?: WholeChangeState): void;
  select(showing: ProposalShowing): void;
  close(): void;
}

export function wholeChangeControls(options: {
  show(showing: ProposalShowing): void;
  decide(accept: boolean): void;
}): WholeChangeControls {
  const element = createChangeBar("edit-proposal-controls whole-change-bar");
  const show = createShowSwitch(options.show);
  const accept = buildProposalAction("Accept", "apply", "accept");
  const reject = buildProposalAction("Reject", "decline", "reject");
  accept.addEventListener("click", () => options.decide(true));
  reject.addEventListener("click", () => options.decide(false));
  const deciding = [lineBetween(), accept, reject];
  const outdated = createOutdatedMark();
  element.append(show.element, ...deciding, outdated.element);
  return {
    element,
    open({ count = 0, pending } = {}) {
      show.setCount(count);
      for (const each of deciding) each.hidden = pending !== undefined;
      outdated.element.hidden = !pending?.outdated;
      element.hidden = false;
    },
    select: show.select,
    close() {
      element.hidden = true;
    },
  };
}

// The controls are the pane's toolbar's, not the editor's: they stay in
// reach wherever the user has scrolled. Hidden while the editor is
// read-only: reading view shows a proposal but decides none of it.
function proposalControls(controls: HTMLElement): Extension {
  return ViewPlugin.define((view) => {
    const show = createShowSwitch((showing) => showProposalAs(view, showing));
    const summary = el("span", "ellipsis edit-proposal-summary");
    summary.dataset.tooltipOverflow = "";
    const prev = iconButton("edit-proposal-step edit-proposal-prev", "Previous alternative");
    const next = iconButton("edit-proposal-step edit-proposal-next", "Next alternative");
    const accept = buildProposalAction("Accept all", "apply", "accept");
    const reject = buildProposalAction("Reject all", "decline", "reject");
    prev.addEventListener("click", () => stepAlternative(view, -1));
    next.addEventListener("click", () => stepAlternative(view, 1));
    accept.addEventListener("click", () => acceptAll(view));
    reject.addEventListener("click", () => rejectAll(view));
    controls.replaceChildren(show.element, lineBetween(), summary, prev, next, accept, reject);
    // Keeps the editor's focus and selection where the user left them.
    const keepFocus = (event: Event) => event.preventDefault();
    controls.addEventListener("mousedown", keepFocus);

    const fitWidth = (width: number) => {
      summary.hidden = width < NARROW_WIDTH;
    };
    // jsdom has no ResizeObserver.
    const resizes =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => fitWidth(view.dom.clientWidth));
    resizes?.observe(view.dom);

    const render = (state: EditorState) => {
      const proposal = state.field(proposalField, false);
      controls.hidden = !proposal || !pendingCount(proposal) || state.readOnly;
      if (!proposal || controls.hidden) return;
      show.select(proposal.showing);
      show.setCount(proposal.hunks.length);
      summary.textContent = summarize(proposal);
      // One choice and nothing else is a single decision, not an "all".
      const single = proposal.choice && !proposal.extras.length;
      setActionLabel(accept, single ? "Accept" : "Accept all");
      setActionLabel(reject, single ? "Reject" : "Reject all");
      prev.hidden = !proposal.choice;
      next.hidden = !proposal.choice;
    };
    render(view.state);

    return {
      update(update: ViewUpdate) {
        reportSettled(update);
        render(update.state);
      },
      destroy() {
        resizes?.disconnect();
        controls.removeEventListener("mousedown", keepFocus);
        controls.replaceChildren();
        controls.hidden = true;
      },
    };
  });
}

function setActionLabel(button: HTMLButtonElement, label: string): void {
  const text = button.lastElementChild;
  if (text) text.textContent = label;
}

/** Everything an editor needs to show proposals; `controls` is the element
 * of the pane's toolbar its switch and its Accept all and Reject all fill. */
export function editProposal(options: { controls: HTMLElement }): Extension {
  return [proposalField, proposalDecorations, proposalControls(options.controls)];
}
