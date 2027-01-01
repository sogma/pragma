// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CurvePresetsResponse } from "../../../src/protocol/api.ts";
import { fetchCurvePresets, saveCurvePreset } from "../../../web/core/apiClient.ts";
import { createCurvePresetPicker } from "../../../web/services/curvePresetPicker.ts";
import type { DialogService } from "../../../web/services/dialog.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";

vi.mock("../../../web/core/apiClient.ts", () => ({ fetchCurvePresets: vi.fn(), saveCurvePreset: vi.fn() }));

const personal = { name: "Warm", settings: "r(0 10, 255 255)" };
const pragma = { name: "Cool", settings: "b(0 20, 255 255)" };
const presets = { personal: [personal], pragma: [pragma] };

function picker(list: CurvePresetsResponse = presets) {
  vi.mocked(fetchCurvePresets).mockResolvedValue(list);
  const menus = fakeContextMenu();
  const confirm = vi.fn<DialogService["confirm"]>();
  const prompt = vi.fn<DialogService["prompt"]>();
  const { button, show } = createCurvePresetPicker({
    menus,
    announce: vi.fn(),
    dialog: () => ({ confirm, prompt }),
  });
  const target = { editable: true, curves: {}, preview: vi.fn(), pick: vi.fn() };
  document.body.append(button);
  show(target);
  return { button, show, target, menus, confirm, prompt };
}

afterEach(() => {
  vi.resetAllMocks();
  document.body.replaceChildren();
});

describe("Curves preset picker", () => {
  it("lists each collection alphabetically with Personal first and searches both", async () => {
    const { button, menus, target } = picker({
      personal: [personal, { ...personal, name: "soft" }],
      pragma: [pragma, { ...pragma, name: "Amber" }],
    });
    button.click();
    await vi.waitFor(() => expect(menus.isOpen(button)).toBe(true));
    expect(menus.labels()).toEqual(["Custom", "Personal", "soft", "Warm", "Pragma", "Amber", "Cool"]);
    expect(menus.rows()[0].trailingAction).toMatchObject({
      label: "Save preset…",
      glyph: "var(--icon-circle-plus-outline)",
    });
    expect(menus.labels("COOL")).toEqual(["Pragma", "Cool"]);
    expect(menus.labels("warm")).toEqual(["Personal", "Warm"]);
    menus.pick("Custom");
    expect(target.pick).toHaveBeenCalledWith(undefined);
  });

  it.each([
    { personalCount: 2, pragmaCount: 8, grouped: false },
    { personalCount: 3, pragmaCount: 8, grouped: true },
    { personalCount: 0, pragmaCount: 11, grouped: false },
  ])(
    "counts only presets with $personalCount personal and $pragmaCount built-in",
    async ({ personalCount, pragmaCount, grouped }) => {
      const { button, menus } = picker({
        personal: Array.from({ length: personalCount }, (_, i) => ({ ...personal, name: `Warm ${i}` })).reverse(),
        pragma: Array.from({ length: pragmaCount }, (_, i) => ({ ...pragma, name: `Cool ${i}` })).reverse(),
      });
      button.click();
      await vi.waitFor(() => expect(menus.isOpen(button)).toBe(true));
      expect(menus.rows()[0]).toMatchObject({ label: "Custom", trailingAction: { label: "Save preset…" } });
      expect(menus.rows().some((row) => row.submenu)).toBe(grouped);
      if (grouped) {
        expect(menus.labels()).toEqual(["Custom", "Personal", "Pragma"]);
        expect(menus.rows()[1].submenu).toHaveProperty("0.label", "Warm 0");
        expect(menus.rows()[2].submenu).toHaveProperty("0.label", "Cool 0");
      } else expect(menus.labels()).toContain("Cool 0");
      expect(menus.labels("Cool").slice(0, 4)).toEqual(["Pragma", "Cool 0", "Cool 1", "Cool 2"]);
      expect(menus.labels("0")).toEqual(
        personalCount ? ["Personal", "Warm 0", "Pragma", "Cool 0"] : ["Pragma", "Cool 0", "Cool 10"],
      );
    },
  );

  it("keeps Pragma available and blocks a save over a damaged collection", async () => {
    const { button, menus } = picker({ personal: [], pragma: [pragma], personalError: "Unreadable collection" });
    button.click();
    await vi.waitFor(() => expect(menus.isOpen(button)).toBe(true));
    expect(menus.labels()).toEqual(["Custom", "Pragma", "Cool", "Unreadable collection"]);
    expect(menus.rows()[0].trailingAction).toBeUndefined();
  });

  it("drops a late response when another curve takes the field and disables the picker for locked layers", async () => {
    const { button, menus, show, target } = picker();
    button.click();
    show({ ...target, curves: {} });
    await Promise.resolve();
    expect(menus.opened).toHaveLength(0);
    show({ ...target, editable: false });
    button.click();
    expect(fetchCurvePresets).toHaveBeenCalledTimes(1);
  });

  it("requires confirmation to update a Personal preset with a matching name", async () => {
    const { button, menus, confirm, prompt, target } = picker();
    confirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    prompt.mockImplementation(async ({ submit }) => {
      expect(await submit?.("Warm")).toContain("different name");
      expect(saveCurvePreset).not.toHaveBeenCalled();
      await submit?.("Warm");
      return "Warm";
    });
    button.click();
    await vi.waitFor(() => expect(menus.isOpen(button)).toBe(true));
    const save = menus.rows()[0].trailingAction;
    expect.assert(save);
    await save.run();
    expect(target.pick).toHaveBeenCalledExactlyOnceWith({
      name: "Warm",
      source: "personal",
      settings: "rgb(0 0, 255 255)",
    });
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(saveCurvePreset).toHaveBeenCalledWith({ name: "Warm", settings: "rgb(0 0, 255 255)", replace: true });
  });
});
