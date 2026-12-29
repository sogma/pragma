import { assert, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  addRow,
  emptyTable,
  parseTableFile,
  prepareTable,
  RefusedTableChange,
  serializeTableFile,
  type TableFile,
  type TableWriteContext,
  tableShapeOf,
  updateRow,
  writeTable,
} from "../../src/protocol/tableLibrary.ts";

const context: TableWriteContext = {
  targetPath: "/shots/takes.table.html",
  now: new Date(2026, 7, 3, 14, 5),
  paths: { sourceDir: "flows", tableDir: "shots", scopes: new Set() },
};

function shots(): TableFile {
  return {
    ...emptyTable(),
    name: "Takes",
    metadata: [{ key: "created", values: ["2026-05-01"] }],
    links: ["render.flow.html"],
    columns: [
      { id: "shot", type: "text", label: "Shot" },
      { id: "frame", type: "media", label: "Frame" },
      { id: "ready", type: "checkbox", label: "Ready" },
    ],
    rows: [
      { id: "r_00000001", values: { shot: "A", frame: "A.png", ready: "false" } },
      { id: "r_00000002", values: { shot: "B", frame: "B.png", ready: "true" } },
    ],
  };
}

describe("the portable Table library", () => {
  it("reports malformed columns without dropping or rewriting them", () => {
    const raw = `<html data-format="table"><body><table data-role="data"><thead><tr>
      <th>Missing</th><th data-field="a">A</th><th data-field="a">Copy</th>
      <th data-field="b" data-type="custom" data-unit="mm">B</th>
    </tr></thead></table></body></html>`;
    const table = parseTableFile(raw);
    assert.isDefined(table);
    const prepared = prepareTable(table);
    expect(prepared.problems.map(({ code }) => code)).toEqual([
      "missing-column-id",
      "duplicate-column-id",
      "unknown-column-type",
    ]);
    expect(prepared.columnsById.get("b")).toBe(table.columns[3]);
    expect(parseTableFile(serializeTableFile(table))?.columns).toEqual(table.columns);
  });

  it("applies independent edits to the same snapshot and leaves no-op edits unstamped", () => {
    const table = shots();
    const before = serializeTableFile(table);
    const prepared = prepareTable(table);
    const added = addRow(prepared, { shot: "C", frame: "../shots/Frame 3.png" }, context);
    expect(added.rows[2].values).toEqual({ shot: "C", frame: "Frame%203.png", ready: "false" });
    expect(added.metadata).toEqual([...(table.metadata ?? []), { key: "modified", values: ["2026-08-03"] }]);
    const request = { id: "r_00000002", place: 0, match: { frame: "/shots/B.png" }, onlyUnchanged: true };
    const updated = updateRow(prepared, { ...request, values: { ready: "false" } }, context);
    expect(updated.rows.map((row) => row.values.ready)).toEqual(["false", "false"]);
    expect(updateRow(prepared, { ...request, values: { frame: "../shots/B.png" } }, context)).toBe(table);
    expect(serializeTableFile(table)).toBe(before);
  });

  it("reads a path a Flow gives as written, and a cell as the link it is", () => {
    const table = shots();
    const added = addRow(prepareTable(table), { shot: "C", frame: "/shots/50%25 off #3.png" }, context);
    expect(added.rows[2].values.frame).toBe("50%2525%20off%20%233.png");
    const request = { match: { frame: "/shots/50%25 off #3.png" }, values: { ready: "true" } };
    expect(updateRow(prepareTable(added), request, context).rows[2].values.ready).toBe("true");
    const asCell = { ...request, match: { frame: "50%2525%20off%20%233.png" } };
    expect(() => updateRow(prepareTable(added), asCell, context)).toThrow(/^No row/);
  });

  it("never redirects a missing, shared or stale row id to a matching row", () => {
    const table = shots();
    table.rows.push({ ...table.rows[0] });
    const prepared = prepareTable(table);
    expect(prepared.rowIdAt(0)).toBeUndefined();
    expect(prepared.rowIdAt(1)).toBe("r_00000002");
    expect(prepared.rowIdAt(2)).toBeUndefined();
    const set = (id: string) =>
      updateRow(
        prepared,
        {
          id,
          match: { shot: "A" },
          onlyUnchanged: true,
          values: { ready: "true" },
        },
        context,
      );
    expect(() => set("r_00000000")).toThrow("was deleted");
    expect(() => set("r_00000001")).toThrow("Rows 1 and 3");
    expect(() => set("r_00000002")).toThrow("changed since");
  });

  it("reuses unique ids only at unchanged positions, preserving the document and the original bytes on a repeat", () => {
    const table = shots();
    const shape = tableShapeOf(table);
    const rows: Record<string, string>[] = [{ shot: "A", frame: "/shots/A.png" }, { shot: "C" }];
    const changed = writeTable(prepareTable(table), shape, rows, context);
    expect(changed.name).toBe(table.name);
    expect(changed.links).toEqual(table.links);
    expect(changed.rows[0]).toEqual(table.rows[0]);
    expect(changed.rows[1].id).toMatch(/^r_[0-9a-f]{8}$/);
    expect(table.rows.map(({ id }) => id)).not.toContain(changed.rows[1].id);
    const later = { ...context, now: new Date("2026-08-04"), original: serializeTableFile(changed) };
    expect(writeTable(prepareTable(changed), shape, rows, later)).toBe(changed);
    expect(writeTable(prepareTable(changed), shape, rows, context)).toBe(changed);
  });

  it.each([
    ["America/Los_Angeles", "2026-12-26T02:10:00Z", "2026-12-25"],
    ["Asia/Tokyo", "2026-12-25T23:00:00Z", "2026-12-26"],
  ])("dates a change by the day in %s, not in UTC", (zone, now, day) => {
    vi.stubEnv("TZ", zone);
    onTestFinished(() => void vi.unstubAllEnvs());
    const table = { ...shots(), metadata: [] };
    const added = addRow(prepareTable(table), { shot: "C" }, { ...context, now: new Date(now) });
    expect(added.metadata).toEqual([
      { key: "created", values: [day] },
      { key: "modified", values: [day] },
    ]);
  });

  it("round-trips columns named like object properties without filling omitted cells from the prototype", () => {
    const table = shots();
    table.columns.push(
      { type: "text", id: "constructor", label: "Constructor" },
      { type: "text", id: "__proto__", label: "Proto" },
    );
    const added = addRow(prepareTable(table), { shot: "C", ["__proto__"]: "value" }, context);
    const saved = parseTableFile(serializeTableFile(added));
    assert.isDefined(saved);
    expect(saved.rows[2].values).toEqual({
      shot: "C",
      frame: "",
      ready: "false",
      constructor: "",
      ["__proto__"]: "value",
    });
  });

  it("refuses unknown fields, invalid shapes and changes to a newer format", () => {
    const table = shots();
    const prepared = prepareTable(table);
    const shape = tableShapeOf(table);
    expect(() => addRow(prepared, { missing: "value" }, context)).toThrow(RefusedTableChange);
    expect(() => writeTable(prepared, shape, [{ missing: "value" }], context)).toThrow(RefusedTableChange);
    expect(() => writeTable(prepared, { columns: [] }, [], context)).toThrow(RefusedTableChange);
    const newer = prepareTable({ ...table, version: "2.0" });
    expect(() => addRow(newer, {}, context)).toThrow(RefusedTableChange);
    expect(() => updateRow(newer, { match: { shot: "A" }, values: { ready: "true" } }, context)).toThrow(
      RefusedTableChange,
    );
    expect(() => writeTable(newer, shape, [], context)).toThrow(RefusedTableChange);
  });
});
