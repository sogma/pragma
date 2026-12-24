// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import {
  createModelPickerButton,
  type ModelList,
  type ModelMenu,
  modelMenuItems,
  modelNameOf,
  providerAndModelOf,
  renderModelPicker,
  toggleModelMenu,
} from "../../../web/lib/modelPicker.ts";
import type { CommandContext } from "../../../web/services/commands.ts";
import type { ContextMenuService, MenuOpenOptions } from "../../../web/services/menus.ts";

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

const list: ModelList = {
  providers: [
    { id: "anthropic", label: "Anthropic", vendor: "anthropic", connection: "api" },
    { id: "lmstudio", label: "LM Studio", connection: "local" },
    { id: "idle", label: "Idle" },
  ],
  models: [
    {
      id: "anthropic/claude-sonnet-5",
      label: "claude-sonnet-5 (Anthropic)",
      provider: "anthropic",
      model: "claude-sonnet-5",
    },
    {
      id: "anthropic/claude-opus-5",
      label: "claude-opus-5 (Anthropic)",
      provider: "anthropic",
      model: "claude-opus-5",
    },
    { id: "lmstudio/qwen/q", label: "qwen/q (LM Studio)", provider: "lmstudio", model: "qwen/q" },
  ],
};

const chatMenu = (stored: string, pick = vi.fn()): ModelMenu => ({
  stored,
  pick,
  defaultRow: { fallback: "anthropic/claude-sonnet-5" },
  settingsRow: true,
});

