// A change the copilot made to the Table on screen, reaching its pane:
// merged with what the writer changed since the copilot read the file
// (src/protocol/tableMerge.ts). Suggesting draws it until the writer takes or
// leaves it whole (tableReview.ts); an applied one lands and is saved, its
// entries flashed and the status bar told.
import type { ProposedFileEdit } from "../src/protocol/api.ts";
import { type KeptTableEdit, mergeTableChange, type TableChange, type TableMerge } from "../src/protocol/tableMerge.ts";
import { readTablePage } from "../src/protocol/tableReader.ts";
import { emptyTable, type TableFile, type TableRow } from "../src/protocol/types.ts";
import { type ProposalLines, type ProposalOutcome, type ProposalShowing, wholeChangeControls } from "./editProposal.ts";
import { countText } from "./lib/dom.ts";
import { copilotSave, type SaveSource } from "./services/saveQueue.ts";
import { type TableDrawing, tableDrawing } from "./tableReview.ts";

/** What the proposals ask of the Table view. */
export interface TableReviewView {
  /** The Table as it is now, its row's card closed first: undefined with
   * none shown, or one that can't be saved. */
  current(): TableFile | undefined;
  /** Draws what `drawingOf` makes of the Table as it is, on this draw and
   * every one after, until called with none. Gives this draw's drawing. */
  review(drawingOf: ((live: TableFile) => TableDrawing | undefined) | undefined): TableDrawing | undefined;
  /** Takes `table` as the Table and saves it as `source`, `touched` flashed. */
  land(table: TableFile, source: SaveSource, touched: ReadonlySet<TableRow>): void;
  /** Brings the entry with id `row` into view and flashes it: false when
   * the Table has none. */
  reveal(row: string): boolean;
}

export interface TableProposalsDeps {
  view: TableReviewView;
  // The Table shown, by space path.
  shown(): string | undefined;
  // The pane's box, which the controls fit.
  sizedBy: HTMLElement;
  announce(text: string): void;
}

export interface TableProposals {
  /** A drawn change's Changes and Result, Accept and Reject, for the
   * group's toolbar. */
  readonly controls: HTMLElement;
  /** As a document pane's: undefined when the edit isn't for the Table
   * shown. Suggesting's change is drawn until it is decided, and a newer one
   * for the same Table takes its place. `onLines` hears a line per column
   * and entry the change touches, and which one the Table shows. */
  propose(
    edit: ProposedFileEdit,
    onSettled: (outcome: ProposalOutcome) => void,
    apply?: boolean,
    onLines?: (lines: ProposalLines) => void,
  ): number | undefined;
  /** Accepts or rejects the change drawn on the Table at `path`: false when
   * none is drawn there. */
  decideProposal(path: string, accept: boolean): boolean;
  /** The Table shown changed: a change still waiting for it is drawn again. */
  shownChanged(): void;
  /** Whether a change is drawn, which takes no edit until it is decided. */
  reviewing(): boolean;
  /** Shows a line of a change to the Table at `path`: the drawn change's
   * line `index`, else the entry with id `target`. False when that Table
   * isn't shown, or the line has nothing there to show. */
  showLine(path: string, index: number, target?: string): boolean;
}

interface Tables {
  base: TableFile;
  theirs: TableFile;
  undo?: Applied;
}

// A drawn change, kept by its Table's path while the writer looks elsewhere.
interface Waiting extends Tables {
  edit: ProposedFileEdit;
  onSettled: (outcome: ProposalOutcome) => void;
  onLines?: (lines: ProposalLines) => void;
  // The lines last drawn, which the card keeps once the change is decided.
  lines: ProposalLines["lines"];
}

// One for both groups' panes: a Table's tab moves to the other group with
// its change still waiting, and a pane that kept its own would draw it again
// after it was decided there.
const waiting = new Map<string, Waiting>();

// What one apply did. The chat's Undo sends the edit back reversed, and its
// text can't say which rows the merge gave fresh ids or kept, so the Undo
// reverses these Tables instead. Copies: an edit writes a row in place.
interface Applied {
  path: string;
  before: string;
  after: string;
  prior: TableFile;
  left: TableFile;
}

const KEPT_APPLIES = 20;

