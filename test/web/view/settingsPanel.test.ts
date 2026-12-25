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
import { addSettingsPage } from "../../../web/settings/markup.ts";
import { createSettingsPanel, type MountSettingsPage } from "../../../web/view/settingsPanel.ts";
import { emptyModelLists } from "../support/emptyModelLists.ts";
import { settingsShell } from "../support/settingsMarkup.ts";

function mountSettings() {
  const elements = settingsShell();
  document.body.replaceChildren(elements.railButton, elements.panel);
  return elements;
}

function pages(loads: Record<string, () => void | Promise<void>>) {
  return async () => (category: string, root: HTMLElement) => {
    addSettingsPage(root, category);
    return loads[category];
  };
}

async function settingsWithList(items: string[], subpage: "agent" | "provider" = "provider") {
  const elements = mountSettings();
  const commands = createCommands();
  const keybindings = createKeybindings(commands);
  const dialog = createDialogService(document.body, { commands, keybindings, contextMenu: { closeOver: () => false } });
  const list = () => must<HTMLElement>(subpage === "agent" ? "#agents-list" : "#providers-list");
  const render = () =>
    replaceRows(
      list(),
      items.map((item) => buildOpenRow(item, [], () => settings.openSubpage(subpage))),
    );
  const settings = createSettingsPanel(elements, {
    dialog: () => dialog,
    loadPages: pages({ models: render }),
    commands,
    keybindings,
    menus: createMenus(commands),
    modelLists: emptyModelLists(),
  });
  await settings.open("models");
  const row = (item: string) => must<HTMLButtonElement>(`[data-settings-item="${item}"]`, list());
  const section = (selector: string) => must<HTMLElement>(selector);
  const navItem = (category: string) =>
    must<HTMLButtonElement>(`.settings-nav-item[data-settings-category="${category}"]`);
  return { settings, dialog, row, render, section, navItem };
}

