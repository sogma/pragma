// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { SetupNeed } from "../../../src/protocol/setupNeed.ts";
import { buildOpenRow, must, replaceRows } from "../../../web/lib/dom.ts";
import type { ModelKind } from "../../../web/lib/modelPicker.ts";
import { settingLinks } from "../../../web/lib/settingLink.ts";
import { createCommands } from "../../../web/services/commands.ts";
import { createDialogService } from "../../../web/services/dialog.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import type { ModelLists } from "../../../web/services/modelLists.ts";
import { createSettingsPanel } from "../../../web/view/settingsPanel.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { settingsMarkup } from "../support/settingsMarkup.ts";

function mountSettings() {
  const elements = settingsMarkup();
  document.body.replaceChildren(elements.railButton, elements.panel);
  return elements;
}

function settingsWithList(items: string[], subpage: "agent" | "provider" = "provider") {
  const elements = mountSettings();
  const commands = createCommands();
  const keybindings = createKeybindings(commands);
  const dialog = createDialogService(document.body, { commands, keybindings, contextMenu: { closeOver: () => false } });
  const list = must<HTMLElement>(subpage === "agent" ? "#agents-list" : "#providers-list");
  const render = () =>
    replaceRows(
      list,
      items.map((item) => buildOpenRow(item, [], () => settings.openSubpage(subpage))),
    );
  const settings = createSettingsPanel(elements, {
    dialog: () => dialog,
    onShowCategory: { models: render },
    commands,
    keybindings,
    menus: createMenus(commands),
    modelLists: emptyModelLists(),
  });
  settings.open("models");
  const row = (item: string) => must<HTMLButtonElement>(`[data-settings-item="${item}"]`, list);
  const section = (selector: string) => must<HTMLElement>(selector);
  const navItem = (category: string) =>
    must<HTMLButtonElement>(`.settings-nav-item[data-settings-category="${category}"]`);
  return { settings, dialog, row, render, section, navItem };
}

