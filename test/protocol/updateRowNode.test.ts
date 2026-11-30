import { describe, expect, it } from "vitest";
import { recordColumns } from "../../src/protocol/columnPins.ts";
import { FLOW_NODE_REGISTRY, nodePorts } from "../../src/protocol/flowNodes.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { matchColumnOf, matchTexts, UPDATE_ROW_NODE_TYPE, updateRowColumns } from "../../src/protocol/updateRowNode.ts";

function updateRowNode(config: Record<string, unknown>): FlowNodeInstance {
  return { id: "updateRow-1", type: UPDATE_ROW_NODE_TYPE, position: { x: 0, y: 0 }, config };
}

describe("an Update Row node's ports", () => {
  // `match` is the one input a run can't go without, so its pin isn't marked
  // optional as the others are.
  it("are the path pin, the row to match and the row to set, then a pin per column", () => {
    const columns = recordColumns([
      { id: "shot", label: "Shot", type: "text" },
      { id: "keep", label: "Keep", type: "checkbox" },
    ]);
    const { inputs, outputs } = nodePorts(updateRowNode({ tablePath: "shots.table.html", columns }));
    expect(inputs.map(({ id, type, required }) => [id, type, required])).toEqual([
      ["path", "text", false],
      ["match", "object", undefined],
      ["row", "object", false],
      ["shot", "text", false],
      ["keep", "boolean", false],
    ]);
    expect(outputs.map(({ id, type }) => [id, type])).toEqual([["path", "text"]]);
  });

  it("leave a column named for one of its own inputs without a pin", () => {
    const columns = recordColumns([
      { id: "path", label: "Path", type: "path" },
      { id: "match", label: "Match", type: "text" },
      { id: "row", label: "Row", type: "text" },
      { id: "note", label: "Note", type: "text" },
    ]);
    expect(updateRowColumns({ columns }).map((column) => column.id)).toEqual(["note"]);
  });

  it("ask to write the Table dragged in, as Add Row's do", () => {
    const { capabilityFor, configKeys } = FLOW_NODE_REGISTRY[UPDATE_ROW_NODE_TYPE];
    expect(capabilityFor?.({ tablePath: "shots.table.html" })).toEqual({
      type: "writeDocument",
      path: "shots.table.html",
    });
    expect(capabilityFor?.({})).toBeUndefined();
    expect(configKeys).toContain("matchColumn");
  });
});

describe("the row an Update Row finds", () => {
  it("is matched on the column the node names, blank for the Table's first", () => {
    expect(matchColumnOf({ matchColumn: "shot" })).toBe("shot");
    expect(matchColumnOf({})).toBe("");
    expect(matchColumnOf({ matchColumn: 3 })).toBe("");
  });

  // Only the match column's field is read, so a field no cell could hold is
  // left out rather than failing a row from Load Row or For Each.
  it("reads the match's single values as cell text, leaving out the rest", () => {
    expect(
      matchTexts({ shot: "12A", take: 3, keep: false, tags: ["wide"], frame: { path: "a.png" }, gone: null }),
    ).toEqual({ shot: "12A", take: "3", keep: "false" });
    expect(() => matchTexts(["12A"])).toThrow("Its match input isn't a record of fields");
    expect(() => matchTexts("12A")).toThrow("Its match input isn't a record of fields");
  });
});
