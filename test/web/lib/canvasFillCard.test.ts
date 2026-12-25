// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createCanvasFillCard, type FillCardState } from "../../../web/lib/canvasFillCard.ts";

const READY: FillCardState = { kind: "ask", action: "Generate", canAsk: true, canAddImage: true };

const sized = (element: HTMLElement, sizes: Record<string, number>) => {
  for (const [name, value] of Object.entries(sizes))
    Object.defineProperty(element, name, { value, configurable: true });
  return element;
};

function setup() {
  const deps = {
    modelButton: document.createElement("button"),
    repair: document.createElement("div"),
    startRepair: vi.fn(),
    imageUrl: (path: string) => `/raw/${path}`,
    open: vi.fn(),
    addMask: vi.fn(),
    showArea: vi.fn(),
    close: vi.fn(),
    ask: vi.fn(),
    stop: vi.fn(),
    addImage: vi.fn(),
    edited: vi.fn(),
  };
  const corner = sized(document.createElement("div"), { offsetWidth: 120, offsetLeft: 670, offsetTop: 560 });
  const column = document.createElement("div");
  const card = createCanvasFillCard(deps, { corner, column });
  sized(card.element, { offsetWidth: 380, offsetHeight: 100 });
  const host = sized(document.createElement("div"), { clientWidth: 800, clientHeight: 600 });
  host.append(card.buttons, card.element);
  document.body.replaceChildren(host);
  const prompt = card.element.querySelector("textarea") as HTMLTextAreaElement;
  const key = (init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init });
    prompt.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { deps, card, column, prompt, key, place: () => card.element.style.transform };
}

describe("the fill card", () => {
  it("asks on Enter once it can, and leaves Shift+Enter, a composition and a held key alone", () => {
    const { deps, card, key } = setup();
    card.show({ ...READY, canAsk: false });
    expect(key({})).toBe(true);
    expect(deps.ask).not.toHaveBeenCalled();
    card.show(READY);
    expect(key({ shiftKey: true })).toBe(false);
    key({ isComposing: true });
    key({ repeat: true });
    expect(deps.ask).not.toHaveBeenCalled();
    key({});
    expect(deps.ask).toHaveBeenCalledOnce();
    card.show({ kind: "going", seconds: 0 });
    key({});
    expect(deps.ask).toHaveBeenCalledOnce();
  });

  it("sits centered under what it is about, over it with no room below, and inside the stage", () => {
    const { card, place } = setup();
    card.show(READY);
    card.place({ left: 300, top: 100, right: 500, bottom: 200 });
    expect(place()).toBe("translate(210px, 212px)");
    card.place({ left: 300, top: 400, right: 500, bottom: 560 });
    expect(place()).toBe("translate(210px, 288px)");
    // No room under it nor over it.
    card.place({ left: 0, top: 20, right: 100, bottom: 590 });
    expect(place()).toBe("translate(8px, 492px)");
    // Clear of the zoom controls in the corner.
    card.place({ left: 700, top: 20, right: 800, bottom: 590 });
    expect(place()).toBe("translate(412px, 452px)");
  });

  it("goes beside the Tools column, or under it on a stage too narrow for both", () => {
    const { card, column, place } = setup();
    column.getBoundingClientRect = () => new DOMRect(750, 40, 36, 260);
    card.show(READY);
    card.place({ left: 600, top: 60, right: 740, bottom: 160 });
    expect(place()).toBe("translate(362px, 172px)");
    // Below the column's end, it goes to the edge.
    card.place({ left: 600, top: 60, right: 740, bottom: 300 });
    expect(place()).toBe("translate(412px, 312px)");
    column.getBoundingClientRect = () => new DOMRect(350, 40, 36, 260);
    card.place({ left: 100, top: 60, right: 300, bottom: 160 });
    expect(place()).toBe("translate(10px, 308px)");
  });

  it("offers a mask beside the fill, or Show and Hide in the place of both", () => {
    const { deps, card } = setup();
    const buttons = () => [...card.buttons.querySelectorAll("button")].filter((button) => !button.hidden);
    const words = () => buttons().map((button) => button.textContent);
    card.show({ kind: "offer", masking: undefined });
    expect(words()).toEqual(["Generative fill"]);
    card.show({ kind: "offer", masking: "add" });
    expect(words()).toEqual(["Generative fill", "Add mask"]);
    buttons()[1].click();
    expect(deps.addMask).toHaveBeenCalledOnce();
    card.show({ kind: "offer", masking: "edit" });
    expect(words()).toEqual(["Show", "Hide"]);
    for (const button of buttons()) button.click();
    expect(deps.showArea.mock.calls).toEqual([[true], [false]]);
    card.show(READY);
    expect(card.buttons.hidden).toBe(true);
  });

  it("keeps the keyboard when the control holding it goes", () => {
    const { card, prompt } = setup();
    card.show(READY);
    card.element.querySelector<HTMLButtonElement>(".canvas-fill-ask")?.focus();
    card.show({ kind: "going", seconds: 1 });
    expect(document.activeElement).toBe(prompt);
  });

  it("offers Content-Aware Fill for a source image and gives its preview the selection controls", () => {
    const { card, deps } = setup();
    const visible = () => [...card.buttons.querySelectorAll("button")].filter((each) => !each.hidden);
    card.show({ kind: "offer", masking: "add", repair: "available" });
    expect(visible().map((each) => each.textContent)).toEqual(["Generative fill", "Content-Aware Fill", "Add mask"]);
    visible()[1].click();
    expect(deps.startRepair).toHaveBeenCalledOnce();
    card.show({ kind: "offer", masking: "add", repair: "open" });
    expect(visible()).toEqual([]);
    expect(deps.repair.hidden).toBe(false);
    card.show(undefined);
    expect(deps.repair.hidden).toBe(true);
  });

  it("draws one message for an error, however often it is shown", () => {
    const { card } = setup();
    const error = { message: "Nothing came back." };
    card.show({ ...READY, error });
    const first = card.element.querySelector(".inline-error");
    card.show({ ...READY, error });
    expect(card.element.querySelector(".inline-error")).toBe(first);
    card.show(READY);
    expect(card.element.querySelector(".inline-error")).toBeNull();
  });
});
