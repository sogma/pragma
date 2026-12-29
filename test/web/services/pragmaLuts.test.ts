// @vitest-environment jsdom
// The LUT files Pragma ships, as every LUT menu lists them and a viewer shows
// its picture through one: by its address, from Pragma's own file.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchLutRaw, postCopyLut } from "../../../web/core/apiClient.ts";
import { setPresets } from "../../../web/core/presets.ts";
import { lookBadge } from "../../../web/lib/mediaHud.ts";
import { type Look, NO_LOOK, readLook } from "../../../web/lib/videoLut.ts";
import type { CommandContext } from "../../../web/services/commands.ts";
import { createLookChoice } from "../../../web/services/looks.ts";
import { createLutPicker } from "../../../web/services/lutPicker.ts";
import { lutsMenuItem } from "../../../web/services/videoMenu.ts";
import { memorySetting, memoryViews } from "../support/editorLayout.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";
import {
  COPY,
  copyHeld,
  isChecked,
  PRAGMA_LUT_FILES,
  PRINT,
  pragmaLutsListed,
  printRow,
} from "../support/pragmaLuts.ts";

const CUBE = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchPragmaLuts: vi.fn(async () => PRAGMA_LUT_FILES),
  fetchLutRaw: vi.fn(async () => new Response(CUBE)),
  postCopyLut: vi.fn(),
}));

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

