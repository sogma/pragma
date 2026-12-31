// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpenPlace } from "../../../web/lib/openPlace.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus, type MenuSlider } from "../../../web/services/menus.ts";
import { menuHints } from "../../../web/services/settings.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";
import { asStyled } from "../support/styled.ts";

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  document.body.replaceChildren();
});

function setup() {
  const commands = createCommands();
  const ran: [string, unknown][] = [];
  for (const id of ["new", "rename", "delete", "check", "table"]) {
    commands.register({ id, label: id, run: (_, arg) => void ran.push([id, arg]) });
  }
  const keybindings = createKeybindings(commands, { mac: false });
  keybindings.attach(document, () => context);
  const menus = createMenus(commands);
  menus.register("tree", [
    { command: "new", group: "create" },
    { label: "New", group: "new", submenu: [{ command: "table", label: "Table" }] },
    { command: "rename", group: "danger" },
    { command: "delete", group: "danger", danger: true },
    { command: "check", label: "Reading view", checked: () => true },
    { label: "Just a note" },
  ]);
  const contextMenu = createContextMenu({ commands, menus, keybindings, context: () => context });
  return { contextMenu, ran, keybindings };
}

const menu = () => document.querySelector<HTMLElement>(".context-menu");

describe("contextMenu", () => {
  it("renders the resolved items: buttons, a flyout, separators between groups, a checked item, a static row", () => {
    const { contextMenu } = setup();
    contextMenu.open({ menu: "tree", arg: { node: "a" }, at: { x: 10, y: 20 }, ariaLabel: "Tree" });
    const element = menu();
    if (!element) throw new Error("no menu");
    expect(element.getAttribute("role")).toBe("menu");
    expect(element.getAttribute("aria-label")).toBe("Tree");
    expect(element.style.left).toBe("10px");

    const rows = [...element.children] as HTMLElement[];
    expect(rows.map((row) => row.textContent)).toEqual([
      "new",
      "NewTable",
      "rename",
      "Reading view",
      "Just a note",
      "delete",
    ]);
    // Reading view and the note are both groupless.
    expect(rows.map((row) => row.classList.contains("menu-item-separated"))).toEqual([
      false,
      true,
      true,
      true,
      false,
      true,
    ]);
    expect(rows[1].classList.contains("has-submenu")).toBe(true);
    expect(rows[1].querySelector(".context-submenu button")?.textContent).toBe("Table");
    expect(rows[3].getAttribute("role")).toBe("menuitemcheckbox");
    expect(rows[3].getAttribute("aria-checked")).toBe("true");
    expect(rows[3].querySelector(".menu-item-check")).not.toBeNull();
    expect(rows[4].tagName).toBe("DIV");
    expect(rows[4].classList.contains("context-menu-label")).toBe(true);
    expect(rows[5].classList.contains("danger")).toBe(true);
  });

  it("a picked item closes the menu and runs its command with the context and argument", async () => {
    const { contextMenu, ran } = setup();
    contextMenu.open({ menu: "tree", arg: { node: "a" }, at: { x: 0, y: 0 } });
    const leaf = (menu() as HTMLElement).querySelector<HTMLButtonElement>(".context-submenu button");
    leaf?.click();
    await tick();
    expect(menu()).toBeNull();
    expect(ran).toEqual([["table", { node: "a" }]]);
    expect(contextMenu.isOpen()).toBe(false);
  });

  // jsdom lays nothing out: the menu is 0 wide and its first row sits at
  // its top, so beside an anchor it opens 4px left of it, level with it.
  it("opens beside an anchor that asks for it, and under it where its left has no room", () => {
    const { contextMenu } = setup();
    const anchor = document.createElement("button");
    document.body.append(anchor);
    anchor.getBoundingClientRect = () => new DOMRect(600, 120, 28, 28);
    contextMenu.open({ menu: "tree", anchor, beside: true });
    expect([menu()?.style.left, menu()?.style.top]).toEqual(["596px", "120px"]);

    contextMenu.close();
    anchor.getBoundingClientRect = () => new DOMRect(2, 120, 28, 28);
    contextMenu.open({ menu: "tree", anchor, beside: true });
    expect([menu()?.style.left, menu()?.style.top]).toEqual(["4px", "152px"]);
  });

  // The card holds the anchor and the picture the menu's rows draw on.
  it("opens level with its anchor beside a card it keeps clear of, on the side with room", () => {
    const { contextMenu } = setup();
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
    const [card, anchor] = [document.createElement("div"), document.createElement("button")];
    card.append(anchor);
    document.body.append(card);
    const placed = (left: number, width: number) => {
      card.getBoundingClientRect = () => new DOMRect(left, 80, width, 300);
      anchor.getBoundingClientRect = () => new DOMRect(left + 100, 120, 100, 28);
      contextMenu.open({ menu: "tree", anchor, clearOf: card });
      const { style, classList } = menu() as HTMLElement;
      return [style.left, style.top, classList.contains("opens-left")];
    };
    expect(placed(300, 240)).toEqual(["544px", "120px", false]);
    expect(placed(700, 240)).toEqual(["496px", "120px", true]);
    // A row's flyout goes the way the menu went, away from the card.
    const row = menu()?.querySelector<HTMLElement>(":scope > .has-submenu") as HTMLElement;
    row.getBoundingClientRect = () => new DOMRect(500, 145, 190, 25);
    row.dispatchEvent(new MouseEvent("mouseenter"));
    expect(row.classList.contains("opens-left")).toBe(true);
    // Under the anchor where the card fills the window.
    expect(placed(100, 800)).toEqual(["200px", "152px", false]);
    vi.restoreAllMocks();
  });

  // A right-click on media opens its ⋮'s menu at the pointer: the point
  // places it, and the anchor still stands for it.
  it("opens at a point given with an anchor, the anchor marked open", () => {
    const { contextMenu } = setup();
    const anchor = document.createElement("button");
    document.body.append(anchor);
    anchor.getBoundingClientRect = () => new DOMRect(600, 120, 28, 28);
    contextMenu.open({ menu: "tree", anchor, at: { x: 40, y: 60 } });
    expect([menu()?.style.left, menu()?.style.top, anchor.getAttribute("aria-expanded")]).toEqual([
      "40px",
      "60px",
      "true",
    ]);
    expect(contextMenu.isOpen(anchor)).toBe(true);
  });

  it("closes on a pointerdown elsewhere, on Escape, and on resize — but not on its anchor", async () => {
    const { contextMenu } = setup();
    const anchor = document.createElement("button");
    document.body.append(anchor);
    contextMenu.open({ menu: "tree", anchor, align: "end" });
    expect(anchor.getAttribute("aria-expanded")).toBe("true");
    expect(contextMenu.isOpen(anchor)).toBe(true);
    expect(contextMenu.isOpen(document.createElement("button"))).toBe(false);
    await tick(); // the dismiss listener arms after the opening click's turn

    anchor.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(contextMenu.isOpen()).toBe(true);
    menu()?.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(contextMenu.isOpen()).toBe(true);
    document.body.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(contextMenu.isOpen()).toBe(false);
    expect(anchor.getAttribute("aria-expanded")).toBe("false");

    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    const escapeKey = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(escapeKey);
    await tick();
    expect(contextMenu.isOpen()).toBe(false);
    expect(escapeKey.defaultPrevented).toBe(true);

    // With no menu open, Escape isn't claimed.
    const idle = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    document.body.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    window.dispatchEvent(new Event("resize"));
    expect(contextMenu.isOpen()).toBe(false);
  });

  it("a disabled item is drawn but cannot be picked", async () => {
    const { contextMenu } = setup();
    const run = vi.fn();
    contextMenu.open({
      items: [
        { label: "Locked", run, disabled: () => true },
        { label: "Open", run, disabled: () => false },
      ],
      at: { x: 0, y: 0 },
    });
    const buttons = Array.from((menu() as HTMLElement).querySelectorAll("button"));
    expect(buttons.map((b) => [b.textContent, b.disabled])).toEqual([
      ["Locked", true],
      ["Open", false],
    ]);
    buttons[0].click();
    await tick();
    expect(run).not.toHaveBeenCalled();
    expect(menu()).not.toBeNull();
  });

  it("shows a row's tooltip beside it, after the delay, and gives a row without one none", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      items: [
        { label: "Load Row", tooltip: "One row of a Table, picked on the node.", run: vi.fn() },
        { label: "Plain", run: vi.fn() },
      ],
      at: { x: 0, y: 0 },
    });
    const [described, plain] = Array.from((menu() as HTMLElement).querySelectorAll<HTMLElement>("button"));
    expect(described.dataset.tooltip).toBe("One row of a Table, picked on the node.");
    expect(described.dataset.tooltipSide).toBe("right");
    expect(described.dataset.tooltipWait).toBe("");
    expect(plain.dataset.tooltip).toBeUndefined();
    expect(plain.dataset.tooltipWait).toBeUndefined();
  });

  it("shows a placeholder for a menu with nothing in it, and only one menu at a time", () => {
    const { contextMenu } = setup();
    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    contextMenu.open({ menu: "listItem", at: { x: 0, y: 0 }, empty: "No actions yet" });
    expect(document.querySelectorAll(".context-menu")).toHaveLength(1);
    expect(menu()?.querySelector(".context-menu-empty")?.textContent).toBe("No actions yet");
    contextMenu.dispose();
    expect(menu()).toBeNull();
  });

  it("keeps Copy path below text actions and above destructive actions", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      items: [
        { label: "teh → the", group: "spelling" },
        { label: "Copy path", group: "copy", last: true },
      ],
      menu: "tree",
      itemsAfter: [{ label: "Copy", group: "clipboard" }],
      at: { x: 0, y: 0 },
    });
    const rows = [...(menu() as HTMLElement).children].map((row) => row.textContent);
    expect(rows[0]).toBe("teh → the");
    expect(rows.slice(1)).toEqual([
      "new",
      "NewTable",
      "rename",
      "Reading view",
      "Just a note",
      "Copy",
      "Copy path",
      "delete",
    ]);

    contextMenu.open({
      items: [{ label: "Reveal in space" }, { label: "Copy path", last: true }],
      itemsAfter: [{ command: "delete", danger: true }],
      at: { x: 0, y: 0 },
    });
    expect([...(menu() as HTMLElement).children].map((row) => row.textContent)).toEqual([
      "Reveal in space",
      "Copy path",
      "delete",
    ]);
  });

  it("inline items run their own action; icon, data, detail, and style decorate a row", async () => {
    const { contextMenu } = setup();
    const run = vi.fn();
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [
        { label: "TEXT", className: "pin-type-label text" },
        { label: "Load Row", icon: true, data: { nodeType: "loadRow" }, run, pill: "Table" },
        { label: "Version", detail: "1.0" },
        { label: "Colored", style: { color: "rgb(1, 2, 3)" } },
        { label: "Go Back", shortcut: "Ctrl + Alt + ←" },
        { label: "Viewing", description: "Reads and answers.", run },
      ],
    });
    const rows = [...(menu() as HTMLElement).children] as HTMLElement[];
    expect(rows[0].className).toBe("context-menu-item context-menu-label pin-type-label text");
    expect(rows[1].tagName).toBe("BUTTON");
    expect(rows[1].dataset.nodeType).toBe("loadRow");
    expect(rows[1].firstElementChild?.className).toBe("context-menu-icon");
    expect(rows[1].querySelector(".context-menu-name + .pill")?.textContent).toBe("Table");
    expect(rows[2].querySelector(".context-menu-detail")?.textContent).toBe("1.0");
    expect(rows[3].style.color).toBe("rgb(1, 2, 3)");
    // A shortcut's arrow key is drawn as an icon, named for a screen reader.
    const shortcut = rows[4].querySelector(".context-menu-detail .key-label");
    expect(shortcut?.textContent).toBe("Ctrl + Alt + ");
    expect(shortcut?.querySelector(".key-arrow-left")?.getAttribute("aria-label")).toBe("Left arrow");
    // A description is a second line under the label, inside the row's text.
    expect(rows[5].classList.contains("has-description")).toBe(true);
    expect(rows[5].querySelector(".context-menu-text")?.firstChild?.textContent).toBe("Viewing");
    expect(rows[5].querySelector(".context-menu-text .context-menu-description")?.textContent).toBe(
      "Reads and answers.",
    );

    rows[1].click();
    await tick();
    expect(run).toHaveBeenCalledWith(context, undefined);
    expect(menu()).toBeNull();
  });

  it("draws a row's glyph in its icon slot, and an entry's icon as entries are drawn", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [
        { label: "Search", glyph: "var(--icon-search)", run: () => undefined },
        { label: "Table", entryIcon: { glyph: "table" }, run: () => undefined },
        { label: "Plain", run: () => undefined },
      ],
    });
    const [search, table, plain] = [...(menu() as HTMLElement).children] as HTMLElement[];
    const slot = (row: HTMLElement) => row.querySelector<HTMLElement>(".context-menu-icon");
    expect(slot(search)?.style.getPropertyValue("--glyph")).toBe("var(--icon-search)");
    expect(slot(table)?.dataset.entryIcon).toBe("table");
    expect(slot(table)?.style.getPropertyValue("--glyph")).toBe("");
    expect(slot(plain)).toBeNull();
  });

  it("a searchable menu filters to a flat list the keyboard can walk and pick from", async () => {
    const { contextMenu } = setup();
    const picked: string[] = [];
    const leaf = (name: string) => ({ label: name, run: () => void picked.push(name) });
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [{ label: "Sources", submenu: [leaf("Load Row"), leaf("Load Note")] }],
      search: {
        placeholder: "Search nodes…",
        filter: (query) =>
          ["Load Row", "Load Note", "Generate"].filter((n) => n.toLowerCase().includes(query)).map(leaf),
      },
    });
    const input = menu()?.querySelector<HTMLInputElement>(".context-menu-search");
    if (!input) throw new Error("no search box");
    expect(document.activeElement).toBe(input);
    expect(menu()?.querySelector(".has-submenu")).not.toBeNull();

    input.value = "load";
    input.dispatchEvent(new Event("input"));
    const results = () =>
      [...(menu() as HTMLElement).querySelectorAll(".context-menu-results button")] as HTMLElement[];
    expect(results().map((row) => row.textContent)).toEqual(["Load Row", "Load Note"]);
    expect((menu() as HTMLElement).querySelector<HTMLElement>(".context-menu-items")?.hidden).toBe(true);
    expect(results()[0].classList.contains("highlighted")).toBe(true);

    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    expect(results()[1].classList.contains("highlighted")).toBe(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await tick();
    expect(picked).toEqual(["Load Note"]);
    expect(menu()).toBeNull();
  });

  it("a searchable menu walks its own top-level rows before a query, and opens on a given query", async () => {
    const { contextMenu } = setup();
    const picked: string[] = [];
    const leaf = (name: string) => ({ label: name, run: () => void picked.push(name) });
    contextMenu.open({
      at: "top",
      className: "wide",
      items: [leaf("Recent A"), leaf("Recent B"), { label: "Group", submenu: [leaf("Nested")] }],
      search: { placeholder: "", filter: (query) => [leaf(`match ${query}`)] },
    });
    const element = menu() as HTMLElement;
    expect(element.classList.contains("wide")).toBe(true);
    const input = element.querySelector<HTMLInputElement>(".context-menu-search") as HTMLInputElement;
    const body = () => [...element.querySelectorAll<HTMLElement>(".context-menu-items > button")];
    expect(body()[0].classList.contains("highlighted")).toBe(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }));
    // The flyout parent is skipped: the walk wraps from B back to A.
    expect(body()[0].classList.contains("highlighted")).toBe(true);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    await tick();
    expect(picked).toEqual(["Recent A"]);

    contextMenu.open({
      at: "top",
      search: { placeholder: "", query: ">", filter: (query) => [leaf(`match ${query}`)] },
    });
    expect(menu()?.querySelector<HTMLInputElement>(".context-menu-search")?.value).toBe(">");
    expect(menu()?.querySelector(".context-menu-results button")?.textContent).toBe("match >");
  });

  it("enters a picker group at its checked choice and leaves it for the parent or a search", () => {
    const { contextMenu } = setup();
    const picked = vi.fn();
    const preview = vi.fn();
    const choice = (label: string) => ({
      label,
      checked: () => label === "Peach",
      preview: { show: () => preview(label), end: () => preview(undefined) },
      run: () => picked(label),
    });
    const anchor = document.createElement("button");
    document.body.append(anchor);
    contextMenu.open({
      anchor,
      picker: true,
      items: [choice("Custom"), { label: "Warm", checked: () => true, submenu: [choice("Pink"), choice("Peach")] }],
      search: { placeholder: "Search", filter: () => [choice("Pine")] },
    });
    const search = menu()?.querySelector("input");
    const group = menu()?.querySelector(".has-submenu");
    expect.assert(search && group);
    const key = (key: string) =>
      search.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(group.classList.contains("highlighted")).toBe(true);
    expect(preview).not.toHaveBeenCalled();
    key("ArrowRight");
    expect(group.getAttribute("aria-expanded")).toBe("true");
    expect(preview).toHaveBeenLastCalledWith("Peach");
    key("ArrowDown");
    expect(preview).toHaveBeenLastCalledWith("Pink");
    key("Escape");
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(preview).toHaveBeenLastCalledWith(undefined);
    expect(document.activeElement).toBe(search);
    key("Enter");
    expect(preview).toHaveBeenLastCalledWith("Peach");
    search.value = "pine";
    search.dispatchEvent(new Event("input"));
    expect(group.getAttribute("aria-expanded")).toBe("false");
    expect(preview).toHaveBeenLastCalledWith(undefined);
    expect(picked).not.toHaveBeenCalled();
    key("Enter");
    expect(picked).toHaveBeenCalledExactlyOnceWith("Pine");
    expect(document.activeElement).toBe(anchor);
  });

  it("keeps an action beside a choice separate from choosing it, by pointer or keyboard", () => {
    const { contextMenu } = setup();
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const run = vi.fn();
    const action = vi.fn();
    const open = () => {
      contextMenu.open({
        anchor,
        picker: true,
        items: [
          {
            label: "Custom",
            checked: () => true,
            run,
            trailingAction: { label: "Save", glyph: "var(--icon-plus)", run: action },
          },
          { label: "Other", checked: () => false, run },
        ],
        search: { placeholder: "Search", filter: () => [] },
      });
      const buttons = menu()?.querySelectorAll("button");
      expect.assert(buttons);
      return [...buttons];
    };
    const key = (key: string) =>
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    const [choice, save, other] = open();
    expect(save.parentElement).toBe(choice.parentElement);
    expect(save.getAttribute("role")).toBe("menuitem");
    expect(save.getAttribute("aria-label")).toBe("Save");
    expect(save.hasAttribute("aria-checked")).toBe(false);
    key("ArrowDown");
    expect(other.classList.contains("highlighted")).toBe(true);
    key("ArrowUp");
    expect(choice.classList.contains("highlighted")).toBe(true);
    key("ArrowRight");
    expect(save.classList.contains("highlighted")).toBe(true);
    key("ArrowLeft");
    expect(choice.classList.contains("highlighted")).toBe(true);
    key("ArrowRight");
    key("Enter");
    expect(action).toHaveBeenCalledOnce();
    expect(run).not.toHaveBeenCalled();
    expect(menu()).toBeNull();
    expect(document.activeElement).toBe(anchor);
    open()[1].click();
    expect(action).toHaveBeenCalledTimes(2);
    expect(run).not.toHaveBeenCalled();
    open()[0].click();
    expect(run).toHaveBeenCalledOnce();
    expect(action).toHaveBeenCalledTimes(2);
  });

  it("opens a row that opens a file where Ctrl+Enter, Ctrl+Alt+Enter, a click or the middle button asks", async () => {
    const { contextMenu } = setup();
    const opened: string[] = [];
    const row = (name: string) => ({
      label: name,
      run: () => void opened.push(`${name} here`),
      openAt: (place: OpenPlace) => void opened.push(`${name} ${place}`),
    });
    const show = () => {
      contextMenu.open({ at: "top", items: [row("A"), row("B")], search: { placeholder: "", filter: () => [] } });
      return menu()?.querySelector<HTMLInputElement>(".context-menu-search") as HTMLInputElement;
    };
    const enter = (input: HTMLElement, init: KeyboardEventInit = {}) =>
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }));
    const second = () => (menu() as HTMLElement).querySelectorAll<HTMLElement>(".context-menu-items > button")[1];
    enter(show(), { ctrlKey: true });
    enter(show(), { ctrlKey: true, altKey: true });
    enter(show());
    show();
    second().dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true, altKey: true }));
    show();
    second().dispatchEvent(new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    await tick();
    expect(opened).toEqual(["A tab", "A side", "A here", "B side", "B tab"]);
    expect(menu()).toBeNull();
  });

  it("tells whoever opened a menu once a picked row has run, and not when it closes unpicked", () => {
    const { contextMenu, ran } = setup();
    const picked = vi.fn(() => ran.length);
    contextMenu.open({ menu: "tree", arg: "a", at: { x: 0, y: 0 }, picked });
    contextMenu.close();
    expect(picked).not.toHaveBeenCalled();

    contextMenu.open({ menu: "tree", arg: "a", at: { x: 0, y: 0 }, picked });
    menu()?.querySelector<HTMLButtonElement>("button")?.click();
    expect(picked).toHaveBeenCalledTimes(1);
    expect(picked).toHaveReturnedWith(1);
    expect(menu()).toBeNull();

    // A later menu opened without one hears nothing of the first's.
    contextMenu.open({ menu: "tree", arg: "a", at: { x: 0, y: 0 } });
    menu()?.querySelector<HTMLButtonElement>("button")?.click();
    expect(picked).toHaveBeenCalledTimes(1);
  });

  // What a row's action reads to open its own popover in the menu's place.
  it("says where the menu stood while its picked row's action starts, and nothing after", () => {
    const { contextMenu } = setup();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return (this.classList.contains("context-menu") ? { left: 30, top: 40 } : { left: 0, top: 0 }) as DOMRect;
    });
    const places: unknown[] = [];
    const row = { label: "Where", run: () => void places.push(contextMenu.pickedFrom()) };
    const anchor = document.body.appendChild(document.createElement("button"));
    contextMenu.open({ items: [row], at: { x: 30, y: 40 } });
    menu()?.querySelector("button")?.click();
    contextMenu.open({ items: [row], anchor });
    menu()?.querySelector("button")?.click();
    contextMenu.open({ items: [row], at: "top" });
    menu()?.querySelector("button")?.click();
    expect(places).toMatchObject([
      { at: { x: 30, y: 40 }, under: undefined },
      { at: { x: 30, y: 40 }, under: anchor },
      { at: "top", under: undefined },
    ]);
    expect(contextMenu.pickedFrom()).toBeUndefined();
  });

  it("opens a row's own menu in this one's place on a right-click, at the pointer or else under the row", async () => {
    const { contextMenu, ran } = setup();
    const row = { label: "notes", run: () => void ran.push(["opened", undefined]) };
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [
        { ...row, rightClickMenu: { menu: "tree", arg: { file: "notes.md" } } },
        { label: "plain", run: () => {} },
      ],
    });
    const [own, plain] = [...(menu()?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const unclaimed = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 6 });
    plain.dispatchEvent(unclaimed);
    expect(unclaimed.defaultPrevented).toBe(false);

    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 30, clientY: 40 });
    own.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    const replaced = menu() as HTMLElement;
    expect(document.querySelectorAll(".context-menu")).toHaveLength(1);
    expect(replaced.getAttribute("aria-label")).toBe("notes");
    expect([replaced.style.left, replaced.style.top]).toEqual(["30px", "40px"]);
    replaced.querySelector<HTMLButtonElement>("button")?.click();
    await tick();
    expect(ran).toEqual([["new", { file: "notes.md" }]]);
  });

  it("names a row's clicks, then its keys, a line each and three at most, unless hints are off", () => {
    const { contextMenu } = setup();
    const show = () => {
      contextMenu.open({
        at: { x: 0, y: 0 },
        items: [
          { label: "Open to the side", run: () => undefined, clicks: ["Mod+Alt+Click"] },
          { label: "Open in new tab", run: () => undefined, clicks: ["Mod+Click", "Middle-click"] },
          { label: "Sort", run: () => undefined, tooltip: "By name", clicks: ["Alt+Click"] },
          { label: "Tile", run: () => undefined, clicks: ["Mod+Click", "Middle-click"], keys: ["Mod+Enter"] },
          { label: "Zoom", run: () => undefined, keys: ["Alt+ArrowDown"] },
          { label: "Many", run: () => undefined, clicks: ["Click", "Middle-click", "Right-click"], keys: ["Enter"] },
        ],
      });
      return [...(menu() as HTMLElement).querySelectorAll<HTMLElement>("button")];
    };
    const [side, tab, sort, tile, zoom, many] = show();
    expect(side.dataset.tooltip).toBe("Ctrl + Alt + Click");
    expect(tab.dataset.tooltip).toBe("Ctrl + Click\nMiddle-click");
    expect(side.dataset).toMatchObject({ tooltipSide: "right", tooltipWait: "", tooltipHint: "" });
    // A row's own tooltip says what it does, and wins.
    expect(sort.dataset.tooltip).toBe("By name");
    expect(sort.dataset.tooltipHint).toBeUndefined();
    expect(tile.dataset.tooltip).toBe("Ctrl + Click\nMiddle-click\nCtrl + Enter");
    expect(zoom.dataset.tooltip).toBe("Alt + ↓");
    expect(many.dataset.tooltip).toBe("Click\nMiddle-click\nRight-click");

    menuHints.set(false);
    try {
      expect(show()[0].dataset.tooltip).toBeUndefined();
    } finally {
      menuHints.set(true);
    }
  });

  it("centres a menu opened at the top", () => {
    const { contextMenu } = setup();
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(500);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(400);
    contextMenu.open({ menu: "tree", at: "top" });
    const element = menu() as HTMLElement;
    expect(element.style.left).toBe("300px");
    expect(element.style.top).toBe("60px");
  });

  it("keeps a menu inside the viewport", () => {
    const { contextMenu } = setup();
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(300);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(200);
    contextMenu.open({ menu: "tree", at: { x: 290, y: 195 } });
    const element = menu() as HTMLElement;
    expect(Number.parseFloat(element.style.left)).toBeLessThanOrEqual(296);
    expect(Number.parseFloat(element.style.top)).toBeLessThanOrEqual(196);
  });

  // The check ends every row of a list that has a checkable one, so trailing
  // values keep one column; a flyout's row has none, its arrow in its place.
  it("keeps the check's place at the end of every row of a checkable list", () => {
    const { contextMenu } = setup();
    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    const rows = [...(menu()?.children ?? [])] as HTMLElement[];
    expect(rows.map((row) => row.lastElementChild?.className)).toEqual([
      "menu-item-check",
      "context-submenu",
      "menu-item-check",
      "menu-item-check",
      "menu-item-check",
      "menu-item-check",
    ]);
    expect(rows[1].querySelector(":scope > .menu-item-check")).toBeNull();
    // The flyout's own list has nothing checkable, so no place for a check.
    expect(rows[1].querySelector(".context-submenu .menu-item-check")).toBeNull();
  });

  it("draws a sort's direction after its label, then its trailing detail and the check", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      items: [
        { label: "Date modified", run: vi.fn(), checked: () => true, direction: "descending", detail: "Default" },
        { label: "Name", run: vi.fn(), checked: () => false, direction: "ascending" },
      ],
      at: { x: 0, y: 0 },
    });
    const [modified, name] = [...(menu()?.children ?? [])] as HTMLElement[];
    expect([...modified.childNodes].map((node) => (node as Element).className ?? node.textContent)).toEqual([
      "context-menu-name",
      "context-menu-direction is-descending",
      "context-menu-detail",
      "menu-item-check",
    ]);
    expect(name.querySelector(".context-menu-direction")?.className).toBe("context-menu-direction is-ascending");
  });

  it("draws a busy row's spinner after its trailing detail, named, before the check", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      items: [{ label: "Act two", run: vi.fn(), checked: () => true, detail: "notes", busy: "Working" }],
      at: { x: 0, y: 0 },
    });
    const [row] = [...(menu()?.children ?? [])] as HTMLElement[];
    expect([...row.children].map((child) => child.getAttribute("class"))).toEqual([
      "context-menu-name",
      "context-menu-detail",
      "spinner context-menu-busy",
      "menu-item-check",
    ]);
    const spinner = row.querySelector(".context-menu-busy");
    expect([spinner?.getAttribute("role"), spinner?.getAttribute("aria-label")]).toEqual(["img", "Working"]);
    expect(spinner?.hasAttribute("aria-hidden")).toBe(false);
  });

  describe("a flyout of tiles", () => {
    function openWithTiles() {
      const { contextMenu } = setup();
      let frame = "wide";
      let marked = false;
      const frameTile = (id: string, label: string) => ({
        label,
        glyph: `var(--icon-${id})`,
        radio: true,
        checked: () => frame === id,
        pick: () => {
          frame = id;
        },
      });
      contextMenu.open({
        at: { x: 0, y: 0 },
        items: [
          {
            label: "Guides",
            tiles: () => [
              { label: "Frames", tiles: [frameTile("wide", "Wide"), frameTile("tall", "Tall")] },
              {
                label: "Marks",
                tiles: [
                  {
                    label: "Center",
                    glyph: "var(--icon-plus)",
                    tooltip: "The frame's center",
                    checked: () => marked,
                    pick: () => {
                      marked = !marked;
                    },
                  },
                ],
              },
            ],
          },
          { label: "Bookmark", run() {} },
        ],
      });
      const element = menu() as HTMLElement;
      const tiles = () => [...element.querySelectorAll<HTMLButtonElement>(".context-menu-tile")];
      const checked = () => tiles().map((tile) => tile.getAttribute("aria-checked"));
      return { element, tiles, checked, state: () => ({ frame, marked }) };
    }

    it("hangs off its row like any flyout, its tiles under their headings, glyphs from their tokens", () => {
      const { element, tiles, checked } = openWithTiles();
      const row = element.querySelector(".has-submenu") as HTMLElement;
      expect(row.firstChild?.textContent).toBe("Guides");
      const flyout = row.querySelector(".context-submenu") as HTMLElement;
      expect(flyout.classList.contains("is-tiles")).toBe(true);
      const groups = [...flyout.querySelectorAll(".context-menu-tiles")];
      expect(groups.map((group) => group.getAttribute("aria-label"))).toEqual(["Frames", "Marks"]);
      expect(groups.map((group) => group.querySelector(".context-menu-tiles-heading")?.textContent)).toEqual([
        "Frames",
        "Marks",
      ]);
      expect(tiles().map((tile) => tile.textContent)).toEqual(["Wide", "Tall", "Center"]);
      expect(tiles().map((tile) => tile.getAttribute("role"))).toEqual([
        "menuitemradio",
        "menuitemradio",
        "menuitemcheckbox",
      ]);
      expect(checked()).toEqual(["true", "false", "false"]);
      const glyph = tiles()[1].querySelector<HTMLElement>(".context-menu-tile-glyph");
      expect(glyph?.style.getPropertyValue("--glyph")).toBe("var(--icon-tall)");
      expect(tiles()[2].dataset.tooltip).toBe("The frame's center");
      // Hovered, not picked: the keys walk the list's own rows.
      expect(row.querySelector(".menu-item-check")).toBeNull();
    });

    it("draws a section's slider under its tiles, its value after the label, applied as it moves", () => {
      const { contextMenu } = setup();
      let kept = 7;
      contextMenu.open({
        at: { x: 0, y: 0 },
        items: [
          {
            label: "Guides",
            tiles: () => [
              {
                label: "Frames",
                tiles: [],
                range: {
                  label: "Protection",
                  min: 0,
                  max: 25,
                  step: 1,
                  tooltip: "Room kept around each frame",
                  value: () => kept,
                  format: (percent) => `${percent}%`,
                  change: (percent) => {
                    kept = percent;
                  },
                },
              },
            ],
          },
          { label: "Bookmark", run() {} },
        ],
      });
      const row = menu()?.querySelector(".context-menu-tiles")?.lastElementChild as HTMLElement;
      expect([row.className, row.dataset.tooltip]).toEqual(["context-menu-tiles-range", "Room kept around each frame"]);
      const input = row.querySelector("input") as HTMLInputElement;
      expect([input.type, input.min, input.max, input.step, input.value]).toEqual(["range", "0", "25", "1", "7"]);
      expect([input.getAttribute("aria-label"), input.getAttribute("aria-valuetext")]).toEqual(["Protection", "7%"]);
      // The value's slot is as wide as either end's, the current one shown.
      const values = () => [...row.querySelectorAll(".context-menu-slider-name")].map((name) => name.textContent);
      const shown = () => row.querySelector(".context-menu-slider-name.current")?.textContent;
      expect([values(), shown()]).toEqual([["(0%)", "(25%)", "(7%)"], "(7%)"]);
      input.value = "12";
      input.dispatchEvent(new Event("input"));
      expect([kept, shown(), input.getAttribute("aria-valuetext"), menu() !== null]).toEqual([
        12,
        "(12%)",
        "12%",
        true,
      ]);
      // Pointing at a row outside the flyout takes the focus that holds it open.
      input.focus();
      menu()
        ?.querySelector<HTMLElement>(":scope > button")
        ?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
      expect(document.activeElement).not.toBe(input);
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      expect(menu()).toBeNull();
    });

    it("applies a tile at once, leaves the menu open, and redraws every tile whether it is on", () => {
      const { tiles, checked, state } = openWithTiles();
      tiles()[1].click();
      expect(state()).toEqual({ frame: "tall", marked: false });
      expect(checked()).toEqual(["false", "true", "false"]);
      expect(menu()).not.toBeNull();
      tiles()[2].click();
      expect(state()).toEqual({ frame: "tall", marked: true });
      expect(checked()).toEqual(["false", "true", "true"]);
      expect(menu()).not.toBeNull();
    });

    // A right-click on what the item stands for, a viewer's guides switch,
    // opens its tiles alone.
    it("opens as the whole menu, named by its item, a tile still leaving it open", () => {
      const { contextMenu } = setup();
      let marked = false;
      const center = {
        label: "Center",
        glyph: "var(--icon-plus)",
        checked: () => marked,
        pick: () => {
          marked = !marked;
        },
      };
      contextMenu.open({
        at: { x: 0, y: 0 },
        flyoutOf: { label: "Guides", tiles: [{ label: "Marks", tiles: [center] }] },
      });
      const element = menu() as HTMLElement;
      expect([element.getAttribute("aria-label"), element.classList.contains("is-tiles")]).toEqual(["Guides", true]);
      expect([...element.children].map((child) => child.className)).toEqual(["context-menu-tiles"]);
      const tile = element.querySelector(".context-menu-tile") as HTMLButtonElement;
      tile.click();
      expect([marked, tile.getAttribute("aria-checked"), menu()]).toEqual([true, "true", element]);
    });

    // A run of picks keeps it open; once the pointer has been out of it a
    // moment after one, nobody is using it.
    it("closes a moment after the pointer leaves it once a tile is picked, and not before one is", () => {
      vi.useFakeTimers();
      try {
        const { element, tiles } = openWithTiles();
        const enter = () => element.dispatchEvent(new MouseEvent("mouseenter"));
        const leave = () => element.dispatchEvent(new MouseEvent("mouseleave"));
        enter();
        leave();
        vi.advanceTimersByTime(1000);
        expect(menu()).not.toBeNull();

        enter();
        tiles()[1].click();
        leave();
        vi.advanceTimersByTime(200);
        enter();
        vi.advanceTimersByTime(1000);
        expect(menu()).not.toBeNull();

        leave();
        vi.advanceTimersByTime(299);
        expect(menu()).not.toBeNull();
        vi.advanceTimersByTime(1);
        expect(menu()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });

    // A slider dragged past its panel's edge leaves the menu with the button
    // still down.
    it("waits for a held button, and closes a moment after it is let go outside", () => {
      vi.useFakeTimers();
      try {
        const { element, tiles } = openWithTiles();
        element.dispatchEvent(new MouseEvent("mouseenter"));
        tiles()[2].click();
        element.dispatchEvent(new MouseEvent("mouseleave", { buttons: 1 }));
        vi.advanceTimersByTime(1000);
        expect(menu()).not.toBeNull();
        window.dispatchEvent(new MouseEvent("mouseup"));
        vi.advanceTimersByTime(300);
        expect(menu()).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe("a menu opened by pointing at its anchor", () => {
    let opened: ReturnType<typeof setup>["contextMenu"] | undefined;
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      opened?.dispose();
      vi.useRealTimers();
    });

    function point() {
      const { contextMenu } = setup();
      opened = contextMenu;
      const anchor = document.createElement("button");
      const field = document.createElement("input");
      document.body.append(anchor, field);
      field.focus();
      const run = vi.fn();
      const items = [{ label: "Lasso", checked: () => true, run }];
      contextMenu.open({ items, anchor, picker: true, onHover: true });
      return { anchor, field, run, element: menu() as HTMLElement };
    }

    it("closes a moment after the pointer leaves it and its anchor, and not on the way between them", () => {
      const { anchor, element } = point();
      anchor.dispatchEvent(new MouseEvent("mouseleave"));
      vi.advanceTimersByTime(200);
      element.dispatchEvent(new MouseEvent("mouseenter"));
      vi.advanceTimersByTime(1000);
      expect(menu()).toBe(element);

      element.dispatchEvent(new MouseEvent("mouseleave"));
      vi.advanceTimersByTime(299);
      expect(menu()).toBe(element);
      vi.advanceTimersByTime(1);
      expect(menu()).toBeNull();
    });

    it("leaves focus where it was, through a pick too, with no row lit ahead of the pointer", () => {
      const { field, run, element } = point();
      expect(document.activeElement).toBe(field);
      expect(element.querySelector(".highlighted")).toBeNull();
      const row = element.querySelector("button") as HTMLButtonElement;
      expect(row.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
      row.click();
      expect(run).toHaveBeenCalledTimes(1);
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(field);
    });

    it("closes at a key, which still reaches what has focus", () => {
      const { field } = point();
      const heard = vi.fn();
      field.addEventListener("keydown", heard);
      field.dispatchEvent(new KeyboardEvent("keydown", { key: "a", bubbles: true }));
      expect(menu()).toBeNull();
      expect(heard).toHaveBeenCalledTimes(1);
    });
  });

  // jsdom lays nothing out: each flyout's size and each row's box come from
  // stubs, in a 1000-by-600 window. A flyout is placed as it shows, when the
  // pointer reaches its row.
  describe("a flyout's place", () => {
    // An open menu keeps listening for keys on the window.
    let opened: ReturnType<typeof setup>["contextMenu"] | undefined;
    afterEach(() => {
      opened?.dispose();
      vi.restoreAllMocks();
    });

    function openNested(search = false) {
      const { contextMenu } = setup();
      opened = contextMenu;
      vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
      vi.spyOn(window, "innerHeight", "get").mockReturnValue(600);
      const sizes = new Map<Element, { width: number; height: number }>();
      const boxes = new Map<Element, DOMRect>();
      vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (this: HTMLElement) {
        return sizes.get(this)?.width ?? 160;
      });
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return sizes.get(this)?.height ?? 100;
      });
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
        return boxes.get(this) ?? new DOMRect(0, 0, 0, 0);
      });
      const bundle = { label: "Bundle", submenu: [{ label: "300", run() {} }] };
      contextMenu.open({
        at: { x: 0, y: 0 },
        items: [
          {
            label: "Looks",
            submenu: [bundle, { label: "Warm", run() {} }],
            ...(search ? { search: { placeholder: "Search looks", filter: () => [] } } : {}),
          },
          { label: "Bookmark", group: "bookmark", run() {} },
        ],
      });
      const looks = menu()?.querySelector<HTMLElement>(":scope > .has-submenu") as HTMLElement;
      const inner = looks.querySelector<HTMLElement>(".context-submenu .has-submenu") as HTMLElement;
      const flyoutOf = (row: HTMLElement) => row.querySelector<HTMLElement>(":scope > .context-submenu") as HTMLElement;
      // Where a row is, how big its flyout is, and the pointer reaching it.
      const show = (row: HTMLElement, box: DOMRect, flyout: { width: number; height: number }) => {
        boxes.set(row, box);
        sizes.set(flyoutOf(row), flyout);
        row.dispatchEvent(new MouseEvent("mouseenter"));
        const { left, right, top, maxHeight } = flyoutOf(row).style;
        return { left, right, top, maxHeight, opensLeft: row.classList.contains("opens-left") };
      };
      return { looks, inner, show, flyoutOf, sizes };
    }

    it("opens beside its row to the right, its first row level with it", () => {
      const { looks, show } = openNested();
      expect(show(looks, new DOMRect(104, 50, 152, 25), { width: 200, height: 120 })).toEqual({
        left: "256px",
        right: "auto",
        top: "50px",
        maxHeight: "",
        opensLeft: false,
      });
    });

    it("opens to the left where the right has no room, held by its right edge", () => {
      const { looks, show } = openNested();
      expect(show(looks, new DOMRect(748, 50, 152, 25), { width: 200, height: 120 })).toMatchObject({
        left: "auto",
        right: "252px",
        opensLeft: true,
      });
    });

    it("opens a flyout inside one that opened left to the left too, though the right has room", () => {
      const { looks, inner, show } = openNested();
      show(looks, new DOMRect(748, 50, 152, 25), { width: 200, height: 120 });
      expect(show(inner, new DOMRect(552, 50, 192, 25), { width: 200, height: 120 })).toMatchObject({
        right: "448px",
        opensLeft: true,
      });
    });

    it("switches a flyout inside one that opened left to the right where the left has no room", () => {
      const { looks, inner, show } = openNested();
      show(looks, new DOMRect(400, 50, 152, 25), { width: 200, height: 120 });
      expect(show(inner, new DOMRect(150, 50, 192, 25), { width: 300, height: 120 })).toMatchObject({
        left: "342px",
        opensLeft: false,
      });
    });

    // 316px of room on the left and 276 on the right, for a 450-wide flyout.
    it("takes the roomier side where neither holds it, moved in to fit over its parent", () => {
      const { looks, show } = openNested();
      expect(show(looks, new DOMRect(320, 50, 400, 25), { width: 450, height: 120 })).toMatchObject({
        left: "auto",
        right: "546px",
        opensLeft: true,
      });
    });

    it("is lifted to end inside the window, and held to its height to scroll when taller", () => {
      const { looks, show } = openNested();
      expect(show(looks, new DOMRect(104, 500, 152, 25), { width: 200, height: 200 })).toMatchObject({
        top: "396px",
        maxHeight: "",
      });
      expect(show(looks, new DOMRect(104, 500, 152, 25), { width: 200, height: 900 })).toMatchObject({
        top: "4px",
        maxHeight: "592px",
      });
    });

    it("follows its row when the list holding the row scrolls, leaving the flyouts outside that list", () => {
      const { looks, inner, show, flyoutOf } = openNested();
      show(looks, new DOMRect(104, 50, 152, 25), { width: 200, height: 120 });
      show(inner, new DOMRect(260, 90, 192, 25), { width: 200, height: 120 });
      looks.getBoundingClientRect = () => new DOMRect(104, 10, 152, 25);
      inner.getBoundingClientRect = () => new DOMRect(260, 82, 192, 25);
      flyoutOf(looks).dispatchEvent(new Event("scroll"));
      expect([flyoutOf(looks).style.top, flyoutOf(inner).style.top]).toEqual(["50px", "82px"]);
    });

    it("keeps a search flyout at the width it first showed at, widening only into the room on its side", () => {
      const { looks, show, flyoutOf, sizes } = openNested(true);
      show(looks, new DOMRect(104, 50, 152, 25), { width: 200, height: 120 });
      expect([flyoutOf(looks).style.minWidth, flyoutOf(looks).style.maxWidth]).toEqual(["200px", "740px"]);
      sizes.set(flyoutOf(looks), { width: 320, height: 120 });
      looks.dispatchEvent(new MouseEvent("mouseenter"));
      expect([flyoutOf(looks).style.minWidth, flyoutOf(looks).style.maxWidth]).toEqual(["200px", "740px"]);
    });
  });

  // A 160-by-100 menu, its anchor's top 30px above the bottom of a 400-tall
  // viewport.
  it("opens above an anchor with no room below it, a searchable one keeping the size it opened at", () => {
    const { contextMenu } = setup();
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(800);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(160);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(100);
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const rect = (top: number) => ({ top, bottom: top + 26, left: 20, right: 100 }) as DOMRect;
    const anchorRect = vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(rect(370));
    const search = { placeholder: "", filter: () => [] };

    contextMenu.open({ menu: "tree", anchor });
    expect(menu()?.style.top).toBe("266px");
    expect(menu()?.style.minHeight).toBe("");

    contextMenu.open({ menu: "tree", anchor, search });
    expect(menu()?.style.top).toBe("266px");
    expect([menu()?.style.minWidth, menu()?.style.minHeight]).toEqual(["160px", "100px"]);

    anchorRect.mockReturnValue(rect(40));
    contextMenu.open({ menu: "tree", anchor, search });
    expect(menu()?.style.top).toBe("70px");
    expect(menu()?.style.minHeight).toBe("");
    vi.restoreAllMocks();
  });

  it("fits a picker's list on the roomier side of its anchor, shortened, rather than over it", () => {
    const { contextMenu } = setup();
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(400);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.style.maxHeight ? Number.parseFloat(this.style.maxHeight) : 300;
    });
    const anchor = document.createElement("button");
    document.body.append(anchor);
    const rect = (top: number) => ({ top, bottom: top + 26, left: 20, right: 100, width: 80 }) as DOMRect;
    const anchorRect = vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(rect(150));

    contextMenu.open({ items: [{ label: "A", run() {} }], anchor, picker: true });
    expect([menu()?.style.top, menu()?.style.maxHeight]).toEqual(["180px", "216px"]);

    anchorRect.mockReturnValue(rect(300));
    contextMenu.open({ items: [{ label: "A", run() {} }], anchor, picker: true });
    expect([menu()?.style.top, menu()?.style.maxHeight]).toEqual(["4px", "292px"]);
    vi.restoreAllMocks();
  });

  // A dialog's Escape outranks a menu's in the keybinding chain; a menu
  // opened inside one must still close first.
  it("a search box takes its own Escape ahead of a heavier binding, and focus goes back to the anchor", () => {
    const { contextMenu, ran, keybindings } = setup();
    keybindings.register({ key: "Escape", command: "check", weight: 200 });
    const anchor = document.createElement("button");
    document.body.append(anchor);
    contextMenu.open({ menu: "tree", anchor, search: { placeholder: "", filter: () => [] } });
    const input = menu()?.querySelector<HTMLInputElement>(".context-menu-search") as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    const escapeKey = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    input.dispatchEvent(escapeKey);
    expect(escapeKey.defaultPrevented).toBe(true);
    expect(menu()).toBeNull();
    expect(ran).toEqual([]);
    expect(document.activeElement).toBe(anchor);
  });

  // A right-click menu has no anchor: a pick from it hands the keyboard back
  // to the surface it was opened over, such as a Flow graph for its Undo.
  it("a menu opened at a point gives focus back to what had it before", () => {
    const { contextMenu, ran } = setup();
    const canvas = document.createElement("div");
    canvas.tabIndex = -1;
    document.body.append(canvas);
    canvas.focus();
    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    const row = [...(menu()?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "rename");
    row?.focus();
    row?.click();
    expect(ran).toEqual([["rename", undefined]]);
    expect(document.activeElement).toBe(canvas);
  });

  // A ⋮ stands for the menu a right-click on its picture opens; the keys
  // still go back to the surface, the picture's tab.
  it("a menu opened at a point gives focus back to what had it, though an anchor stands for it", () => {
    const { contextMenu, ran } = setup();
    const surface = document.createElement("div");
    surface.tabIndex = -1;
    const anchor = document.createElement("button");
    document.body.append(surface, anchor);
    surface.focus();
    contextMenu.open({ menu: "tree", anchor, at: { x: 0, y: 0 } });
    const row = [...(menu()?.querySelectorAll("button") ?? [])].find((button) => button.textContent === "rename");
    row?.focus();
    row?.click();
    expect(ran).toEqual([["rename", undefined]]);
    expect([document.activeElement, anchor.getAttribute("aria-expanded")]).toEqual([surface, "false"]);
  });

  // A click selecting a static row's value for copying focuses it, where a
  // plain span would drop focus to the page and leave nothing to hand back.
  it("a static row's value takes focus, and closing still hands focus back", () => {
    const { contextMenu } = setup();
    const canvas = document.createElement("div");
    canvas.tabIndex = -1;
    document.body.append(canvas);
    canvas.focus();
    contextMenu.open({
      items: [
        { label: "Id", detail: "generateImage-3" },
        { label: "Pick", detail: "a hint", run() {} },
      ],
      at: { x: 0, y: 0 },
    });
    const [value, hint] = [...(menu()?.querySelectorAll<HTMLElement>(".context-menu-detail") ?? [])];
    expect(value.getAttribute("tabindex")).toBe("-1");
    expect(hint.hasAttribute("tabindex")).toBe(false);
    value.focus();
    expect(document.activeElement).toBe(value);
    contextMenu.close();
    expect(document.activeElement).toBe(canvas);
  });

  // Full screen shows its own element alone: a menu on the page would be
  // unseen there, as a video player's More options would.
  it("opens inside the full-screen element while one is up", () => {
    const { contextMenu } = setup();
    const frame = document.createElement("div");
    document.body.append(frame);
    Object.defineProperty(document, "fullscreenElement", { value: frame, configurable: true });
    try {
      contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
      expect(menu()?.parentElement).toBe(frame);
      contextMenu.close();
    } finally {
      Object.defineProperty(document, "fullscreenElement", { value: null, configurable: true });
    }
    contextMenu.open({ menu: "tree", at: { x: 0, y: 0 } });
    expect(menu()?.parentElement).toBe(document.body);
  });

  it("a searchable menu's highlight starts on its checked row, and a query's on its first match", () => {
    const { contextMenu } = setup();
    const row = (label: string, checked = false) => ({ label, run() {}, checked: () => checked });
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [row("A"), row("B", true), row("C")],
      search: { placeholder: "", filter: () => [row("C"), row("B", true)] },
    });
    const highlighted = (list: string) => menu()?.querySelector(`${list} .highlighted`)?.textContent;
    expect(highlighted(".context-menu-items")).toBe("B");
    const input = menu()?.querySelector<HTMLInputElement>(".context-menu-search") as HTMLInputElement;
    input.value = "x";
    input.dispatchEvent(new Event("input"));
    expect(highlighted(".context-menu-results")).toBe("C");
  });

  describe("a slider under the list", () => {
    const stops = [
      { value: "", label: "Default", ring: true },
      { value: "low", label: "Low" },
      { value: "high", label: "High" },
    ];

    function openWithSlider(value: string, preview?: MenuSlider["preview"]) {
      const { contextMenu } = setup();
      const changes: string[] = [];
      const row = (label: string) => ({ label, run() {} });
      contextMenu.open({
        at: { x: 0, y: 0 },
        items: [row("A"), row("B")],
        search: { placeholder: "", filter: (query) => (query === "none" ? [] : [row("A")]) },
        slider: { label: "Effort", stops, value, change: (picked) => void changes.push(picked), preview },
      });
      const element = menu() as HTMLElement;
      const search = element.querySelector<HTMLInputElement>(".context-menu-search") as HTMLInputElement;
      const slider = element.querySelector<HTMLInputElement>(".context-menu-slider-input") as HTMLInputElement;
      const current = () => element.querySelector(".context-menu-slider-name.current")?.textContent;
      const key = (target: HTMLElement, name: string) =>
        target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
      return { element, search, slider, current, key, changes };
    }

    it("sits last, outside the list, its stops drawn and the current one named after its label", () => {
      const { element, slider, current } = openWithSlider("low");
      expect(element.lastElementChild?.classList.contains("context-menu-slider")).toBe(true);
      expect(element.querySelector(".context-menu-items .context-menu-slider")).toBeNull();
      const marks = [...element.querySelectorAll(".context-menu-slider-stop")];
      expect(marks.map((mark) => mark.classList.contains("ring"))).toEqual([true, false, false]);
      expect(slider.max).toBe("2");
      expect(slider.value).toBe("1");
      expect(slider.getAttribute("aria-label")).toBe("Effort");
      expect(slider.getAttribute("aria-valuetext")).toBe("Low");
      expect(current()).toBe("(Low)");
    });

    it("applies each move at once and leaves the menu open", () => {
      const { slider, current, changes } = openWithSlider("");
      slider.value = "2";
      slider.dispatchEvent(new Event("input"));
      expect(changes).toEqual(["high"]);
      expect(current()).toBe("(High)");
      expect(slider.getAttribute("aria-valuetext")).toBe("High");
      expect(menu()).not.toBeNull();
    });

    // Closing the menu takes a knob still held from under the pointer, and a
    // browser then reports the stop it was on as picked.
    it("shows the stops passed where it is asked to, and applies only the one it is let go on", () => {
      const shown: string[] = [];
      const preview = { show: (value: string) => void shown.push(value), end: () => void shown.push("end") };
      const move = (slider: HTMLInputElement, value: string) => {
        slider.value = value;
        slider.dispatchEvent(new Event("input"));
      };
      const { slider, current, changes, key } = openWithSlider("", preview);
      move(slider, "1");
      move(slider, "2");
      expect([shown, changes, current()]).toEqual([["low", "high"], [], "(High)"]);
      slider.dispatchEvent(new Event("change"));
      expect(changes).toEqual(["high"]);
      key(slider, "Escape");
      expect([shown, changes]).toEqual([["low", "high"], ["high"]]);

      shown.length = 0;
      const held = openWithSlider("low", preview);
      move(held.slider, "2");
      held.key(held.slider, "Escape");
      held.slider.dispatchEvent(new Event("change"));
      expect([shown, held.changes]).toEqual([["high", "end"], []]);
    });

    it("is one more stop for ↑/↓ past either end of the rows, and Enter or Escape there closes the menu", () => {
      const { element, search, slider, key } = openWithSlider("");
      const rows = () => [...element.querySelectorAll<HTMLElement>(".context-menu-items > button")];
      const row = element.querySelector(".context-menu-slider-row") as HTMLElement;
      key(search, "ArrowDown");
      expect(rows()[1].classList.contains("highlighted")).toBe(true);
      key(search, "ArrowDown");
      expect(document.activeElement).toBe(slider);
      expect(row.classList.contains("highlighted")).toBe(true);
      expect(rows().some((button) => button.classList.contains("highlighted"))).toBe(false);

      key(slider, "ArrowDown");
      expect(document.activeElement).toBe(search);
      expect(row.classList.contains("highlighted")).toBe(false);
      expect(rows()[0].classList.contains("highlighted")).toBe(true);
      key(search, "ArrowUp");
      expect(document.activeElement).toBe(slider);
      key(slider, "ArrowUp");
      expect(rows()[1].classList.contains("highlighted")).toBe(true);

      key(search, "ArrowDown");
      key(slider, "Enter");
      expect(menu()).toBeNull();

      const reopened = openWithSlider("");
      reopened.key(reopened.slider, "Escape");
      expect(menu()).toBeNull();
    });

    it("stays while a search filters the list, and is reached from a search with no matches", () => {
      const { element, search, slider, key } = openWithSlider("");
      search.value = "none";
      search.dispatchEvent(new Event("input"));
      expect(element.querySelector(".context-menu-slider")).not.toBeNull();
      key(search, "ArrowDown");
      expect(document.activeElement).toBe(slider);
    });
  });

  it("draws a row's label alone in the font it names", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [{ label: "Courier New", font: '"Courier New"', detail: "Not monospaced" }],
    });
    const row = menu()?.querySelector(".context-menu-label") as HTMLElement;
    const label = row.querySelector<HTMLElement>(".context-menu-name");
    expect([label?.textContent, label?.style.fontFamily]).toEqual([
      "Courier New",
      asStyled("font-family", '"Courier New"'),
    ]);
    expect(row.querySelector(".context-menu-detail")?.parentElement).toBe(row);
  });

  it("draws a row's mark as a dot after its label, its tooltip and the row's name saying what it marks", () => {
    const { contextMenu } = setup();
    contextMenu.open({ at: { x: 0, y: 0 }, items: [{ label: "Courier Prime", mark: "Default", run() {} }] });
    const row = menu()?.querySelector("button") as HTMLButtonElement;
    const mark = row.querySelector<HTMLElement>(".context-menu-mark");
    expect(mark?.previousSibling?.textContent).toBe("Courier Prime");
    expect([mark?.dataset.tooltip, mark?.getAttribute("aria-hidden")]).toEqual(["Default", "true"]);
    expect(row.getAttribute("aria-label")).toBe("Courier Prime, Default");
  });

  it("keeps a sort's direction against its label, the mark after it", () => {
    const { contextMenu } = setup();
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [{ label: "Name", direction: "ascending", mark: "Default", run() {} }],
    });
    const row = menu()?.querySelector("button") as HTMLButtonElement;
    expect(row.querySelector(".context-menu-direction")?.nextElementSibling?.className).toBe("context-menu-mark");
  });

  // A select's keys, for a picker's list with no search box to take them.
  describe("a picker's menu", () => {
    function openPicker(labels = ["Light", "Dark", "System"], hugsRows = false) {
      const { contextMenu, ran, keybindings } = setup();
      const anchor = document.createElement("button");
      document.body.append(anchor);
      const rect = { x: 0, y: 0, top: 0, left: 0, width: 300, height: 20, right: 300, bottom: 20 };
      anchor.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect });
      const picked: string[] = [];
      const row = (label: string, checked = false) => ({
        label,
        run: () => void picked.push(label),
        checked: () => checked,
      });
      contextMenu.open({ items: labels.map((label) => row(label, label === "Dark")), anchor, picker: true, hugsRows });
      const element = menu() as HTMLElement;
      const rows = () => [...element.querySelectorAll<HTMLElement>("button")];
      const highlighted = () => element.querySelector(".highlighted")?.textContent;
      const key = (name: string, init: KeyboardEventInit = {}) => {
        const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
        (document.activeElement ?? document.body).dispatchEvent(event);
        return event;
      };
      return { contextMenu, ran, keybindings, anchor, element, rows, highlighted, key, picked };
    }

    it("takes focus, its highlight on the checked row, named to a screen reader", () => {
      const { element, rows, highlighted } = openPicker();
      expect(document.activeElement).toBe(element);
      expect(highlighted()).toBe("Dark");
      expect(element.getAttribute("aria-activedescendant")).toBe(rows()[1].id);
    });

    it("is at least as wide as its anchor, unless it hugs its rows", () => {
      const { contextMenu, element } = openPicker();
      expect(element.style.minWidth).toBe("300px");
      contextMenu.close();
      expect(openPicker(["Light"], true).element.style.minWidth).toBe("");
    });

    it("scrolls its rows, in a box of their own beside a search box or a slider", () => {
      const { contextMenu, anchor, key } = openPicker();
      const items = ["A", "B"].map((label) => ({ label, run() {} }));
      const slider = { label: "Thicken", stops: [{ value: "0", label: "None" }], value: "0", change: () => {} };
      const drawn = () => {
        const boxed = menu()?.querySelectorAll(":scope > .context-menu-items > button").length;
        return [menu()?.classList.contains("scrolls"), boxed];
      };
      expect(drawn()).toEqual([true, 0]);
      contextMenu.open({ items, anchor, picker: true, search: { placeholder: "", filter: () => [] } });
      expect(drawn()).toEqual([false, 2]);
      contextMenu.open({ items, anchor });
      expect(drawn()).toEqual([false, 0]);

      contextMenu.open({ items, anchor, picker: true, slider });
      expect(drawn()).toEqual([false, 2]);
      expect(menu()?.lastElementChild?.className).toBe("context-menu-slider");
      key("End");
      expect(menu()?.querySelector(".highlighted")?.textContent).toBe("B");
      key("ArrowDown");
      expect(document.activeElement?.className).toBe("context-menu-slider-input");
    });

    it.each([
      [["Thin", "Regular", "Black"], "Black", "Thin"],
      [["Regular"], "Regular", "Regular"],
    ])("goes from a slider under %j up to the last of them and down to the first", (labels, last, first) => {
      const { contextMenu, anchor, key } = openPicker();
      const slider = { label: "Thicken", stops: [{ value: "0", label: "None" }], value: "0", change: () => {} };
      contextMenu.open({ items: labels.map((label) => ({ label, run() {} })), anchor, picker: true, slider });
      const press = (name: string) => {
        key(name);
        return document.activeElement === menu() ? menu()?.querySelector("button.highlighted")?.textContent : "slider";
      };
      key("End");
      expect([press("ArrowDown"), press("ArrowUp"), press("ArrowDown"), press("ArrowDown")]).toEqual([
        "slider",
        last,
        "slider",
        first,
      ]);
    });

    it("walks its rows with the arrow keys and picks with Enter or Space", () => {
      const { key, highlighted, picked, element, rows } = openPicker();
      key("ArrowDown");
      expect(highlighted()).toBe("System");
      expect(element.getAttribute("aria-activedescendant")).toBe(rows()[2].id);
      key("ArrowDown");
      expect(highlighted()).toBe("Light");
      key("ArrowUp");
      expect(highlighted()).toBe("System");
      expect(key("Enter").defaultPrevented).toBe(true);
      expect(picked).toEqual(["System"]);
      expect(menu()).toBeNull();

      const again = openPicker();
      again.key(" ");
      expect(again.picked).toEqual(["Dark"]);
    });

    it("keeps Enter on the same action when a pending check adds rows above it", () => {
      const { contextMenu, anchor, key } = openPicker();
      const picked: string[] = [];
      const api = { label: "Provider", run: () => void picked.push("api") };
      const app = { label: "Provider", run: () => void picked.push("app") };
      const items = [{ label: "Other", run() {} }, api];
      contextMenu.open({ anchor, picker: true, items });
      key("ArrowDown");
      contextMenu.open({ anchor, picker: true, items: [app, ...items] });
      key("Enter");
      expect(picked).toEqual(["api"]);
    });

    it("calls its checkable rows radio items, a choice of one value, not checkboxes", () => {
      const { rows } = openPicker();
      expect(rows().map((row) => row.getAttribute("role"))).toEqual([
        "menuitemradio",
        "menuitemradio",
        "menuitemradio",
      ]);
      expect(rows()[1].getAttribute("aria-checked")).toBe("true");
    });

    it("calls a toggle among its rows a checkbox, on or off by itself", () => {
      const { contextMenu } = setup();
      const anchor = document.createElement("button");
      document.body.append(anchor);
      const items = [
        { label: "Text", run: () => {}, checked: () => true },
        { label: "Bold", run: () => {}, checked: () => false, toggle: true },
      ];
      contextMenu.open({ items, anchor, picker: true });
      const rows = [...(menu() as HTMLElement).querySelectorAll("button")];
      expect(rows.map((row) => row.getAttribute("role"))).toEqual(["menuitemradio", "menuitemcheckbox"]);
    });

    it("jumps to its first and last rows with Home and End", () => {
      const { key, highlighted } = openPicker();
      expect(key("End").defaultPrevented).toBe(true);
      expect(highlighted()).toBe("System");
      key("Home");
      expect(highlighted()).toBe("Light");
    });

    it("jumps to the next row starting with what was typed within a second, a key again stepping on", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { key, highlighted, picked } = openPicker(["Default", "1:1", "16:9", "9:16", "2:3", "21:9"]);
        const later = () => vi.setSystemTime(Date.now() + 1500);
        expect(key("1").defaultPrevented).toBe(true);
        expect(highlighted()).toBe("1:1");
        key("1");
        expect(highlighted()).toBe("16:9");
        key("1");
        expect(highlighted()).toBe("1:1");
        later();
        key("2");
        expect(highlighted()).toBe("2:3");
        key("1");
        expect(highlighted()).toBe("21:9");
        key("x");
        expect(highlighted()).toBe("21:9");
        later();
        key("D", { shiftKey: true });
        expect(highlighted()).toBe("Default");
        expect(key("9", { ctrlKey: true }).defaultPrevented).toBe(false);
        expect(highlighted()).toBe("Default");
        expect(picked).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("leaves Home, End and typed keys to its search box", () => {
      const { contextMenu } = setup();
      const anchor = document.createElement("button");
      document.body.append(anchor);
      const items = [
        { label: "Light", run() {} },
        { label: "Dark", run() {} },
      ];
      contextMenu.open({ items, search: { placeholder: "Search", filter: () => [] }, anchor, picker: true });
      const input = document.activeElement as HTMLElement;
      expect(input.classList.contains("context-menu-search")).toBe(true);
      for (const name of ["End", "Home", "d"]) {
        const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true });
        input.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      }
      expect(menu()?.querySelector(".highlighted")?.textContent).toBe("Light");
    });

    it("takes its own Escape ahead of a heavier binding, and gives focus back to its anchor", () => {
      const { keybindings, key, ran, anchor } = openPicker();
      keybindings.register({ key: "Escape", command: "check", weight: 200 });
      expect(key("Escape").defaultPrevented).toBe(true);
      expect(menu()).toBeNull();
      expect(ran).toEqual([]);
      expect(document.activeElement).toBe(anchor);
    });

    it("closes on Tab, leaving the key to move on from its anchor", () => {
      const { key, anchor } = openPicker();
      expect(key("Tab").defaultPrevented).toBe(false);
      expect(menu()).toBeNull();
      expect(document.activeElement).toBe(anchor);
    });

    it("leaves focus alone in a menu that isn't a picker's", () => {
      const { contextMenu } = setup();
      const anchor = document.createElement("button");
      document.body.append(anchor);
      anchor.focus();
      contextMenu.open({ menu: "tree", anchor });
      expect(document.activeElement).toBe(anchor);
      expect(menu()?.hasAttribute("tabindex")).toBe(false);
    });
  });
});

