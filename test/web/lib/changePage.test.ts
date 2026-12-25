// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { createChangePage } from "../../../web/lib/changePage.ts";

it("updates the heading and diff in place, keeping the comparison control focused", () => {
  const action = document.createElement("button");
  const page = createChangePage("Copy before", () => undefined, action);
  document.body.replaceChildren(page.toolbar, page.element);
  const scope = document.createElement("button");
  page.setHeading("Writer", "Yesterday");
  page.show(scope);
  scope.focus();
  page.setHeading("Editor", "Today");
  page.body.replaceChildren("Changed");

  expect(document.activeElement).toBe(scope);
  expect(page.element.textContent).toBe("Editor·TodayChanged");
  expect(page.element.querySelector('.version-heading [aria-hidden="true"]')?.textContent).toBe("·");
  expect(page.body.previousElementSibling).toBe(scope);
  expect(page.copy.nextElementSibling).toBe(action);
  page.missing("Gone");
  expect(page.element.textContent).toBe("Gone");
  page.clear();
  expect(page.element.childElementCount).toBe(0);
});

it("reads the text at click time, including an empty file, and skips a missing change", () => {
  const writeText = vi.fn(async (_text: string) => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  let text: string | undefined;
  const page = createChangePage("Copy after", () => text, document.createElement("div"));
  expect(page.copy.getAttribute("aria-label")).toBe("Copy after");
  page.copy.click();
  text = "";
  page.copy.click();
  text = "Next";
  page.copy.click();
  expect(writeText.mock.calls).toEqual([[""], ["Next"]]);
});
