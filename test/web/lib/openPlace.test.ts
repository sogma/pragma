// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { listenForOpens, openPlaceOf } from "../../../web/lib/openPlace.ts";

const click = (init: MouseEventInit = {}) => new MouseEvent("click", { bubbles: true, cancelable: true, ...init });
const enter = (init: KeyboardEventInit = {}) => new KeyboardEvent("keydown", { key: "Enter", ...init });

describe("where an open lands", () => {
  it("asks for a new tab with Mod or the middle button, and the side with Mod+Alt", () => {
    expect(openPlaceOf(click(), false)).toBeUndefined();
    expect(openPlaceOf(click({ ctrlKey: true }), false)).toBe("tab");
    expect(openPlaceOf(click({ ctrlKey: true, altKey: true }), false)).toBe("side");
    expect(openPlaceOf(click({ button: 1 }), false)).toBe("tab");
    expect(openPlaceOf(enter({ ctrlKey: true }), false)).toBe("tab");
    expect(openPlaceOf(enter({ ctrlKey: true, altKey: true }), false)).toBe("side");
  });

  it("reads Mod as ⌘ on macOS, and Ctrl as nothing there", () => {
    expect(openPlaceOf(click({ metaKey: true }), true)).toBe("tab");
    expect(openPlaceOf(click({ metaKey: true, altKey: true }), true)).toBe("side");
    expect(openPlaceOf(click({ ctrlKey: true }), true)).toBeUndefined();
    expect(openPlaceOf(click({ metaKey: true }), false)).toBeUndefined();
  });

  it("asks for neither with Shift, which extends a selection, or with Alt alone", () => {
    expect(openPlaceOf(click({ ctrlKey: true, shiftKey: true }), false)).toBeUndefined();
    expect(openPlaceOf(click({ altKey: true }), false)).toBeUndefined();
  });
});

describe("listening for opens", () => {
  function setup() {
    const root = document.createElement("div");
    root.innerHTML = '<a data-path="a.md">a</a><span class="other">text</span>';
    const open = vi.fn();
    listenForOpens(root, (target) => target.closest<HTMLElement>("[data-path]") ?? undefined, open);
    const link = root.querySelector("a") as HTMLElement;
    const other = root.querySelector(".other") as HTMLElement;
    return { open, link, other };
  }

  it("opens what a click lands on, where the click asks", () => {
    const { open, link, other } = setup();
    link.dispatchEvent(click());
    link.dispatchEvent(click({ ctrlKey: true, altKey: true }));
    other.dispatchEvent(click({ ctrlKey: true }));
    expect(open.mock.calls.map(([found, place]) => [found, place])).toEqual([
      [link, undefined],
      [link, "side"],
    ]);
  });

  it("opens a new tab on the middle button's release, its press doing nothing of the browser's", () => {
    const { open, link, other } = setup();
    const press = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    const release = new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 });
    link.dispatchEvent(release);
    expect(release.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith(link, "tab", release);

    const elsewhere = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 1 });
    other.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    link.dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 2 }));
    expect(open).toHaveBeenCalledTimes(1);
  });
});
