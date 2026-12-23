// A change the assistant made to a file whose pane draws it, taken or left
// whole: merged with what the user changed since the assistant read the file.
// Suggesting draws it over the live one until the user decides; an applied
// one lands and is saved, and the status bar told. The pane says how its kind
// is read, merged, drawn and landed.
import type { ProposedFileEdit } from "../src/protocol/api.ts";
import type { ProposalLines, ProposalOutcome, ProposalShowing, WholeChangeControls } from "./editProposal.ts";
import { countText } from "./lib/dom.ts";
import { assistantSave, type SaveSource } from "./services/saveQueue.ts";

/** A change as a pane draws it, with a line for each part it touches. */
export interface WholeDrawing {
  readonly lines: ProposalLines["lines"];
  /** How many changes it marks, where the bar says so. */
  readonly count?: number;
}

/** The two sides an Undo reverses: the file as an apply left it, and as it
 * was before. */
export interface AppliedSides<File> {
  prior: File;
  left: File;
}

export interface WholeProposalKind<File, Merge, Drawing extends WholeDrawing> {
  /** The file shown, by space path. */
  shown(): string | undefined;
  announce(text: string): void;
  controls: Pick<WholeChangeControls, "open" | "select" | "close">;
  read(text: string): File | undefined;
  /** The file as it is now, any edit under way in it finished first:
   * undefined with none shown, or one that can't be saved. */
  current(): File | undefined;
  merge(base: File, theirs: File, live: File): Merge;
  counts(merge: Merge): { changes: number; kept: number };
  draws(merge: Merge, live: File, showing: ProposalShowing, current: number): Drawing;
  /** Draws what `drawingOf` makes of the file as it is, on this draw and
   * every one after, until called with none. Gives this draw's drawing. */
  review(drawingOf: ((live: File) => Drawing | undefined) | undefined): Drawing | undefined;
  /** Brings the line a drawing marks into view. */
  scrollToLine?(): void;
  /** Takes what the merge made as the file and saves it as `source`, or puts
   * back what `undo` changed. Gives the file as it is then, for an Undo to
   * keep. */
  land(merge: Merge, source: SaveSource, undo: AppliedSides<File> | undefined): File;
  /** A copy an Undo can keep, where an edit writes a file in place. */
  copy(file: File): File;
  /** Which values stayed the user's, for the model. */
  noteFor(path: string, merge: Merge): string | undefined;
  /** What an applied change touched, as in "3 entries". */
  touched(merge: Merge): string;
  /** Brings what `target` names into view: false when the file has none. */
  reveal(target: string): boolean;
}

export interface WholeProposals {
  /** As a document pane's: undefined when the edit isn't for the file shown.
   * Suggesting's change is drawn until it is decided, and a newer one for the
   * same file takes its place. `onLines` hears a line per part the change
   * touches, and which one the pane shows. */
  propose(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
    onLines?: (lines: ProposalLines) => void,
  ): number | undefined;
  /** Accepts or rejects the change drawn on the file at `path`: false when
   * none is drawn there. */
  decideProposal(path: string, accept: boolean): boolean;
  /** Accepts or rejects the change drawn on the file shown. */
  decide(accept: boolean): void;
  /** Shows the drawn change as the bar's switch picks. */
  show(showing: ProposalShowing): void;
  /** The file shown changed: a change still waiting for it is drawn again. */
  shownChanged(): void;
  /** Whether a change is drawn, which takes no edit until it is decided. */
  reviewing(): boolean;
  /** Shows a line of a change to the file at `path`: the drawn change's line
   * `index`, else what `target` names. False when that file isn't shown, or
   * the line has nothing there to show. */
  showLine(path: string, index: number, target?: string): boolean;
}

interface Sides<File> {
  base: File;
  theirs: File;
  undo?: Applied<File>;
}

// A drawn change, kept by its file's path while the user looks elsewhere.
interface Waiting<File> extends Sides<File> {
  edit: ProposedFileEdit;
  onSettled: (outcome: ProposalOutcome) => void;
  onLines?: (lines: ProposalLines) => void;
  // The lines last drawn, which the card keeps once the change is decided.
  lines: ProposalLines["lines"];
}

// What one apply did. The chat's Undo sends the edit back reversed, and its
// text can't say which parts the merge gave fresh ids or kept, so the Undo
// reverses these files instead.
interface Applied<File> extends AppliedSides<File> {
  path: string;
  before: string;
  after: string;
}

/** The changes waiting on a kind's files. One for both groups' panes: a tab
 * moves to the other group with its change still waiting, and a pane that
 * kept its own would draw it again after it was decided there. */
export type WaitingChanges<File> = Map<string, Waiting<File>>;

const KEPT_APPLIES = 20;

