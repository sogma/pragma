import { assert, describe, expect, it, vi } from "vitest";
import {
  type ClassRow,
  classMembers,
  emptyClass,
  parseClassFile,
  prepareClass,
  queryClass,
  selectClassView,
  serializeClassFile,
} from "../../src/protocol/classLibrary.ts";

const place = { scope: "project", folder: "project/shots" };
const shot = (name: string, properties: Record<string, unknown>, folder = "shots"): ClassRow => ({
  name: `${name}.md`,
  path: `project/${folder}/${name}.md`,
  title: name,
  kind: "note",
  size: 100,
  modified: "2026-01-01T00:00:00Z",
  folder,
  properties,
});

describe("the portable Class library", () => {
  it("keeps a blank definition distinct from a document that cannot be read as a Class", () => {
    expect(parseClassFile("  ")).toEqual(emptyClass());
    expect(parseClassFile('<html data-format="table"></html>')).toBeUndefined();
  });

  it("plans only the Class folders and keeps saved views independent of Flow queries", () => {
    const file = parseClassFile(`<html data-format="class"><body>
      <ul data-role="filter">
        <li data-property="file.folder" data-test="is">this.file.folder</li>
        <li data-property="scene" data-test="above">0</li>
      </ul>
      <table data-role="fields"><thead><tr><th data-field="scene">Scene</th><th data-field="draft">Draft</th></tr></thead></table>
      <ol data-role="views">
        <li data-name="Drafts" data-sort="scene" data-fields="draft,scene">
          <ul data-role="filter"><li data-property="draft" data-test="is">true</li></ul>
        </li>
      </ol>
    </body></html>`);
    assert.isDefined(file);
    const before = serializeClassFile(file);
    const plan = prepareClass(file, place);
    expect(plan.folders).toEqual([{ folder: "project/shots", subfolders: false }]);
    const first = shot("A", { scene: 1, draft: true });
    const second = shot("B", { scene: 2, draft: true });
    const ready = shot("C", { scene: 3, tags: ["ready"] });
    const records = Object.freeze([second, shot("zero", { scene: 0, omitted: true }), ready, first]);
    const view = selectClassView(plan, records);
    expect(view.total).toBe(3);
    expect(view.fields.map((field) => field.id)).toEqual(["draft", "scene"]);
    expect(view.rows).toEqual([first, second]);
    expect(queryClass(plan, records).paths).toEqual([second.path, ready.path, first.path]);
    const result = queryClass(plan, records, {
      filters: [{ property: "scene", test: "at-least", values: ["2"] }],
      sort: { property: "scene", order: "desc" },
      limit: 1,
    });
    expect(result.matched).toBe(2);
    expect(result.paths).toEqual([ready.path]);
    expect(result.fields.map((field) => field.id)).toEqual(["scene", "draft"]);
    expect(result.keys).toEqual([
      { key: "scene", list: false },
      { key: "draft", list: false },
      { key: "tags", list: true },
    ]);
    expect(serializeClassFile(file)).toBe(before);
  });

  it("deduplicates overlapping folders in natural name order and excludes other roots", () => {
    const plan = prepareClass(
      { ...emptyClass(), filter: [{ property: "file.folder", test: "within", values: ["shots", "shots/night"] }] },
      place,
    );
    const two = shot("Take 2", {}, "shots/night");
    const ten = shot("Take 10", {});
    const other = { ...two, path: "lib:archive/project/shots/night/Take 2.md" };
    expect(classMembers(plan, [ten, two, { ...two }, other])).toEqual([two, ten]);
    // As a folder lists its files: the extension counts only between equals.
    const [plain, copy] = [shot("Take", {}), shot("Take_2", {}, "shots/night")];
    expect(classMembers(plan, [copy, plain])).toEqual([plain, copy]);
    const library = prepareClass(emptyClass(), { folder: "lib:archive", scope: "lib:archive" });
    expect(classMembers(library, [two, other])).toEqual([other]);
  });

  it("reads only a record's own fields and preserves names shared with object prototypes", () => {
    const plan = prepareClass(emptyClass(), place);
    const rows = [shot("A", { ["__proto__"]: "label" }), shot("B", { constructor: "builder" })];
    const result = queryClass(plan, rows, { filters: [{ property: "constructor", test: "empty", values: [] }] });
    expect(result.paths).toEqual([rows[0].path]);
    expect(Object.entries(result.rows[0])).toContainEqual(["__proto__", "label"]);
  });

  it("uses each returned row's own types to resolve paths and leaves other text intact", () => {
    const plan = prepareClass(emptyClass(), place, [{ id: "frame", label: "Frame", type: "media" }]);
    const local = shot("local", { frame: "frame.png" });
    const foreign = shot("foreign", { frame: "label", source: "../file.md" }, "other");
    const untyped = { ...shot("untyped", { frame: "as written" }), types: [] };
    const typesFor = vi.fn((row: ClassRow) =>
      row === foreign ? [{ id: "source", label: "Source", type: "path" as const }] : undefined,
    );
    const result = queryClass(plan, [local, foreign, untyped, shot("extra", {})], { filters: [], limit: 3 }, typesFor);
    expect(result.rows).toMatchObject([
      { frame: "/project/shots/frame.png" },
      { frame: "label", source: "/project/file.md" },
      { frame: "as written" },
    ]);
    expect(typesFor.mock.calls).toEqual([[local], [foreign]]);
  });
});
