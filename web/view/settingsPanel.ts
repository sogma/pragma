// The dialog owns navigation and mounts pages on first use. Preferences
// that affect the rest of the app must apply even if Settings never opens.
import type { SetupNeed } from "../../src/protocol/setupNeed.ts";
import { must } from "../lib/dom.ts";
import { flash } from "../lib/flash.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { DEFAULT_PICKERS } from "../lib/modelPicker.ts";
import { canSlide, createPageSlide } from "../lib/pageSlide.ts";
import { provideSettingLinks, setupPage } from "../lib/settingLink.ts";
import { settingsNav } from "../lib/settingsNav.ts";
import type { CommandRegistry } from "../services/commands.ts";
import type { DialogService } from "../services/dialog.ts";
import type { KeybindingRegistry } from "../services/keybindings.ts";
import { COMMAND_PALETTE, type MenuRegistry } from "../services/menus.ts";
import type { ModelLists } from "../services/modelLists.ts";

export interface SettingsPanelElements {
  /** `#settings-panel`: the dialog's content, and the root every nav query
   * below is scoped to. */
  panel: HTMLElement;
  railButton: HTMLElement;
}

// Bind each page once. Its lists refresh on every visit, including Back.
type Refresh = () => void | Promise<void>;
export type MountSettingsPage = (category: string, root: HTMLElement) => Refresh | undefined;

export interface SettingsPanelDeps {
  dialog(): DialogService;
  loadPages(): Promise<MountSettingsPage>;
  commands: CommandRegistry;
  keybindings: KeybindingRegistry;
  menus: MenuRegistry;
  /** What each default's picker offers: a link to a default with nothing to
   * pick lands on Add provider instead. */
  modelLists: Pick<ModelLists, "get">;
}

export interface SettingsPanel {
  /** Lands on the category last shown unless a caller (the chat panel's
   * missing-API-key message) names one. Kept in memory only, so a reload
   * starts at "general", the nav's default-active item. */
  open(category?: string): Promise<void>;
  openConnections(): void;
  close(): void;
  openSubpage(id: string): void;
  closeSubpage(): void;
}

// Where on its page each need is met: an item's row in a list, when it has
// one, and the control that meets it otherwise. A text or image default with
// no model to pick is met by adding a provider first; a video default keeps
// its picker.
function placeOf(need: SetupNeed, lists: Pick<ModelLists, "get">): { list?: string; item?: string; control: string } {
  if (need.kind === "defaultModel") {
    if (need.output !== "video" && lists.get(need.output)?.models.length === 0) return { control: "#providers-add" };
    return { control: `#${DEFAULT_PICKERS[need.output].id}` };
  }
  if (need.kind === "providerKey") return { list: "#providers-list", item: need.provider, control: "#providers-add" };
  if (need.kind === "publisherKey") {
    return { list: "#publishers-list", item: need.publisher, control: "#publishers-add" };
  }
  if (need.kind === "olderFiles") return { control: "#setting-convert-older-files" };
  if (need.kind === "sharing") return { list: "#sharing-list", item: "sharing", control: "#sharing-list" };
  return { control: need.kind === "provider" ? "#providers-add" : "#publishers-add" };
}

