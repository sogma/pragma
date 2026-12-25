// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createFoldSection } from "../../../web/lib/foldSection.ts";

it("opens and folds from its heading, keeping the state and hiding its action while folded", () => {
  let kept = false;
  const open = { get: () => kept, set: (next: boolean) => (kept = next) };
  const body = document.createElement("div");
  const action = document.createElement("button");
  const onToggle = vi.fn();
  const section = createFoldSection({ title: "Scopes", glyph: "levels", body, action, open, onToggle });
  const toggle = section.element.querySelector<HTMLButtonElement>("button");
  expect([body.hidden, action.hidden, toggle?.getAttribute("aria-expanded")]).toEqual([true, true, "false"]);
  toggle?.click();
  expect([kept, body.hidden, action.hidden, toggle?.getAttribute("aria-expanded")]).toEqual([
    true,
    false,
    false,
    "true",
  ]);
  expect(onToggle).toHaveBeenLastCalledWith(true);
  action.click();
  expect(kept).toBe(true);
  toggle?.click();
  expect(onToggle).toHaveBeenLastCalledWith(false);
  // Asked to open from outside, it does as a click would, once.
  section.setOpen(true);
  section.setOpen(true);
  expect([kept, body.hidden, toggle?.getAttribute("aria-expanded")]).toEqual([true, false, "true"]);
  expect(onToggle).toHaveBeenCalledTimes(3);
  // Its state changed from outside shows only once asked, and is no toggle.
  kept = false;
  expect(body.hidden).toBe(false);
  section.refresh();
  expect([body.hidden, toggle?.getAttribute("aria-expanded")]).toEqual([true, "false"]);
  expect(onToggle).toHaveBeenCalledTimes(3);
});
