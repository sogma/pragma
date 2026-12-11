// @vitest-environment jsdom
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseTableFile } from "../../src/protocol/tableFile.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { readTablePage } from "../../src/protocol/tableReader.ts";
import type { TableFile } from "../../src/protocol/types.ts";

const dirname = path.dirname(fileURLToPath(import.meta.url));
const fixture = path.resolve(dirname, "../../templates/space/projects/getting-started/writing-prompts.table.html");

const inPage = (html: string) => readTablePage(new DOMParser().parseFromString(html, "text/html"));

// A Table using every part of the format a reader takes in.
const everything: TableFile = {
  version: "1.2",
  name: "Shots & takes",
  metadata: [
    { key: "description", values: ["Night <shoot>"] },
    { key: "due", values: ["2026-12-09 21:00"], attributes: [["data-type", "datetime"]] },
    {
      key: "crew",
      values: ["Ana", "Bo"],
      attributes: [
        ["data-type", "select"],
        ["data-options", "Ana,Bo,Cy"],
      ],
    },
  ],
  columns: [
    { id: "shot", type: "text", label: "Shot" },
    { id: "status", type: "select", label: "Status", options: ["Draft", "Shot"] },
    { id: "frame", type: "media", label: "Frame", mediaFolder: "frames", showName: true },
    { id: "logged", type: "datetime", label: "Logged", default: "now" },
    { id: "rating", type: "score", label: "Rating", max: 3, reject: true },
    {
      id: "rig",
      type: "text",
      label: "Rig",
      unknownType: "gear",
      unknownAttributes: [
        ["data-note", "a & b"],
        ["data-flag", ""],
      ],
    },
  ],
  rows: [
    { id: "r_1a", values: { shot: "1A", status: "Draft", frame: "frames/1a.png", logged: "", rating: "2", rig: "" } },
    { values: { shot: "1B <close>", status: "Shot", frame: "", logged: "", rating: "-1", rig: "Dolly & track" } },
    { id: "r_1a", values: { shot: "1A again", status: "", frame: "", logged: "", rating: "", rig: "" } },
  ],
  layout: "cards",
  rowHeight: "all",
  card: [{ heading: "Take" }, { field: "shot", columns: 2 }, { field: "status", rows: 1 }],
  smallCard: [{ title: true, columns: 2 }, { field: "frame" }],
  links: ["tools/shotcaller.flow.html"],
};

describe("readTablePage", () => {
  it("reads the template's Table in a page as the server reads it", async () => {
    const html = await readFile(fixture, "utf8");
    expect(inPage(html)).toEqual(parseTableFile(html));
  });

  it("reads every part of the format in a page as the server reads it", () => {
    const html = serializeTableFile(everything);
    expect(parseTableFile(html)).toEqual(everything);
    expect(inPage(html)).toEqual(everything);
  });

  it("reads markup written by hand in a page as the server reads it", () => {
    const html = `<!DOCTYPE html>
<html data-format="table">
<head><title>  Loose  </title></head>
<body>
  <dl data-role="metadata"><dt>owner</dt><dt>editor</dt><dd>Ana</dd><dd></dd><dt>owner</dt><dd>Bo</dd></dl>
  <table data-role="data" data-layout="list">
    <thead><tr><th data-field="a">A</th><th data-field="b" data-type="checkbox">B</th></tr></thead>
    <tbody>
      <tr data-id="r_1"><td> one </td></tr>
      <tr><td>two &amp; more</td><td>true</td><td>extra</td></tr>
    </tbody>
  </table>
  <ol data-role="card"><li data-field=" a "></li><li></li><li data-heading=" Notes "></li><li data-columns="0" data-field="b"></li></ol>
  <ul data-role="links"><li> tools/a.flow.html </li><li></li></ul>
</body>
</html>`;
    expect(inPage(html)).toEqual(parseTableFile(html));
  });

  it("reads text that isn't a Table as none in a page, as the server does", () => {
    const html = '<!DOCTYPE html><html data-format="flow"><body></body></html>';
    expect(inPage(html)).toBeUndefined();
    expect(parseTableFile(html)).toBeUndefined();
  });
});