describe("modelMenuItems", () => {
  it("heads each provider's models with its mark, between the default's row and the way to Settings", () => {
    const pick = vi.fn();
    const items = modelMenuItems(list, chatMenu("lmstudio/qwen/q", pick));
    expect(items.map((item) => [item.label, item.group])).toEqual([
      ["Default", "default"],
      ["Anthropic", "anthropic"],
      ["claude-sonnet-5", "anthropic"],
      ["claude-opus-5", "anthropic"],
      ["LM Studio", "lmstudio"],
      ["qwen/q", "lmstudio"],
      ["Go to AI Models settings", "settings"],
    ]);
    expect(items[0].detail).toBe("claude-sonnet-5");
    // A heading is a static row; only the entry on its vendor's own endpoint
    // names that vendor, so LM Studio gets the generic mark.
    expect(items[1].command === undefined && items[1].run === undefined).toBe(true);
    expect(items[1]).toMatchObject({ icon: true, data: { vendor: "anthropic" }, pill: "API" });
    expect(items[4].pill).toBe("Local");
    expect(items.filter((row) => row.pill)).toHaveLength(2);
    expect(items[4].data).toEqual({ vendor: "" });
    expect(items.filter((item) => item.checked?.(context, item.arg)).map((item) => item.label)).toEqual(["qwen/q"]);
    expect(items.at(-1)).toMatchObject({ command: "settings.open", arg: "models" });

    items[3].run?.(context, undefined);
    items[0].run?.(context, undefined);
    expect(pick.mock.calls).toEqual([["anthropic/claude-opus-5"], [""]]);
  });

  it("keeps Default first and lists a connection's models, or says they didn't load, under its heading", () => {
    const pick = vi.fn();
    const run = vi.fn();
    const menu: ModelMenu = {
      ...chatMenu("", pick),
      connections: [
        {
          id: "acp/claude-subscription",
          label: "Claude Code",
          vendor: "anthropic",
          connection: "acp",
          tooltip: "Claude Code · Agent Client Protocol",
          models: [{ id: "opus", name: "Opus" }],
          checked: () => false,
          run,
        },
        {
          id: "acp/codex",
          label: "Codex",
          vendor: "chatgpt",
          connection: "acp",
          tooltip: "Codex · Agent Client Protocol",
          models: [],
          failure: "Refresh its models.",
          checked: () => false,
          run,
        },
      ],
    };
    const items = modelMenuItems(list, menu);
    expect(items.slice(0, 6)).toMatchObject([
      { label: "Default", detail: "claude-sonnet-5" },
      { label: "Claude Code", pill: "ACP", icon: true, data: { vendor: "anthropic" } },
      { label: "Opus", icon: true },
      { label: "Codex", pill: "ACP" },
      { label: "Couldn't list its models", group: "acp/codex", data: { tooltip: "Refresh its models." } },
      { label: "Anthropic", pill: "API" },
    ]);
    expect(items[4].run).toBeUndefined();
    expect(modelMenuItems(list, menu, "codex")).toEqual([]);
    expect(items[1].run).toBeUndefined();
    expect(items[1].checked).toBeUndefined();
    expect(items[2].group).toBe(items[1].group);
    expect(items[2].data).toBeUndefined();
    expect(items.filter((item) => item.checked?.(context, undefined))).toEqual([items[0]]);
    items[2].run?.(context, undefined);
    expect(run).toHaveBeenCalledExactlyOnceWith("opus");
    expect(pick).not.toHaveBeenCalled();
    items[0].run?.(context, undefined);
    expect(pick).toHaveBeenCalledWith("");
  });

  it("filters account models inside their own group and passes their exact IDs to the connection", () => {
    const run = vi.fn();
    const pick = vi.fn();
    const menu: ModelMenu = {
      stored: undefined,
      pick,
      connections: [
        {
          id: "acp/codex",
          label: "Codex",
          vendor: "chatgpt",
          connection: "acp",
          tooltip: "Codex · ChatGPT account · Agent Client Protocol · Subscription",
          models: [
            { id: "family/large", name: "Best quality" },
            { id: "family/fast", name: "Quick" },
          ],
          checked: (id) => id === "family/fast",
          run,
        },
      ],
    };
    const rows = (query: string) => modelMenuItems(list, menu, query);
    const labels = (query: string) => rows(query).map((item) => item.label);
    expect(labels("ACP")).toEqual(["Codex", "Best quality", "Quick"]);
    expect(labels("subscription")).toEqual(labels("ChatGPT account"));
    expect(labels("QUALITY")).toEqual(["Codex", "Best quality"]);
    expect(labels("family/fast")).toEqual(["Codex", "Quick"]);
    const items = rows("codex");
    expect(items.every((item) => item.group === "acp/codex")).toBe(true);
    expect(items[1].detail).toBeUndefined();
    expect(items.filter((item) => item.checked?.(context, undefined))).toEqual([items[2]]);
    items[1].run?.(context, undefined);
    items[2].run?.(context, undefined);
    expect(run.mock.calls).toEqual([["family/large"], ["family/fast"]]);
    expect(pick).not.toHaveBeenCalled();
  });

  it("keeps the models whose name or provider holds the query, under their headings", () => {
    const labels = (query: string) => modelMenuItems(list, chatMenu(""), query).map((item) => item.label);
    expect(labels("OPUS")).toEqual(["Anthropic", "claude-opus-5"]);
    expect(labels("lm studio")).toEqual(["LM Studio", "qwen/q"]);
    expect(labels("local")).toEqual(["LM Studio", "qwen/q"]);
    expect(labels("api")).toEqual(["Anthropic", "claude-sonnet-5", "claude-opus-5"]);
    expect(labels("default")).toEqual(["Default"]);
    expect(labels("nothing")).toEqual([]);
  });

  it("words the default's row the same for every kind, beside the model the default is now", () => {
    const row = (fallback: string) => modelMenuItems(list, { stored: "", pick: vi.fn(), defaultRow: { fallback } })[0];
    expect(row("lmstudio/qwen/q")).toMatchObject({ label: "Default", detail: "qwen/q" });
    expect(row("higgsfield/soul")).toMatchObject({ label: "Default", detail: "higgsfield/soul" });
    expect(row("")).toMatchObject({ label: "Default", detail: "None" });
  });

  it("keeps a stored model no provider lists as a checked, flagged row", () => {
    const items = modelMenuItems(list, { stored: "gone/model", pick: vi.fn() });
    // With no default's row and no way to Settings, the providers lead.
    expect(items[0].label).toBe("Anthropic");
    expect(items.some((item) => item.command === "settings.open")).toBe(false);
    const unlisted = items.find((item) => item.label === "gone/model (not configured)");
    expect(unlisted?.checked?.(context, undefined)).toBe(true);
  });

  it("offers a named fallback when a saved chat choice is unavailable", () => {
    const menu: ModelMenu = {
      stored: "retired/model",
      pick: vi.fn(),
      defaultRow: { label: "Default text model", fallback: "lmstudio/qwen/q" },
      disableUnlisted: true,
    };
    const items = modelMenuItems(list, menu, "text");
    expect(items).toMatchObject([{ label: "Default text model", detail: "qwen/q" }]);
    const stale = modelMenuItems(list, menu, "retired")[0];
    expect(stale.checked?.(context, undefined)).toBe(true);
    expect(stale.disabled?.(context, undefined)).toBe(true);
    stale.run?.(context, undefined);
    items[0].run?.(context, undefined);
    expect(menu.pick).toHaveBeenCalledExactlyOnceWith("");
  });

  it("says a server's list couldn't be read, under its heading, with the reason on hover", () => {
    const withFailure: ModelList = {
      ...list,
      providers: [...list.providers, { id: "higgsfield", label: "Higgsfield" }],
      failures: [{ server: "higgsfield", message: "Sign in to Higgsfield again." }],
    };
    const items = modelMenuItems(withFailure, { stored: "", pick: vi.fn() });
    expect(items.at(-2)?.pill).toBeUndefined();
    expect(items.slice(-2)).toMatchObject([
      { label: "Higgsfield", data: { vendor: "" } },
      {
        label: "Couldn't list its models",
        className: "model-menu-note",
        data: { tooltip: "Sign in to Higgsfield again." },
      },
    ]);
    expect(modelMenuItems(withFailure, { stored: "", pick: vi.fn() }, "qwen").map((item) => item.label)).toEqual([
      "LM Studio",
      "qwen/q",
    ]);
  });
});

