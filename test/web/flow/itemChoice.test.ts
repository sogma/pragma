// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { SelectItemRequest } from "../../../src/protocol/flowExecutors.ts";
import { chooseItem } from "../../../web/flow/itemChoice.ts";
import { must } from "../../../web/lib/dom.ts";

const request: SelectItemRequest = {
  question: "Choose a translation",
  template: "{{match_score}}% match\n{{source}}",
  values: [
    { match_score: "99", source: "Price: $125" },
    { match_score: "96", source: "Price: $120\n<em>US$120</em>" },
  ],
  allowSkip: true,
};

afterEach(() => document.body.replaceChildren());

describe("chooseItem", () => {
  it("shows multiline values as text, and confirms only a picked item", async () => {
    const table = document.createElement("button");
    document.body.append(table);
    table.focus();
    const answer = chooseItem(document.body, request, new AbortController().signal);
    expect(document.activeElement).toBe(table);
    const group = must('[role="radiogroup"]');
    expect(document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(request.question);
    const apply = must<HTMLButtonElement>("button.primary");
    expect(apply.disabled).toBe(true);
    const second = group.querySelectorAll("label")[1];
    expect(second.querySelector("strong, em")).toBeNull();
    expect(second.textContent).toContain("96% match\nPrice: $120\n<em>US$120</em>");
    second.click();
    expect(apply.disabled).toBe(false);
    apply.click();
    expect(await answer).toBe(2);
    expect(document.body.childNodes).toHaveLength(1);
    expect(table.isConnected).toBe(true);
  });

  it("formats the template once, preserving the diff and literal values in every choice", async () => {
    const translation = "**Viejo** {{source}}\n---\n![a](https://example.com/image.png)";
    const choices = {
      template: "**{{match_score}}%**\n{{source}}\n---\n*{{translation}}*",
      values: [
        { match_score: "95", source: "Winter", translation },
        { match_score: "100", source: "Spring", translation: "Primavera" },
      ],
      compare: { field: "source", text: "Spring" },
    };
    const answer = chooseItem(document.body, { ...request, ...choices }, new AbortController().signal);
    const [first, second] = document.querySelectorAll("label");
    expect(must("strong", first).textContent).toBe("95%");
    expect(must("del", first).textContent).toBe("Winter");
    expect(must("ins", first).textContent).toBe("Spring");
    expect(must("hr + p em", first).textContent).toBe(translation);
    expect(first.querySelectorAll("hr")).toHaveLength(1);
    expect(first.querySelector("em strong, img")).toBeNull();
    expect(must("strong", second).textContent).toBe("100%");
    expect(second.querySelector("ins, del")).toBeNull();
    must<HTMLElement>("em", second).click();
    must<HTMLButtonElement>("button.primary").click();
    expect(await answer).toBe(2);
  });

  it("preserves repeated, missing and formatted placeholders in lists and code", async () => {
    const choices = {
      template: "- ~~{{__title__}}~~\n- `{{__title__}}`\n\n{{missing}} {{__title__:fmt}}",
      values: [{ __title__: "`**hi**`" }],
    };
    const answer = chooseItem(document.body, { ...request, ...choices }, new AbortController().signal);
    expect(must("ul li del").textContent).toBe("`**hi**`");
    expect(must("ul li code").textContent).toBe("`**hi**`");
    expect(must("ul + p").textContent).toBe("{{missing}} {{__title__:fmt}}");
    must<HTMLButtonElement>("button").click();
    expect(await answer).toBe(0);
  });

  it("marks only the compared field, even where another value or the template repeats its text", async () => {
    const compared = {
      template: "**{{source}}**\nRooms from $95\n{{translation}}",
      values: ["Rooms from $95", "Rooms from $120"].map((source) => ({ source, translation: "Rooms from $95" })),
      compare: { field: "source", text: "Rooms from $120" },
    };
    const answer = chooseItem(document.body, { ...request, ...compared }, new AbortController().signal);
    const [changed, exact] = document.querySelectorAll("label");
    expect(must("strong del", changed).textContent).toBe("95");
    expect(must("strong ins", changed).textContent).toBe("120");
    expect(changed.querySelectorAll("del, ins")).toHaveLength(2);
    expect(exact.querySelector("del, ins")).toBeNull();
    must<HTMLElement>("ins", changed).click();
    must<HTMLButtonElement>("button.primary").click();
    expect(await answer).toBe(1);
  });

  it("keeps both sides of a comparison as plain text", async () => {
    const compared = {
      template: "{{item}}",
      values: [{ item: "<b>old</b>" }],
      compare: { field: "item", text: "<em>new</em>" },
    };
    const answer = chooseItem(document.body, { ...request, ...compared }, new AbortController().signal);
    expect(document.querySelector("b, em")).toBeNull();
    expect(must("label").textContent).toContain("new");
    must<HTMLButtonElement>("button").click();
    expect(await answer).toBe(0);
  });

  it("numbers an item that would show as nothing", async () => {
    const blank = { template: "{{item}}", values: [{ item: "Dawn" }, { item: " " }] };
    const answer = chooseItem(document.body, { ...request, ...blank }, new AbortController().signal);
    expect([...document.querySelectorAll(".item-choice-copy")].map((copy) => copy.textContent)).toEqual([
      "Dawn",
      "Item 2",
    ]);
    must<HTMLButtonElement>("button").click();
    expect(await answer).toBe(0);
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
