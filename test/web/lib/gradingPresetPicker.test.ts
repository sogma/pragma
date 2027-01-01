// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  type ColorGrading,
  DEFAULT_GRADING,
  formatGrading,
  GRADING_PRESETS,
} from "../../../src/protocol/colorGrading.ts";
import { createGradingPresetPicker } from "../../../web/lib/gradingPresetPicker.ts";
import { fakeContextMenu } from "../support/fakeContextMenu.ts";

afterEach(() => document.body.replaceChildren());

const snow = { ...DEFAULT_GRADING, temperature: -18 };

function setup(grading = DEFAULT_GRADING) {
  const menus = fakeContextMenu();
  const personal = [{ name: "Snow", grading: snow }];
  const save = vi.fn(async (grading: ColorGrading) => {
    personal.push({ name: "Mine", grading });
    return "Mine";
  });
  const picker = createGradingPresetPicker({ menus, presets: { list: () => personal, save } });
  const target = { grading, editable: true, preview: vi.fn(), pick: vi.fn() };
  document.body.append(picker.reset, picker.button);
  picker.show(target);
  return { ...picker, menus, personal, save, target };
}

it("keeps Custom and its save button above the sorted Personal and Pragma grades", () => {
  const { button, reset, menus, target, personal } = setup();
  expect(button.ariaLabel).toBe("Color grading presets: Custom");
  expect(reset.disabled).toBe(true);
  personal.push({ name: "Bright", grading: { ...DEFAULT_GRADING, contrast: 1.15 } });
  button.click();
  expect(menus.labels()).toEqual([
    "Custom",
    "Personal",
    "Bright",
    "Snow",
    "Pragma",
    "Amber",
    "Blue hour",
    "Evergreen",
    "Neutral",
    "Rose dusk",
    "Teal & gold",
  ]);
  expect(menus.rows()[0].trailingAction?.label).toBe("Save preset…");
  expect(menus.labels("BrIGht")).toEqual(["Personal", "Bright"]);
  expect(menus.labels("BLUE")).toEqual(["Pragma", "Blue hour"]);
  menus.pick("Blue hour");
  const grade = GRADING_PRESETS.find(({ name }) => name === "Blue hour")?.grading;
  expect(target.pick).toHaveBeenCalledWith(expect.objectContaining({ name: "Blue hour", source: "pragma" }), grade);
});

it("keeps Pragma grades available but hides Save when Personal cannot be read", () => {
  const menus = fakeContextMenu();
  const picker = createGradingPresetPicker({ menus, presets: { list: () => undefined, save: vi.fn() } });
  document.body.append(picker.button);
  picker.show({ grading: snow, editable: true, preview: vi.fn(), pick: vi.fn() });
  picker.button.click();
  expect(menus.labels()).toContain("Your saved presets could not be read.");
  expect(menus.labels()).toContain("Blue hour");
  expect(menus.rows()[0].trailingAction).toBeUndefined();
});

it("keeps a saved name distinct from another with identical settings and lets Custom clear it", async () => {
  const { button, reset, menus, save, show, target } = setup(snow);
  expect(button.textContent).toBe("Snow");
  button.click();
  const action = menus.rows()[0].trailingAction;
  expect.assert(action);
  menus.close();
  await action.run();
  expect(save).toHaveBeenCalledWith(snow, "Snow");
  const selected = { name: "Mine", source: "personal", settings: formatGrading(snow) } as const;
  expect(target.pick).toHaveBeenCalledExactlyOnceWith(selected);
  show({ ...target, selected });
  expect(button.textContent).toBe("Mine");
  button.click();
  menus.pick("Custom");
  expect(target.pick).toHaveBeenLastCalledWith(undefined);
  show({ ...target, selected: null });
  expect(button.textContent).toBe("Custom");
  reset.click();
  expect(target.pick).toHaveBeenLastCalledWith(undefined, DEFAULT_GRADING);
});

it.each(["closed", "changed", "locked"])("ignores a late save when the target is %s", async (state) => {
  const { button, menus, show, target, dispose } = setup(snow);
  button.click();
  const action = menus.rows()[0].trailingAction;
  expect.assert(action);
  const saving = action.run();
  if (state === "closed") dispose();
  else if (state === "locked") show({ ...target, editable: false });
  else show({ ...target, grading: DEFAULT_GRADING });
  await saving;
  expect(target.pick).not.toHaveBeenCalled();
});
