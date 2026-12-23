// What the assistant may change in a Table, on its text alone.
import { assert, describe, expect, it } from "vitest";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import type { TableColumn, TableFile } from "../../src/protocol/types.ts";
import { checkTableChange } from "../../src/server/tableChange.ts";

const text = (id: string, label = id): TableColumn => ({ id, type: "text", label });
const shots: TableFile = {
  version: "1.0",
  name: "Shots",
  metadata: [{ key: "status", values: ["draft"] }],
  columns: [text("title", "Title"), text("lens", "Lens"), { id: "still", type: "media", label: "Still" }],
  rows: [
    { id: "r_1", values: { title: "Arrival", lens: "35", still: "old.png" } },
    { id: "r_2", values: { title: "Chase", lens: "85", still: "" } },
  ],
};
const before = serializeTableFile(shots);
const written = (change: (table: TableFile) => void, from = shots) => {
  const table = structuredClone(from);
  change(table);
  return serializeTableFile(table);
};
function taken(content: string, prior: string | null = before) {
  const checked = checkTableChange(content, prior ?? undefined);
  assert(!("problem" in checked), "problem" in checked ? checked.problem : "");
  const table = parseTableFile(checked.text);
  assert(table);
  return { ...checked, table };
}
const problem = (content: string, prior = before) => {
  const checked = checkTableChange(content, prior);
  return "problem" in checked ? checked.problem : undefined;
};

