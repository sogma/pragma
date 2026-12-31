// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { chooseItem } from "../../../web/flow/itemChoice.ts";
import { must } from "../../../web/lib/dom.ts";

const request = {
  prompt: "Choose a translation",
  options: ["99% match\nPrice: $125", "96% match\r\nPrice: $120\n<em>US$120</em>"],
  allowSkip: true,
};

afterEach(() => document.body.replaceChildren());

describe("chooseItem", () => {
  it("shows multiline options as text, and confirms only a picked item", async () => {
    const table = document.createElement("button");
    document.body.append(table);
    table.focus();
    const answer = chooseItem(document.body, request, new AbortController().signal);
    expect(document.activeElement).toBe(table);
    const group = must('[role="radiogroup"]');
    expect(document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(request.prompt);
    const apply = must<HTMLButtonElement>("button.primary");
    expect(apply.disabled).toBe(true);
    const second = group.querySelectorAll("label")[1];
    expect(second.querySelector("strong")?.textContent).toBe("96% match");
    expect(second.querySelector("em")).toBeNull();
    expect(second.textContent).toContain("Price: $120\n<em>US$120</em>");
    second.click();
    expect(apply.disabled).toBe(false);
    apply.click();
    expect(await answer).toBe(2);
    expect(document.body.childNodes).toHaveLength(1);
    expect(table.isConnected).toBe(true);
  });

  it("handles number keys and Enter inside its own group only", async () => {
    const answer = chooseItem(document.body, { ...request, allowSkip: false }, new AbortController().signal);
    expect(document.querySelectorAll("button")).toHaveLength(1);
    const [first, second] = document.querySelectorAll("input");
    const press = (key: string) =>
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    press("1");
    expect(first.checked).toBe(false);
    first.focus();
    press("Enter");
    press("2");
    expect(second.checked).toBe(true);
    expect(document.activeElement).toBe(second);
    press("Enter");
    expect(await answer).toBe(2);
  });

  it("keeps concurrent radio groups separate and lets Skip discard a pick", async () => {
    const { signal } = new AbortController();
    const first = chooseItem(document.body, request, signal);
    const second = chooseItem(document.body, request, signal);
    const radios = document.querySelectorAll("input");
    radios[1].click();
    radios[2].click();
    expect(radios[1].checked).toBe(true);
    must<HTMLButtonElement>("button").click();
    expect(await first).toBe(0);
    must<HTMLButtonElement>("button.primary").click();
    expect(await second).toBe(1);
  });

  it("removes a stale prompt without returning a skip, even if cancelled before showing", async () => {
    const controller = new AbortController();
    const answer = chooseItem(document.body, request, controller.signal);
    must<HTMLInputElement>("input").click();
    controller.abort(new Error("The row changed"));
    await expect(answer).rejects.toThrow("The row changed");
    await expect(chooseItem(document.body, request, controller.signal)).rejects.toThrow("The row changed");
    expect(document.body.childNodes).toHaveLength(0);
  });
});
