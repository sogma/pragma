// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openButtonIconPicker } from "../../../web/flow/buttonIconPicker.ts";
import { must } from "../../../web/lib/dom.ts";

function open(value?: string) {
  const anchor = document.body.appendChild(document.createElement("button"));
  const onPick = vi.fn();
  openButtonIconPicker({ anchor, value, automaticType: "replaceSelection", onPick });
  const panel = must('[role="dialog"]');
  const search = must<HTMLInputElement>('input[type="search"]', panel);
  const filter = (term: string) => {
    search.value = term;
    search.dispatchEvent(new Event("input"));
  };
  const key = (key: string) =>
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  return { panel, search, anchor, onPick, filter, key };
}

afterEach(() => {
  window.dispatchEvent(new Event("resize"));
  document.body.replaceChildren();
});

describe("Button icon picker", () => {
  it("finds an icon by action, moves it to Recent and clears it back to the inferred icon", () => {
    const first = open();
    expect(document.activeElement).toBe(first.search);
    expect(first.anchor.getAttribute("aria-expanded")).toBe("true");
    first.filter("TIGHTEN");
    must<HTMLButtonElement>('button[aria-label="Scissors"]', first.panel).click();
    expect(first.onPick).toHaveBeenCalledWith("scissors");
    expect(first.panel.isConnected).toBe(false);
    expect(document.activeElement).toBe(first.anchor);
    expect(first.anchor.getAttribute("aria-expanded")).toBe("false");

    const next = open("scissors");
    const chosen = must<HTMLElement>('[aria-label="Recent"] button[aria-pressed="true"]', next.panel);
    expect(chosen.getAttribute("aria-label")).toBe("Scissors");
    expect(chosen.style.getPropertyValue("--node-glyph")).toBe("var(--icon-scissors)");
    const automatic = must<HTMLButtonElement>(".button-icon-automatic", next.panel);
    expect(automatic.dataset.nodeType).toBe("replaceSelection");
    automatic.click();
    expect(next.onPick).toHaveBeenCalledWith(undefined);
  });

  it("picks a filtered result with Enter and leaves a search with no match open", () => {
    const { filter, key, onPick, panel } = open();
    filter("no such icon");
    key("Enter");
    expect(onPick).not.toHaveBeenCalled();
    expect(panel.textContent).toContain("No matching icons");
    filter("file check");
    key("Enter");
    expect(onPick).toHaveBeenCalledWith("file-check");
  });

  it("moves a single tab stop through the grid and returns to search with Up", () => {
    const { panel, key, search, onPick } = open();
    const choices = panel.querySelectorAll(".button-icon-list button");
    key("ArrowDown");
    expect(document.activeElement).toBe(choices[0]);
    key("ArrowRight");
    expect(document.activeElement).toBe(choices[1]);
    expect(panel.querySelectorAll('.button-icon-list [tabindex="0"]')).toHaveLength(1);
    key("ArrowLeft");
    key("ArrowUp");
    expect(document.activeElement).toBe(search);
    expect(onPick).not.toHaveBeenCalled();
  });
});
