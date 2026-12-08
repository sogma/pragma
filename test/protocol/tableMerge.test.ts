import { describe, expect, it } from "vitest";
import { mergeTableChange } from "../../src/protocol/tableMerge.ts";
import type { TableColumn, TableFile, TableRow } from "../../src/protocol/types.ts";

const column = (id: string, extra: Partial<TableColumn> = {}): TableColumn => ({
  id,
  type: "text",
  label: id,
  ...extra,
});

const STATUS = column("status", { type: "select", options: ["Draft", "Scheduled", "Shot"] });
const COLUMNS = [column("shot"), column("lens"), column("action"), STATUS];

const row = (id: string | undefined, shot: string, lens: string, action: string, status: string): TableRow => ({
  ...(id ? { id } : {}),
  values: { shot, lens, action, status },
});

// The comp's shot list.
const shot1A = row("r_1a", "1A", "35mm", "Mira steps out of the cab", "Draft");
const shot1B = row("r_1b", "1B", "50mm", "She looks up at the hotel", "Draft");
const shot2A = row("r_2a", "2A", "24mm", "Rain on the alley", "Scheduled");
const shot3A = row("r_3a", "3A", "85mm", "The doorman nods", "Shot");
const shot4A = row("r_4a", "4A", "50mm", "Mira at the bar", "Draft");
const shot4B = row("r_4b", "4B", "85mm", "The neon sign flickers off", "Scheduled");

const table = (rows: TableRow[], extra: Partial<TableFile> = {}): TableFile => ({
  version: "1.0",
  name: "Shot list",
  columns: COLUMNS,
  rows,
  ...extra,
});

const set = (each: TableRow, values: Record<string, string>): TableRow => ({
  ...each,
  values: { ...each.values, ...values },
});

const read = table([shot1A, shot1B, shot2A, shot3A, shot4A]);
// "Schedule the draft shots, add a close-up insert of the neon sign going
// off, and drop 2A."
const proposed = table([
  set(shot1A, { status: "Scheduled" }),
  set(shot1B, { status: "Scheduled" }),
  shot3A,
  set(shot4A, { status: "Scheduled" }),
  shot4B,
]);

const shots = (merged: TableFile) => merged.rows.map((each) => each.values.shot);
const byShot = (merged: TableFile, shot: string) => merged.rows.find((each) => each.values.shot === shot);

