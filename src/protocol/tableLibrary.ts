// Hosts authorize and lock the file before preparing the snapshot to
// change. Only a different returned Table needs serialization and a save.
export type { ScopeFolders } from "./scopes.ts";
export { type PreparedTable, prepareTable, type TableData, type TableProblem } from "./tableCompile.ts";
export { parseTableFile } from "./tableFile.ts";
export { serializeTableFile } from "./tableHtml.ts";
export { type KeptTableEdit, mergeTableChange, type TableChange, type TableMerge } from "./tableMerge.ts";
export {
  addRow,
  RefusedTableChange,
  type RowUpdate,
  type TableWriteContext,
  updateRow,
  writeTable,
} from "./tableMutations.ts";
export {
  type CardTile,
  emptyTable,
  isNewerFormatVersion,
  type MetadataEntry,
  type SmallCardTile,
  type TableColumn,
  type TableFile,
  type TableLayout,
  type TableRow,
  type TableShape,
} from "./types.ts";
export { readTableShape, tableShapeOf } from "./writeTableNode.ts";