describe("Loading Settings", () => {
  function panel(loadPages: () => Promise<MountSettingsPage>) {
    const elements = mountSettings();
    const commands = createCommands();
    const keybindings = createKeybindings(commands);
    const dialog = createDialogService(document.body, {
      commands,
      keybindings,
      contextMenu: { closeOver: () => false },
    });
    const settings = createSettingsPanel(elements, {
      dialog: () => dialog,
      loadPages,
      commands,
      keybindings,
      menus: createMenus(commands),
      modelLists: emptyModelLists(),
    });
    return { settings, dialog, elements };
  }

  it("loads only on demand and binds each visited page once while refreshing it on every visit", async () => {
    const refresh = vi.fn();
    const load = vi.fn(pages({ models: refresh }));
    const { settings, elements } = panel(load);
    expect(load).not.toHaveBeenCalled();
    expect(elements.panel.querySelector("section")).toBeNull();
    await settings.open("models");
    const button = must("#providers-add");
    expect(elements.panel.querySelector("#setting-theme")).toBeNull();
    await settings.open("appearance");
    settings.close();
    await Promise.resolve();
    await settings.open("models");
    expect(must("#providers-add")).toBe(button);
    expect(elements.panel.querySelectorAll("#providers-add")).toHaveLength(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(load).toHaveBeenCalledOnce();
  });

  it("shares a pending load and shows only the last requested page", async () => {
    const pending = Promise.withResolvers<MountSettingsPage>();
    const load = vi.fn(() => pending.promise);
    const { settings, elements } = panel(load);
    const first = settings.open("models");
    const second = settings.open("editor");
    pending.resolve(await pages({})());
    await Promise.all([first, second]);
    expect(load).toHaveBeenCalledOnce();
    expect(elements.panel.querySelector("#providers-add")).toBeNull();
    expect(must<HTMLElement>('[data-settings-category="editor"].settings-category').hidden).toBe(false);
  });

  it("leaves a closed dialog alone when the module arrives", async () => {
    const pending = Promise.withResolvers<MountSettingsPage>();
    const { settings, dialog, elements } = panel(() => pending.promise);
    const opened = settings.open("general");
    dialog.escape();
    await Promise.resolve();
    pending.resolve(await pages({})());
    await opened;
    expect(elements.panel.querySelector("section")).toBeNull();
    await settings.open("editor");
    expect(must<HTMLElement>("#setting-line-numbers")).toBeDefined();
  });

  it("lets the next visit retry a failed load", async () => {
    const { settings, elements } = panel(vi.fn(pages({})).mockRejectedValueOnce(new Error("Offline")));
    await settings.open();
    expect(must('[role="alert"]', elements.panel).textContent).toContain("retry");
    await settings.open("general");
    expect(elements.panel.querySelector('[role="alert"]')).toBeNull();
    expect(must("#setting-check-updates")).toBeDefined();
  });
});

describe("Settings' categories", () => {
  it("opens with focus on the category it shows", async () => {
    const { navItem } = await settingsWithList(["anthropic"]);
    expect(document.activeElement).toBe(navItem("models"));
    expect(navItem("models").classList.contains("active")).toBe(true);
  });

  it("keeps AI Models and Tools & Skills in the flat list and arrow keys move focus without selecting", async () => {
    const { navItem, section } = await settingsWithList([]);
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

  it("opens the AI Providers list from another page or an empty model picker", async () => {
    const { navItem, section, settings } = await settingsWithList([]);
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

  it("puts the AI Providers list between defaults and preferences, with app controls on the detail page", async () => {
    const { section, settings } = await settingsWithList([]);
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
    await settings.open("tools");
    const tools = section('.settings-category[data-settings-category="tools"]');
    expect(tools.contains(section("#mcp-server-list"))).toBe(true);
    expect(tools.contains(section("#setting-user-skills"))).toBe(true);
  });

  it.each([
    ["provider", "models", "#providers-add"],
    ["mcp-server", "tools", "#mcp-add-server"],
  ])("returns from %s to the right AI page", async (id, name, add) => {
    const { settings, section, navItem } = await settingsWithList([]);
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
  it("wears the dialog service's header, named by its title, and its close button closes Settings", async () => {
    const { dialog } = await settingsWithList(["anthropic"]);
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
  it("a row opens its subpage with focus on Back, and Back lands on that row again", async () => {
    const { row, section } = await settingsWithList(["anthropic", "openai"]);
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
  ] as const)("returns focus to the same %s when the list was rebuilt during setup", async (subpage, first, item) => {
    const { row, render, section } = await settingsWithList([first, item], subpage);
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

  it("returns focus to Add provider after the app is disconnected from its settings page", async () => {
    const items = ["codex"];
    const { settings, row, render, section } = await settingsWithList(items, "agent");
    row("codex").focus();
    row("codex").click();
    items.pop();
    render();
    settings.closeSubpage();
    expect(document.activeElement).toBe(section("#providers-add"));
  });

  it("moves focus to the row now in its place once the item is removed", async () => {
    const items = ["anthropic", "openai", "gemini"];
    const { settings, row } = await settingsWithList(items);
    row("openai").focus();
    row("openai").click();
    items.splice(1, 1);
    settings.closeSubpage();
    expect((document.activeElement as HTMLElement).dataset.settingsItem).toBe("gemini");
  });

  it("Escape steps back out of the subpage before it closes Settings", async () => {
    const { dialog, row, section } = await settingsWithList(["anthropic"]);
    row("anthropic").click();
    dialog.escape();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(false);
    expect(dialog.isOpen()).toBe(true);
    dialog.escape();
    expect(dialog.isOpen()).toBe(false);
  });

  it("reopens on the category last shown, not the subpage it was closed on", async () => {
    const { settings, row, section } = await settingsWithList(["anthropic"]);
    row("anthropic").click();
    settings.close();
    await new Promise((resolve) => setTimeout(resolve, 0));
    settings.open();
    expect(section('.settings-category[data-settings-category="models"]').hidden).toBe(false);
    expect(section('[data-settings-subpage="provider"]').hidden).toBe(true);
  });

  it("a caller's category wins over the one last shown", async () => {
    const { settings, section } = await settingsWithList(["anthropic"]);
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
    loadPages: pages({
      models: load("#providers-list", ["anthropic"], "provider"),
      publishing: load("#publishers-list", ["sogma"], "publisher"),
      files: load("#sharing-list", ["sharing"], "sharing"),
    }),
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