export function createSettingsPanel(elements: SettingsPanelElements, deps: SettingsPanelDeps): SettingsPanel {
  const nav = settingsNav(must<HTMLElement>(".settings-nav", elements.panel), show);
  const body = must<HTMLElement>("#settings-body", elements.panel);
  const refresh = new Map<string, Refresh | undefined>();
  let sections: HTMLElement[] = [];
  let loading: Promise<MountSettingsPage> | undefined;
  let mount: MountSettingsPage | undefined;
  let visit = 0;
  // Every section scrolls on its own and forgets its place while hidden, so
  // the way back from a subpage restores where its category was.
  let categoryScroll = 0;
  // What a subpage was opened from, and the item its row stands for: focus
  // goes back there, found again by item if the list was rebuilt meanwhile.
  let opener: { element: HTMLElement; item?: string } | undefined;
  const slider = createPageSlide();

  let activeCategory = "general";
  let activeSubpage: string | null = null;
  // Closing detaches the panel. Reuse the visited pages and their bindings.
  let handle: ReturnType<DialogService["open"]> | undefined;

  function sectionFor(category: string, subpage: string | null): HTMLElement | undefined {
    return sections.find((section) =>
      subpage === null ? section.dataset.settingsCategory === category : section.dataset.settingsSubpage === subpage,
    );
  }

  async function show(category: string, focus?: () => void): Promise<void> {
    const requested = ++visit;
    if (!mount) {
      nav.select(category);
      body.setAttribute("aria-busy", "true");
      try {
        loading ??= deps.loadPages();
        const loaded = await loading;
        // Loading can outlast the dialog or a move to another category.
        if (requested !== visit) return;
        mount = loaded;
      } catch {
        loading = undefined;
        if (requested === visit) {
          body.replaceChildren(createInlineError({ message: "Couldn't load Settings. Choose a category to retry." }));
        }
        return;
      } finally {
        body.removeAttribute("aria-busy");
      }
      body.replaceChildren();
    }
    if (!refresh.has(category)) {
      refresh.set(category, mount(category, body));
      sections = Array.from(body.querySelectorAll<HTMLElement>(":scope > section"));
    }
    display(category, null);
    focus?.();
    await refresh.get(category)?.();
  }

  function display(category: string, subpage: string | null): void {
    const from = sectionFor(activeCategory, activeSubpage);
    const opening = subpage !== null && activeSubpage === null && category === activeCategory;
    const returning = subpage === null && activeSubpage !== null && category === activeCategory;
    if (subpage !== null && activeSubpage === null) categoryScroll = opening && from ? from.scrollTop : 0;
    slider.stop();
    activeCategory = category;
    activeSubpage = subpage;
    nav.select(category);
    const to = sectionFor(category, subpage);
    for (const section of sections) section.hidden = section !== to;
    if (to && subpage !== null) to.scrollTop = 0;
    if (to && returning) to.scrollTop = categoryScroll;
    if (from && to && (opening || returning) && canSlide(to)) slider.run(from, to, opening);
  }

  function openSubpage(id: string): void {
    const section = sectionFor(activeCategory, id);
    const parent = section?.dataset.settingsParent ?? activeCategory;
    const focused = document.activeElement;
    const list = activeSubpage === null && parent === activeCategory ? sectionFor(parent, null) : undefined;
    opener =
      focused instanceof HTMLElement && list?.contains(focused)
        ? { element: focused, item: focused.dataset.settingsItem }
        : undefined;
    display(parent, id);
    section?.querySelector<HTMLElement>(".settings-subpage-back")?.focus({ preventScroll: true });
  }

  // Focus lands before the category's refresh, which keeps it on the same
  // item's row as it rebuilds the list, or moves it to the row now in its place.
  function closeSubpage(): void {
    const back = opener;
    opener = undefined;
    display(activeCategory, null);
    if (back) {
      const rows = sectionFor(activeCategory, null)?.querySelectorAll<HTMLElement>("[data-settings-item]") ?? [];
      const row = back.element.isConnected
        ? back.element
        : Array.from(rows).find((el) => back.item !== undefined && el.dataset.settingsItem === back.item);
      if (row) row.focus({ preventScroll: true });
      else if (activeCategory === "models") must<HTMLElement>("#providers-add", elements.panel).focus();
    }
    void refresh.get(activeCategory)?.();
  }

  function open(category = activeCategory, focus?: () => void): Promise<void> {
    if (!nav.item(category)) category = activeCategory;
    if (!handle) {
      // Reopening lands on the category at once, never sliding back from the
      // subpage Settings was closed on.
      slider.stop();
      activeSubpage = null;
      opener = undefined;
      elements.panel.hidden = false;
      elements.railButton.classList.add("active");
      handle = deps.dialog().open({
        title: "Settings",
        icon: "pragma",
        content: elements.panel,
        className: "dialog-settings dialog-flush",
        // On the category, so ↑/↓ work straight away.
        initialFocus: nav.item(category),
        // Escape steps back out of a subpage first rather than closing,
        // unlike the X and the scrim.
        onEscape: () => {
          if (!activeSubpage) return false;
          closeSubpage();
          return true;
        },
      });
      void handle.closed.then(() => {
        visit++;
        handle = undefined;
        elements.panel.hidden = true;
        elements.railButton.classList.remove("active");
      });
    } else if (category !== activeCategory) {
      nav.item(category)?.focus();
    }
    return show(category, focus);
  }

  function focusConnections(): void {
    const heading = must<HTMLElement>("#model-connections", elements.panel);
    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: "start" });
    flash(heading);
  }

  function openConnections(): void {
    if (handle && activeCategory === "models" && !activeSubpage) focusConnections();
    else void open("models", focusConnections);
  }

  // A need's place: its page, then the row that meets it opened as a click
  // would, or else the control that does, focused and flashed. The row is
  // looked for once the page's list has reloaded, as every show reloads it.
  async function openSetting(need: SetupNeed): Promise<void> {
    const shown = open(setupPage(need));
    const requested = visit;
    await shown;
    if (!handle || requested !== visit || activeSubpage !== null || activeCategory !== setupPage(need)) return;
    const { list, item, control } = placeOf(need, deps.modelLists);
    const rows = list ? Array.from(elements.panel.querySelector(list)?.children ?? []) : [];
    const row = rows.find((el): el is HTMLElement => el instanceof HTMLElement && el.dataset.settingsItem === item);
    if (row) return row.click();
    const target = elements.panel.querySelector<HTMLElement>(control);
    target?.focus();
    if (target) flash(target.closest<HTMLElement>(".field-row") ?? target);
  }

  body.addEventListener("click", (event) => {
    if (event.target instanceof Element && event.target.closest(".settings-subpage-back")) closeSubpage();
  });
  elements.railButton.addEventListener("click", () => open());
  // A menu row may name the category to land on; a key press passes none.
  deps.commands.register({
    id: "settings.open",
    label: "Open Settings",
    run: (_, category: unknown) => open(typeof category === "string" ? category : undefined),
  });
  deps.keybindings.register({ key: "Mod+,", command: "settings.open" });
  deps.menus.register(COMMAND_PALETTE, [{ command: "settings.open" }]);
  provideSettingLinks((need) => void openSetting(need));

  return { open, openConnections, close: () => handle?.close(), openSubpage, closeSubpage };
}
