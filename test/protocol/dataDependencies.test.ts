import { describe, expect, it } from "vitest";
import { classDependencyProblem, tableDependencyProblem } from "../../src/protocol/dataDependencies.ts";
import { emptyClass, emptyTable, type FlowNodeInstance, type TableFile } from "../../src/protocol/types.ts";

function node(type: string, config: Record<string, unknown>): FlowNodeInstance {
  return { id: "data", type, config, position: { x: 0, y: 0 } };
}

describe("Table dependencies", () => {
  const table: TableFile = {
    ...emptyTable(),
    columns: [
      { id: "scene", type: "text", label: "Renamed" },
      { id: "takes", type: "integer", label: "Takes" },
    ],
    rows: [{ values: { scene: "One", takes: "3" } }],
  };
  const columns = [
    { id: "scene", type: "text", label: "Scene" },
    { id: "takes", type: "text", label: "Takes" },
    { id: "cut", type: "checkbox", label: "Cut" },
  ];

  it.each(["addRow", "updateRow"])("checks only the pins supplying %s fields", (type) => {
    const card = node(type, { columns, values: { cut: "" } });
    expect(tableDependencyProblem(card, new Set(["scene"]), table)).toBeUndefined();
    expect(tableDependencyProblem(card, new Set(["cut"]), table)).toContain('no column "cut"');
    expect(tableDependencyProblem(card, new Set(["takes"]), table)).toContain(
      'Column "takes" changed from text to integer',
    );
    const typed = node(type, { columns, values: { cut: "false" } });
    expect(tableDependencyProblem(typed, new Set(), table)).toContain('no column "cut"');
  });

  it("distinguishes the writer's own inputs from column pins with the same names", () => {
    const reserved = ["row", "values", "path"].map((id) => ({ id, label: id, type: "text" }));
    const config = { columns: reserved };
    const wired = new Set(["row", "values"]);
    expect(tableDependencyProblem(node("updateRow", config), wired, table)).toBeUndefined();
    expect(tableDependencyProblem(node("addRow", config), wired, table)).toContain('no column "values"');
  });

  it("rejects ambiguous column ids only when the writer supplies that field", () => {
    const duplicate = { ...table, columns: [...table.columns, table.columns[0]] };
    const card = node("addRow", { columns });
    expect(tableDependencyProblem(card, new Set(), duplicate)).toBeUndefined();
    expect(tableDependencyProblem(card, new Set(["scene"]), duplicate)).toContain('"scene"');
  });

  it("applies write restrictions only to the Table the node will write", () => {
    const newer = { ...table, version: "99.0" };
    expect(tableDependencyProblem(node("addRow", {}), new Set(), newer)).toContain("can't fully read");
    expect(tableDependencyProblem(node("updateRow", {}), new Set(), emptyTable())).toContain("no columns");
    expect(tableDependencyProblem(node("addRow", { columns }), new Set(["path", "cut"]), newer)).toBeUndefined();
    expect(tableDependencyProblem(node("loadTableRows", {}), new Set(), newer)).toBeUndefined();
    expect(tableDependencyProblem(node("loadRandomRow", { weightColumn: "gone" }), new Set(), table)).toBeUndefined();
  });

  it("checks a Load Row choice against the first column as written", () => {
    const pick = (selectedValue: string) =>
      tableDependencyProblem(node("loadRow", { selectedValue }), new Set(), table);
    expect(pick("One")).toBeUndefined();
    expect(pick("")).toBeUndefined();
    expect(pick("3")).toContain('no longer has a row "3"');
  });
});

describe("Load Class dependencies", () => {
  const file = { ...emptyClass(), fields: [{ id: "size", type: "integer" as const, label: "Size" }] };
  const problem = (filters: unknown[], ...wired: string[]) =>
    classDependencyProblem(node("loadClass", { filters, sortBy: "optional" }), new Set(wired), file);
  const comparison = { id: 3, property: "size", test: "above", values: ["many", "?"] };

  it("reports a comparison only when every static operand is unusable", () => {
    expect(problem([comparison])).toContain('"Size" filter needs a number or date');
    expect(problem([comparison], "filter_3")).toBeUndefined();
    expect(problem([{ ...comparison, values: ["?", "0"] }])).toBeUndefined();
    expect(problem([{ ...comparison, property: "created", values: ["2026-10-01"] }])).toBeUndefined();
  });

  it("allows incomplete lines, unknown tests and properties outside the displayed fields", () => {
    expect(
      problem([
        { ...comparison, values: [] },
        { ...comparison, property: " " },
        { property: "optional", test: "empty" },
        { property: "mood", test: "is", values: ["calm"] },
        { property: "tags", test: "future", values: ["?"] },
      ]),
    ).toBeUndefined();
  });

  it("catches two active filters sharing a wire", () => {
    const filters = ["director", "actor"].map((property) => ({ id: 4, property, test: "is", values: ["Pat"] }));
    expect(problem(filters)).toBeUndefined();
    expect(problem(filters, "filter_4")).toContain('wired input "filter_4"');
  });

  it("leaves membership rules and a Class selected by a wire to the run", () => {
    const source = { ...file, version: "99.0", filter: [comparison] };
    expect(classDependencyProblem(node("loadClass", {}), new Set(), source)).toBeUndefined();
    expect(problem([comparison], "path")).toBeUndefined();
  });
});