describe("a Table's columns", () => {
  it("can be added, renamed by heading, removed, moved and given another type, with every row in step", () => {
    const { table, named } = taken(
      written((next) => {
        next.columns = [
          { id: "still", type: "media", label: "Frame" },
          { id: "title", type: "text", label: "Shot" },
          { id: "take", type: "score", label: "Take", max: 3 },
        ];
        next.rows[0].values = { title: "Arrival", still: "old.png", take: "2" };
        next.layout = "cards";
        next.rowHeight = "3";
        next.card = [{ field: "title" }, { heading: "Look" }, { field: "still" }];
        next.smallCard = [{ title: true }];
      }),
    );
    expect(table.columns.map(({ id, label }) => [id, label])).toEqual([
      ["still", "Frame"],
      ["title", "Shot"],
      ["take", "Take"],
    ]);
    expect(table.rows[0].values).toEqual({ title: "Arrival", still: "old.png", take: "2" });
    expect(table).toMatchObject({ layout: "cards", rowHeight: "3", name: "Shots" });
    // The picture was there already, so it is nothing the change sets.
    expect(named).toEqual([]);
  });

  it("added at the end need no cells in the rows already there, which start empty", () => {
    const wanted = written((next) => {
      next.columns.push(
        { id: "done", type: "checkbox", label: "Done" },
        { id: "at", type: "datetime", label: "At", default: "now" },
      );
    });
    const short = wanted.replaceAll("<td></td><td></td></tr>", "</tr>");
    expect(short.match(/<td>/g)).toHaveLength(6);
    for (const row of taken(short).table.rows) expect(row.values).toMatchObject({ done: "false", at: "" });
  });

  it("start a new row's missing cells as the Table's own Add Row does", () => {
    const wanted = written((next) => {
      next.columns.push({ id: "at", type: "datetime", label: "At", default: "now" });
      next.rows.push({ values: { title: "Farewell" } });
    });
    const added = taken(wanted.replaceAll("<td></td></tr>", "</tr>")).table.rows[2];
    expect(added.id).toMatch(/^r_[0-9a-f]{8}$/);
    expect(added.values.at).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it.each([
    ["added in the middle", (columns: TableColumn[]) => columns.splice(1, 0, text("scene", "Scene"))],
    ["removed", (columns: TableColumn[]) => columns.splice(1, 1)],
    ["swapped", (columns: TableColumn[]) => columns.push(...columns.splice(0, 1))],
    ["removed as another is added", (columns: TableColumn[]) => columns.splice(1, 1) && columns.push(text("scene"))],
  ])("are refused when %s over cells left as they were", (_how, change) => {
    const next = structuredClone(shots);
    change(next.columns);
    const [, head] = /<tr>\n([\s\S]*?) {6}<\/tr>\n {4}<\/thead>/.exec(serializeTableFile(next)) ?? [];
    const moved = before.replace(/(<tr>\n)[\s\S]*?( {6}<\/tr>\n {4}<\/thead>)/, `$1${head}$2`);
    expect(moved).not.toBe(before);
    expect(problem(moved)).toMatch(/exact format|didn't, so each value/);
  });

  it("keep their ids, by which Flows know them", () => {
    for (const label of ["Lens", "Focal length"]) {
      const renamed = written((next) => {
        next.columns[1] = text("focal", label);
        for (const row of next.rows) row.values.focal = row.values.lens;
      });
      expect(problem(renamed)).toContain("Keep the `lens` column's `data-field`");
    }
  });

  it("need an id each, a type Pragma has, and cards that name one of them", () => {
    const refused = (change: (table: TableFile) => void) => problem(written(change));
    expect(refused((next) => next.columns.push(text("title", "Again")))).toContain("a `data-field` of its own");
    expect(refused((next) => next.columns.push(text(" ", "Blank")))).toContain("a `data-field` of its own");
    expect(refused((next) => next.columns.push({ ...text("mood"), unknownType: "mood" }))).toContain(
      "a type or an attribute Pragma doesn't know",
    );
    expect(
      refused((next) => {
        next.card = [{ field: "gone" }];
      }),
    ).toContain("names a column it doesn't have");
    expect(
      refused((next) => {
        next.columns = [];
        next.rows = [];
      }),
    ).toContain("at least one column");
  });
});

describe("what stays the user's in a Table already there", () => {
  it.each<[string, (table: TableFile) => void]>([
    ["title", (next) => Object.assign(next, { name: "Scenes" })],
    ["metadata", (next) => Object.assign(next, { metadata: [] })],
  ])("is its %s", (_what, change) => {
    expect(problem(written(change))).toContain("title, metadata and format version");
  });

  it("is the whole of one from another version, or written some other way", () => {
    for (const [old, why] of [
      [before.replace('version="1.0"', 'version="2.0"'), 'format version is "2.0"'],
      [before.replace('data-type="text"', 'data-type="mood"'), "doesn't know"],
      [before.replace("  <table", "<table"), "isn't written the way Pragma writes one"],
      [before.replace('data-format="table"', ""), "can't read it"],
    ]) {
      const said = problem(old, old);
      expect(said).toContain(why);
      expect(said).toContain("Tell the user");
    }
  });

  it("is each row's id, and a row without one never gains one", () => {
    const unnamed = structuredClone(shots);
    for (const row of unnamed.rows) delete row.id;
    const prior = serializeTableFile(unnamed);
    const { table } = taken(
      written((next) => {
        next.rows[0].values.still = "new.png";
        next.rows[1].values.lens = "50";
        next.rows.push({ values: { title: "Farewell", lens: "", still: "" } });
      }, unnamed),
      prior,
    );
    expect(table.rows.map(({ id }) => !!id)).toEqual([false, false, true]);
  });
});

describe("the paths a change sets", () => {
  it("are the cells, drop folders and links that are new, each said where", () => {
    const { named } = taken(
      written((next) => {
        next.columns[2].mediaFolder = "Stills";
        next.columns.push({ id: "clip", type: "path", label: "Clip" });
        next.rows[0].values.clip = "Clips/";
        next.rows[1].values.still = "new.png";
        next.rows.push({ values: { title: "Farewell", still: "old.png" } });
        next.links = ["Shot.flow.html"];
      }),
    );
    expect(named).toEqual([
      { value: "Clips/", where: 'Row 1, column "clip"', wants: "entry" },
      { value: "new.png", where: 'Row 2, column "still"', wants: "media" },
      { value: "old.png", where: 'Row 3, column "still"', wants: "media" },
      { value: "Stills", where: `Column "still"'s data-media-folder`, wants: "folder" },
      { value: "Shot.flow.html", where: "The Table's links", wants: "flow" },
    ]);
  });

  it("are every one in a new Table, which may bring its title and metadata", () => {
    const { named, table } = taken(before, null);
    expect(named).toEqual([{ value: "old.png", where: 'Row 1, column "still"', wants: "media" }]);
    expect(table).toMatchObject({ name: "Shots", metadata: [{ key: "status", values: ["draft"] }] });
    // A blank file is a Table nobody has begun.
    expect(taken(before, "").table.name).toBe("Shots");
  });
});