export function createWholeProposals<File, Merge, Drawing extends WholeDrawing>(
  kind: WholeProposalKind<File, Merge, Drawing>,
  waiting: WaitingChanges<File>,
): WholeProposals {
  const applies: Applied<File>[] = [];
  let showing: ProposalShowing = "changes";
  // The line Changes marks and brings into view.
  let current = 0;
  let drawn = false;

  const shownWaiting = (): Waiting<File> | undefined => {
    const path = kind.shown();
    return path === undefined ? undefined : waiting.get(path);
  };

  function sidesOf(edit: ProposedFileEdit): Sides<File> | undefined {
    const undo = applies.find(
      (each) => each.path === edit.path && each.after === edit.before && each.before === edit.newContent,
    );
    if (undo) return { base: undo.left, theirs: undo.prior, undo };
    const [base, theirs] = [kind.read(edit.before), kind.read(edit.newContent)];
    return base && theirs ? { base, theirs } : undefined;
  }

  // Lands the change: what it did, or none on a file that can't be saved,
  // which takes no change either.
  function land(edit: ProposedFileEdit, sides: Sides<File>, onLines?: (lines: ProposalLines) => void) {
    const live = kind.current();
    if (!live) return undefined;
    const merge = kind.merge(sides.base, sides.theirs, live);
    const { changes, kept } = kind.counts(merge);
    if (!sides.undo) onLines?.({ lines: kind.draws(merge, live, "changes", -1).lines, current: -1 });
    if (changes > 0) {
      const prior = kind.copy(live);
      const left = kind.land(merge, assistantSave(edit.model), sides.undo);
      const at = sides.undo ? applies.indexOf(sides.undo) : -1;
      if (at >= 0) applies.splice(at, 1);
      else applies.push({ path: edit.path, before: edit.before, after: edit.newContent, prior, left });
      if (applies.length > KEPT_APPLIES) applies.shift();
    }
    const note = sides.undo ? undefined : kind.noteFor(edit.path, merge);
    const outcome: ProposalOutcome = { accepted: changes, rejected: 0, dropped: kept, replaced: false };
    return { merge, outcome: note ? { ...outcome, note } : outcome };
  }

  function told(merge: Merge, undoing: boolean): string {
    const { changes, kept } = kind.counts(merge);
    if (undoing) return `Undid the assistant's change to ${kind.touched(merge)}.`;
    const yours = kept > 0 ? ` and kept ${countText(kept, "edit")} of yours` : "";
    return changes > 0
      ? `The assistant changed ${kind.touched(merge)}${yours}.`
      : `The assistant kept ${countText(kept, "edit")} of yours.`;
  }

  // Draws a waiting change, its lines kept as the pane shows them, the line
  // shown brought into view: how many lines, 0 when the change does nothing,
  // or undefined on a file that can't be saved.
  function draw(was: Waiting<File>): number | undefined {
    let merged = false;
    const drawing = kind.review((live) => {
      const merge = kind.merge(was.base, was.theirs, live);
      const { changes, kept } = kind.counts(merge);
      merged = true;
      if (changes + kept === 0) return undefined;
      const made = kind.draws(merge, live, showing, current);
      was.lines = made.lines;
      was.onLines?.({ lines: made.lines, current: showing === "changes" ? current : -1 });
      return made;
    });
    if (!merged) return undefined;
    drawn = drawing !== undefined;
    if (!drawing) {
      kind.controls.close();
      return 0;
    }
    kind.controls.open({ count: drawing.count });
    kind.controls.select(showing);
    kind.scrollToLine?.();
    return drawing.lines.length;
  }

  function end(): void {
    if (!drawn) return;
    drawn = false;
    [showing, current] = ["changes", 0];
    kind.controls.close();
    kind.review(undefined);
  }

  // A change still drawn gives way to a newer one for its file.
  function replace(path: string): void {
    const was = waiting.get(path);
    if (!was) return;
    waiting.delete(path);
    end();
    was.onSettled({ accepted: 0, rejected: 0, dropped: 0, replaced: true });
  }

  function decide(path: string, accept: boolean): boolean {
    const was = waiting.get(path);
    if (!was || path !== kind.shown()) return false;
    waiting.delete(path);
    end();
    was.onLines?.({ lines: was.lines, current: -1 });
    if (!accept) {
      kind.announce("Rejected the assistant's change.");
      was.onSettled({ accepted: 0, rejected: was.lines.length, dropped: 0, replaced: false });
      return true;
    }
    const landed = land(was.edit, was);
    kind.announce("Accepted the assistant's change.");
    was.onSettled(landed?.outcome ?? { accepted: 0, rejected: 0, dropped: 0, replaced: false });
    return true;
  }

  return {
    propose(edit, onSettled, apply, onLines) {
      if (edit.path !== kind.shown()) return undefined;
      const sides = sidesOf(edit);
      if (!sides) return undefined;
      replace(edit.path);
      if (!apply) {
        const was: Waiting<File> = { ...sides, edit, onSettled, onLines, lines: [] };
        const count = draw(was);
        if (count) waiting.set(edit.path, was);
        return count;
      }
      const landed = land(edit, sides, onLines);
      if (!landed) return undefined;
      const { merge, outcome } = landed;
      const shown = outcome.accepted + outcome.dropped;
      if (shown === 0) return 0;
      kind.announce(told(merge, sides.undo !== undefined));
      onSettled(outcome);
      return shown;
    },
    decideProposal: decide,
    decide(accept) {
      const path = kind.shown();
      if (path !== undefined) decide(path, accept);
    },
    show(picked) {
      showing = picked;
      const was = shownWaiting();
      if (was) draw(was);
    },
    shownChanged() {
      end();
      const was = shownWaiting();
      if (was) draw(was);
    },
    reviewing: () => drawn,
    showLine(path, index, target) {
      if (path !== kind.shown()) return false;
      const was = waiting.get(path);
      if (was) {
        if (!was.lines[index]) return false;
        [showing, current] = ["changes", index];
        draw(was);
        return true;
      }
      return target !== undefined && kind.reveal(target);
    },
  };
}
