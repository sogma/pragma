// A Flow's Update Row node: its pins, the column it finds its row by, and
// the fields it reads from the row to find.
import { columnInputs, columnPinsConfig } from "./columnPins.ts";
import type { FlowPort, TableColumn } from "./types.ts";

export const UPDATE_ROW_NODE_TYPE = "updateRow";

/** The input a wired path arrives on, as on every node that takes one. */
export const UPDATE_ROW_PATH_INPUT = "path";

/** The input the row to find arrives on, such as For Each's item. */
export const UPDATE_ROW_MATCH_INPUT = "match";

/** The input the values to set arrive on, an object keyed by column id. */
export const UPDATE_ROW_INPUT = "row";

/** The config key naming the column a row is found by, by its id. */
export const MATCH_COLUMN_KEY = "matchColumn";

const OWN_INPUTS: ReadonlySet<string> = new Set([UPDATE_ROW_PATH_INPUT, UPDATE_ROW_MATCH_INPUT, UPDATE_ROW_INPUT]);

/** The Table's columns the node gives pins. A column named for one of the
 * node's own inputs has no pin, since its wires would be read as that
 * input's; `row` can still set it. */
export function updateRowColumns(config: Record<string, unknown>): TableColumn[] {
  return columnPinsConfig(config).columns.filter(({ id }) => !OWN_INPUTS.has(id));
}

/** The column a row is found by, by id: the one the node names, blank for
 * the Table's first. */
export function matchColumnOf(config: Record<string, unknown>): string {
  const value = config[MATCH_COLUMN_KEY];
  return typeof value === "string" ? value : "";
}

/** The path pin, the row to find and the values to set, then a pin per
 * column of the Table dragged in. `match` is the one input a run needs. */
export function updateRowPorts(config: Record<string, unknown>): { inputs: FlowPort[]; outputs: FlowPort[] } {
  return {
    inputs: [
      {
        id: UPDATE_ROW_PATH_INPUT,
        type: "text",
        label: UPDATE_ROW_PATH_INPUT,
        required: false,
        description: "The Table's path in the space.",
      },
      {
        id: UPDATE_ROW_MATCH_INPUT,
        type: "object",
        label: UPDATE_ROW_MATCH_INPUT,
        description: "The row to find, such as For Each's item. Only its field for the Match on column is read.",
      },
      {
        id: UPDATE_ROW_INPUT,
        type: "object",
        label: UPDATE_ROW_INPUT,
        required: false,
        description: "The values to set, keyed by column id, such as Make Object's.",
      },
      ...columnInputs(updateRowColumns(config)),
    ],
    outputs: [{ id: "path", type: "text", label: "path", description: "A node wired from it runs after the write." }],
  };
}

/** A record's single values as cell text, for finding a row by one of them.
 * A list, a group of fields or nothing is left out rather than failing the
 * node: only the match column's field is read. */
export function matchTexts(record: unknown): Record<string, string> {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new Error("Its match input isn't a record of fields");
  }
  const texts: Record<string, string> = {};
  for (const [id, value] of Object.entries(record)) {
    if (typeof value === "string" || typeof value === "number") texts[id] = String(value);
    else if (typeof value === "boolean") texts[id] = value ? "true" : "false";
  }
  return texts;
}
