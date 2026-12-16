import { afterEach, describe, expect, it } from "vitest";
import { setPresets } from "../../../web/core/presets.ts";
import type { MenuItem } from "../../../web/services/menus.ts";
import {
  countPresets,
  type PresetRow,
  pragmaSizeRows,
  presetMenuItems,
  presetSearch,
  presetSources,
  sizeDetail,
  sizeItems,
  sizeSearch,
} from "../../../web/services/presetMenu.ts";

const leaf = (row: PresetRow): MenuItem => ({ label: row.label, run: () => undefined });
const shown = (items: MenuItem[]) =>
  items.map((item) => [item.label, item.detail, item.submenu ? "flyout" : item.run ? "pick" : "heading"]);

const PRAGMA: PresetRow[] = [{ path: "panchromatic", label: "Panchromatic", icon: { glyph: "lut" }, pragma: true }];

afterEach(() => setPresets({ folders: [] }));

describe("the preset menu", () => {
  it("lists each source under its heading, in the file's order, Pragma's own last", () => {
    setPresets({
      folders: [
        {
          kind: "luts",
          written: "lib:film/",
          path: "lib:film",
          library: { id: "film", label: "Film Emulation" },
          luts: [
            {
              kind: "group",
              name: "Print",
              path: "lib:film/Print",
              entries: [{ kind: "lut", name: "2383.cube", path: "lib:film/Print/2383.cube" }],
            },
            { kind: "lut", name: "Bleach.cube", path: "lib:film/Bleach.cube" },
          ],
        },
        {
          kind: "luts",
          written: "looks/",
          path: "looks",
          luts: [{ kind: "lut", name: "warm.cube", path: "looks/warm.cube" }],
        },
        { kind: "luts", written: "gone/", path: "gone", missing: "folder" },
      ],
    });
    const sources = presetSources("luts", PRAGMA);
    expect(shown(presetMenuItems(sources, leaf))).toEqual([
      ["Film Emulation", undefined, "heading"],
      ["Print", undefined, "flyout"],
      ["Bleach", undefined, "pick"],
      ["This space", undefined, "heading"],
      ["looks", undefined, "flyout"],
      ["gone", "Missing", "heading"],
      ["Pragma", undefined, "heading"],
      ["Panchromatic", undefined, "pick"],
    ]);
    expect(countPresets(sources)).toBe(3);
    const items = presetMenuItems(sources, leaf);
    const setIn = items.filter((item) => item.className?.split(" ").includes("context-menu-indented"));
    expect(setIn.map((item) => item.label)).toEqual(["Print", "Bleach", "looks", "gone", "Panchromatic"]);
    expect((items[1].submenu as MenuItem[])[0].className).toBeUndefined();
  });

  it("searches every source, each match saying where it sits", () => {
    setPresets({
      folders: [
        {
          kind: "luts",
          written: "looks/",
          path: "looks",
          luts: [{ kind: "lut", name: "warm.cube", path: "looks/warm.cube" }],
        },
      ],
    });
    const matches = presetSearch(presetSources("luts", PRAGMA), "Search looks", leaf).filter("a");
    expect(matches.map((item) => [item.label, item.detail])).toEqual([
      ["warm", "This space › looks"],
      ["Panchromatic", "Pragma"],
    ]);
  });
});

describe("the size menu", () => {
  const pick = (size: { name: string }): MenuItem => ({ label: size.name, run: () => undefined });
  const PAPER = { name: "Paper", sizes: [{ name: "A4", width: 2480, height: 3508, ppi: 300 }] };
  const LOOSE = { name: "", sizes: [{ name: "Square", width: 1080, height: 1080 }] };

  it("says a size's pixels, then its ppi or its ratio", () => {
    expect(sizeDetail({ width: 2480, height: 3508, ppi: 300 })).toBe("2480 × 3508 @ 300 ppi");
    expect(sizeDetail({ width: 1080, height: 1350 })).toBe("1080 × 1350 · 4:5");
    expect(sizeDetail({ width: 2048, height: 858 })).toBe("2048 × 858 · 2.39:1");
  });

  it("lists a Table's groups under their headings, set in, and its sizes with no group after, under none", () => {
    expect(shown(sizeItems([PAPER, LOOSE], pick))).toEqual([
      ["Paper", undefined, "heading"],
      ["A4", "2480 × 3508 @ 300 ppi", "pick"],
      ["Square", "1080 × 1080 · 1:1", "pick"],
    ]);
    const [, a4, square] = sizeItems([PAPER, LOOSE], pick);
    expect(a4.className).toBe("context-menu-indented");
    expect(square.className).toBeUndefined();
  });

  it("lists the space's size Tables before Pragma's, and counts the space's", () => {
    setPresets({
      folders: [
        {
          kind: "sizes",
          written: "sizes/",
          path: "sizes",
          sizes: [{ kind: "table", name: "Print.table.html", path: "sizes/Print.table.html", groups: [PAPER] }],
        },
      ],
    });
    const pragma = pragmaSizeRows([
      { kind: "table", name: "Social media.table.html", path: "Social media.table.html", groups: [LOOSE] },
    ]);
    const sources = presetSources("sizes", pragma);
    const table = (row: PresetRow): MenuItem => ({ label: row.label, submenu: sizeItems(row.groups ?? [], pick) });
    expect(shown(presetMenuItems(sources, table))).toEqual([
      ["This space", undefined, "heading"],
      ["Print", undefined, "flyout"],
      ["Pragma", undefined, "heading"],
      ["Social media", undefined, "flyout"],
    ]);
    expect(countPresets(sources)).toBe(1);
    expect(sources[1].folders[0].rows[0]).toMatchObject({ icon: { glyph: "table" }, pragma: true });
  });

  it("searches every size, the matches under where they sit", () => {
    setPresets({
      folders: [
        {
          kind: "sizes",
          written: "sizes/",
          path: "sizes",
          sizes: [{ kind: "table", name: "Print.table.html", path: "sizes/Print.table.html", groups: [PAPER, LOOSE] }],
        },
      ],
    });
    const sources = presetSources("sizes");
    expect(shown(sizeSearch(sources, pick).filter("a4"))).toEqual([
      ["This space › Print › Paper", undefined, "heading"],
      ["A4", "2480 × 3508 @ 300 ppi", "pick"],
    ]);
    expect(shown(sizeSearch(sources, pick).filter("1:1"))).toEqual([
      ["This space › Print", undefined, "heading"],
      ["Square", "1080 × 1080 · 1:1", "pick"],
    ]);
  });
});
