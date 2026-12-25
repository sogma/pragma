// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createSection, createSectionAction } from "../../../web/lib/section.ts";

function setup(action?: HTMLElement) {
  const open = {
    value: false,
    get: () => open.value,
    set: vi.fn((value: boolean) => {
      open.value = value;
    }),
  };
  const body = document.createElement("div");
  const onToggle = vi.fn((value: boolean) => ({ value, saved: open.get(), interactive: !body.inert }));
  const section = createSection({ title: "Recent", glyph: "clock", body, action, open, onToggle });
  function expectOpen(value: boolean) {
    expect(section.element.classList.contains("open")).toBe(value);
    expect(section.toggle.getAttribute("aria-expanded")).toBe(String(value));
    expect(body.inert).toBe(!value);
  }
  return { section, open, onToggle, expectOpen };
}

it("reads the saved state on creation and refresh without writing or reporting a change", () => {
  const { section, open, onToggle, expectOpen } = setup();
  expectOpen(false);
  open.value = true;
  section.refresh();
  expectOpen(true);
  expect(open.set).not.toHaveBeenCalled();
  expect(onToggle).not.toHaveBeenCalled();
});

it("saves and shows a change before reporting it, once per transition", () => {
  const { section, open, onToggle, expectOpen } = setup();
  section.toggle.click();
  expectOpen(true);
  section.setOpen(true);
  expect(onToggle).toHaveBeenCalledOnce();
  expect(onToggle).toHaveReturnedWith({ value: true, saved: true, interactive: true });
  section.setOpen(false);
  expectOpen(false);
  expect(open.set.mock.calls).toEqual([[true], [false]]);
  expect(onToggle).toHaveBeenCalledTimes(2);
  expect(onToggle).toHaveReturnedWith({ value: false, saved: false, interactive: false });
});

it("shows the action only when open and leaves clicks inside it to the action", () => {
  const action = document.createElement("button");
  const icon = document.createElement("span");
  action.append(icon);
  const { section, onToggle, expectOpen } = setup(action);
  expect(section.header.contains(action)).toBe(true);
  expect(action.hidden).toBe(true);
  section.toggle.click();
  expect(action.hidden).toBe(false);
  action.click();
  icon.click();
  expectOpen(true);
  expect(onToggle).toHaveBeenCalledOnce();
  section.toggle.click();
  expect(action.hidden).toBe(true);
});

it("makes a header action from a label and a glyph", () => {
  const run = vi.fn();
  const action = createSectionAction("Empty Trash", "trash", run);
  expect(action.getAttribute("aria-label")).toBe("Empty Trash");
  expect(action.classList.contains("icon-button")).toBe(true);
  expect(action.querySelector<HTMLElement>(".section-glyph")?.dataset.glyph).toBe("trash");
  action.click();
  expect(run).toHaveBeenCalledTimes(1);
});
