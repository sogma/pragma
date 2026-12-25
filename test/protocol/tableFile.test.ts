import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "node-html-parser";
import { describe, expect, it } from "vitest";
import { parseClassFile } from "../../src/protocol/classFile.ts";
import { parseFlowFile } from "../../src/protocol/flowFile.ts";
import { metadataText } from "../../src/protocol/metadata.ts";
import { prepareTable } from "../../src/protocol/tableCompile.ts";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { metadataBlock, serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { readMetadataBlock } from "../../src/protocol/tableReader.ts";
import {
  formatDateTimeWithOffset,
  newTableRow,
  rowLines,
  type TableColumn,
  type TableFile,
} from "../../src/protocol/types.ts";
import { readTableFile } from "../../src/server/readTableFile.ts";
import { tempDir } from "../support/isolation.ts";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(dirname, "../../templates/space/projects/getting-started/writing-prompts.table.html");

// Conformance tests for the `.table.html` format itself (docs/protocol.md's
// Tables section), not for node-html-parser specifically — these assert on
// the read/serialize input/output contract, so they survive a parser swap.
describe(".table.html round-tripping", () => {
  it("is byte-stable: serializing an unchanged read reproduces the file exactly", async () => {
    const raw = await readFile(fixture, "utf8");
    const parsed = await readTableFile(fixture);
    expect(serializeTableFile(parsed)).toBe(raw);
  });

  it("parse(serialize(x)) is a fixed point for a freshly built table", async () => {
    const file: TableFile = {
      version: "1.0",
      name: "Round-trip test",
      metadata: [
        { key: "description", values: ['A table with special chars: <>&"'] },
        { key: "tags", values: ["studio", "reference"] },
        { key: "status", values: [] },
      ],
      columns: [{ id: "value", type: "text", label: "Prompt" }],
      rows: [{ values: { value: "First row" } }, { values: { value: 'Second <row> & "quoted"' } }],
    };

    const dir = tempDir("pragma-tablefile-test-");
    const filePath = path.join(dir, "roundtrip.table.html");
    const firstPass = serializeTableFile(file);
    await writeFile(filePath, firstPass, "utf8");

    const reparsed = await readTableFile(filePath);
    const secondPass = serializeTableFile(reparsed);

    // Not just "equal data" — literally the same bytes, matching the
    // format's own byte-stability guarantee (see tableHtml.ts).
    expect(secondPass).toBe(firstPass);
  });

  // The layout is what a reader opens in, carried as one attribute on the
  // data table and written only when it is not the list — a file that never
  // named one must not gain an attribute from being saved.
  it("round-trips the Flows a Table links, and writes no list without any", () => {
    const base: TableFile = {
      version: "1.0",
      columns: [{ id: "take", type: "text", label: "Take" }],
      rows: [{ values: { take: "one" } }],
    };
    const linked = serializeTableFile({ ...base, links: ["tools/clips.flow.html", "../other.flow.html"] });
    expect(linked).toContain(
      '<ul data-role="links">\n    <li>tools/clips.flow.html</li>\n    <li>../other.flow.html</li>\n  </ul>',
    );
    expect(parseTableFile(linked)?.links).toEqual(["tools/clips.flow.html", "../other.flow.html"]);
    expect(serializeTableFile({ ...base, links: [] })).toBe(serializeTableFile(base));
    expect(parseTableFile(serializeTableFile(base))?.links).toBeUndefined();
  });

  it("round-trips data-layout, and writes nothing for the list", async () => {
    const dir = tempDir("pragma-tablefile-layout-");
    const base: TableFile = {
      version: "1.0",
      columns: [{ id: "take", type: "text", label: "Take" }],
      rows: [{ values: { take: "one" } }],
    };
    const cards = path.join(dir, "cards.table.html");
    await writeFile(cards, serializeTableFile({ ...base, layout: "cards" }), "utf8");
    expect(await readFile(cards, "utf8")).toContain('<table data-role="data" data-layout="cards">');
    expect((await readTableFile(cards)).layout).toBe("cards");

    const list = path.join(dir, "list.table.html");
    await writeFile(list, serializeTableFile({ ...base, layout: "list" }), "utf8");
    expect(await readFile(list, "utf8")).toContain('<table data-role="data">');
    expect((await readTableFile(list)).layout).toBeUndefined();
    expect(serializeTableFile(await readTableFile(list))).toBe(serializeTableFile(base));
  });

  it("keeps data-row-height as written, and writes none where the file named none", () => {
    const base: TableFile = {
      version: "1.0",
      columns: [{ id: "take", type: "text", label: "Take" }],
      rows: [{ values: { take: "one" } }],
    };
    const cut = serializeTableFile({ ...base, layout: "cards", rowHeight: "4" });
    expect(cut).toContain('<table data-role="data" data-layout="cards" data-row-height="4">');
    expect(parseTableFile(cut)?.rowHeight).toBe("4");
    const unread = serializeTableFile({ ...base, rowHeight: "tall" });
    expect(serializeTableFile(parseTableFile(unread) as TableFile)).toBe(unread);
    expect(serializeTableFile(base)).toContain('<table data-role="data">');
    expect(parseTableFile(serializeTableFile(base))?.rowHeight).toBeUndefined();
  });

  it("reads a row height as a whole number of lines or all of them, and anything else as one", () => {
    expect(rowLines(undefined)).toBe(1);
    expect(rowLines("4")).toBe(4);
    expect(rowLines(" ALL ")).toBe("all");
    for (const unread of ["", "0", "-2", "2.5", "tall"]) expect(rowLines(unread)).toBe(1);
  });

  // A drop folder is written only when set, so a media column that never
  // named one saves byte-identical.
  it("round-trips data-media-folder, and writes nothing without one", async () => {
    const dir = tempDir("pragma-tablefile-media-");
    const file: TableFile = {
      version: "1.0",
      columns: [
        { id: "still", type: "media", label: "Still", mediaFolder: "lib:refs/shots" },
        { id: "take", type: "media", label: "Take" },
      ],
      rows: [],
    };
    const html = serializeTableFile(file);
    expect(html).toContain('<th data-field="still" data-type="media" data-media-folder="lib:refs/shots">Still</th>');
    expect(html).toContain('<th data-field="take" data-type="media">Take</th>');
    const filePath = path.join(dir, "media.table.html");
    await writeFile(filePath, html, "utf8");
    const reparsed = await readTableFile(filePath);
    expect(reparsed.columns.map((column) => column.mediaFolder)).toEqual(["lib:refs/shots", undefined]);
    expect(serializeTableFile(reparsed)).toBe(html);
  });

  // The default is a datetime's alone, and written only when set, so a
  // column that never asked for one saves byte-identical.
  it("round-trips a datetime's data-default, and reads it on no other type", () => {
    const file: TableFile = {
      version: "1.0",
      columns: [
        { id: "added", type: "datetime", label: "Added", default: "now" },
        { id: "due", type: "datetime", label: "Due" },
      ],
      rows: [{ values: { added: "2026-10-07T12:32:05Z", due: "" } }],
    };
    const html = serializeTableFile(file);
    expect(html).toContain('<th data-field="added" data-type="datetime" data-default="now">Added</th>');
    expect(html).toContain('<th data-field="due" data-type="datetime">Due</th>');
    const reparsed = parseTableFile(html);
    expect(reparsed?.columns.map((column) => column.default)).toEqual(["now", undefined]);
    expect(reparsed && serializeTableFile(reparsed)).toBe(html);

    const onText = html.replace('data-type="datetime" data-default="now"', 'data-type="text" data-default="now"');
    expect(parseTableFile(onText)?.columns[0].default).toBeUndefined();
  });

  // A media column hides its file names unless it says to show them, the
  // same in a Class's fields.
  it("round-trips a media column's data-show-name, and reads it on no other type", () => {
    const file: TableFile = {
      version: "1.0",
      columns: [
        { id: "still", type: "media", label: "Still", mediaFolder: "stills", showName: true },
        { id: "take", type: "media", label: "Take" },
      ],
      rows: [{ values: { still: "stills/a.png", take: "" } }],
    };
    const html = serializeTableFile(file);
    expect(html).toContain(
      '<th data-field="still" data-type="media" data-media-folder="stills" data-show-name>Still</th>',
    );
    expect(html).toContain('<th data-field="take" data-type="media">Take</th>');
    const reparsed = parseTableFile(html);
    expect(reparsed?.columns.map((column) => column.showName)).toEqual([true, undefined]);
    expect(reparsed && serializeTableFile(reparsed)).toBe(html);

    const onText = html.replace('data-type="media" data-media-folder="stills"', 'data-type="text"');
    expect(parseTableFile(onText)?.columns[0].showName).toBeUndefined();
  });

  // A max of 5 is the default the UI leaves out; one written by hand stays.
  it("round-trips a score's data-max and data-reject, and reads them on no other type", () => {
    const file: TableFile = {
      version: "1.0",
      columns: [
        { id: "rating", type: "score", label: "Rating", reject: true },
        { id: "craft", type: "score", label: "Craft", max: 10 },
      ],
      rows: [{ values: { rating: "-1", craft: "7" } }],
    };
    const html = serializeTableFile(file);
    expect(html).toContain('<th data-field="rating" data-type="score" data-reject>Rating</th>');
    expect(html).toContain('<th data-field="craft" data-type="score" data-max="10">Craft</th>');
    const reparsed = parseTableFile(html);
    expect(reparsed?.columns.map(({ max, reject }) => ({ max, reject }))).toEqual([
      { max: undefined, reject: true },
      { max: 10, reject: undefined },
    ]);
    expect(reparsed && serializeTableFile(reparsed)).toBe(html);

    const onInteger = parseTableFile(
      html.replace('data-type="score" data-max="10"', 'data-type="integer" data-max="10"'),
    );
    expect(onInteger?.columns[1].max).toBeUndefined();
    const tooHigh = parseTableFile(html.replace('data-max="10"', 'data-max="12"'));
    expect(tooHigh?.columns[1].max).toBeUndefined();
    expect(tooHigh && serializeTableFile(tooHigh)).toContain('data-type="score" data-max="12"');
  });

  // A later version's column survives this one's save: its type reads as
  // text meanwhile, and what its header says that this build doesn't read
  // is written back after what it does.
  it("keeps a type and attributes it doesn't read, and writes them back as found", () => {
    const blank = serializeTableFile({ version: "1.0", columns: [{ id: "a", type: "text", label: "A" }], rows: [] });
    const html = blank.replace(
      '<th data-field="a" data-type="text">A</th>',
      '<th data-field="a" data-type="stars" data-min="0" data-show-name data-note="a &amp; b">A</th>',
    );
    const read = parseTableFile(html);
    expect(read?.columns[0]).toMatchObject({ type: "text", unknownType: "stars" });
    expect(read?.columns[0].showName).toBeUndefined();
    expect(read && serializeTableFile(read)).toBe(html);
  });

  it("keeps the column JSON a Write Table node stores for a list property", () => {
    const column: TableColumn = {
      id: "tags",
      label: "Tags",
      type: "text",
      unknownAttributes: [["data-note", "labels"]],
      unknownType: "list",
    };
    const html = serializeTableFile({ version: "1.0", columns: [column], rows: [] });
    const read = parseTableFile(html);
    expect(JSON.stringify(read?.columns[0])).toBe(JSON.stringify(column));
    expect(read && serializeTableFile(read)).toBe(html);
  });

  it("writes an attribute it reads once, over one of that name it didn't", () => {
    const blank = serializeTableFile({
      version: "1.0",
      columns: [{ id: "due", type: "datetime", label: "Due" }],
      rows: [],
    });
    const read = parseTableFile(blank.replace('data-type="datetime"', 'data-type="datetime" data-default="later"'));
    expect(read?.columns[0].default).toBeUndefined();
    if (!read) throw new Error("unreadable");
    read.columns[0].default = "now";
    expect(serializeTableFile(read)).toContain('<th data-field="due" data-type="datetime" data-default="now">Due</th>');
  });

  // Written only once arranged, so a Table that never had a card saves
  // byte-identical; an emptied card stays an empty block, not none.
  it("round-trips a card block, and writes nothing without one", () => {
    const base: TableFile = {
      version: "1.0",
      columns: [
        { id: "frame", type: "media", label: "Frame" },
        { id: "shot", type: "text", label: "Shot" },
      ],
      rows: [{ values: { frame: "", shot: "12A" } }],
    };
    expect(serializeTableFile(base)).not.toContain('data-role="card"');
    const card = [{ field: "frame", columns: 3, rows: 3 }, { heading: "Story & notes" }, { field: "shot" }];
    const html = serializeTableFile({ ...base, card });
    expect(html).toContain(
      '  </table>\n\n  <ol data-role="card">\n    <li data-field="frame" data-columns="3" data-rows="3"></li>\n    <li data-heading="Story &amp; notes"></li>\n    <li data-field="shot"></li>\n  </ol>\n\n</body>',
    );
    const reparsed = parseTableFile(html);
    expect(reparsed?.card).toEqual(card);
    expect(serializeTableFile(reparsed as TableFile)).toBe(html);
    expect(parseTableFile(serializeTableFile({ ...base, card: [] }))?.card).toEqual([]);
  });

  it("round-trips a small card after the row card's block, its title tile included, and writes nothing without one", () => {
    const base: TableFile = { version: "1.0", columns: [{ id: "shot", type: "text", label: "Shot" }], rows: [] };
    expect(serializeTableFile(base)).not.toContain("small-card");
    const smallCard = [{ field: "frame", columns: 4, rows: 5 }, { title: true as const }, { heading: "Camera" }];
    const html = serializeTableFile({ ...base, card: [{ field: "shot" }], smallCard });
    expect(html).toContain(
      '  </ol>\n\n  <ol data-role="small-card">\n    <li data-field="frame" data-columns="4" data-rows="5"></li>\n    <li data-title></li>\n    <li data-heading="Camera"></li>\n  </ol>\n\n</body>',
    );
    const reparsed = parseTableFile(html);
    expect(reparsed?.smallCard).toEqual(smallCard);
    expect(reparsed?.card).toEqual([{ field: "shot" }]);
    expect(serializeTableFile(reparsed as TableFile)).toBe(html);
  });

  // Its own role keeps it from any reader taking the first card block for
  // the row card's.
  it("never reads a small card as the row card, and reads a title's spans", () => {
    const html = serializeTableFile({ version: "1.0", columns: [], rows: [] }).replace(
      "</body>",
      '<ol data-role="small-card"><li data-title data-columns="3" data-rows="0"></li><li data-field="lens" data-title></li></ol>\n</body>',
    );
    const read = parseTableFile(html);
    expect(read?.card).toBeUndefined();
    expect(read?.smallCard).toEqual([{ title: true, columns: 3 }, { field: "lens" }]);
  });

  it("reads a card's spans only as whole numbers from 1, and skips an item naming nothing", () => {
    const html = serializeTableFile({ version: "1.0", columns: [], rows: [] }).replace(
      "</body>",
      '<ol data-role="card"><li data-field="a" data-columns="0" data-rows="2.5"></li><li></li><li data-field="b" data-columns=" 2 "></li></ol>\n</body>',
    );
    expect(parseTableFile(html)?.card).toEqual([{ field: "a" }, { field: "b", columns: 2 }]);
  });

  it("reads the fixture's real rows", async () => {
    const parsed = await readTableFile(fixture);
    expect(parsed.columns.map((c) => c.id)).toEqual(["value"]);
    expect(parsed.rows.length).toBe(6);
    expect(parsed.rows[0]?.values.value).toBe("A locked door with no key");
  });
});

it("reads a missing or malformed file as empty for read-only callers", async () => {
  const file = path.join(tempDir("pragma-tablefile-read-"), "broken.table.html");
  expect(await readTableFile(file)).toMatchObject({ columns: [], rows: [] });
  await writeFile(file, "<html></html>", "utf8");
  expect(await readTableFile(file)).toMatchObject({ columns: [], rows: [] });
});

// The split a saving caller depends on: blank is a new table to fill in,
// unreadable is a file that an empty table saved back would erase.
describe("parseTableFile: blank versus unreadable", () => {
  it("reads blank text as an empty table", () => {
    expect(parseTableFile("  \n")).toMatchObject({ columns: [], rows: [] });
  });

  it("is undefined for non-blank text without a table root", async () => {
    const raw = await readFile(fixture, "utf8");
    expect(parseTableFile(raw)?.rows.length).toBe(6);
    expect(parseTableFile(raw.replace(' data-format="table"', ""))).toBeUndefined();
  });
});

// The block a Flow and Class share with a Table, read and written by one
// pair of functions so the kinds can't drift apart.
describe("the metadata block", () => {
  it("groups as HTML does: a key's values are the <dd>s after it, and a run of <dt>s shares them", () => {
    const root = parse(`<body><dl data-role="metadata">
      <dd>Before any key.</dd>
      <dt>description</dt><dd>First.</dd>
      <dt>tags</dt><dd>studio</dd><dd> </dd><dd>reference</dd>
      <dt>author</dt><dt>editor</dt><dd>Lina</dd>
      <dt>status</dt><dd></dd>
      <dt>description</dt><dd>Second.</dd>
      <dt> </dt><dd>No key.</dd>
    </dl></body>`);
    expect(readMetadataBlock(root)).toEqual([
      { key: "description", values: ["First."] },
      { key: "tags", values: ["studio", "reference"] },
      { key: "author", values: ["Lina"] },
      { key: "editor", values: ["Lina"] },
      { key: "status", values: [] },
    ]);
    expect(readMetadataBlock(parse("<body></body>"))).toEqual([]);
  });

  it("is read alike by a Table, a Flow and a Class", () => {
    const block = `<dl data-role="metadata"><dt>description</dt><dd>First.</dd><dt>tags</dt><dd>a</dd><dd>b</dd></dl>`;
    const document = (format: string) =>
      `<html data-format="${format}"><head><title>T</title></head><body>${block}</body></html>`;
    const expected = [
      { key: "description", values: ["First."] },
      { key: "tags", values: ["a", "b"] },
    ];
    expect(parseTableFile(document("table"))?.metadata).toEqual(expected);
    expect(parseFlowFile(document("flow"))?.metadata).toEqual(expected);
    expect(parseClassFile(document("class"))?.metadata).toEqual(expected);
    expect(metadataText(parseTableFile(document("table"))?.metadata, "description")).toBe("First.");
  });

  it("writes every entry in order, a line each, and the empty block with none", () => {
    expect(
      metadataBlock([
        { key: "description", values: ['A <b> & "c"'] },
        { key: "tags", values: ["a", "b"] },
        { key: "status", values: [] },
      ]),
    ).toBe(
      '  <dl data-role="metadata">\n' +
        "    <dt>description</dt><dd>A &lt;b&gt; &amp; &quot;c&quot;</dd>\n" +
        "    <dt>tags</dt><dd>a</dd><dd>b</dd>\n" +
        "    <dt>status</dt><dd></dd>\n" +
        "  </dl>",
    );
    expect(metadataBlock([])).toBe('  <dl data-role="metadata">\n  </dl>');
    expect(metadataBlock(undefined)).toBe('  <dl data-role="metadata">\n  </dl>');
  });

  // A key's type rides on its <dt>, read and written as a column's header.
  // A key's type is its context's, so a `<dt>`'s attributes are kept unread.
  it("writes a key's attributes back as read", () => {
    const block =
      '  <dl data-role="metadata">\n' +
      '    <dt data-type="score" data-reject>rating</dt><dd>-1</dd>\n' +
      '    <dt data-type="media" data-hint="x">cover</dt><dd>a.png</dd>\n' +
      '    <dt data-type="stars">mood</dt><dd>4</dd>\n' +
      "    <dt>description</dt><dd>Plain.</dd>\n" +
      "  </dl>";
    const read = readMetadataBlock(parse(`<body>${block}</body>`));
    expect(read[0].attributes).toEqual([
      ["data-type", "score"],
      ["data-reject", ""],
    ]);
    expect(read[1].attributes).toEqual([
      ["data-type", "media"],
      ["data-hint", "x"],
    ]);
    expect(read[3].attributes).toBeUndefined();
    expect(metadataBlock(read)).toBe(block);
  });
});

describe("a row's id", () => {
  // A copied line repeats an id, and is still written back as it was: the
  // repeat is what makes the id name neither row.
  it("is read and written back as written, a repeated one too", () => {
    const shot = (shotName: string, id?: string) => ({ ...(id ? { id } : {}), values: { shot: shotName } });
    const text = serializeTableFile({
      version: "1.0",
      name: "Shots",
      columns: [{ id: "shot", label: "Shot", type: "text" }],
      rows: [shot("12A", "r_0000000a"), shot("12B"), shot("13A", "r_0000000c"), shot("13A, copied", "r_0000000c")],
    });
    expect(text.match(/<tr[^>]*><td>/g)).toEqual([
      '<tr data-id="r_0000000a"><td>',
      "<tr><td>",
      '<tr data-id="r_0000000c"><td>',
      '<tr data-id="r_0000000c"><td>',
    ]);
    const table = parseTableFile(text);
    expect(table?.rows.map((row) => row.id)).toEqual(["r_0000000a", undefined, "r_0000000c", "r_0000000c"]);
    expect(table && serializeTableFile(table)).toBe(text);
    const prepared = table && prepareTable(table);
    expect(prepared?.rowIndexesById.get("r_0000000a")).toEqual([0]);
    expect(table?.rows[0].values.shot).toBe("12A");
    expect(prepared?.rowIdAt(0)).toBe("r_0000000a");
    expect(prepared?.rowIdAt(2)).toBeUndefined();
    expect(prepared?.rowIdAt(3)).toBeUndefined();
  });

  it("is r_ and eight hex digits for a new row, which no row of its Table has", () => {
    const table = { columns: [], rows: [{ id: "r_0000000a", values: {} }] };
    const ids = new Set(Array.from({ length: 50 }, () => newTableRow(table, {}, new Date()).id));
    expect([...ids].every((id) => /^r_[0-9a-f]{8}$/.test(id ?? ""))).toBe(true);
    expect(ids.has("r_0000000a")).toBe(false);
    expect(ids.size).toBe(50);
  });

  // The one way a host makes a row: what it's given, else a new row's start.
  it("comes with every new row, beside its given values and its starting ones", () => {
    const row = newTableRow(
      {
        columns: [
          { id: "shot", label: "Shot", type: "text" },
          { id: "size", label: "Size", type: "select", options: ["Wide", "Close"] },
          { id: "added", label: "Added", type: "datetime", default: "now" },
        ],
        rows: [],
      },
      { shot: "12A" },
      new Date("2026-11-30T12:32:05.250Z"),
    );
    expect(row).toEqual({
      id: expect.stringMatching(/^r_[0-9a-f]{8}$/),
      values: { shot: "12A", size: "Wide", added: formatDateTimeWithOffset(new Date("2026-11-30T12:32:05.250Z")) },
    });
  });
});