describe("mergeTableChange", () => {
  it("applies the whole change to a Table untouched since the read", () => {
    const { table: merged, changes, kept } = mergeTableChange(read, proposed, read);
    expect(shots(merged)).toEqual(["1A", "1B", "3A", "4A", "4B"]);
    expect(merged.rows.map((each) => each.values.status)).toEqual([
      "Scheduled",
      "Scheduled",
      "Shot",
      "Scheduled",
      "Scheduled",
    ]);
    expect(byShot(merged, "4B")?.id).toBe("r_4b");
    expect(changes).toEqual([
      { kind: "changed", row: merged.rows[0], cells: [{ column: "status", was: "Draft" }] },
      { kind: "changed", row: merged.rows[1], cells: [{ column: "status", was: "Draft" }] },
      { kind: "removed", row: shot2A },
      { kind: "changed", row: merged.rows[3], cells: [{ column: "status", was: "Draft" }] },
      { kind: "added", row: merged.rows[4] },
    ]);
    expect(kept).toEqual([]);
  });

  it("changes nothing when the change changes nothing, and keeps each row as it was", () => {
    const { table: merged, changes, kept } = mergeTableChange(read, read, read);
    expect(changes).toEqual([]);
    expect(kept).toEqual([]);
    merged.rows.forEach((each, index) => {
      expect(each).toBe(read.rows[index]);
    });
  });

  it("keeps the writer's value for a cell they changed since the read, and applies the rest", () => {
    const live = table([shot1A, set(shot1B, { status: "Shot" }), shot2A, shot3A, shot4A]);
    const { table: merged, changes, kept } = mergeTableChange(read, proposed, live);
    expect(byShot(merged, "1B")?.values.status).toBe("Shot");
    expect(byShot(merged, "1A")?.values.status).toBe("Scheduled");
    expect(byShot(merged, "4A")?.values.status).toBe("Scheduled");
    expect(kept).toEqual([
      { kind: "cell", row: byShot(merged, "1B"), column: "status", yours: "Shot", theirs: "Scheduled" },
    ]);
    expect(changes.map((change) => change.kind)).toEqual(["changed", "removed", "changed", "added"]);
  });

  it("keeps a row the change removes when the writer edited it since the read", () => {
    const reworded = set(shot2A, { action: "Rain on the empty alley" });
    const live = table([shot1A, shot1B, reworded, shot3A, shot4A]);
    const { table: merged, changes, kept } = mergeTableChange(read, proposed, live);
    expect(shots(merged)).toEqual(["1A", "1B", "2A", "3A", "4A", "4B"]);
    expect(byShot(merged, "2A")?.values.action).toBe("Rain on the empty alley");
    expect(kept).toEqual([{ kind: "row", row: byShot(merged, "2A") }]);
    expect(changes.some((change) => change.kind === "removed")).toBe(false);
  });

  it("leaves a row the writer removed removed, though the change changes it", () => {
    const live = table([shot1A, shot2A, shot3A, shot4A]);
    const { table: merged, kept } = mergeTableChange(read, proposed, live);
    expect(shots(merged)).toEqual(["1A", "3A", "4A", "4B"]);
    expect(kept).toEqual([{ kind: "gone", row: proposed.rows[1] }]);
  });

  it("puts an added row after the row it follows in the change", () => {
    const insert = row("r_1c", "1C", "35mm", "Her reflection in the glass", "Draft");
    const theirs = table([shot1A, shot1B, insert, shot2A, shot3A, shot4A]);
    const live = table([shot1A, shot1B, row("r_5a", "5A", "", "", "Draft"), shot2A, shot3A, shot4A]);
    const { table: merged } = mergeTableChange(read, theirs, live);
    expect(shots(merged)).toEqual(["1A", "1B", "1C", "5A", "2A", "3A", "4A"]);
  });

  it("puts an added row first when it follows none, and last when the one it follows is gone", () => {
    const first = row("r_0a", "0A", "", "Titles", "Draft");
    const after1B = row("r_1c", "1C", "", "Her reflection", "Draft");
    const theirs = table([first, shot1A, shot1B, after1B, shot2A, shot3A, shot4A]);
    const live = table([shot1A, shot2A, shot3A, shot4A]);
    const { table: merged } = mergeTableChange(read, theirs, live);
    expect(shots(merged)).toEqual(["0A", "1A", "2A", "3A", "4A", "1C"]);
  });

  it("takes the change's row order when the writer kept the read's", () => {
    const theirs = table([shot4A, shot3A, shot2A, shot1B, shot1A]);
    const { table: merged, changes, kept } = mergeTableChange(read, theirs, read);
    expect(shots(merged)).toEqual(["4A", "3A", "2A", "1B", "1A"]);
    expect(changes).toEqual([{ kind: "order" }]);
    expect(kept).toEqual([]);
  });

  it("puts a row only the writer has after the row it follows, in the change's order", () => {
    const theirs = table([shot4A, shot3A, shot2A, shot1B, shot1A, shot4B]);
    const live = table([shot1A, shot1B, row("r_5a", "5A", "", "", "Draft"), shot2A, shot3A, shot4A]);
    const { table: merged } = mergeTableChange(read, theirs, live);
    expect(shots(merged)).toEqual(["4A", "3A", "2A", "1B", "5A", "1A", "4B"]);
  });

  it("keeps the writer's row order when they reordered since the read", () => {
    const reordered = table([shot2A, shot1A, shot1B, shot3A, shot4A]);
    const untouched = mergeTableChange(read, proposed, reordered);
    expect(shots(untouched.table)).toEqual(["1A", "1B", "3A", "4A", "4B"]);
    expect(untouched.kept).toEqual([]);

    const sorted = mergeTableChange(read, table([shot4A, shot3A, shot2A, shot1B, shot1A]), reordered);
    expect(shots(sorted.table)).toEqual(["2A", "1A", "1B", "3A", "4A"]);
    expect(sorted.changes).toEqual([]);
    expect(sorted.kept).toEqual([{ kind: "order" }]);
  });

  it("gives an added row a fresh id when the writer used its id since for another row", () => {
    const theirs = table([...read.rows, shot4B]);
    const mine = row("r_4b", "4C", "", "Mine", "Draft");
    const { table: merged, changes } = mergeTableChange(read, theirs, table([...read.rows, mine]));
    expect(shots(merged)).toEqual(["1A", "1B", "2A", "3A", "4A", "4B", "4C"]);
    const added = byShot(merged, "4B");
    expect(added?.id).toMatch(/^r_[0-9a-f]{8}$/);
    expect(added?.id).not.toBe("r_4b");
    expect(changes).toEqual([{ kind: "added", row: added, proposedId: "r_4b" }]);
  });

  it("takes a row the writer added the same way since as there already", () => {
    const theirs = table([...read.rows, shot4B]);
    const live = table([...read.rows, { ...shot4B, values: { ...shot4B.values } }]);
    const { table: merged, changes } = mergeTableChange(read, theirs, live);
    expect(shots(merged)).toEqual(["1A", "1B", "2A", "3A", "4A", "4B"]);
    expect(changes).toEqual([]);
  });

  it("knows a row without an id by its cells, so one the change edits is removed and added", () => {
    const loose = row(undefined, "6A", "", "Wide of the street", "Draft");
    const base = table([...read.rows, loose]);
    const edited = { values: { ...loose.values, status: "Scheduled" } };
    const theirs = table([...read.rows, edited]);
    const { table: merged, changes } = mergeTableChange(base, theirs, base);
    expect(merged.rows.at(-1)?.values.status).toBe("Scheduled");
    expect(changes).toEqual([
      { kind: "removed", row: loose },
      { kind: "added", row: merged.rows.at(-1) },
    ]);

    const untouched = mergeTableChange(base, base, base);
    expect(untouched.changes).toEqual([]);
    expect(untouched.table.rows.at(-1)).toBe(loose);
  });

  it("knows a row whose id another row repeats by its cells", () => {
    const twin = row("r_1a", "1A", "35mm", "Mira steps out of the cab", "Draft");
    const base = table([shot1A, twin, shot2A]);
    const theirs = table([shot1A, twin, set(shot2A, { status: "Shot" })]);
    const { table: merged, changes } = mergeTableChange(base, theirs, base);
    expect(merged.rows.slice(0, 2)).toEqual([shot1A, twin]);
    expect(changes).toEqual([
      { kind: "changed", row: merged.rows[2], cells: [{ column: "status", was: "Scheduled" }] },
    ]);
  });
});