// A flyout led by a search box, as Looks and New ▸ Template draw it.
describe("a flyout's search box", () => {
  function searchSetup() {
    const commands = createCommands();
    const keybindings = createKeybindings(commands, { mac: false });
    keybindings.attach(document, () => context);
    const menus = createMenus(commands);
    const picked: string[] = [];
    const shown: (string | null)[] = [];
    const row = (label: string) => ({
      label,
      run: () => void picked.push(label),
      preview: { show: () => void shown.push(label), end: () => void shown.push(null) },
    });
    const contextMenu = createContextMenu({ commands, menus, keybindings, context: () => context });
    contextMenu.open({
      at: { x: 0, y: 0 },
      items: [
        { label: "Open", run: () => undefined },
        {
          label: "Looks",
          submenu: [row("Warm"), row("Cool")],
          search: {
            placeholder: "Search looks",
            filter: (query) => ["Warm", "Cool", "Warmer"].filter((name) => name.toLowerCase().includes(query)).map(row),
          },
        },
      ],
    });
    const flyout = document.querySelector<HTMLElement>(".context-submenu.has-search");
    const input = flyout?.querySelector<HTMLInputElement>(":scope > .context-menu-search");
    if (!flyout || !input) throw new Error("no search flyout");
    const matches = () =>
      [...flyout.querySelectorAll<HTMLElement>(".context-menu-results > button")].map((button) => button.textContent);
    return { flyout, input, matches, picked, shown, contextMenu };
  }

  it("swaps the rows for the matches as typed, previews the first, and Enter picks it", () => {
    const { input, matches, picked, shown } = searchSetup();
    expect(input.placeholder).toBe("Search looks");
    input.value = "warm";
    input.dispatchEvent(new Event("input"));
    expect(matches()).toEqual(["Warm", "Warmer"]);
    input.focus();
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(shown.at(-1)).toBe("Warmer");
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(picked).toEqual(["Warmer"]);
    expect(menu()).toBeNull();
    expect(shown.at(-1)).toBeNull();
  });

  it("clears a query at Escape before it closes the menu", () => {
    const { input, matches } = searchSetup();
    input.value = "cool";
    input.dispatchEvent(new Event("input"));
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    expect(input.value).toBe("");
    expect(matches()).toEqual([]);
    expect(menu()).not.toBeNull();
  });

  it("takes a key typed while the flyout shows, wherever focus was", () => {
    const { flyout, input, matches } = searchSetup();
    flyout.style.display = "flex";
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    document.body.append(editor);
    editor.focus();
    editor.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
    expect(input.value).toBe("c");
    expect(matches()).toEqual(["Cool"]);
  });

  it("previews a row while it is pointed at, and ends it as the pointer moves on or leaves", () => {
    const { flyout, shown } = searchSetup();
    const [warm] = flyout.querySelectorAll<HTMLElement>(".context-menu-items > button");
    warm.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(shown).toEqual(["Warm"]);
    menu()
      ?.querySelector<HTMLElement>("button")
      ?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(shown).toEqual(["Warm", null]);
  });

  // A right-click on a LOOK badge opens its looks alone.
  it("opens as the whole menu, its box taking focus and keys, the rows the arrows reach previewed", () => {
    const { contextMenu } = setup();
    const shown: string[] = [];
    const row = (label: string) => ({ label, run() {}, preview: { show: () => void shown.push(label), end() {} } });
    const filter = (query: string) => ["Warm", "Cool"].filter((name) => name.toLowerCase().includes(query)).map(row);
    contextMenu.open({
      at: { x: 100, y: 0 },
      flyoutOf: {
        label: "Looks",
        submenu: [row("Warm"), row("Cool")],
        search: { placeholder: "Search looks", filter },
      },
    });
    const element = menu() as HTMLElement;
    const input = element.querySelector(":scope > .context-menu-search") as HTMLInputElement;
    expect([element.getAttribute("aria-label"), element.classList.contains("has-search")]).toEqual(["Looks", true]);
    expect([document.activeElement, shown]).toEqual([input, []]);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(shown).toEqual(["Warm"]);
    // It keeps the width it opened at, and widens only up to the window's edge.
    expect([element.style.minWidth, element.style.maxWidth]).toEqual(["0px", `${window.innerWidth - 104}px`]);

    input.blur();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true, cancelable: true }));
    expect([input.value, document.activeElement]).toEqual(["c", input]);
  });
});
