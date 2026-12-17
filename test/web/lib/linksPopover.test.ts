// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { ClassLinkUse } from "../../../src/protocol/class.ts";
import { DRAGGED_ENTRY_TYPE } from "../../../web/core/paths.ts";
import {
  createLinksPopover,
  LINKS_POPOVER_MENU,
  type LinksOwner,
  type LinksPopover,
  takeLinkDrops,
} from "../../../web/lib/linksPopover.ts";
import type { OpenPlace } from "../../../web/lib/openPlace.ts";
import type { MenuOpenOptions } from "../../../web/services/menus.ts";

// The popover a Links button opens on a Class's toolbar or a Table's: each
// link under what it gives, worded by its owner, and a file added or removed.

const USES: Record<string, ClassLinkUse> = { flow: "toolkit", md: "template", png: "reference" };

// `gone` names the linked files the space no longer has.
function setup(owner: LinksOwner, initial: string[] = [], gone: string[] = []) {
  const links = [...initial];
  const change = vi.fn((edit: (links: string[]) => void) => edit(links));
  let picked: ((link: string) => void) | undefined;
  const droppedFile = vi.fn<(event: DragEvent) => { link: string } | { refused: string } | undefined>();
  const open = vi.fn<(path: string, place?: OpenPlace) => void>();
  const menuOpen = vi.fn<(options: MenuOpenOptions) => void>();
  const close = vi.fn();
  const popover = createLinksPopover({
    owner,
    links: () => links,
    change,
    open,
    contextMenu: { open: menuOpen },
    close,
    pickFile: (_anchor, pick) => {
      picked = pick;
    },
    droppedFile,
    describeLink: (link) => ({
      use: USES[link.split(".").at(-1) ?? ""] ?? "reference",
      icon: { glyph: "file" } as never,
      name: link.replace(/\..*$/, ""),
      path: link,
      missing: gone.includes(link),
    }),
    resized: vi.fn(),
  });
  const panel = popover.element;
  document.body.replaceChildren(panel);
  const pick = (link: string) => {
    panel.querySelector<HTMLButtonElement>(".class-popover-add")?.click();
    picked?.(link);
  };
  const headings = () => [...panel.querySelectorAll(".class-popover-heading")].map((each) => each.textContent);
  const names = () => [...panel.querySelectorAll(".class-link-name")].map((each) => each.textContent);
  const rows = () => [...panel.querySelectorAll<HTMLButtonElement>(".class-link-open")];
  return { popover, panel, links, change, pick, droppedFile, headings, names, open, menuOpen, close, rows };
}

