// A copilot change drawn on the Table shown, for the writer to take or leave
// whole: Changes marks what it adds, removes and changes over the live rows,
// Result shows the Table Accept leaves, what it adds in green. Drawn as a
// list that takes no edit, so what is drawn is what Accept lands.
import type { TableMerge } from "../src/protocol/tableMerge.ts";
import type { TableColumn, TableFile, TableRow } from "../src/protocol/types.ts";
import { inWords, type ProposalShowing, shortValue } from "./editProposal.ts";
import { el } from "./lib/dom.ts";

type Tag = "added" | "removed" | "changed" | "kept";

const TAG_TEXT: Record<Tag, string> = { added: "Added", removed: "Removed", changed: "Changed", kept: "Yours kept" };

// A mark's fill, and what hovering it says, in the shared tooltip's looks.
interface Mark {
  tag: Tag;
  tip?: { text: string; look: "removed" | "removed-words" | "warning" };
}

/** What the list draws for a change: its columns and rows, and the marks
 * the grid's cells, headers and gutters take. */
export interface TableDrawing {
  readonly columns: TableColumn[];
  readonly rows: TableRow[];
  cell(column: TableColumn, row: TableRow, content: HTMLElement): HTMLElement;
  header(column: TableColumn, content: HTMLElement): HTMLElement;
  rowMark(row: TableRow): HTMLElement;
}

const was = (value: string): Mark["tip"] => ({
  text: shortValue(value),
  look: inWords(value) ? "removed-words" : "removed",
});
const KEPT: Mark = { tag: "kept", tip: { text: TAG_TEXT.kept, look: "warning" } };

// `merged` with the items of `live` it lacks, each after the one it follows
// in `live`, first where it follows none. `mergedOf` gives a live item as
// `merged` has it.
function withRemoved<T>(
  merged: readonly T[],
  live: readonly T[],
  removed: ReadonlySet<T>,
  mergedOf: (item: T) => T | undefined,
): T[] {
  const placed = [...merged];
  live.forEach((item, index) => {
    if (!removed.has(item)) return;
    const prior = live[index - 1];
    const before = prior === undefined ? undefined : removed.has(prior) ? prior : mergedOf(prior);
    placed.splice(before === undefined ? 0 : placed.indexOf(before) + 1, 0, item);
  });
  return placed;
}

function marked(content: HTMLElement, block: string, mark: Mark | undefined): HTMLElement {
  if (!mark) return content;
  content.classList.add(block, mark.tag);
  if (mark.tip) {
    Object.assign(content.dataset, { tooltip: mark.tip.text, tooltipLook: mark.tip.look, tooltipAlign: "start" });
  }
  return content;
}

export function tableDrawing(merge: TableMerge, live: TableFile, showing: ProposalShowing): TableDrawing {
  const showingChanges = showing === "changes";
  const rowTags = new Map<TableRow, Tag>();
  const cells = new Map<TableRow, Map<string, Mark>>();
  const columnMarks = new Map<string, Mark>();
  const cellOf = (row: TableRow, column: string, mark: Mark) =>
    cells.set(row, (cells.get(row) ?? new Map()).set(column, mark));
  const removedRows = new Set<TableRow>();
  const removedColumns = new Set<string>();

  const liveColumns = new Map(live.columns.map((column) => [column.id, column]));
  for (const change of merge.changes) {
    if (change.kind === "added") rowTags.set(change.row, "added");
    else if (change.kind === "removed" && showingChanges) {
      rowTags.set(change.row, "removed");
      removedRows.add(change.row);
    } else if (change.kind === "changed") {
      rowTags.set(change.row, "changed");
      for (const cell of change.cells)
        cellOf(change.row, cell.column, { tag: "changed", tip: showingChanges ? was(cell.was) : undefined });
    } else if (change.kind === "column" && change.change === "added") columnMarks.set(change.column, { tag: "added" });
    else if (change.kind === "column" && change.change === "removed" && showingChanges) {
      columnMarks.set(change.column, { tag: "removed" });
      removedColumns.add(change.column);
    } else if (change.kind === "column" && change.change === "changed" && showingChanges) {
      const before = liveColumns.get(change.column)?.label ?? "";
      const after = merge.table.columns.find((column) => column.id === change.column)?.label;
      columnMarks.set(change.column, { tag: "changed", tip: before !== after ? was(before) : undefined });
    }
  }
  if (showingChanges) {
    for (const kept of merge.kept) {
      if (kept.kind === "cell") {
        rowTags.set(kept.row, "kept");
        cellOf(kept.row, kept.column, KEPT);
      } else if (kept.kind === "row") rowTags.set(kept.row, "kept");
      else if (kept.kind === "column" && kept.yours) columnMarks.set(kept.column, KEPT);
    }
  }

  // Changes puts back what the change removes, where the live Table has it:
  // a row's cells in a removed column are the live row's.
  const mergedOfLive = new Map([...merge.liveRows].map(([row, liveRow]) => [liveRow, row]));
  const columns = showingChanges
    ? withRemoved(
        merge.table.columns,
        live.columns,
        new Set(live.columns.filter((column) => removedColumns.has(column.id))),
        (column) => merge.table.columns.find((each) => each.id === column.id),
      )
    : merge.table.columns;
  const placed = showingChanges
    ? withRemoved(merge.table.rows, live.rows, removedRows, (row) => mergedOfLive.get(row))
    : merge.table.rows;
  const shown = new Map<TableRow, TableRow>();
  const rows = placed.map((row) => {
    const liveRow = merge.liveRows.get(row);
    const drawn = removedColumns.size > 0 && liveRow ? { ...row, values: { ...liveRow.values, ...row.values } } : row;
    shown.set(drawn, row);
    return drawn;
  });

  return {
    columns,
    rows,
    cell(column, row, content) {
      const merged = shown.get(row) ?? row;
      const tag = rowTags.get(merged);
      const whole = tag === "added" || tag === "removed" ? { tag } : undefined;
      const columnMark = columnMarks.get(column.id);
      const fill = columnMark?.tag === "added" || columnMark?.tag === "removed" ? { tag: columnMark.tag } : undefined;
      return marked(content, "table-review-cell", whole ?? fill ?? cells.get(merged)?.get(column.id));
    },
    header: (column, content) => marked(content, "table-review-column", columnMarks.get(column.id)),
    rowMark(row) {
      const tag = rowTags.get(shown.get(row) ?? row);
      const mark = el("span", "table-review-mark");
      if (!tag || (!showingChanges && tag !== "added")) return mark;
      mark.classList.add("chat-change-glyph", "chat-change-line-glyph", tag);
      mark.dataset.tooltip = TAG_TEXT[tag];
      if (tag === "kept") mark.dataset.tooltipLook = "warning";
      return mark;
    },
  };
}
