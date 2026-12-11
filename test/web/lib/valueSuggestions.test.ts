// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachValueSuggestions, selectSuggestions, type ValueSuggestion } from "../../../web/lib/valueSuggestions.ts";

function setup(values: ValueSuggestion[], applied: string[] = []) {
  const input = document.createElement("input");
  document.body.appendChild(input);
  const onPick = vi.fn();
  const suggestions = attachValueSuggestions(input, {
    label: "status",
    values: () => values,
    applied: () => applied,
    onPick,
  });
  return { input, onPick, suggestions };
}

const rows = () => [...document.querySelectorAll<HTMLElement>(".value-suggestions [role=option]")];
const names = () => rows().map((row) => row.querySelector(".value-suggestion-name")?.textContent);

function type(input: HTMLInputElement, text: string): void {
  input.value = text;
  input.dispatchEvent(new Event("input"));
}

function press(input: HTMLInputElement, key: string): void {
  input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

afterEach(() => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.body.replaceChildren();
});

describe("value suggestions", () => {
  it("lists the values on focus, each in use with its count, leaving out those held", () => {
    const { input } = setup([{ value: "Draft", count: 3 }, { value: "Final" }, { value: "Cut", count: 1 }], ["Cut"]);
    input.focus();
    expect(names()).toEqual(["Draft", "Final"]);
    expect(rows().map((row) => row.querySelector(".count-badge")?.textContent ?? null)).toEqual(["3", null]);
  });

  it("highlights the first match only when it begins with the text", () => {
    const { input, suggestions } = setup([{ value: "Final cut" }, { value: "Draft" }]);
    input.focus();
    expect(suggestions.highlighted()).toBeUndefined();
    type(input, "fin");
    expect(suggestions.highlighted()).toBe("Final cut");
    // "cut" sits inside a value, so Enter takes the text.
    type(input, "cut");
    expect(names()).toEqual(["Final cut"]);
    expect(suggestions.highlighted()).toBeUndefined();
  });

  it("moves through the rows and the typed text with the arrows, and picks a row clicked", () => {
    const { input, onPick, suggestions } = setup([{ value: "Draft" }, { value: "Final" }]);
    input.focus();
    press(input, "ArrowDown");
    expect(suggestions.highlighted()).toBe("Draft");
    press(input, "ArrowUp");
    expect(suggestions.highlighted()).toBeUndefined();
    press(input, "ArrowUp");
    expect(suggestions.highlighted()).toBe("Final");
    rows()[0].dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    rows()[0].click();
    expect(onPick).toHaveBeenCalledWith("Draft");
  });
});

describe("selectSuggestions", () => {
  it("offers a Select's options in their order, then the values in use they leave out", () => {
    expect(
      selectSuggestions(
        ["Draft", "Final"],
        [
          { value: "Final", count: 4 },
          { value: "Wip", count: 2 },
          { value: "Abandoned", count: 1 },
        ],
      ),
    ).toEqual([
      { value: "Draft", count: undefined },
      { value: "Final", count: 4 },
      { value: "Abandoned", count: 1 },
      { value: "Wip", count: 2 },
    ]);
  });
});

describe("value suggestions on a field holding a value", () => {
  it("offers every value on focus, and narrows once something is typed", () => {
    const { input, suggestions } = setup([{ value: "Draft" }, { value: "Final" }]);
    input.value = "Draft";
    input.focus();
    expect(names()).toEqual(["Draft", "Final"]);
    expect(suggestions.highlighted()).toBeUndefined();
    type(input, "fi");
    expect(names()).toEqual(["Final"]);
  });
});

describe("value suggestions for a Select's own value", () => {
  it("checks the value and highlights it until something is typed", () => {
    const input = document.createElement("input");
    document.body.appendChild(input);
    const suggestions = attachValueSuggestions(input, {
      label: "status",
      values: () => [{ value: "Draft" }, { value: "Final", count: 2 }],
      current: () => "Final",
      onPick: vi.fn(),
    });
    input.value = "Final";
    input.focus();
    expect(suggestions.highlighted()).toBe("Final");
    expect(rows()[1].getAttribute("aria-checked")).toBe("true");
    expect(rows()[1].querySelector(".menu-item-check")).not.toBeNull();
    expect(rows()[0].hasAttribute("aria-checked")).toBe(false);
    type(input, "");
    expect(suggestions.highlighted()).toBeUndefined();
    type(input, "dr");
    expect(suggestions.highlighted()).toBe("Draft");
  });
});
