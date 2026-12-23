// A change the assistant made to the Table on screen, taken or left whole
// (wholeProposals.ts): how one is merged (src/protocol/tableMerge.ts), drawn
// (tableReview.ts) and landed, its entries flashed.
import { type KeptTableEdit, mergeTableChange, type TableChange, type TableMerge } from "../src/protocol/tableMerge.ts";
import type { TableFile, TableRow } from "../src/protocol/types.ts";
import { readTableHtml } from "./core/htmlFiles.ts";
import { wholeChangeControls } from "./editProposal.ts";
import type { SaveSource } from "./services/saveQueue.ts";
import { type TableDrawing, tableDrawing } from "./tableReview.ts";
import { createWholeProposals, type WaitingChanges, type WholeProposals } from "./wholeProposals.ts";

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
  // The pane's box, which holds the drawn rows.
  frame: HTMLElement;
  announce(text: string): void;
}

export interface TableProposals extends WholeProposals {
  /** A drawn change's Original, Changes and Edited, Accept and Reject, for
   * the group's toolbar. */
  readonly controls: HTMLElement;
}

const waiting: WaitingChanges<TableFile> = new Map();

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

// What the model is told: which values stayed the user's, and the fresh
// ids its new rows took, since its next edit names them.
function noteFor(path: string, { changes, kept }: TableMerge): string | undefined {
  const renamed = changes.flatMap((change) =>
    change.kind === "added" && change.proposedId ? [`\`${change.proposedId}\` is \`${change.row.id}\``] : [],
  );
  const sentences = [
    kept.length > 0 &&
      `The user had changed these in "${path}" since you read it, so theirs stayed: ${kept.map(keptText).join("; ")}.`,
    renamed.length > 0 && `Your new rows whose ids the user had used took fresh ones: ${renamed.join(", ")}.`,
  ].filter((sentence) => sentence !== false);
  return sentences.length > 0 ? `(${sentences.join(" ")})` : undefined;
}

export function createTableProposals({ view, shown, frame, announce }: TableProposalsDeps): TableProposals {
  const controls = wholeChangeControls({
    show: (picked) => proposals.show(picked),
    decide: (accept) => proposals.decide(accept),
  });
  const proposals = createWholeProposals<TableFile, TableMerge, TableDrawing>(
    {
      shown,
      announce,
      controls,
      read: readTableHtml,
      current: view.current,
      merge: mergeTableChange,
      counts: ({ changes, kept }) => ({ changes: changes.length, kept: kept.length }),
      draws: tableDrawing,
      review: view.review,
      scrollToLine: () =>
        frame.querySelector(".table-review-current")?.scrollIntoView?.({ block: "nearest", inline: "nearest" }),
      land({ table, changes }, source) {
        const left = structuredClone(table);
        view.land(table, source, new Set(touchedEntries(changes)));
        return left;
      },
      copy: (table) => structuredClone(table),
      noteFor,
      touched({ changes }) {
        const count = touchedEntries(changes).length;
        return count > 0 ? entriesText(count) : "the Table";
      },
      reveal: view.reveal,
    },
    waiting,
  );
  return { ...proposals, controls: controls.element };
}
