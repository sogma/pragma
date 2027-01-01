// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { DEFAULT_GRADING } from "../../../src/protocol/colorGrading.ts";
import { createGradingPresets } from "../../../web/services/gradingPresets.ts";
import { gradingPresets } from "../../../web/services/settings.ts";

afterEach(() => gradingPresets.set(""));

it("keeps a saved grade when a name collides with another preset or a built-in", async () => {
  const next = { ...DEFAULT_GRADING, black: 0.014, temperature: 19 };
  let value = "  Morning  ";
  let error: unknown;
  const presets = createGradingPresets(() => ({
    async prompt({ validate, submit }) {
      error = validate?.(value) ?? (await submit?.(value));
      return error ? null : value;
    },
  }));
  await presets.save({ ...next, preview: "global" });
  expect(error).toBeUndefined();
  for (value of ["morning", "Amber", " ", "a\nb"]) {
    await presets.save(DEFAULT_GRADING);
    expect(error).toBeTruthy();
  }
  expect(presets.list()).toEqual([{ name: "Morning", grading: next }]);
});

it("does not erase unreadable saved presets when adding another", async () => {
  const raw = '[{"name":"Print","settings":"unknown"}]';
  gradingPresets.set(raw);
  const presets = createGradingPresets(() => ({
    async prompt({ submit }) {
      expect(await submit?.("New")).toBe("Your saved presets could not be read.");
      return null;
    },
  }));
  expect(presets.list()).toEqual([]);
  await presets.save(DEFAULT_GRADING);
  expect(gradingPresets.get()).toBe(raw);
});