// A photo's Looks: what is kept for its context, and the row of Pragma's LUT.
function viewerLooks() {
  const held = memoryViews();
  const { submenu } = lutsMenuItem(held.views);
  const arg = { file: "stills/a.png", bookmark: "stills/a.png", context: "projects/film" };
  return {
    look: held.of("projects/film").look,
    print: () => printRow(typeof submenu === "function" ? submenu(context, arg) : []),
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => setPresets({ folders: [] }));

describe("the LUT files Pragma ships", () => {
  it("are asked for once, and a look kept from one shows when the list arrives", async () => {
    vi.resetModules();
    const { createLookChoice } = await import("../../../web/services/looks.ts");
    const { pragmaLuts, setPresets } = await import("../../../web/core/presets.ts");
    const { fetchPragmaLuts } = await import("../../../web/core/apiClient.ts");
    const look = createLookChoice(memorySetting<Look>({ lut: PRINT, on: true }));
    expect(look.get()).toEqual({ lut: PRINT, on: false });

    setPresets({ folders: [] });
    await vi.waitFor(() => expect(look.get()).toEqual({ lut: PRINT, on: true }));
    expect(look.missing?.()).toBe(false);
    setPresets({ folders: [] });
    expect(pragmaLuts()).toEqual(PRAGMA_LUT_FILES);
    expect(fetchPragmaLuts).toHaveBeenCalledOnce();
  });

  it("leave the space's LUTs and the two looks when they can't be listed", async () => {
    vi.resetModules();
    const { pragmaLuts, setPresets } = await import("../../../web/core/presets.ts");
    const { lutSources } = await import("../../../web/services/presetMenu.ts");
    const { fetchPragmaLuts } = await import("../../../web/core/apiClient.ts");
    vi.mocked(fetchPragmaLuts).mockRejectedValueOnce(new Error("offline"));
    expect(pragmaLuts()).toEqual([]);
    await vi.mocked(fetchPragmaLuts).mock.results[0].value.catch(() => undefined);
    // The space's copy of one among them, with no row of Pragma's to stand for it.
    setPresets(copyHeld());
    expect(lutSources().map(({ label, folders }) => [label, folders[0].rows.map((row) => row.label)])).toEqual([
      ["This space", ["Photo"]],
      ["Pragma", ["Panchromatic", "Orthochromatic"]],
    ]);
  });

  it("head Pragma's group of a LUT menu, in the folders they ship in, and are found by name or folder", async () => {
    await pragmaLutsListed();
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
    const menu = fakeContextMenu();
    const choice = { lut: "", preview: vi.fn(), cancel: vi.fn(), pick: vi.fn() };
    const { element } = createLutPicker(menu, { ...choice, written: (row) => row.path });
    element.click();
    expect(menu.labels()).toEqual([
      "None",
      "This space",
      "warm",
      "Pragma",
      "Photo",
      "Panchromatic",
      "Orthochromatic",
      "Manage Presets",
    ]);
    expect(printRow(menu.rows()).label).toBe("Print (warm)");
    for (const query of ["print", "photo"]) {
      expect(menu.rows(query).map((row) => [row.label, row.detail])).toEqual([["Print (warm)", "Pragma › Photo"]]);
    }
  });

  it("stand for the space's copy of one, which no menu lists as the space's", async () => {
    await pragmaLutsListed();
    setPresets(copyHeld());
    const menu = fakeContextMenu();
    const choice = { lut: COPY, preview: vi.fn(), cancel: vi.fn(), pick: vi.fn() };
    const { element } = createLutPicker(menu, { ...choice, written: (row) => row.path });
    element.click();
    expect(menu.labels()).toEqual(["None", "Pragma", "Photo", "Panchromatic", "Orthochromatic", "Manage Presets"]);
    expect(isChecked(printRow(menu.rows()))).toBe(true);
    expect(menu.rows("print").map((row) => [row.detail, isChecked(row)])).toEqual([["Pragma › Photo", true]]);

    // A LUT of the space's own in the same folder keeps its place there.
    menu.close();
    setPresets(copyHeld("warm.cube"));
    element.click();
    const flyouts = menu.rows().flatMap(({ submenu }) => (Array.isArray(submenu) ? [submenu] : []));
    expect(flyouts.map((rows) => rows.map((row) => [row.label, isChecked(row)]))).toEqual([
      [["warm", false]],
      [["Print (warm)", true]],
    ]);
  });

  it("are lit in a viewer whose look is the space's copy, and picked again turn it off", async () => {
    await pragmaLutsListed();
    setPresets(copyHeld());
    const { look, print } = viewerLooks();
    look.set({ lut: COPY, on: true });
    expect(isChecked(print())).toBe(true);
    print().run?.(context, undefined);
    expect(look.get()).toEqual({ lut: PRINT, on: false });
  });

  it("are tried and picked in a LUT field by their address", async () => {
    await pragmaLutsListed();
    const menu = fakeContextMenu();
    const choice = { lut: "", preview: vi.fn(), cancel: vi.fn(), pick: vi.fn() };
    const { element } = createLutPicker(menu, { ...choice, written: (row) => row.path });
    element.click();
    menu.rows("print")[0].preview?.show();
    expect(choice.preview).toHaveBeenCalledWith(PRINT);
    menu.pick("Print (warm)", "print");
    expect(choice.pick).toHaveBeenCalledWith(expect.objectContaining({ path: PRINT, label: "Print (warm)" }));
  });

  it("are kept as a viewer's look by their address, with nothing copied into the space", async () => {
    await pragmaLutsListed();
    const { look, print } = viewerLooks();
    print().run?.(context, undefined);
    expect(look.get()).toEqual({ lut: PRINT, on: true });
    expect(isChecked(print())).toBe(true);
    expect(postCopyLut).not.toHaveBeenCalled();
  });

  it("read back from where a viewer's look is kept, and are named by their file", async () => {
    await pragmaLutsListed();
    expect(readLook({ lut: PRINT, on: true })).toEqual({ lut: PRINT, on: true });
    expect(readLook({ lut: "pragma:luts/Photo/print.png", on: true })).toEqual(NO_LOOK);

    const look = createLookChoice(memorySetting<Look>({ lut: PRINT, on: true }));
    const { element } = lookBadge(look, vi.fn());
    expect(element.getAttribute("aria-label")).toBe("Print (warm) look");
    expect(look.cube(PRINT)).toBeUndefined();
    await vi.waitFor(() => expect(look.cube(PRINT)?.size).toBe(2));
    expect(vi.mocked(fetchLutRaw).mock.calls).toEqual([[PRINT]]);
  });
});
