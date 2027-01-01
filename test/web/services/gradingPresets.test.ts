// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_GRADING } from "../../../src/protocol/colorGrading.ts";
import type { DialogService } from "../../../web/services/dialog.ts";
import { createGradingPresets } from "../../../web/services/gradingPresets.ts";
import { gradingPresets } from "../../../web/services/settings.ts";

afterEach(() => gradingPresets.set(""));

it("keeps a saved grade when replacement is declined and reserves Pragma names", async () => {
  const next = { ...DEFAULT_GRADING, black: 0.014, temperature: 19 };
  let value = "  Morning  ";
  let error: unknown;
  const confirm = vi.fn<DialogService["confirm"]>().mockResolvedValue(false);
  const presets = createGradingPresets(() => ({
    confirm,
    async prompt({ validate, submit }) {
      error = validate?.(value) ?? (await submit?.(value));
      return error ? null : value;
    },
  }));
  expect(await presets.save({ ...next, preview: "global" })).toBe("Morning");
  expect(error).toBeUndefined();
  for (value of ["morning", "AMBER", " ", "a\nb"]) {
    expect(await presets.save(DEFAULT_GRADING)).toBeUndefined();
    expect(error).toBeTruthy();
  }
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ message: expect.stringContaining("Morning") }),
  );
  expect(presets.list()).toEqual([{ name: "Morning", grading: next }]);
});

it("prefills a Personal name and replaces only the confirmed grade, keeping other saves", async () => {
  const original = { name: "Café", settings: "neutral" };
  gradingPresets.set(JSON.stringify([original]));
  const presets = createGradingPresets(() => ({
    async prompt({ value, submit }) {
      expect(value).toBe("Café");
      const name = "  CAFE\u0301  ";
      expect(await submit?.(name)).toBeUndefined();
      return name;
    },
    async confirm({ message }) {
      expect(message).toContain("Café");
      gradingPresets.set(JSON.stringify([{ name: "Other", settings: "neutral" }, original]));
      return true;
    },
  }));
  const next = { ...DEFAULT_GRADING, temperature: -15 };
  expect(await presets.save(next, "Café")).toBe("CAFE\u0301");
  expect(presets.list()).toEqual([
    { name: "Other", grading: DEFAULT_GRADING },
    { name: "CAFE\u0301", grading: next },
  ]);
});

it("does not replace a grade changed while its confirmation is open", async () => {
  gradingPresets.set('[{"name":"Print","settings":"neutral"}]');
  const changed = '[{"name":"Print","settings":"color(3 0 0)"}]';
  const presets = createGradingPresets(() => ({
    async prompt({ submit }) {
      expect(await submit?.("Print")).toContain("changed");
      return null;
    },
    async confirm() {
      gradingPresets.set(changed);
      return true;
    },
  }));
  expect(await presets.save(DEFAULT_GRADING)).toBeUndefined();
  expect(gradingPresets.get()).toBe(changed);
});

it("does not erase unreadable saved presets when adding another", async () => {
  const raw = '[{"name":"Print","settings":"unknown"}]';
  gradingPresets.set(raw);
  const presets = createGradingPresets(() => ({
    confirm: vi.fn(),
    async prompt({ submit }) {
      expect(await submit?.("New")).toBe("Your saved presets could not be read.");
      return null;
    },
  }));
  expect(presets.list()).toBeUndefined();
  await presets.save(DEFAULT_GRADING);
  expect(gradingPresets.get()).toBe(raw);
});
