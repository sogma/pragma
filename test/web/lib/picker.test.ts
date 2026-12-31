// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPickerButton, groupedPickerItems, setPickerName, wireChoicePicker } from "../../../web/lib/picker.ts";
import { type CommandContext, createCommands } from "../../../web/services/commands.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

beforeEach(() => {
  document.body.replaceChildren();
});

function setup() {
  const commands = createCommands();
  const keybindings = createKeybindings(commands, { mac: false });
  const contextMenu = createContextMenu({
    commands,
    menus: createMenus(commands),
    keybindings,
    context: () => context,
  });
  const button = document.createElement("button");
  document.body.append(button);
  const pick = vi.fn();
  const picker = wireChoicePicker(
    button,
    [
      { value: "system", label: "System Default" },
      { value: "light", label: "Light" },
    ],
    { role: "Color scheme", contextMenu, pick },
  );
  const menu = () => document.querySelector<HTMLElement>(".context-menu");
  const row = (label: string) =>
    [...(menu()?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((item) => item.textContent === label);
  return { button, picker, pick, contextMenu, menu, row };
}

describe("groupedPickerItems", () => {
  it("uses a configurable limit, marks the selected group and always flattens search results", () => {
    const choice = (label: string) => ({ label, checked: () => label === "Peach", run() {} });
    const groups = [
      { label: "Cool", choices: [choice("Pine")] },
      { label: "Empty", choices: [] },
      { label: "Warm", choices: [choice("Peach"), choice("Pink")] },
    ];
    const rows = groupedPickerItems(groups, "", 2);
    expect(rows.map((row) => [row.label, row.detail, row.checked?.(context, undefined)])).toEqual([
      ["Cool", "1", false],
      ["Warm", "2", true],
    ]);
    expect(rows[1].submenu).toEqual(groups[2].choices);
    const flat = groupedPickerItems(groups, "p", 2);
    expect(flat.map((row) => row.label)).toEqual(["Cool", "Pine", "Warm", "Peach", "Pink"]);
    expect(flat.some((row) => row.submenu)).toBe(false);
    expect(groupedPickerItems(groups, "", 3)).toEqual(flat);
  });
});

describe("createPickerButton", () => {
  it("builds a button with a name slot and a chevron, and names a value in it", () => {
    const button = createPickerButton("extra");
    expect(button.className).toBe("picker extra");
    expect(button.type).toBe("button");
    expect(button.getAttribute("aria-haspopup")).toBe("true");
    expect([...button.children].map((part) => part.className)).toEqual(["picker-name", "picker-chevron"]);
    setPickerName(button, "Courier Prime");
    expect(button.querySelector(".picker-name")?.textContent).toBe("Courier Prime");
  });
});

describe("wireChoicePicker", () => {
  it("stacks every choice's name in the button, showing the first until told otherwise", () => {
    const { button, picker } = setup();
    const names = [...button.querySelectorAll(".picker-name > .picker-choice")];
    expect(names.map((name) => name.textContent)).toEqual(["System Default", "Light"]);
    expect(names.map((name) => name.classList.contains("current"))).toEqual([true, false]);
    expect(button.getAttribute("aria-label")).toBe("Color scheme: System Default");
    picker.show("light");
    expect(picker.value).toBe("light");
    expect(names.map((name) => name.classList.contains("current"))).toEqual([false, true]);
    expect(button.getAttribute("aria-label")).toBe("Color scheme: Light");
  });

  it("opens its menu under the button, the value shown checked, and a pick names the choice and runs", () => {
    const { button, picker, pick, menu, row } = setup();
    picker.show("light");
    button.click();
    expect(menu()?.getAttribute("aria-label")).toBe("Color scheme");
    expect(menu()?.classList.contains("picker-menu")).toBe(true);
    expect(row("Light")?.getAttribute("aria-checked")).toBe("true");
    expect(row("System Default")?.getAttribute("aria-checked")).toBe("false");
    row("System Default")?.click();
    expect(menu()).toBeNull();
    expect(picker.value).toBe("system");
    expect(pick).toHaveBeenCalledWith("system");
  });

  it("shows a choice the context rules out but won't pick it, asking again each time it opens", () => {
    const commands = createCommands();
    const contextMenu = createContextMenu({
      commands,
      menus: createMenus(commands),
      keybindings: createKeybindings(commands, { mac: false }),
      context: () => context,
    });
    const button = document.createElement("button");
    document.body.append(button);
    let ruledOut = true;
    const pick = vi.fn();
    wireChoicePicker(
      button,
      [
        { value: "none", label: "None" },
        { value: "all", label: "All", disabled: () => ruledOut },
      ],
      { role: "Assistant", contextMenu, pick },
    );
    const row = () =>
      [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")].find(
        (item) => item.textContent === "All",
      );
    button.click();
    expect(row()?.disabled).toBe(true);
    row()?.click();
    expect(pick).not.toHaveBeenCalled();
    button.click();
    ruledOut = false;
    button.click();
    expect(row()?.disabled).toBe(false);
    row()?.click();
    expect(pick).toHaveBeenCalledWith("all");
  });

  it("draws a choice's glyph alone in the button, its name in the tooltip, and beside its name in the menu", () => {
    const { contextMenu, menu, row } = setup();
    const button = document.createElement("button");
    document.body.append(button);
    const choices = [
      { value: "none", label: "None", glyph: "var(--icon-none)" },
      { value: "bar", label: "Bar", glyph: "var(--icon-bar)" },
    ];
    const picker = wireChoicePicker(button, choices, { role: "End", contextMenu, className: "ends", pick: vi.fn() });
    picker.show("bar");
    const current = button.querySelector<HTMLElement>(".picker-choice.current");
    expect([current?.textContent, current?.style.getPropertyValue("--glyph")]).toEqual(["", "var(--icon-bar)"]);
    expect([button.getAttribute("aria-label"), button.dataset.tooltip]).toEqual(["End: Bar", "End: Bar"]);
    button.click();
    expect(menu()?.classList.contains("ends")).toBe(true);
    expect(row("None")?.querySelector(".context-menu-icon")).not.toBeNull();
  });

  it("parts its choices by family, and tries the one pointed at until the pointer or the menu leaves it", () => {
    const commands = createCommands();
    const contextMenu = createContextMenu({
      commands,
      menus: createMenus(commands),
      keybindings: createKeybindings(commands, { mac: false }),
      context: () => context,
    });
    const button = document.createElement("button");
    document.body.append(button);
    const tried: string[] = [];
    wireChoicePicker(
      button,
      [
        { value: "normal", label: "Normal", group: "normal" },
        { value: "darken", label: "Darken", group: "darker" },
        { value: "multiply", label: "Multiply", group: "darker" },
      ],
      {
        role: "Blend mode",
        contextMenu,
        pick: vi.fn(),
        preview: { show: (value) => tried.push(value), end: () => tried.push("end") },
      },
    );
    button.click();
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")];
    expect(rows.map((row) => row.classList.contains("menu-item-separated"))).toEqual([false, true, false]);
    rows[2].dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    expect(tried).toEqual(["multiply"]);
    contextMenu.close();
    expect(tried).toEqual(["multiply", "end"]);
  });

  it("steps a choice in by its depth and draws the entry it stands for, leaving the button its name alone", () => {
    const commands = createCommands();
    const contextMenu = createContextMenu({
      commands,
      menus: createMenus(commands),
      keybindings: createKeybindings(commands, { mac: false }),
      context: () => context,
    });
    const button = document.createElement("button");
    document.body.append(button);
    wireChoicePicker(
      button,
      [
        { value: "lib:film", label: "Film", entryIcon: { glyph: "library" }, depth: 0 },
        { value: "lib:film/PREPRO", label: "PREPRO", entryIcon: { glyph: "folder" }, depth: 1 },
        { value: "lib:film/PREPRO/Rory", label: "Rory", entryIcon: { glyph: "folder" }, depth: 2 },
      ],
      { role: "Folder", contextMenu, pick: vi.fn() },
    );
    button.click();
    const rows = [...document.querySelectorAll<HTMLButtonElement>(".context-menu button")];
    expect(rows.map((row) => row.classList.contains("context-menu-indented"))).toEqual([false, true, true]);
    expect(rows.map((row) => row.style.getPropertyValue("--menu-depth"))).toEqual(["", "1", "2"]);
    expect(rows.map((row) => row.querySelector<HTMLElement>(".context-menu-icon")?.dataset.entryIcon)).toEqual([
      "library",
      "folder",
      "folder",
    ]);
    expect(button.querySelector(".picker-choice.current")?.textContent).toBe("Film");
    contextMenu.close();
  });

  it("draws in the button what a choice is shown as, and is named by the whole of it, its row keeping the label", () => {
    const { contextMenu, menu } = setup();
    const button = document.createElement("button");
    document.body.append(button);
    const path = document.createElement("span");
    path.textContent = "Film/PREPRO/Rory";
    const picker = wireChoicePicker(button, [{ value: "rory", label: "Rory", shownAs: path }], {
      role: "Folder",
      contextMenu,
      hugsRows: true,
      pick: vi.fn(),
    });
    expect(button.querySelector(".picker-choice.current")?.firstElementChild).toBe(path);
    // As a path label folds to its room once it is laid out.
    path.textContent = "Film/…/Rory";
    picker.show("rory");
    expect(button.getAttribute("aria-label")).toBe("Folder: Film/PREPRO/Rory");
    button.click();
    expect(menu()?.querySelector("button")?.textContent).toBe("Rory");
    expect(menu()?.classList.contains("hugs-rows")).toBe(true);
    contextMenu.close();
  });

  it("opens its menu on ↓ or ↑, on the value picked, leaving an open one's keys to the menu", () => {
    const { button, picker, menu } = setup();
    picker.show("light");
    const key = (name: string, init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
      button.dispatchEvent(event);
      return event;
    };
    expect(key("ArrowDown", { ctrlKey: true }).defaultPrevented).toBe(false);
    expect(menu()).toBeNull();
    expect(key("ArrowDown").defaultPrevented).toBe(true);
    expect(menu()?.querySelector(".highlighted")?.textContent).toBe("Light");
    expect(key("ArrowUp").defaultPrevented).toBe(false);
    expect(menu()).not.toBeNull();
    button.click();
    expect(menu()).toBeNull();
    key("ArrowUp");
    expect(menu()).not.toBeNull();
  });

  it("closes its menu on a second click, and names a value shown from elsewhere without a pick", () => {
    const { button, picker, pick, menu } = setup();
    button.click();
    expect(menu()).not.toBeNull();
    button.click();
    expect(menu()).toBeNull();
    picker.show("light");
    expect(pick).not.toHaveBeenCalled();
  });
});