describe("mergeTableChange: columns", () => {
  const AUDIO = column("audio");
  const withAudio = (each: TableRow, audio: string): TableRow => {
    const { lens: _lens, ...values } = each.values;
    return { ...each, values: { shot: values.shot, action: values.action, audio, status: values.status } };
  };
  // The comp's Columns board: add Audio after Action, remove Lens.
  const theirs: TableFile = {
    ...read,
    columns: [column("shot"), column("action"), AUDIO, STATUS],
    rows: read.rows.map((each, index) => withAudio(each, ["Cab door", "Traffic", "Rain", "", "Bar murmur"][index])),
  };

  it("adds and removes columns, with no change listed per row", () => {
    const { table: merged, changes, kept } = mergeTableChange(read, theirs, read);
    expect(merged.columns.map((each) => each.id)).toEqual(["shot", "action", "audio", "status"]);
    expect(merged.rows[0].values).toEqual({
      shot: "1A",
      action: "Mira steps out of the cab",
      audio: "Cab door",
      status: "Draft",
    });
    expect(changes).toEqual([
      { kind: "column", column: "lens", change: "removed" },
      { kind: "column", column: "audio", change: "added" },
    ]);
    expect(kept).toEqual([]);
  });

  it("gives each merged row the live Table has as the live Table has it, with a removed column's cells", () => {
    const { table: merged, liveRows } = mergeTableChange(read, proposed, read);
    expect(merged.rows.map((each) => liveRows.get(each))).toEqual([shot1A, shot1B, shot3A, shot4A, undefined]);
    const columns = mergeTableChange(read, theirs, read);
    expect(liveRows.size).toBe(4);
    expect(columns.liveRows.get(columns.table.rows[0])?.values.lens).toBe("35mm");
  });

  it("gives a row the writer added since an empty cell in an added column", () => {
    const mine = row("r_9a", "9A", "24mm", "Mine", "Draft");
    const { table: merged } = mergeTableChange(read, theirs, table([...read.rows, mine]));
    expect(byShot(merged, "9A")?.values).toEqual({ shot: "9A", action: "Mine", audio: "", status: "Draft" });
  });

  it("keeps a column the change removes when the writer changed one of its cells since", () => {
    const live = table([shot1A, set(shot1B, { lens: "40mm" }), shot2A, shot3A, shot4A]);
    const { table: merged, kept } = mergeTableChange(read, theirs, live);
    expect(merged.columns.map((each) => each.id)).toEqual(["shot", "lens", "action", "audio", "status"]);
    expect(byShot(merged, "1B")?.values.lens).toBe("40mm");
    expect(kept).toEqual([{ kind: "column", column: "lens", yours: COLUMNS[1] }]);
  });

  it("takes a column's settings whole, and keeps the writer's when they changed them too", () => {
    const wider = { ...STATUS, options: ["Draft", "Scheduled", "Shot", "Cut"] };
    const theirSettings = { ...read, columns: [...COLUMNS.slice(0, 3), wider] };
    const taken = mergeTableChange(read, theirSettings, read);
    expect(taken.table.columns[3]).toEqual(wider);
    expect(taken.changes).toEqual([{ kind: "column", column: "status", change: "changed" }]);

    const mine = { ...STATUS, label: "State" };
    const live = { ...read, columns: [...COLUMNS.slice(0, 3), mine] };
    const kept = mergeTableChange(read, theirSettings, live);
    expect(kept.table.columns[3]).toBe(mine);
    expect(kept.kept).toEqual([{ kind: "column", column: "status", yours: mine, theirs: wider }]);
  });

  it("leaves a column the writer removed removed, though the change changes its cells", () => {
    const theirLens = table([set(shot1A, { lens: "28mm" }), shot1B, shot2A, shot3A, shot4A]);
    const live: TableFile = {
      ...read,
      columns: COLUMNS.filter((each) => each.id !== "lens"),
      rows: read.rows.map((each) => {
        const { lens: _lens, ...values } = each.values;
        return { ...each, values };
      }),
    };
    const { table: merged, changes, kept } = mergeTableChange(read, theirLens, live);
    expect(merged.columns.map((each) => each.id)).toEqual(["shot", "action", "status"]);
    expect(changes).toEqual([]);
    expect(kept).toEqual([{ kind: "column", column: "lens", theirs: COLUMNS[1] }]);
  });

  it("reads attribute names in any case as one setting", () => {
    const note = (name: string) => ({ ...STATUS, unknownAttributes: [[name, "x"]] as [string, string][] });
    const base = { ...read, columns: [...COLUMNS.slice(0, 3), note("data-note")] };
    const live = { ...read, columns: [...COLUMNS.slice(0, 3), note("data-Note")] };
    const wider = { ...note("data-note"), options: ["Draft", "Cut"] };
    const { table: merged, kept } = mergeTableChange(base, { ...base, columns: [...COLUMNS.slice(0, 3), wider] }, live);
    expect(merged.columns[3]).toBe(wider);
    expect(kept).toEqual([]);
  });

  it("merges the cells of a column both added the same way, keeping the writer's", () => {
    const added = (rows: TableRow[], audio: string[]): TableFile => ({
      ...read,
      columns: [...COLUMNS, AUDIO],
      rows: rows.map((each, index) => ({ ...each, values: { ...each.values, audio: audio[index] } })),
    });
    const theirs = added(read.rows, ["Cab door", "Traffic", "Rain", "Hum", "Bar murmur"]);
    const live = added(read.rows, ["", "Horns", "", "", ""]);
    const { table: merged, changes, kept } = mergeTableChange(read, theirs, live);
    expect(merged.rows.map((each) => each.values.audio)).toEqual(["Cab door", "Horns", "Rain", "Hum", "Bar murmur"]);
    expect(changes.filter((change) => change.kind === "changed")).toHaveLength(4);
    expect(kept).toEqual([{ kind: "cell", row: merged.rows[1], column: "audio", yours: "Horns", theirs: "Traffic" }]);
  });
});