// A Table file read as the server reads one: blank text is an empty Table,
// and a page that isn't a Table is none.
function tableOf(html: string): TableFile | undefined {
  if (!html.trim()) return emptyTable();
  return readTablePage(new DOMParser().parseFromString(html, "text/html"));
}

const entriesText = (count: number): string => (count === 1 ? "1 entry" : `${count.toLocaleString()} entries`);

// The entries a change added, removed or changed.
const touchedEntries = (changes: readonly TableChange[]): TableRow[] =>
  changes.flatMap((change) =>
    change.kind === "added" || change.kind === "removed" || change.kind === "changed" ? [change.row] : [],
  );

const rowText = (row: TableRow): string =>
  row.id ? `row \`${row.id}\`` : `the row ${JSON.stringify(Object.values(row.values)[0] ?? "")}`;

function keptText(kept: KeptTableEdit): string {
  if (kept.kind === "cell") return `\`${kept.column}\` in ${rowText(kept.row)}`;
  if (kept.kind === "row") return `${rowText(kept.row)}, which they changed, so it wasn't removed`;
  if (kept.kind === "gone") return `${rowText(kept.row)}, which they removed`;
  if (kept.kind === "column" && !kept.theirs)
    return `the \`${kept.column}\` column, which they changed, so it wasn't removed`;
  if (kept.kind === "column" && !kept.yours) return `the \`${kept.column}\` column, which they removed`;
  if (kept.kind === "column") return `the \`${kept.column}\` column's settings`;
  if (kept.kind === "order") return "the rows' order";
  return `the Table's \`${kept.field}\``;
}

// What the model is told: which values stayed the writer's, and the fresh
// ids its new rows took, since its next edit names them.
function noteFor(path: string, { changes, kept }: TableMerge): string | undefined {
  const renamed = changes.flatMap((change) =>
    change.kind === "added" && change.proposedId ? [`\`${change.proposedId}\` is \`${change.row.id}\``] : [],
  );
  const sentences = [
    kept.length > 0 &&
      `The writer had changed these in "${path}" since you read it, so theirs stayed: ${kept.map(keptText).join("; ")}.`,
    renamed.length > 0 && `Your new rows whose ids the writer had used took fresh ones: ${renamed.join(", ")}.`,
  ].filter((sentence) => sentence !== false);
  return sentences.length > 0 ? `(${sentences.join(" ")})` : undefined;
}

function told({ changes, kept }: TableMerge, undoing: boolean, count: number): string {
  const entries = count > 0 ? entriesText(count) : "the Table";
  if (undoing) return `Undid Copilot's change to ${entries}.`;
  const yours = kept.length > 0 ? ` and kept ${countText(kept.length, "edit")} of yours` : "";
  return changes.length > 0
    ? `Copilot changed ${entries}${yours}.`
    : `Copilot kept ${countText(kept.length, "edit")} of yours.`;
}

