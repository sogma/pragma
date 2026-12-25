// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SetupError } from "../../../src/protocol/setupNeed.ts";
import type { Disposable } from "../../../web/lib/disposable.ts";
import { openFlyout } from "../../../web/lib/flyout.ts";
import { createCommands } from "../../../web/services/commands.ts";
import { createDialogService, type DialogIcon, dialogsOver } from "../../../web/services/dialog.ts";
import { createKeybindings } from "../../../web/services/keybindings.ts";
import { createMenus } from "../../../web/services/menus.ts";
import { createContextMenu } from "../../../web/view/contextMenu.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function pressEscape(): void {
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
}

function panels(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(".dialog-panel")];
}

function buttonNamed(root: ParentNode, label: string): HTMLButtonElement {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no "${label}" button`);
  return found;
}

// Escape reaches a dialog through the keybinding dispatcher, so each
// service gets registries of its own, attached to the document for the
// test and detached after it.
let attached: Disposable[] = [];

function service(root?: HTMLElement) {
  const commands = createCommands();
  const keybindings = createKeybindings(commands);
  attached.push(keybindings.attach(document, () => ({ tab: { kind: "empty" }, pane: undefined })));
  const contextMenu = createContextMenu({
    commands,
    menus: createMenus(commands),
    keybindings,
    context: () => ({ tab: { kind: "empty" }, pane: undefined }),
  });
  attached.push(contextMenu);
  return Object.assign(createDialogService(root, { commands, keybindings, contextMenu }), { contextMenu });
}

beforeEach(() => {
  document.body.replaceChildren();
});

afterEach(() => {
  for (const disposable of attached) disposable.dispose();
  attached = [];
});

describe("dialog service", () => {
  describe("confirm", () => {
    it("opens a titled panel over a scrim, focuses the primary button, and resolves true on confirm", async () => {
      const trigger = document.createElement("button");
      document.body.append(trigger);
      trigger.focus();
      const dialog = service();

      const answer = dialog.confirm({ title: "Delete?", message: "Sure?", confirmLabel: "Delete", danger: true });

      const [panel] = panels();
      expect(panel.getAttribute("role")).toBe("dialog");
      expect(panel.querySelector(".dialog-title")?.textContent).toBe("Delete?");
      expect(panel.querySelector(".dialog-message")?.textContent).toBe("Sure?");
      expect(panel.parentElement?.classList.contains("dialog-backdrop")).toBe(true);
      expect(dialog.isOpen()).toBe(true);
      const primary = buttonNamed(panel, "Delete");
      expect(primary.classList.contains("danger")).toBe(true);
      expect(document.activeElement).toBe(primary);

      primary.click();
      await expect(answer).resolves.toBe(true);
      expect(panels()).toHaveLength(0);
      expect(dialog.isOpen()).toBe(false);
      expect(document.activeElement).toBe(trigger); // focus returned to the trigger
    });

    it("resolves false on Cancel, the close button, the scrim, and Escape", async () => {
      const dialog = service();
      const ways = [
        (panel: HTMLElement) => buttonNamed(panel, "Cancel").click(),
        (panel: HTMLElement) => panel.querySelector<HTMLButtonElement>(".dialog-close")?.click(),
        (panel: HTMLElement) => (panel.parentElement as HTMLElement).click(),
        () => pressEscape(),
      ];
      for (const dismiss of ways) {
        const answer = dialog.confirm({ title: "T", message: "M" });
        dismiss(panels()[0]);
        await expect(answer).resolves.toBe(false);
        expect(panels()).toHaveLength(0);
      }
    });

    it("runs the action with the dialog held open, shows a failure inline, and closes on success", async () => {
      const dialog = service();
      let release: (error?: Error) => void = () => undefined;
      const action = vi.fn(
        () =>
          new Promise<void>((resolve, reject) => {
            release = (error) => (error ? reject(error) : resolve());
          }),
      );
      const answer = dialog.confirm({
        title: "T",
        message: "M",
        confirmLabel: "Delete",
        busyLabel: "Deleting…",
        action,
      });
      const [panel] = panels();
      const primary = buttonNamed(panel, "Delete");
      primary.click();
      await tick();

      expect(action).toHaveBeenCalledTimes(1);
      expect(primary.textContent).toBe("Deleting…");
      expect(primary.disabled).toBe(true);
      expect(buttonNamed(panel, "Cancel").disabled).toBe(true);

      release(new Error("nope"));
      await tick();
      expect(panels()).toHaveLength(1); // still open
      expect(panel.querySelector<HTMLElement>(".dialog-error")?.hidden).toBe(false);
      expect(panel.querySelector(".dialog-error")?.textContent).toBe("nope");
      expect(primary.textContent).toBe("Delete");
      expect(primary.disabled).toBe(false);

      primary.click();
      await tick();
      expect(panel.querySelector<HTMLElement>(".dialog-error")?.hidden).toBe(true);
      release();
      await expect(answer).resolves.toBe(true);
      expect(panels()).toHaveLength(0);
    });

    it("links a failure a setting fixes to that setting, under its message", async () => {
      const dialog = service();
      void dialog.confirm({
        title: "T",
        message: "M",
        confirmLabel: "Publish",
        action: () => Promise.reject(new SetupError("No publisher configured.", { kind: "publisher" })),
      });
      const [panel] = panels();
      buttonNamed(panel, "Publish").click();
      await tick();
      const error = panel.querySelector(".dialog-error") as HTMLElement;
      expect(error.querySelector(".inline-error-message")?.textContent).toBe("No publisher configured.");
      expect(error.querySelector(".setting-link")?.textContent).toBe("Go to Publishing settings");
    });

    it("draws the icon it's named before the title, hidden from assistive tech", () => {
      const dialog = service();
      const drawn = (icon: DialogIcon) => {
        void dialog.confirm({ title: "T", message: "M", icon });
        const title = panels().at(-1)?.querySelector(".dialog-title");
        expect(title?.textContent).toBe("T");
        const element = title?.firstElementChild;
        expect(element?.classList.contains("dialog-title-icon")).toBe(true);
        expect(element?.getAttribute("aria-hidden")).toBe("true");
        return element;
      };
      expect((drawn({ glyph: "flow" }) as HTMLElement).dataset.entryIcon).toBe("flow");
      expect(drawn("space")?.matches("svg.space-icon")).toBe(true);
      expect(drawn("pragma")?.getAttribute("src")).toBe("/images/mark.svg");
    });

    it("a warning renders as its own block", () => {
      const dialog = service();
      void dialog.confirm({ title: "T", message: "M", warning: "Careful" });
      expect(panels()[0].querySelector(".inline-warning")?.textContent).toBe("Careful");
    });

    it("draws a message of several paragraphs as a paragraph each", () => {
      const dialog = service();
      void dialog.confirm({ title: "T", message: ["First.", "Second."] });
      const paragraphs = [...panels()[0].querySelectorAll(".dialog-message")].map((p) => p.textContent);
      expect(paragraphs).toEqual(["First.", "Second."]);
    });
  });

  describe("prompt", () => {
    it("draws its icon before the title, through the form it opens", () => {
      const dialog = service();
      void dialog.prompt({ title: "Rename", icon: { glyph: "library" }, value: "x" });
      const icon = panels()[0].querySelector(".dialog-title")?.firstElementChild as HTMLElement | null;
      expect(icon?.dataset.entryIcon).toBe("library");
    });

    it("focuses and selects the current value, submits on Enter, and resolves the entered text", async () => {
      const dialog = service();
      const answer = dialog.prompt({ title: "Rename", value: "old", submitLabel: "Rename" });
      const input = panels()[0].querySelector<HTMLInputElement>(".dialog-input");
      if (!input) throw new Error("no input");
      expect(document.activeElement).toBe(input);
      expect(input.selectionStart).toBe(0);
      expect(input.selectionEnd).toBe(3);

      input.value = "new";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await expect(answer).resolves.toBe("new");
    });

    it("validation and a submit message keep it open; cancel resolves null", async () => {
      const dialog = service();
      const submit = vi.fn(async (value: string) => (value === "taken" ? "Already used." : undefined));
      const answer = dialog.prompt({
        title: "Rename",
        value: "",
        submitLabel: "Rename",
        validate: (value) => (value.trim() ? undefined : "Enter a name."),
        submit,
      });
      const [panel] = panels();
      const input = panel.querySelector<HTMLInputElement>(".dialog-input") as HTMLInputElement;
      const primary = buttonNamed(panel, "Rename");

      primary.click();
      await tick();
      // A refused field shows as any refused submit does.
      expect(panel.querySelector(".dialog-error .inline-error")?.textContent).toBe("Enter a name.");
      expect(submit).not.toHaveBeenCalled();

      input.value = "taken";
      primary.click();
      await tick();
      expect(submit).toHaveBeenCalledWith("taken");
      expect(panel.querySelector(".dialog-error")?.textContent).toBe("Already used.");
      expect(panels()).toHaveLength(1);

      buttonNamed(panel, "Cancel").click();
      await expect(answer).resolves.toBeNull();
    });
  });

  describe("form", () => {
    it("collects every field, submits a textarea on Ctrl+Enter, and can relabel the primary button on failure", async () => {
      const dialog = service();
      let attempt = 0;
      const answer = dialog.form({
        title: "New Site",
        message: "in projects",
        fields: [
          { id: "name", placeholder: "Site name" },
          { id: "notes", label: "Notes", multiline: true, rows: 3 },
        ],
        submitLabel: "Create",
        submit: async () => (attempt++ === 0 ? { message: "Sogma said no.", submitLabel: "Retry" } : undefined),
      });
      const [panel] = panels();
      expect(panel.querySelector(".dialog-message")?.textContent).toBe("in projects");
      const name = panel.querySelector<HTMLInputElement>("input.dialog-input") as HTMLInputElement;
      const notes = panel.querySelector<HTMLTextAreaElement>("textarea.dialog-textarea") as HTMLTextAreaElement;
      expect(document.activeElement).toBe(name);
      expect(notes.rows).toBe(3);
      expect(panel.querySelector(".dialog-field-label")?.textContent).toBe("Notes");

      name.value = "Blog";
      notes.value = "line";
      notes.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" })); // a plain Enter in a textarea is a newline
      await tick();
      expect(attempt).toBe(0);

      notes.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true }));
      await tick();
      expect(attempt).toBe(1);
      expect(panel.querySelector(".dialog-error")?.textContent).toBe("Sogma said no.");
      const primary = buttonNamed(panel, "Retry");
      expect(primary.classList.contains("dialog-primary")).toBe(true);

      primary.click();
      await expect(answer).resolves.toEqual({ name: "Blog", notes: "line" });
    });

    it("caps what a text field takes at its maxLength, and leaves a dropdown uncapped", () => {
      service().form({
        title: "Library properties",
        fields: [
          { id: "description", label: "Description", maxLength: 80 },
          { id: "notes", multiline: true, maxLength: 12 },
          { id: "access", choices: [{ value: "read-only", label: "Read only" }], maxLength: 5 },
          { id: "name" },
        ],
      });
      const [panel] = panels();
      const control = (id: string) =>
        panel.querySelector(`#dialog-field-${id}`) as HTMLElement & { maxLength?: number };
      expect(control("description").maxLength).toBe(80);
      expect(control("notes").maxLength).toBe(12);
      expect(control("access").hasAttribute("maxlength")).toBe(false);
      expect(control("name").hasAttribute("maxlength")).toBe(false);
    });

    it("puts a field beside the one before it on one line, and the rest below", () => {
      service().form({
        title: "Sort",
        fields: [
          { id: "property", label: "Property" },
          { id: "order", label: "Order", choices: [{ value: "asc", label: "Ascending" }], beside: true },
          { id: "note", label: "Note" },
        ],
      });
      const [panel] = panels();
      const field = (id: string) => panel.querySelector(`#dialog-field-${id}`)?.closest(".dialog-field");
      const line = panel.querySelector(".dialog-field-line");
      expect([...(line?.children ?? [])]).toEqual([field("property"), field("order")]);
      expect(field("note")?.parentElement?.classList.contains("dialog-body")).toBe(true);
      expect(document.activeElement).toBe(panel.querySelector("#dialog-field-property"));
    });

    it("shows a footnote, then a boxed notice, under the fields and above the buttons", () => {
      service().form({
        title: "Sort",
        fields: [{ id: "property" }],
        footnote: "Files without it go last.",
        notice: "No note here has a property.",
      });
      const [panel] = panels();
      const footnote = [...panel.querySelectorAll(".dialog-message")].find(
        (line) => line.textContent === "Files without it go last.",
      );
      const notice = panel.querySelector(".inline-notice");
      const field = panel.querySelector("#dialog-field-property")?.closest(".dialog-field");
      const actions = panel.querySelector(".dialog-actions");
      expect(footnote?.previousElementSibling).toBe(field);
      expect(notice?.textContent).toBe("No note here has a property.");
      expect(notice?.previousElementSibling).toBe(footnote);
      expect(notice?.compareDocumentPosition(actions as Node)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    });

    it("keeps a drawn control's hidden label for a screen reader", () => {
      const folder = document.createElement("button");
      folder.textContent = "art";
      service().form({
        title: "Export",
        fields: [
          { id: "folder", label: "Folder", labelHidden: true, control: { element: folder, value: () => "art" } },
        ],
      });
      const label = panels()[0].querySelector<HTMLElement>("#dialog-field-folder-label");
      expect([label?.textContent, label?.hidden]).toEqual(["Folder", true]);
      expect(folder.getAttribute("aria-labelledby")).toBe("dialog-field-folder-label dialog-field-folder");
    });

    // Export's: the type picked decides the name's extension.
    it("draws a field's texts from the form's values, again as one changes", async () => {
      const answer = service().form({
        title: "Export",
        fields: [
          { id: "name", label: "Name", value: "poster", suffix: ({ type }) => `.${type}` },
          {
            id: "type",
            label: "Format",
            choices: [
              { value: "png", label: "PNG" },
              { value: "webp", label: "WebP" },
            ],
            description: ({ name, type }) => `${name} as ${type}`,
          },
        ],
        submitLabel: "Export",
      });
      const [panel] = panels();
      const suffix = panel.querySelector(".dialog-input-suffix");
      const description = panel.querySelector("#dialog-field-type-description");
      expect(suffix?.textContent).toBe(".png");
      expect(description?.textContent).toBe("poster as png");

      const type = panel.querySelector("#dialog-field-type") as HTMLSelectElement;
      type.value = "webp";
      type.dispatchEvent(new Event("input", { bubbles: true }));
      expect(suffix?.textContent).toBe(".webp");
      expect(description?.textContent).toBe("poster as webp");

      buttonNamed(panel, "Export").click();
      await expect(answer).resolves.toEqual({ name: "poster", type: "webp" });
    });

    it("takes a switch, hides a field its values rule out, and tells each change", async () => {
      const drawn = document.createElement("div");
      let level = "90";
      const seen: Record<string, string>[] = [];
      const answer = service().form({
        title: "Export",
        fields: [
          {
            id: "type",
            choices: [
              { value: "png", label: "PNG" },
              { value: "jpeg", label: "JPEG" },
            ],
          },
          { id: "clear", label: "Preserve transparency", toggle: true, value: "true", when: (v) => v.type === "png" },
          { id: "level", control: { element: drawn, value: () => level }, when: (v) => v.type === "jpeg" },
        ],
        onChange: (values) => seen.push(values),
        submitLabel: "Export",
      });
      const [panel] = panels();
      const shown = (id: string) =>
        !panel.querySelector(`#dialog-field-${id}`)?.closest<HTMLElement>(".dialog-field")?.hidden;
      const clear = panel.querySelector("#dialog-field-clear") as HTMLInputElement;
      expect(clear.closest(".dialog-field.toggle")).not.toBeNull();
      expect(clear.getAttribute("role")).toBe("switch");
      expect(clear.labels?.[0].textContent).toBe("Preserve transparency");
      expect([shown("clear"), shown("level")]).toEqual([true, false]);
      expect(seen).toEqual([{ type: "png", clear: "true", level: "90" }]);

      clear.click();
      expect(seen.at(-1)).toEqual({ type: "png", clear: "false", level: "90" });

      const type = panel.querySelector("#dialog-field-type") as HTMLSelectElement;
      type.value = "jpeg";
      type.dispatchEvent(new Event("input", { bubbles: true }));
      expect([shown("clear"), shown("level")]).toEqual([false, true]);

      level = "40";
      drawn.dispatchEvent(new Event("input", { bubbles: true }));
      expect(seen.at(-1)).toEqual({ type: "jpeg", clear: "false", level: "40" });

      buttonNamed(panel, "Export").click();
      await expect(answer).resolves.toEqual({ type: "jpeg", clear: "false", level: "40" });
    });

    // Save frame's: the frame, a name before its extension, and a folder field.
    it("shows a figure above its fields, fixed text after a field, and a control the caller draws", async () => {
      const picture = document.createElement("canvas");
      const folder = document.createElement("button");
      let chosen = "a/stills";
      const answer = service().form({
        title: "Save frame",
        figure: picture,
        fields: [
          { id: "name", label: "Name", value: "one_00-00-01-00", suffix: ".png" },
          { id: "folder", label: "Folder", control: { element: folder, value: () => chosen } },
        ],
        submitLabel: "Save",
      });
      const [panel] = panels();
      const body = panel.querySelector(".dialog-body") as HTMLElement;
      expect(body.firstElementChild?.className).toBe("dialog-figure");
      expect(body.firstElementChild?.firstElementChild).toBe(picture);
      const name = panel.querySelector<HTMLInputElement>("#dialog-field-name") as HTMLInputElement;
      expect(name.parentElement?.className).toBe("dialog-input-row");
      expect(name.nextElementSibling?.textContent).toBe(".png");
      expect(document.activeElement).toBe(name);
      expect(folder.id).toBe("dialog-field-folder");
      expect(folder.getAttribute("aria-labelledby")).toBe("dialog-field-folder-label dialog-field-folder");
      expect(panel.querySelector("#dialog-field-folder-label")?.textContent).toBe("Folder");
      expect(panel.querySelector<HTMLLabelElement>("label[for='dialog-field-name']")?.textContent).toBe("Name");

      chosen = "b";
      name.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      await expect(answer).resolves.toEqual({ name: "one_00-00-01-00", folder: "b" });
    });
  });

  describe("pick", () => {
    it("resolves the chosen option's id, or null on Escape", async () => {
      const dialog = service();
      const options = [
        { id: "a", label: "Alpha", description: "first" },
        { id: "b", label: "Beta" },
      ];
      const answer = dialog.pick({ title: "Choose", options });
      const items = panels()[0].querySelectorAll<HTMLButtonElement>(".dialog-option");
      expect(items).toHaveLength(2);
      expect(items[0].querySelector(".dialog-option-description")?.textContent).toBe("first");
      items[1].click();
      await expect(answer).resolves.toBe("b");

      const second = dialog.pick({ title: "Choose", options });
      pressEscape();
      await expect(second).resolves.toBeNull();
    });
  });

  describe("choose", () => {
    const buttons = [
      { id: "keep", label: "Keep both", primary: true },
      { id: "replace", label: "Replace", danger: true },
    ];

    it("puts its buttons after Cancel, the default one focused, and resolves the pressed one's id", async () => {
      const dialog = service();
      const answer = dialog.choose({ title: "Taken", message: "Which?", warning: "Careful.", buttons });
      const [panel] = panels();
      expect([...panel.querySelectorAll(".dialog-actions button")].map((b) => b.textContent)).toEqual([
        "Cancel",
        "Keep both",
        "Replace",
      ]);
      expect(panel.querySelector(".dialog-message")?.textContent).toBe("Which?");
      expect(panel.querySelector(".inline-warning")?.textContent).toBe("Careful.");
      const keep = buttonNamed(panel, "Keep both");
      expect(keep.classList.contains("primary")).toBe(true);
      expect(document.activeElement).toBe(keep);
      // Red as a destructive choice, never the default Enter presses.
      const replace = buttonNamed(panel, "Replace");
      expect([replace.classList.contains("danger"), replace.classList.contains("primary")]).toEqual([true, false]);

      replace.click();
      await expect(answer).resolves.toBe("replace");
      expect(panels()).toHaveLength(0);
    });

    it("resolves null on Cancel and on Escape", async () => {
      const dialog = service();
      const cancelled = dialog.choose({ title: "Taken", message: "Which?", buttons });
      buttonNamed(panels()[0], "Cancel").click();
      await expect(cancelled).resolves.toBeNull();

      const escaped = dialog.choose({ title: "Taken", message: "Which?", buttons });
      pressEscape();
      await expect(escaped).resolves.toBeNull();
    });
  });

  describe("open", () => {
    it("hands back a handle whose close() resolves `closed`, with no header when untitled", async () => {
      const dialog = service();
      const content = document.createElement("div");
      content.textContent = "body";
      const handle = dialog.open({ content, className: "wide" });
      expect(handle.panel.classList.contains("wide")).toBe(true);
      expect(handle.panel.querySelector(".dialog-header")).toBeNull();
      expect(handle.panel.hasAttribute("aria-labelledby")).toBe(false);
      expect(handle.panel.contains(content)).toBe(true);
      expect(document.activeElement).toBe(handle.panel); // nothing focusable inside

      let resolved = false;
      void handle.closed.then(() => {
        resolved = true;
      });
      handle.close();
      handle.close(); // idempotent
      await tick();
      expect(resolved).toBe(true);
      expect(panels()).toHaveLength(0);
    });

    it("names a titled panel by its title, each stacked one by its own", () => {
      const dialog = service();
      const first = dialog.open({ title: "One", content: document.createElement("div") });
      const second = dialog.open({ title: "Two", content: document.createElement("div") });
      for (const [handle, name] of [
        [first, "One"],
        [second, "Two"],
      ] as const) {
        const id = handle.panel.getAttribute("aria-labelledby") ?? "";
        expect(document.getElementById(id)?.textContent).toBe(name);
      }
    });

    it("Escape closes a popover opened from inside the dialog before the dialog, and hands focus back", async () => {
      const dialog = service();
      const field = document.createElement("button");
      const onEscape = vi.fn(() => false);
      const handle = dialog.open({ title: "Export", content: field, onEscape });
      const list = document.createElement("div");
      const search = document.createElement("input");
      list.append(search);
      openFlyout(field, list);
      search.focus();

      pressEscape();
      expect(list.isConnected).toBe(false);
      expect(handle.panel.isConnected).toBe(true);
      expect(document.activeElement).toBe(field);
      expect(onEscape).not.toHaveBeenCalled();

      pressEscape();
      expect(onEscape).toHaveBeenCalledOnce();
      expect(handle.panel.isConnected).toBe(false);
    });

    it("Escape closes a menu opened from inside the dialog first: under a button, at a point, or from its popover", () => {
      const dialog = service();
      const { contextMenu } = dialog;
      const more = document.createElement("button");
      const handle = dialog.open({ title: "Manage Spaces", content: more });
      const items = [{ label: "Rename…", run: vi.fn() }];
      const menu = () => document.querySelector(".context-menu");

      more.focus();
      for (const place of [{ anchor: more }, { at: { x: 10, y: 10 } }]) {
        contextMenu.open({ items, ...place });
        pressEscape();
        expect(menu()).toBeNull();
        expect(handle.panel.isConnected).toBe(true);
      }

      const list = document.createElement("div");
      const row = document.createElement("button");
      list.append(row);
      openFlyout(more, list);
      contextMenu.open({ items, anchor: row });
      pressEscape();
      expect([menu(), list.isConnected]).toEqual([null, true]);
      pressEscape();
      expect([list.isConnected, handle.panel.isConnected]).toEqual([false, true]);
      pressEscape();
      expect(handle.panel.isConnected).toBe(false);
    });

    it("Escape closes the dialog, not a menu or a popover left open behind it", () => {
      const behind = document.createElement("button");
      document.body.append(behind);
      const flyout = openFlyout(behind, document.createElement("div"));
      const dialog = service();
      dialog.contextMenu.open({ items: [{ label: "Rename…", run: vi.fn() }], anchor: behind });
      const handle = dialog.open({ title: "Delete?", content: document.createElement("div") });

      pressEscape();
      expect(handle.panel.isConnected).toBe(false);
      expect(flyout.element.isConnected).toBe(true);
      expect(dialog.contextMenu.isOpen(behind)).toBe(true);
      flyout.close();
    });

    it("Escape addresses the topmost dialog only, and one that handles Escape itself stays open", () => {
      const dialog = service();
      const bottom = dialog.open({ content: document.createElement("div") });
      let handled = 0;
      const top = dialog.open({
        content: document.createElement("div"),
        onEscape: () => {
          handled++;
          return handled === 1; // the first Escape steps back, the second closes
        },
      });
      expect(panels()).toHaveLength(2);

      pressEscape();
      expect(panels()).toHaveLength(2);
      pressEscape();
      expect(panels()).toHaveLength(1);
      expect(top.panel.isConnected).toBe(false);
      expect(bottom.panel.isConnected).toBe(true);
      pressEscape();
      expect(panels()).toHaveLength(0);
    });

    it("a dialog scoped to a host is anchored inside it, and closeOnBackdrop can be turned off", () => {
      const dialog = service();
      const host = document.createElement("div");
      document.body.append(host);
      const handle = dialog.open({ content: document.createElement("div"), host, closeOnBackdrop: false });
      const backdrop = handle.panel.parentElement as HTMLElement;
      expect(backdrop.parentElement).toBe(host);
      expect(backdrop.classList.contains("dialog-scoped")).toBe(true);
      backdrop.click();
      expect(handle.panel.isConnected).toBe(true);
    });

    it("closes on a backdrop press, but not on a selection dragged out of the panel", () => {
      const dialog = service();
      const press = (target: HTMLElement) => target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      // A click's target is the common ancestor of press and release, so a
      // drag that starts in the panel and ends over the backdrop reports the
      // backdrop either way — the press is what tells them apart.
      const release = (backdrop: HTMLElement) => backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true }));

      const dragged = dialog.open({ content: document.createElement("div") });
      const draggedBackdrop = dragged.panel.parentElement as HTMLElement;
      press(dragged.panel);
      release(draggedBackdrop);
      expect(dragged.panel.isConnected).toBe(true);

      // The same release, after a press that did start on the backdrop.
      press(draggedBackdrop);
      release(draggedBackdrop);
      expect(dragged.panel.isConnected).toBe(false);
    });
  });

  describe("over an editor group", () => {
    // What a pane hands everything it asks through.
    it("opens every kind of dialog over the group, unless one names a host of its own", () => {
      const group = document.createElement("div");
      const other = document.createElement("div");
      document.body.append(group, other);
      const dialog = dialogsOver(service(), group);
      const hostOf = () => panels().at(-1)?.closest(".dialog-backdrop")?.parentElement;

      void dialog.confirm({ title: "Delete?", message: "Sure?" });
      expect(hostOf()).toBe(group);
      void dialog.prompt({ title: "Id", label: "Id" });
      expect(hostOf()).toBe(group);
      void dialog.form({ title: "Sort", fields: [{ id: "property" }] });
      expect(hostOf()).toBe(group);
      void dialog.pick({ title: "Pick", options: [{ id: "a", label: "A" }] });
      expect(hostOf()).toBe(group);
      dialog.open({ title: "Copying files", content: document.createElement("div") });
      expect(hostOf()).toBe(group);
      expect(panels().every((panel) => panel.parentElement?.classList.contains("dialog-scoped"))).toBe(true);

      void dialog.confirm({ title: "Elsewhere", message: "", host: other });
      expect(hostOf()).toBe(other);
      expect(dialog.isOpen()).toBe(true);
    });
  });
});