describe("mergeTableChange: the Table's own values", () => {
  it("takes the layout, links and card as values, keeping the writer's where they changed them", () => {
    const theirs = { ...read, layout: "cards" as const, links: ["tools/shotcaller.flow.html"] };
    const live = { ...read, links: ["tools/mine.flow.html"] };
    const { table: merged, changes, kept } = mergeTableChange(read, theirs, live);
    expect(merged.layout).toBe("cards");
    expect(merged.links).toEqual(["tools/mine.flow.html"]);
    expect(changes).toEqual([{ kind: "table", field: "layout" }]);
    expect(kept).toEqual([
      { kind: "table", field: "links", yours: ["tools/mine.flow.html"], theirs: ["tools/shotcaller.flow.html"] },
    ]);
  });

  it("never takes the name, metadata or format version, which the pane saves from its own copy", () => {
    const theirs: TableFile = {
      ...read,
      version: "1.1",
      name: "Shots",
      metadata: [{ key: "description", values: ["Night shoot"] }],
    };
    const { table: merged, changes, kept } = mergeTableChange(read, theirs, read);
    expect(merged.version).toBe("1.0");
    expect(merged.name).toBe("Shot list");
    expect(merged.metadata).toBeUndefined();
    expect(changes).toEqual([]);
    expect(kept).toEqual([]);
  });
});