describe("Settings' categories", () => {
  it("opens with focus on the category it shows", () => {
    const { navItem } = settingsWithList(["anthropic"]);
    expect(document.activeElement).toBe(navItem("models"));
    expect(navItem("models").classList.contains("active")).toBe(true);
  });

  it("keeps AI Models and Tools & Skills in the flat list and arrow keys move focus without selecting", () => {
    const { navItem, section } = settingsWithList([]);
    const nav = section("#settings-nav");
    expect(navItem("models").parentElement).toBe(nav);
    expect(navItem("models").textContent).toBe("AI Models");
    expect(navItem("tools").parentElement).toBe(nav);
    expect(navItem("tools").textContent).toBe("Tools & Skills");
    navItem("shortcuts").focus();
    for (const name of ["models", "tools", "publishing"]) {
      document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
      expect(document.activeElement).toBe(navItem(name));
      expect(navItem("models").classList.contains("active")).toBe(true);
    }
    navItem("publishing").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    expect(document.activeElement).toBe(navItem("tools"));
    navItem("tools").click();
    expect(section('.settings-category[data-settings-category="tools"]').hidden).toBe(false);
    expect(navItem("tools").classList.contains("active")).toBe(true);
    expect(navItem("models").classList.contains("active")).toBe(false);
  });

  it("opens the AI Providers list from another page or an empty model picker", () => {
    const { navItem, section, settings } = settingsWithList([]);
    const heading = section("#model-connections");
    heading.scrollIntoView = vi.fn();
    settings.open("tools");
    settings.openConnections();
    expect(navItem("models").classList.contains("active")).toBe(true);
    expect(document.activeElement).toBe(heading);
    expect(heading.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    section("#setting-default-model").focus();
    settings.openConnections();
    expect(document.activeElement).toBe(heading);
  });

  it("puts the AI Providers list between defaults and preferences, with app controls on the detail page", () => {
    const { section } = settingsWithList([]);
    const models = section('.settings-category[data-settings-category="models"]');
    const groups = Array.from(models.querySelectorAll(".settings-group"));
    expect(groups.map((group) => group.querySelector(".settings-group-title")?.textContent)).toEqual([
      "Default models",
      "AI Providers",
      "Preferences",
    ]);
    expect(models.querySelectorAll(".settings-wide-picker")).toHaveLength(3);
    expect(models.querySelector(".settings-group-note")?.textContent).toContain(
      "New threads and Flows share these defaults across spaces",
    );
    const controls = [
      ["#setting-default-model", "#setting-default-image-model", "#setting-default-video-model"],
      ["#agents-list", "#providers-list", "#providers-add"],
      ["#setting-prompt-suggestions", "#setting-keep-generation-log", "#setting-clear-generation-log"],
    ];
    controls.forEach((selectors, index) => {
      for (const selector of selectors) expect(section(selector).closest(".settings-group")).toBe(groups[index]);
    });
    const agent = section('.settings-subpage[data-settings-subpage="agent"][data-settings-parent="models"]');
    expect(agent.querySelector(".settings-subpage-head + [role=status]")).toBe(section("#agents-status"));
    expect(agent.contains(section("#agents-refresh"))).toBe(true);
    const permissions = agent.querySelectorAll("#agent-permissions .field-row-title");
    expect(Array.from(permissions, (title) => title.textContent)).toEqual(["Computer access"]);
    const tools = section('.settings-category[data-settings-category="tools"]');
    expect(tools.contains(section("#mcp-server-list"))).toBe(true);
    expect(tools.contains(section("#setting-user-skills"))).toBe(true);
  });

  it.each([
    ["provider", "models", "#providers-add"],
    ["mcp-server", "tools", "#mcp-add-server"],
  ])("returns from %s to the right AI page", (id, name, add) => {
    const { settings, section, navItem } = settingsWithList([]);
    settings.open(name);
    section(add).focus();
    settings.openSubpage(id);
    const back = section(`[data-settings-subpage="${id}"] .settings-subpage-back`);
    expect(back.getAttribute("aria-label")).toBe(`Back to ${navItem(name).textContent}`);
    back.click();
    expect(document.activeElement).toBe(section(add));
    expect(section(`.settings-category[data-settings-category="${name}"]`).hidden).toBe(false);
  });
});

describe("Settings' dialog", () => {
  it("wears the dialog service's header, named by its title, and its close button closes Settings", () => {
    const { dialog } = settingsWithList(["anthropic"]);
    const panel = must<HTMLElement>(".dialog-panel");
    const title = must<HTMLElement>(".dialog-title", panel);
    expect(title.textContent).toBe("Settings");
    expect(must<HTMLImageElement>("img.dialog-title-icon", title).getAttribute("src")).toBe("/images/mark.svg");
    expect(panel.getAttribute("aria-labelledby")).toBe(title.id);

    must<HTMLButtonElement>(".dialog-close", panel).click();
    expect(dialog.isOpen()).toBe(false);
  });
});

describe("Settings' drill-down", () => {
  it("a row opens its subpage with focus on Back, and Back lands on that row again", () => {
    const { row, section } = settingsWithList(["anthropic", "openai"]);
    row("openai").focus();
    row("openai").click();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(true);
    expect(section('[data-settings-subpage="provider"]').hidden).toBe(false);
    expect(document.activeElement).toBe(section('[data-settings-subpage="provider"] .settings-subpage-back'));

    section('[data-settings-subpage="provider"] .settings-subpage-back').click();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(false);
    expect(section('[data-settings-subpage="provider"]').hidden).toBe(true);
    expect((document.activeElement as HTMLElement).dataset.settingsItem).toBe("openai");
  });

  it.each([
    ["agent", "claude", "codex"],
    ["provider", "anthropic", "openai"],
  ] as const)("returns focus to the same %s when the list was rebuilt during setup", (subpage, first, item) => {
    const { row, render, section } = settingsWithList([first, item], subpage);
    const opener = row(item);
    opener.focus();
    opener.click();
    const back = section(`[data-settings-subpage="${subpage}"] .settings-subpage-back`);
    expect(back.getAttribute("aria-label")).toBe("Back to AI Models");
    expect(document.activeElement).toBe(back);
    render();
    back.click();
    expect(document.activeElement).not.toBe(opener);
    expect(document.activeElement).toBe(row(item));
  });

  it("returns focus to Add provider after the app is disconnected from its settings page", () => {
    const items = ["codex"];
    const { settings, row, render, section } = settingsWithList(items, "agent");
    row("codex").focus();
    row("codex").click();
    items.pop();
    render();
    settings.closeSubpage();
    expect(document.activeElement).toBe(section("#providers-add"));
  });

  it("moves focus to the row now in its place once the item is removed", () => {
    const items = ["anthropic", "openai", "gemini"];
    const { settings, row } = settingsWithList(items);
    row("openai").focus();
    row("openai").click();
    items.splice(1, 1);
    settings.closeSubpage();
    expect((document.activeElement as HTMLElement).dataset.settingsItem).toBe("gemini");
  });

  it("Escape steps back out of the subpage before it closes Settings", () => {
    const { dialog, row, section } = settingsWithList(["anthropic"]);
    row("anthropic").click();
    dialog.escape();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(false);
    expect(dialog.isOpen()).toBe(true);
    dialog.escape();
    expect(dialog.isOpen()).toBe(false);
  });

  it("reopens on the category last shown, not the subpage it was closed on", async () => {
    const { settings, row, section } = settingsWithList(["anthropic"]);
    row("anthropic").click();
    settings.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settings.open();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(false);
    expect(section('[data-settings-subpage="provider"]').hidden).toBe(true);
  });

  it("a caller's category wins over the one last shown", async () => {
    const { settings, section } = settingsWithList(["anthropic"]);
    settings.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settings.open("general");
    expect(section('.settings-category[data-settings-category="general"]').hidden).toBe(false);
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(true);
  });
});

function settingsForNeeds(noModels: ModelKind[] = []) {
  const elements = mountSettings();
  const commands = createCommands();
  const keybindings = createKeybindings(commands);
  const dialog = createDialogService(document.body, { commands, keybindings, contextMenu: { closeOver: () => false } });
  const opened: string[] = [];
  const load = (list: string, items: string[], subpage: string) => async () => {
    await Promise.resolve();
    const rows = items.map((item) =>
      buildOpenRow(item, [], () => {
        opened.push(item);
        settings.openSubpage(subpage);
      }),
    );
    replaceRows(must<HTMLElement>(list), rows);
  };
  const listOf = (kind: ModelKind) => ({
    models: noModels.includes(kind) ? [] : [{ id: `p/${kind}`, label: kind, provider: "p", model: kind }],
    providers: [],
    defaultModel: null,
    failures: [],
  });
  const settings = createSettingsPanel(elements, {
    dialog: () => dialog,
    onShowCategory: {
      models: load("#providers-list", ["anthropic"], "provider"),
      publishing: load("#publishers-list", ["sogma"], "publisher"),
      files: load("#sharing-list", ["sharing"], "sharing"),
    },
    commands,
    keybindings,
    menus: createMenus(commands),
    modelLists: { get: listOf as ModelLists["get"] },
  });
  const press = async (need: SetupNeed) => {
    settingLinks(need)[0].click();
    await vi.waitFor(() => expect(must<HTMLElement>("#settings-panel").hidden).toBe(false));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const shown = (selector: string) => !must<HTMLElement>(selector).hidden;
  return { press, opened, shown };
}

describe("a setting link", () => {
  it("opens the page of a default model's row, with focus on its picker and the row flashed", async () => {
    const { press, shown } = settingsForNeeds();
    await press({ kind: "defaultModel", output: "image" });
    expect(shown('.settings-category[data-settings-category="models"]')).toBe(true);
    expect(document.activeElement).toBe(must("#setting-default-image-model"));
    expect(must<HTMLElement>("#setting-default-image-model").parentElement?.classList.contains("flash")).toBe(true);
  });

  it("lands on Add provider, flashed, when a default has no model to pick, as with no provider set", async () => {
    const { press } = settingsForNeeds(["text"]);
    await press({ kind: "defaultModel", output: "text" });
    expect(document.activeElement).toBe(must("#providers-add"));
    expect(must<HTMLElement>("#providers-add").classList.contains("flash")).toBe(true);
  });

  it("keeps a video default's picker even with no model to pick", async () => {
    const { press } = settingsForNeeds(["video"]);
    await press({ kind: "defaultModel", output: "video" });
    expect(document.activeElement).toBe(must("#setting-default-video-model"));
  });

  it("opens the provider that needs a key, once its page's list has loaded", async () => {
    const { press, opened, shown } = settingsForNeeds();
    await press({ kind: "providerKey", provider: "anthropic" });
    expect(opened).toEqual(["anthropic"]);
    expect(shown('.settings-subpage[data-settings-subpage="provider"]')).toBe(true);
  });

  it("lands on Add provider when the provider isn't listed, or no provider serves the model", async () => {
    const { press, opened } = settingsForNeeds();
    await press({ kind: "providerKey", provider: "gone" });
    expect(opened).toEqual([]);
    expect(document.activeElement).toBe(must("#providers-add"));
  });

  it("opens the publisher that needs a key on the Publishing page", async () => {
    const { press, opened, shown } = settingsForNeeds();
    await press({ kind: "publisherKey", publisher: "sogma" });
    expect(opened).toEqual(["sogma"]);
    expect(shown('.settings-subpage[data-settings-subpage="publisher"]')).toBe(true);
  });

  it("opens Sharing from the Files page when a provider takes references only as links", async () => {
    const { press, opened, shown } = settingsForNeeds();
    await press({ kind: "sharing" });
    expect(opened).toEqual(["sharing"]);
    expect(shown('.settings-subpage[data-settings-subpage="sharing"]')).toBe(true);
  });
});
