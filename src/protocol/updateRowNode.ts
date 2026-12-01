// A Flow's Update Row node: its pins, and the fields it reads from the row
// it changes.
import { columnInputs, columnPinsConfig } from "./columnPins.ts";
import type { FlowPort, TableColumn } from "./types.ts";

export const UPDATE_ROW_NODE_TYPE = "updateRow";

/** The input a wired path arrives on, as on every node that takes one. */
export const UPDATE_ROW_PATH_INPUT = "path";

/** The input the row to change arrives on, such as For Each's item. */
export const UPDATE_ROW_INPUT = "row";

/** The input the values to set arrive on, an object keyed by column id. */
export const UPDATE_ROW_VALUES_INPUT = "values";

const OWN_INPUTS: ReadonlySet<string> = new Set([UPDATE_ROW_PATH_INPUT, UPDATE_ROW_INPUT, UPDATE_ROW_VALUES_INPUT]);

/** The Table's columns the node gives pins. A column named for one of the
 * node's own inputs has no pin, since its wires would be read as that
 * input's; `values` can still set it. */
export function updateRowColumns(config: Record<string, unknown>): TableColumn[] {
  return columnPinsConfig(config).columns.filter(({ id }) => !OWN_INPUTS.has(id));
}

/** The path pin, the row to change and the values to set, then a pin per
 * column of the Table dragged in. `row` is the one input a run needs. */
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
        id: UPDATE_ROW_INPUT,
        type: "object",
        label: UPDATE_ROW_INPUT,
        description: "The row to change, such as For Each's item or Load Row's row.",
      },
      {
        id: UPDATE_ROW_VALUES_INPUT,
        type: "object",
        label: UPDATE_ROW_VALUES_INPUT,
        required: false,
        description: "The values to set, keyed by column id, such as Make Object's.",
      },
      ...columnInputs(updateRowColumns(config)),
    ],
    outputs: [{ id: "path", type: "text", label: "path", description: "A node wired from it runs after the write." }],
  };
}

/** A record's single values as cell text, for finding the row that holds
 * them. A list, a group of fields or nothing is left out rather than failing
 * the node, since no cell could hold it. */
export function matchTexts(record: unknown): Record<string, string> {
  if (typeof record !== "object" || record === null || Array.isArray(record)) {
    throw new Error("Its row input isn't a record of fields");
  }
  const texts: Record<string, string> = {};
  for (const [id, value] of Object.entries(record)) {
    if (typeof value === "string" || typeof value === "number") texts[id] = String(value);
    else if (typeof value === "boolean") texts[id] = value ? "true" : "false";
  }
  return texts;
}
