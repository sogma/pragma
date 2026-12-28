// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { inlineMedia } from "../../../src/protocol/mediaValue.ts";
import { createFlowFocus } from "../../../web/flow/flowFocus.ts";
import { createReceivedPrompt } from "../../../web/flow/receivedPrompt.ts";

// The box a received prompt is read in: whose keys it keeps, and what a copy
// out of it holds.

const PROMPT = {
  text: "@image_1 walks\n\nthen stops",
  images: [{ ...inlineMedia("image/png", "AAAA"), path: "/cast/lina.png" }],
};

function build() {
  const pane = document.createElement("div");
  pane.tabIndex = -1;
  const received = createReceivedPrompt(vi.fn());
  const beside = document.createElement("p");
  beside.textContent = "another card";
  pane.append(...received.parts, beside);
  document.body.append(pane);
  const [, box] = received.parts;
  return { pane, received, box, keys: createFlowFocus(pane, () => true) };
}

const press = (box: HTMLElement, init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  box.dispatchEvent(event);
  return event.defaultPrevented;
};

function copyFrom(box: HTMLElement) {
  const setData = vi.fn();
  const event = Object.assign(new Event("copy", { bubbles: true, cancelable: true }), { clipboardData: { setData } });
  box.dispatchEvent(event);
  return { taken: event.defaultPrevented, copied: setData.mock.calls };
}

afterEach(() => {
  getSelection()?.removeAllRanges();
  document.body.replaceChildren();
});

describe("a received prompt's box", () => {
  // Else Delete there would remove the node.
  it("keeps the graph's keys off the node while focus is in it", () => {
    const { pane, box, keys } = build();
    pane.focus();
    expect(keys.focused()).toBe(true);
    box.focus();
    expect([document.activeElement === box, keys.focused()]).toEqual([true, false]);
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])("selects its own text alone on Select all, %o", (held) => {
    const { received, box } = build();
    received.show(PROMPT);
    expect(press(box, { key: "a", ...held })).toBe(true);
    expect(getSelection()?.toString()).toBe(PROMPT.text);
    expect([press(box, { key: "a" }), press(box, { key: "c", ...held })]).toEqual([false, false]);
  });

  it("copies a selection as text alone, and leaves a Copy with none", () => {
    const { received, box } = build();
    received.show(PROMPT);
    expect(copyFrom(box)).toEqual({ taken: false, copied: [] });
    press(box, { key: "a", ctrlKey: true });
    expect(copyFrom(box)).toEqual({ taken: true, copied: [["text/plain", PROMPT.text]] });
  });

  it("holds nothing but a hint until a prompt with text comes", () => {
    const { received, box } = build();
    const holds = () => [box.childNodes.length, box.getAttribute("aria-placeholder")];
    expect(holds()).toEqual([0, "Run the flow to see the prompt"]);
    received.show({ text: " \n", images: [] });
    expect(holds()).toEqual([0, "The prompt has no text"]);
    received.show(undefined);
    expect(holds()).toEqual([0, "Run the flow to see the prompt"]);
  });
});