export function createTableProposals(deps: TableProposalsDeps): TableProposals {
  const applies: Applied[] = [];
  let showing: ProposalShowing = "changes";
  // The line Changes marks and brings into view.
  let current = 0;
  let drawn = false;
  const controls = wholeChangeControls({
    sizedBy: deps.sizedBy,
    show(picked) {
      showing = picked;
      const was = shownWaiting();
      if (was) draw(was);
    },
    decide(accept) {
      const path = deps.shown();
      if (path !== undefined) decide(path, accept);
    },
  });

  const shownWaiting = (): Waiting | undefined => {
    const path = deps.shown();
    return path === undefined ? undefined : waiting.get(path);
  };

  function tablesFor(edit: ProposedFileEdit): Tables | undefined {
    const undo = applies.find(
      (each) => each.path === edit.path && each.after === edit.before && each.before === edit.newContent,
    );
    if (undo) return { base: undo.left, theirs: undo.prior, undo };
    const [base, theirs] = [tableOf(edit.before), tableOf(edit.newContent)];
    return base && theirs ? { base, theirs } : undefined;
  }

  // Lands the change: what it did, or none on a Table that can't be saved,
  // which takes no change either.
  function land(edit: ProposedFileEdit, tables: Tables, onLines?: (lines: ProposalLines) => void) {
    const live = deps.view.current();
    if (!live) return undefined;
    const merge = mergeTableChange(tables.base, tables.theirs, live);
    if (!tables.undo) onLines?.({ lines: tableDrawing(merge, live, "changes").lines, current: -1 });
    const touched = touchedEntries(merge.changes);
    if (merge.changes.length > 0) {
      const at = tables.undo ? applies.indexOf(tables.undo) : -1;
      if (at >= 0) applies.splice(at, 1);
      else {
        const [prior, left] = [structuredClone(live), structuredClone(merge.table)];
        applies.push({ path: edit.path, before: edit.before, after: edit.newContent, prior, left });
      }
      if (applies.length > KEPT_APPLIES) applies.shift();
      deps.view.land(merge.table, copilotSave(edit.model), new Set(touched));
    }
    const note = tables.undo ? undefined : noteFor(edit.path, merge);
    const outcome: ProposalOutcome = {
      accepted: merge.changes.length,
      rejected: 0,
      dropped: merge.kept.length,
      replaced: false,
    };
    return { merge, touched: touched.length, outcome: note ? { ...outcome, note } : outcome };
  }

  // Draws a waiting change, its lines kept as the Table shows them, the
  // line shown brought into view: how many lines, 0 when the change does
  // nothing, or undefined on a Table that can't be saved.
  function draw(was: Waiting): number | undefined {
    const merged: { merge?: TableMerge } = {};
    const drawing = deps.view.review((live) => {
      const merge = mergeTableChange(was.base, was.theirs, live);
      merged.merge = merge;
      if (merge.changes.length + merge.kept.length === 0) return undefined;
      const made = tableDrawing(merge, live, showing, current);
      was.lines = made.lines;
      was.onLines?.({ lines: made.lines, current: showing === "changes" ? current : -1 });
      return made;
    });
    if (!merged.merge) return undefined;
    drawn = drawing !== undefined;
    if (!drawing) {
      controls.close();
      return 0;
    }
    controls.open();
    controls.select(showing);
    const shownLine = deps.sizedBy.querySelector(".table-review-current");
    shownLine?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    return drawing.lines.length;
  }

  function end(): void {
    if (!drawn) return;
    drawn = false;
    [showing, current] = ["changes", 0];
    controls.close();
    deps.view.review(undefined);
  }

  // A change still drawn gives way to a newer one for its Table.
  function replace(path: string): void {
    const was = waiting.get(path);
    if (!was) return;
    waiting.delete(path);
    end();
    was.onSettled({ accepted: 0, rejected: 0, dropped: 0, replaced: true });
  }

  function decide(path: string, accept: boolean): boolean {
    const was = waiting.get(path);
    if (!was || path !== deps.shown()) return false;
    waiting.delete(path);
    end();
    was.onLines?.({ lines: was.lines, current: -1 });
    if (!accept) {
      deps.announce("Rejected Copilot's change.");
      was.onSettled({ accepted: 0, rejected: was.lines.length, dropped: 0, replaced: false });
      return true;
    }
    const landed = land(was.edit, was);
    deps.announce("Accepted Copilot's change.");
    was.onSettled(landed?.outcome ?? { accepted: 0, rejected: 0, dropped: 0, replaced: false });
    return true;
  }

  return {
    controls: controls.element,
    propose(edit, onSettled, apply, onLines) {
      if (edit.path !== deps.shown()) return undefined;
      const tables = tablesFor(edit);
      if (!tables) return undefined;
      replace(edit.path);
      if (!apply) {
        const was: Waiting = { ...tables, edit, onSettled, onLines, lines: [] };
        const count = draw(was);
        if (count) waiting.set(edit.path, was);
        return count;
      }
      const landed = land(edit, tables, onLines);
      if (!landed) return undefined;
      const { merge, touched, outcome } = landed;
      const shown = outcome.accepted + outcome.dropped;
      if (shown === 0) return 0;
      deps.announce(told(merge, tables.undo !== undefined, touched));
      onSettled(outcome);
      return shown;
    },
    decideProposal: decide,
    shownChanged() {
      end();
      const was = shownWaiting();
      if (was) draw(was);
    },
    reviewing: () => drawn,
    showLine(path, index, target) {
      if (path !== deps.shown()) return false;
      const was = waiting.get(path);
      if (was) {
        if (!was.lines[index]) return false;
        [showing, current] = ["changes", index];
        draw(was);
        return true;
      }
      return target !== undefined && deps.view.reveal(target);
    },
  };
}
