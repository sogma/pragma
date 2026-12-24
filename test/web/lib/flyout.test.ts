// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { openFlyout, positionPopover, registerFlyoutEscape } from "../../../web/lib/flyout.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";

// A flyout hears presses a tick after it opens.
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function setup() {
  const anchor = document.createElement("button");
  const outside = document.createElement("div");
  document.body.append(anchor, outside);
  const panel = document.createElement("div");
  const onClose = vi.fn();
  openFlyout(anchor, panel, onClose);
  await tick();
  return { anchor, outside, panel, onClose };
}

const press = (target: Element, button = 0) =>
  target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button }));
const click = (target: Element) => target.dispatchEvent(new MouseEvent("click", { bubbles: true }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("a flyout", () => {
  it("closes once a press outside ends as a click", async () => {
    const { outside, panel, onClose } = await setup();
    press(outside);
    expect(panel.isConnected).toBe(true);
    click(outside);
    expect(panel.isConnected).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
  });

  // A drag ends with no click, so whatever is dragged in finds it open.
  it("stays open through a press outside that becomes a drag", async () => {
    const { outside, panel } = await setup();
    press(outside);
    panel.dispatchEvent(new Event("drop", { bubbles: true }));
    press(panel);
    click(panel);
    expect(panel.isConnected).toBe(true);
  });

  it("closes at once on a right or middle press outside", async () => {
    for (const button of [1, 2]) {
      const { outside, panel } = await setup();
      press(outside, button);
      expect(panel.isConnected).toBe(false);
    }
  });

  it("stays open for clicks on itself, its anchor or a menu over it", async () => {
    const { anchor, panel } = await setup();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    const item = menu.appendChild(document.createElement("div"));
    document.body.append(menu);
    for (const target of [panel, anchor, item]) {
      press(target);
      click(target);
    }
    expect(panel.isConnected).toBe(true);
  });

  // Opened in a menu's place, its anchor is where the menu came from: a row
  // of the tree, say, which a click away from the popover lands on.
  it("closes for a click on an anchor that only takes focus back, and hands focus to it", async () => {
    const anchor = document.body.appendChild(document.createElement("button"));
    const panel = document.createElement("div");
    const field = panel.appendChild(document.createElement("input"));
    openFlyout(anchor, panel, undefined, { returnOnly: true });
    field.focus();
    await tick();
    press(anchor);
    click(anchor);
    expect(panel.isConnected).toBe(false);
    expect(document.activeElement).toBe(anchor);
  });

  it("leaves a click with no press of its own alone, as the one that opened it", async () => {
    const { outside, panel } = await setup();
    click(outside);
    expect(panel.isConnected).toBe(true);
  });
});

// Every anchored popover sits here: the color, date and timestamp pickers,
// the Add column form and the flyouts.
describe("a flyout taking sidebar drops", () => {
  async function sidebarSetup() {
    const anchor = document.createElement("button");
    const outside = document.createElement("div");
    const sidebar = document.createElement("div");
    sidebar.id = "sidebar";
    const row = document.createElement("button");
    sidebar.append(row);
    document.body.append(anchor, outside, sidebar);
    const panel = document.createElement("div");
    openFlyout(anchor, panel, undefined, { takesSidebarDrops: true });
    await tick();
    return { anchor, outside, row, panel };
  }

  it("stays open through clicks and focus in the sidebar, and closes for a click elsewhere", async () => {
    const { outside, row, panel } = await sidebarSetup();
    press(row);
    click(row);
    row.focus();
    expect(panel.isConnected).toBe(true);
    press(outside);
    click(outside);
    expect(panel.isConnected).toBe(false);
  });

  it("closes once its anchor stops showing", async () => {
    let seen: (() => void) | undefined;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          seen = callback;
        }
        observe() {}
        disconnect() {}
      },
    );
    try {
      const { anchor, panel } = await sidebarSetup();
      const rects = vi.spyOn(anchor, "getClientRects").mockReturnValue([{}] as unknown as DOMRectList);
      seen?.();
      expect(panel.isConnected).toBe(true);
      rects.mockReturnValue([] as unknown as DOMRectList);
      seen?.();
      expect(panel.isConnected).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a popover's place", () => {
  // Where a popover `width` by `height` lands against an anchor's box, in
  // jsdom's 1024 by 768 window.
  function place(anchor: { left: number; top: number; bottom: number }, width: number, height: number) {
    const button = document.createElement("button");
    button.getBoundingClientRect = () => ({ ...anchor, right: anchor.left, width: 0, height: 0 }) as DOMRect;
    const popover = document.createElement("div");
    Object.defineProperties(popover, { offsetWidth: { value: width }, offsetHeight: { value: height } });
    positionPopover(popover, button);
    return [popover.style.left, popover.style.top];
  }

  it("sits 4px below its anchor, their left edges lined up", () => {
    expect(place({ left: 100, top: 50, bottom: 70 }, 200, 100)).toEqual(["100px", "74px"]);
  });

  it("flips above an anchor too near the bottom, and keeps 4px off the top when it fits neither way", () => {
    expect(place({ left: 100, top: 700, bottom: 720 }, 200, 100)).toEqual(["100px", "596px"]);
    expect(place({ left: 100, top: 300, bottom: 320 }, 200, 760)).toEqual(["100px", "4px"]);
  });

  it("keeps 4px off the right edge, and off the left one when it's wider than the window", () => {
    expect(place({ left: 900, top: 50, bottom: 70 }, 200, 100)).toEqual(["820px", "74px"]);
    expect(place({ left: 100, top: 50, bottom: 70 }, 1100, 100)).toEqual(["4px", "74px"]);
  });
});

describe("a popover standing on a bar", () => {
  const box = (rect: Partial<DOMRect>) => {
    const element = document.createElement("div");
    element.getBoundingClientRect = () => rect as DOMRect;
    return element;
  };

  // In jsdom's 1024 by 768 window, the popover drawn at the left edge until
  // it is placed.
  function stand(outerLeft: number, sides = { left: 200, right: 900 }) {
    const bar = box({ ...sides, top: 730 });
    Object.defineProperty(bar, "clientTop", { value: 1 });
    const popover = box({ left: 0 });
    Object.defineProperty(popover, "offsetWidth", { get: () => Number.parseFloat(popover.style.maxWidth) });
    const inner = box({ left: 40 });
    const standsOn = { bar, inner, outer: box({ left: outerLeft }) };
    openFlyout(document.createElement("button"), popover, undefined, { standsOn }).close();
    const { left, bottom, maxWidth, maxHeight } = popover.style;
    return { left, bottom, maxWidth, maxHeight };
  }

  it("covers the bar's top border with its foot, what it holds in line with the bar's own", () => {
    expect(stand(290)).toEqual({ left: "250px", bottom: "37px", maxWidth: "642px", maxHeight: "722px" });
  });

  it("never starts left of the bar", () => {
    expect(stand(210).left).toBe("200px");
  });

  it("runs past the end of a bar too narrow to read it in, and stays in the window", () => {
    expect(stand(290, { left: 200, right: 440 })).toMatchObject({ left: "250px", maxWidth: "280px" });
    expect(stand(874, { left: 784, right: 1024 })).toMatchObject({ left: "736px", maxWidth: "280px" });
  });
});

describe("one popover at a time", () => {
  it("closes the open popover when another opens", async () => {
    const first = await setup();
    const second = await setup();
    expect(first.panel.isConnected).toBe(false);
    expect(first.onClose).toHaveBeenCalledOnce();
    expect(second.panel.isConnected).toBe(true);
  });
});

// One opened from a control inside another, as a picker is from a Links popover.
async function nested() {
  const outer = await setup();
  const anchor = document.createElement("button");
  outer.panel.append(anchor);
  const panel = document.createElement("div");
  const onClose = vi.fn();
  openFlyout(anchor, panel, onClose);
  await tick();
  return { outer, inner: { anchor, panel, onClose } };
}

describe("a popover opened from inside another", () => {
  const shown = (...panels: HTMLElement[]) => panels.map((panel) => panel.isConnected);

  it("stays over it, both open through presses and focus in the inner one", async () => {
    const { outer, inner } = await nested();
    expect(shown(outer.panel, inner.panel)).toEqual([true, true]);
    press(inner.panel);
    click(inner.panel);
    const field = document.createElement("input");
    inner.panel.append(field);
    field.focus();
    expect(shown(outer.panel, inner.panel)).toEqual([true, true]);
  });

  it("closes alone on a click in the one it opened from", async () => {
    const { outer, inner } = await nested();
    press(outer.panel);
    click(outer.panel);
    expect(shown(outer.panel, inner.panel)).toEqual([true, false]);
    expect(outer.onClose).not.toHaveBeenCalled();
  });

  it("closes first when the one it opened from closes, as on a click outside both", async () => {
    const { outer, inner } = await nested();
    const order: string[] = [];
    inner.onClose.mockImplementation(() => order.push("inner"));
    outer.onClose.mockImplementation(() => order.push("outer"));
    press(outer.outside);
    click(outer.outside);
    expect(shown(outer.panel, inner.panel)).toEqual([false, false]);
    expect(order).toEqual(["inner", "outer"]);
  });

  it("closes with it when a popover opens anywhere else", async () => {
    const { outer, inner } = await nested();
    const other = await setup();
    expect(shown(outer.panel, inner.panel, other.panel)).toEqual([false, false, true]);
  });
});

describe("a popover's Escape", () => {
  const context = (): CommandContext => ({ tab: {} as CommandContext["tab"], pane: undefined });
  const pressEscape = (target: Element) =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  function dispatcher() {
    const commands = createCommands();
    const keybindings = createKeybindings(commands);
    registerFlyoutEscape(commands, keybindings);
    return { commands, keybindings, attached: keybindings.attach(document, context) };
  }

  it("closes it with focus on its anchor or in a field of its own", async () => {
    const { attached } = dispatcher();
    const first = await setup();
    first.anchor.focus();
    pressEscape(first.anchor);
    expect(first.panel.isConnected).toBe(false);

    const second = await setup();
    const field = document.createElement("input");
    second.panel.append(field);
    field.focus();
    pressEscape(field);
    expect(second.panel.isConnected).toBe(false);
    attached.dispose();
  });

  // A dialog's Escape weighs 200 and a menu's 100: whichever is open over a
  // popover takes the key before it. A dialog hands it to a popover opened
  // from inside it (services/dialog.test.ts).
  it("leaves the key to a surface over it that claims Escape first", async () => {
    const { commands, keybindings, attached } = dispatcher();
    const closeMenu = vi.fn();
    commands.register({ id: "test.menu", label: "Close menu", run: closeMenu });
    keybindings.register({ key: "Escape", command: "test.menu", weight: 100 });
    const { anchor, panel } = await setup();
    pressEscape(anchor);
    expect(closeMenu).toHaveBeenCalledOnce();
    expect(panel.isConnected).toBe(true);
    attached.dispose();
  });

  it("closes the one opened from inside another first", async () => {
    const { attached } = dispatcher();
    const { outer, inner } = await nested();
    pressEscape(inner.anchor);
    expect([outer.panel.isConnected, inner.panel.isConnected]).toEqual([true, false]);
    pressEscape(outer.anchor);
    expect(outer.panel.isConnected).toBe(false);
    attached.dispose();
  });
});

describe("focus leaving a popover", () => {
  it("closes it once focus lands outside", async () => {
    const { outside, panel, onClose } = await setup();
    const elsewhere = document.createElement("button");
    outside.append(elsewhere);
    elsewhere.focus();
    expect(panel.isConnected).toBe(false);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("leaves it open for focus on itself, its anchor, a menu or a modal dialog", async () => {
    const { anchor, panel } = await setup();
    const focusIn = (host: HTMLElement) => {
      const button = document.createElement("button");
      host.append(button);
      if (!host.isConnected) document.body.append(host);
      button.focus();
    };
    focusIn(panel);
    anchor.focus();
    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    focusIn(menu);
    const dialog = document.createElement("div");
    dialog.setAttribute("aria-modal", "true");
    focusIn(dialog);
    expect(panel.isConnected).toBe(true);
  });
});
