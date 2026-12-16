import { describe, expect, it } from "vitest";
import { groupInOrder } from "../../src/protocol/groupOrder.ts";
import { readSizes, readSizeTable, sizeTablePaths } from "../../src/protocol/sizePresets.ts";
import type { TableFile } from "../../src/protocol/types.ts";

const row = (values: Record<string, string>, index: number) => ({ id: `r_${String(index).padStart(8, "0")}`, values });

function table(columns: TableFile["columns"], rows: Record<string, string>[]): Pick<TableFile, "columns" | "rows"> {
  return { columns, rows: rows.map(row) };
}

describe("groupInOrder", () => {
  it("puts listed options first in their order, then other values in natural order, then the items with none", () => {
    const items = [
      { id: 1, key: "b" },
      { id: 2, key: "" },
      { id: 3, key: "a10" },
      { id: 4, key: "x" },
      { id: 5, key: "a2" },
      { id: 6, key: "" },
      { id: 7, key: "b" },
    ];
    const groups = groupInOrder(items, (item) => item.key, ["x", "b"]);
    expect(groups.map(({ value, items: held }) => [value, held.map((item) => item.id)])).toEqual([
      ["x", [4]],
      ["b", [1, 7]],
      ["a2", [5]],
      ["a10", [3]],
      ["", [2, 6]],
    ]);
  });

  it("orders by value alone with no options", () => {
    expect(groupInOrder(["Zebra", "", "apple"], (item) => item).map((group) => group.value)).toEqual([
      "apple",
      "Zebra",
      "",
    ]);
  });
});

describe("readSizeTable", () => {
  const COLUMNS: TableFile["columns"] = [
    { id: "name", type: "text", label: "Called" },
    { id: "group", type: "select", label: "Kind", options: ["Video", "Print"] },
    { id: "width", type: "integer", label: "W" },
    { id: "height", type: "integer", label: "H" },
    { id: "ppi", type: "integer", label: "Res" },
  ];

  it("groups the sizes in the select's order, a row with no group last, keeping row order within one", () => {
    const groups = readSizeTable(
      table(COLUMNS, [
        { name: "Card", group: "Print", width: "1050", height: "600", ppi: "300" },
        { name: "Loose", group: "", width: "50", height: "50" },
        { name: "HD", group: "Video", width: "1920", height: "1080" },
        { name: "Poster", group: "Print", width: "3600", height: "4800", ppi: "300" },
        { name: "Other", group: "Banners", width: "1500", height: "500" },
      ]),
    );
    expect(groups).toEqual([
      { name: "Video", sizes: [{ name: "HD", width: 1920, height: 1080 }] },
      {
        name: "Print",
        sizes: [
          { name: "Card", width: 1050, height: 600, ppi: 300 },
          { name: "Poster", width: 3600, height: 4800, ppi: 300 },
        ],
      },
      { name: "Banners", sizes: [{ name: "Other", width: 1500, height: 500 }] },
      { name: "", sizes: [{ name: "Loose", width: 50, height: 50 }] },
    ]);
  });

  it("skips a row without a whole width and height, names an unnamed one by its size, and drops a bad ppi", () => {
    const groups = readSizeTable(
      table(COLUMNS, [
        { name: "Zero", width: "0", height: "100" },
        { name: "Decimal", width: "10.5", height: "100" },
        { name: "Missing", width: "100" },
        { name: "  ", width: " 640 ", height: "480", ppi: "-3" },
      ]),
    );
    expect(groups).toEqual([{ name: "", sizes: [{ name: "640 × 480", width: 640, height: 480 }] }]);
  });

  it("holds nothing for a Table with no size columns", () => {
    expect(readSizeTable(table([{ id: "name", type: "text", label: "Name" }], [{ name: "A" }]))).toEqual([]);
  });
});

describe("readSizes", () => {
  const listing = [
    {
      name: "Film",
      path: "sizes/Film",
      type: "directory" as const,
      children: [
        { name: "Scope.table.html", path: "sizes/Film/Scope.table.html", type: "file" as const },
        { name: "notes.md", path: "sizes/Film/notes.md", type: "file" as const },
      ],
    },
    {
      name: "Empty",
      path: "sizes/Empty",
      type: "directory" as const,
      children: [{ name: "Blank.table.html", path: "sizes/Empty/Blank.table.html", type: "file" as const }],
    },
    { name: "Web.table.html", path: "sizes/Web.table.html", type: "file" as const },
  ];
  const groups = { name: "", sizes: [{ name: "One", width: 1, height: 1 }] };

  it("lists the Tables holding a size, and the folders holding one, in the listing's order", () => {
    expect(sizeTablePaths(listing)).toEqual([
      "sizes/Film/Scope.table.html",
      "sizes/Empty/Blank.table.html",
      "sizes/Web.table.html",
    ]);
    const read = readSizes(listing, (at) => (at === "sizes/Empty/Blank.table.html" ? [] : [groups]));
    expect(read).toEqual([
      {
        kind: "folder",
        name: "Film",
        path: "sizes/Film",
        entries: [{ kind: "table", name: "Scope.table.html", path: "sizes/Film/Scope.table.html", groups: [groups] }],
      },
      { kind: "table", name: "Web.table.html", path: "sizes/Web.table.html", groups: [groups] },
    ]);
  });
});