describe("modelNameOf", () => {
  it("names a model by its list's name, else by its ref past the provider, before the list comes too", () => {
    const listed: ModelList = {
      ...list,
      models: [
        {
          id: "higgsfield/seedance_2_5",
          label: "Seedance 2.5 (Higgsfield)",
          provider: "higgsfield",
          model: "Seedance 2.5",
        },
      ],
    };
    expect(modelNameOf("higgsfield/seedance_2_5", listed)).toBe("Seedance 2.5");
    expect(modelNameOf("higgsfield/kling3_0", listed)).toBe("kling3_0");
    expect(modelNameOf("lmstudio/qwen/q", undefined)).toBe("qwen/q");
  });
});

describe("providerAndModelOf", () => {
  it("names a model by its provider's label and its own name, else by the ref's parts", () => {
    expect(providerAndModelOf("anthropic/claude-sonnet-5", list)).toBe("Anthropic · claude-sonnet-5");
    expect(providerAndModelOf("higgsfield/nano_banana_3", undefined)).toBe("higgsfield · nano_banana_3");
    expect(providerAndModelOf("lmstudio/qwen/q", list)).toBe("LM Studio · qwen/q");
    expect(providerAndModelOf("bare", undefined)).toBe("bare");
  });
});

describe("renderModelPicker", () => {
  it("names a ref by its model and mark, and flags one no provider lists only once a list is in", () => {
    const button = createModelPickerButton("extra");
    expect(button.className).toBe("picker model-picker extra");
    expect([...button.children].map((part) => part.className)).toEqual([
      "provider-mark",
      "picker-name",
      "model-picker-effort",
      "picker-chevron",
    ]);
    const name = () => button.querySelector(".picker-name")?.textContent;
    const text = { role: "Model", none: "No model", follows: "text" as const };

    renderModelPicker(button, "anthropic/claude-opus-5", list, text);
    expect([name(), button.dataset.vendor, button.dataset.tooltip]).toEqual([
      "claude-opus-5",
      "anthropic",
      "Default model: claude-opus-5 (Anthropic)",
    ]);
    expect(button.getAttribute("aria-label")).toBe("Model: claude-opus-5");
    renderModelPicker(button, "anthropic/claude-opus-5", list, { ...text, follows: "image" });
    expect(button.dataset.tooltip).toBe("Default image model: claude-opus-5 (Anthropic)");
    renderModelPicker(button, "anthropic/claude-opus-5", list, { ...text, follows: undefined });
    expect(button.dataset.tooltip).toBe("claude-opus-5 (Anthropic)");

    renderModelPicker(button, "gone/old", undefined, text);
    expect([name(), button.classList.contains("unconfigured"), button.hasAttribute("data-vendor")]).toEqual([
      "old",
      false,
      false,
    ]);
    renderModelPicker(button, "gone/old", list, text);
    expect([button.classList.contains("unconfigured"), button.dataset.vendor]).toEqual([true, ""]);

    renderModelPicker(button, "", list, text);
    expect([name(), button.hasAttribute("data-tooltip")]).toEqual(["No model", false]);
  });
});

describe("toggleModelMenu", () => {
  it("opens the searchable menu under its button, and closes it when open there", () => {
    const opened: MenuOpenOptions[] = [];
    let open = false;
    const contextMenu: ContextMenuService = {
      open: (options) => {
        opened.push(options);
        open = true;
      },
      close: () => {
        open = false;
      },
      isOpen: () => open,
    };
    const button = createModelPickerButton("");
    toggleModelMenu(contextMenu, button, list, chatMenu(""), { ariaLabel: "Model", align: "end" });
    expect(opened[0]).toMatchObject({
      anchor: button,
      align: "end",
      ariaLabel: "Model",
      className: "picker-menu model-menu",
      picker: true,
    });
    expect(opened[0].search?.placeholder).toBe("Search models…");
    expect(opened[0].search?.filter("opus").map((item) => item.label)).toEqual(["Anthropic", "claude-opus-5"]);

    toggleModelMenu(contextMenu, button, list, chatMenu(""), { ariaLabel: "Model" });
    expect([opened.length, open]).toEqual([1, false]);
  });
});