describe("createLinksPopover", () => {
  it("lists a Class's links under what each gives the notes it holds", () => {
    const { headings, names } = setup("class", ["make.flow", "intro.md", "board.png"]);
    expect(headings()).toEqual([
      "Flows · buttons in each note's Tools tab",
      "Templates · New note starts from one",
      "Files · in each note's Links tab",
    ]);
    expect(names()).toEqual(["make", "intro", "board"]);
  });

  it("words a Table's for the Flows it links, a file of another kind still listed to remove", () => {
    const { panel, headings } = setup("table", ["make.flow", "board.png"]);
    expect(headings()).toEqual(["Flows · buttons in the Tools tab", "Other files · nothing in a Table"]);
    expect(panel.querySelector(".class-popover-add")?.textContent).toBe("+ Add Flow");
    const empty = setup("table");
    expect(empty.panel.textContent).toContain(
      "A Flow's buttons show in the Tools tab while this Table is open, and run on the rows selected.",
    );
  });

  it("adds a picked file once, and removes one, redrawing after each", () => {
    const { links, pick, panel, names } = setup("table", ["make.flow"]);
    pick("cut.flow");
    pick("cut.flow");
    expect(links).toEqual(["make.flow", "cut.flow"]);
    expect(names()).toEqual(["make", "cut"]);
    panel.querySelector<HTMLButtonElement>(".class-link .class-icon-button")?.click();
    expect(links).toEqual(["cut.flow"]);
    expect(names()).toEqual(["cut"]);
  });

  it("opens a linked file where a click asks, in place, in a new tab or to the side, closing the popover", () => {
    const { rows, open, close } = setup("class", ["make.flow", "intro.md"]);
    rows()[1].click();
    expect(open).toHaveBeenLastCalledWith("intro.md", undefined);
    expect(close).toHaveBeenCalledTimes(1);
    rows()[0].dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(open).toHaveBeenLastCalledWith("make.flow", "tab");
    rows()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, metaKey: true, altKey: true }));
    expect(open).toHaveBeenLastCalledWith("make.flow", "side");
    expect(close).toHaveBeenCalledTimes(3);
  });

  it("opens a linked file's menu on a right-click, a pick there closing the popover, and the remove button opens nothing", () => {
    const { panel, rows, open, menuOpen, close } = setup("table", ["make.flow"]);
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 20 });
    rows()[0].dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const { picked, ...options } = menuOpen.mock.calls[0][0];
    expect(options).toEqual({
      menu: LINKS_POPOVER_MENU,
      arg: { file: "make.flow" },
      at: { x: 10, y: 20 },
      ariaLabel: "Link actions",
    });
    expect(close).not.toHaveBeenCalled();
    picked?.();
    expect(close).toHaveBeenCalledTimes(1);
    panel.querySelector<HTMLButtonElement>(".class-link .class-icon-button")?.click();
    expect(open).not.toHaveBeenCalled();
  });

  it("marks a link whose file is gone as missing: it opens nothing, and its remove button still removes it", () => {
    const { panel, links, names, rows, open, menuOpen } = setup("class", ["make.flow", "cut.flow"], ["make.flow"]);
    expect(names()).toEqual(["Missing: make", "cut"]);
    const [gone, kept] = [...panel.querySelectorAll(".class-link")];
    expect([gone.classList.contains("is-missing"), kept.classList.contains("is-missing")]).toEqual([true, false]);
    expect([rows()[0].disabled, rows()[0].dataset.tooltip]).toEqual([true, "make.flow"]);
    rows()[0].dispatchEvent(new MouseEvent("click", { bubbles: true }));
    rows()[0].dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    const menu = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    rows()[0].dispatchEvent(menu);
    expect([open.mock.calls.length, menuOpen.mock.calls.length, menu.defaultPrevented]).toEqual([0, 0, true]);
    gone.querySelector<HTMLButtonElement>(".class-icon-button")?.click();
    expect(links).toEqual(["cut.flow"]);
    expect(names()).toEqual(["cut"]);
  });

  it("adds a file dropped from the tree, and says why one is refused", () => {
    const { panel, links, droppedFile } = setup("table");
    const drop = () => panel.dispatchEvent(new Event("drop", { cancelable: true }));
    droppedFile.mockReturnValueOnce({ link: "make.flow" });
    drop();
    expect(links).toEqual(["make.flow"]);
    droppedFile.mockReturnValueOnce({ refused: "A Table links Flows." });
    drop();
    const refusal = panel.querySelector<HTMLElement>(".class-popover-error");
    expect([refusal?.hidden, refusal?.textContent]).toEqual([false, "A Table links Flows."]);
  });
});

// A drag event carrying `types`, as jsdom has no DataTransfer.
function dragEvent(type: string, types: string[]): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: { types, getData: () => "" } });
  return event;
}

describe("takeLinkDrops", () => {
  it("opens the popover for a tree file dragged over its Links button, and takes one dropped there", () => {
    const { popover, links, droppedFile } = setup("class");
    const button = document.createElement("button");
    const show = vi.fn<() => LinksPopover | undefined>(() => popover);
    takeLinkDrops(button, show);
    const over = dragEvent("dragover", [DRAGGED_ENTRY_TYPE]);
    button.dispatchEvent(over);
    expect([show.mock.calls.length, over.defaultPrevented]).toEqual([1, true]);
    droppedFile.mockReturnValueOnce({ link: "make.flow" });
    const drop = dragEvent("drop", [DRAGGED_ENTRY_TYPE]);
    button.dispatchEvent(drop);
    expect([links, drop.defaultPrevented]).toEqual([["make.flow"], true]);
  });

  it("leaves a drag from outside the tree alone", () => {
    const button = document.createElement("button");
    const show = vi.fn<() => LinksPopover | undefined>();
    takeLinkDrops(button, show);
    const over = dragEvent("dragover", ["Files"]);
    button.dispatchEvent(over);
    button.dispatchEvent(dragEvent("drop", ["Files"]));
    expect([show.mock.calls.length, over.defaultPrevented]).toEqual([0, false]);
  });
});
