// What a toolkit run is bound to (docs/protocol.md, Flows → Actions): the
// document its button was clicked in, or the one beside the canvas a Button
// card's Run tries its branch on.
import type { TableColumn, TableRow } from "../../src/protocol/types.ts";
import type { DocumentAccess } from "./documentAccess.ts";

/** A Table as a click in it leaves it: the whole file as a save would write
 * it, its columns, the rows ticked, copied in the Table's order, and whether
 * it is private. */
export interface TableAtClick {
  content: string;
  columns: readonly TableColumn[];
  rows: readonly TableRow[];
  // Each row's place in the Table, from 0, as Update Row finds it again.
  places: readonly number[];
  activeRow?: { row: TableRow; place: number };
  private: boolean;
}

/** Where a button was clicked: a text document, read through its live
 * editor, or a Table, as its pane held it at the click. */
export type ToolkitSource = { kind: "text"; access: DocumentAccess } | { kind: "table"; at: TableAtClick };

/** A document as a click takes it, and the editor group it is open in. */
export interface DocumentBinding {
  path: string;
  source: ToolkitSource;
  group: string;
}

/** The document beside a Flow, taken as a click would take it, and where a
 * run bound to it opens a file: beside it, in the Flow's own group. */
export interface BesideDocument extends DocumentBinding {
  openToSide(path: string): Promise<void>;
}
