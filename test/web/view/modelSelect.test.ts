// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { agentModelRef } from "../../../src/protocol/agentSetup.ts";
import type {
  ChatMode,
  ImageModelsResponse,
  SpaceChangesResponse,
  VideoModelsResponse,
} from "../../../src/protocol/api.ts";
import {
  type EffortLevel,
  fetchImageModels,
  fetchModels,
  fetchVideoModels,
  postDefaultEffort,
  postDefaultImageModel,
  postDefaultModel,
  postDefaultVideoModel,
} from "../../../web/core/apiClient.ts";
import type { ChatAgent } from "../../../web/core/chatAgents.ts";
import { Emitter } from "../../../web/lib/emitter.ts";
import type { ModelList } from "../../../web/lib/modelPicker.ts";
import type { CommandContext } from "../../../web/services/commands.ts";
import type { ContextChatModel } from "../../../web/services/contextPicks.ts";
import type { ContextMenuService, MenuItem, MenuOpenOptions } from "../../../web/services/menus.ts";
import { createModelLists } from "../../../web/services/modelLists.ts";
import { wireModelPickers } from "../../../web/view/modelSelect.ts";
import { chatMarkup, settingsPage } from "../support/settingsMarkup.ts";

vi.mock("../../../web/core/apiClient.ts", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchModels: vi.fn(),
  fetchImageModels: vi.fn(),
  fetchVideoModels: vi.fn(),
  postDefaultModel: vi.fn(),
  postDefaultEffort: vi.fn(),
  postDefaultImageModel: vi.fn(),
  postDefaultVideoModel: vi.fn(),
}));

const kept = vi.hoisted(() => new Map<string, ContextChatModel>());
vi.mock("../../../web/services/contextPicks.ts", () => ({
  contextChatModel: (context: string) => kept.get(context) ?? keep(context),
}));

function keep(context: string, model = "", effort = ""): ContextChatModel {
  const pick = {
    model: new Emitter(model),
    effort: new Emitter(effort),
    state: new Emitter<"ready" | "loading" | "failed">("ready"),
  };
  kept.set(context, pick);
  return pick;
}

const context: CommandContext = { tab: { kind: "empty" }, pane: undefined };

const claudeLevels: EffortLevel[] = ["low", "medium", "high", "xhigh"];

const list: ModelList = {
  providers: [
    { id: "anthropic", label: "Anthropic", vendor: "anthropic", connection: "api" },
    { id: "lmstudio", label: "LM Studio", connection: "local" },
    { id: "gemini", label: "Gemini", vendor: "google" },
  ],
  models: [
    {
      id: "anthropic/claude-sonnet-5",
      label: "claude-sonnet-5 (Anthropic)",
      provider: "anthropic",
      model: "claude-sonnet-5",
      effortLevels: claudeLevels,
    },
    {
      id: "anthropic/claude-opus-5",
      label: "claude-opus-5 (Anthropic)",
      provider: "anthropic",
      model: "claude-opus-5",
      effortLevels: claudeLevels,
    },
    { id: "lmstudio/qwen/q", label: "qwen/q (LM Studio)", provider: "lmstudio", model: "qwen/q" },
    {
      id: "gemini/gemini-pro-latest",
      label: "gemini-pro-latest (Gemini)",
      provider: "gemini",
      model: "gemini-pro-latest",
      effortLevels: ["low", "medium", "high"],
    },
  ],
};

const imageList: ImageModelsResponse = {
  providers: [
    { id: "gemini", label: "Gemini", vendor: "google" },
    { id: "higgsfield", label: "Higgsfield" },
  ],
  models: [
    {
      id: "gemini/gemini-nano-banana-2.1",
      label: "gemini-nano-banana-2.1 (Gemini)",
      provider: "gemini",
      model: "gemini-nano-banana-2.1",
      references: { image: 14 },
    },
    { id: "higgsfield/soul_2", label: "Soul 2 (Higgsfield)", provider: "higgsfield", model: "Soul 2" },
  ],
  defaultModel: "gemini/gemini-nano-banana-2.1",
  failures: [],
};

const videoList: VideoModelsResponse = {
  providers: [{ id: "higgsfield", label: "Higgsfield" }],
  models: [
    {
      id: "higgsfield/seedance1_5",
      label: "Seedance 1.5 Pro (Higgsfield)",
      provider: "higgsfield",
      model: "Seedance 1.5 Pro",
    },
  ],
  defaultModel: null,
  failures: [],
};

// A menu row picks through its own action.
const pickRow = (items: MenuItem[] | undefined, label: string) =>
  items?.find((item) => item.label === label)?.run?.(context, undefined);

describe("wireModelPickers", () => {
  // What the server holds: each kind's default and the text default's
  // effort, as the last save left them, and each scope's chat model.
  let saved: { text: string | null; image: string | null; effort: EffortLevel | null };
  // Each context's chat model, as the shared context service keeps it.
  const chat = (context: string) => kept.get(context) ?? keep(context);

  beforeEach(() => {
    document.body.replaceChildren(settingsPage("models"), chatMarkup().thread);
    saved = { text: null, image: imageList.defaultModel, effort: null };
    vi.mocked(fetchModels)
      .mockReset()
      .mockImplementation(async () => ({ ...list, defaultModel: saved.text, defaultEffort: saved.effort }));
    vi.mocked(fetchImageModels)
      .mockReset()
      .mockImplementation(async () => ({ ...imageList, defaultModel: saved.image }));
    vi.mocked(postDefaultModel)
      .mockReset()
      .mockImplementation(async (ref) => {
        saved.text = ref || null;
      });
    vi.mocked(postDefaultEffort)
      .mockReset()
      .mockImplementation(async (effort) => {
        saved.effort = effort || null;
      });
    vi.mocked(postDefaultImageModel)
      .mockReset()
      .mockImplementation(async (ref) => {
        saved.image = ref || null;
      });
    vi.mocked(fetchVideoModels).mockReset().mockResolvedValue(videoList);
    vi.mocked(postDefaultVideoModel).mockReset().mockResolvedValue(undefined);
    kept.clear();
  });

  // `defaultModel` is the text default the server holds when the pickers
  // load, and `chatModel` and `chatEffort` the space's own thread's.
  function startChat(
    chatModel: string,
    defaultModel: string,
    chatEffort: EffortLevel | "" = "",
    chatMode: ChatMode = "suggesting",
  ) {
    saved.text = defaultModel || null;
    keep("", chatModel, chatEffort);
    const opened: MenuOpenOptions[] = [];
    const contextMenu: ContextMenuService = {
      open: (options) => void opened.push(options),
      close() {},
      isOpen: () => false,
    };
    const settings = {
      chatMode: new Emitter<ChatMode>(chatMode),
      chatImageModel: new Emitter(""),
    };
    const button = (id: string) => document.querySelector<HTMLButtonElement>(id) as HTMLButtonElement;
    const chip = button("#chat-model-button");
    const defaultButton = button("#setting-default-model");
    const imageButton = button("#setting-default-image-model");
    const videoButton = button("#setting-default-video-model");
    const defaultsError = document.querySelector<HTMLElement>("#setting-default-models-error") as HTMLElement;
    const modelLists = createModelLists({ modelConsole: { logEntry: vi.fn() } });
    const openConnections = vi.fn();
    const agentSpace = new Emitter<string | undefined>("one");
    const chatAgents = new Emitter<readonly ChatAgent[]>([]);
    const agentModels = new Emitter<SpaceChangesResponse["agentModels"]>(undefined);
    const chatPick = wireModelPickers({
      openConnections,
      chatComposer: document.querySelector<HTMLElement>("#chat-form") as HTMLElement,
      settings,
      contextMenu,
      modelLists,
      spaceChanges: {
        chatAgents,
        agentModels,
        agentSpace,
      },
    });
    const name = (el: HTMLElement) => el.querySelector(".picker-name")?.textContent;
    const effort = (el: HTMLElement) => el.querySelector<HTMLElement>(".model-picker-effort");
    return {
      chip,
      chatAgents,
      agentModels,
      agentSpace,
      defaultButton,
      imageButton,
      videoButton,
      defaultsError,
      name,
      effort,
      modelLists,
      settings,
      opened,
      chatPick,
      openConnections,
      // Picks `label` in thread's model menu, as a click on the chip opens it.
      pickChat(label: string) {
        chip.click();
        pickRow(opened.at(-1)?.items, label);
      },
    };
  }

  function wire(...args: Parameters<typeof startChat>) {
    const controls = startChat(...args);
    controls.chatPick.wireDefaults(document.body);
    return controls;
  }

  it("uses loaded lists when Settings opens after chat and wires its buttons only once", async () => {
    const { chip, chatPick, defaultButton, imageButton, modelLists, name, opened } = startChat("", "lmstudio/qwen/q");
    await modelLists.ready("text");
    await modelLists.ready("image");
    expect(name(chip)).toBe("qwen/q");
    expect(name(defaultButton)).toBe("");
    expect(name(imageButton)).toBe("");

    chatPick.wireDefaults(document.body);
    expect(name(defaultButton)).toBe("qwen/q");
    expect(name(imageButton)).toBe("gemini-nano-banana-2.1");
    chatPick.wireDefaults(document.body);
    defaultButton.click();
    expect(opened).toHaveLength(1);
    expect(fetchModels).toHaveBeenCalledOnce();
  });

  it("names the model chat will use, its own pick or else the default, with its provider's mark", async () => {
    const { chip, name, modelLists, chatPick } = wire("", "anthropic/claude-sonnet-5");
    // The default comes with the list, so until then the chip names nothing.
    expect([name(chip), chip.getAttribute("aria-label")]).toEqual(["", "Chat model"]);
    await modelLists.refresh();
    expect(name(chip)).toBe("claude-sonnet-5");
    expect(chip.dataset.vendor).toBe("anthropic");
    expect(chip.dataset.tooltip).toBe("Default model: claude-sonnet-5 (Anthropic)");
    expect(chip.getAttribute("aria-label")).toBe("Chat model: claude-sonnet-5");

    // Each scope's chat runs on its own pick, read from the host.
    keep("projects/film", "lmstudio/qwen/q");
    chatPick.follow("projects/film");
    await vi.waitFor(() => expect(name(chip)).toBe("qwen/q"));
    expect(chip.dataset.vendor).toBe("");
    expect(chip.dataset.tooltip).toBe("qwen/q (LM Studio)");
    expect(chatPick.request().model).toBe("lmstudio/qwen/q");

    chatPick.follow("");
    expect(name(chip)).toBe("claude-sonnet-5");
    await modelLists.setDefault("text", "");
    expect(name(chip)).toBe("Choose model");
    expect(chip.hasAttribute("data-vendor")).toBe(false);
    expect(chip.hasAttribute("data-tooltip")).toBe(false);
  });

  it("flags a stored model no provider lists, but only once a list has arrived", async () => {
    let answer: (value: Awaited<ReturnType<typeof fetchModels>>) => void = () => {};
    vi.mocked(fetchModels).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const { chip, defaultButton, name } = wire("gone/old-model", "");
    // The space's chat model, read from the host as the pickers start.
    await vi.waitFor(() => expect(name(chip)).toBe("old-model"));
    expect(chip.classList.contains("unconfigured")).toBe(false);
    expect(chip.hasAttribute("data-vendor")).toBe(false);

    answer({ ...list, defaultModel: "gone/old-default", defaultEffort: null });
    await vi.waitFor(() => expect(chip.classList.contains("unconfigured")).toBe(true));
    expect(chip.dataset.tooltip).toBe("gone/old-model (not configured)");
    expect(defaultButton.classList.contains("unconfigured")).toBe(true);
    expect(defaultButton.dataset.tooltip).toBe("gone/old-default (not configured)");
  });

  it("opens the chat menu under the chip, and a pick hands typing back to the composer", async () => {
    const { chip, name, modelLists, opened } = wire("", "anthropic/claude-sonnet-5");
    await modelLists.refresh();
    chip.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ anchor: chip, className: "picker-menu model-menu", ariaLabel: "Chat model" });
    expect(opened[0].align).not.toBe("end");
    expect(opened[0].items?.[0]).toMatchObject({ label: "Default", detail: "claude-sonnet-5" });
    expect(opened[0].items?.some((item) => item.label === "None")).toBe(false);
    expect(opened[0].items?.at(-1)?.label).toBe("Manage AI Models…");

    pickRow(opened[0].items, "claude-opus-5");
    expect(name(chip)).toBe("claude-opus-5");
    expect(chat("").model.get()).toBe("anthropic/claude-opus-5");
    expect(document.activeElement?.id).toBe("chat-input");
  });

  it("offers connected account models for a thread without any configured direct providers", async () => {
    vi.mocked(fetchModels).mockResolvedValue({ models: [], providers: [], defaultModel: null, defaultEffort: null });
    const { chatPick, modelLists, chip, name, defaultButton, opened, openConnections } = wire("", "");
    const choose = vi.fn();
    const agentModels = {
      "claude-subscription": { models: [{ id: "opus", name: "Opus" }] },
      codex: { models: [{ id: "astra", name: "Astra" }] },
    };
    chatPick.follow("", { available: ["claude-subscription", "codex"], agentModels, choose });
    await modelLists.refresh();
    expect(name(chip)).toBe("Choose model");
    expect(chatPick.needsPick()).toBe(true);
    chip.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    const apps = ["Claude Code", "Opus", "Codex", "Astra"];
    const labels = (query: string) => opened[0].search?.filter(query).map((row) => row.label);
    expect(opened[0].items?.map((row) => row.label)).toEqual([...apps, "Manage AI Models…"]);
    expect(labels("ChatGPT")).toEqual(["Codex", "Astra"]);
    expect(labels("ACP")).toEqual(apps);
    expect(labels("Claude account")).toEqual(["Claude Code", "Opus"]);
    expect(labels("subscription")).toEqual(apps);
    expect(labels("default")).toEqual([]);
    pickRow(opened[0].search?.filter("Claude Code"), "Opus");
    expect(choose).toHaveBeenCalledWith("claude-subscription", undefined, "opus");
    pickRow(opened[0].search?.filter("Codex"), "Astra");
    expect(choose).toHaveBeenLastCalledWith("codex", undefined, "astra");
    pickRow(opened[0].items, "Manage AI Models…");
    expect(openConnections).toHaveBeenCalledOnce();
    defaultButton.click();
    expect(opened[1].items?.map((row) => row.label)).toEqual(["Manage AI Models…"]);
    expect(postDefaultModel).not.toHaveBeenCalled();
    chatPick.follow("", { agent: "claude-subscription", available: ["claude-subscription"], agentModels, choose });
    expect(chatPick.needsPick()).toBe(true);
    chatPick.follow("", { agent: "codex", available: ["codex"], agentModel: "saved/id", choose });
    expect(chatPick.needsPick()).toBe(true);
    expect(name(chip)).toBe("saved/id");
  });

  it("shows one selection across account and provider choices and leaves the scope model and effort alone", async () => {
    const { chatPick, modelLists, chip, name, effort, opened } = wire("anthropic/claude-opus-5", "", "high");
    const available = ["claude-subscription", "codex"] as const;
    const choose = vi.fn();
    await modelLists.refresh();
    expect(effort(chip)?.hidden).toBe(false);
    const fixed = { models: [], fixed: true as const };
    const agentModels = { "claude-subscription": fixed, codex: fixed };
    chatPick.follow("", { agent: "codex", available, agentModels, choose });
    await modelLists.refresh();
    expect(name(chip)).toBe("Codex");
    expect(chip.dataset.vendor).toBe("chatgpt");
    expect(chip.dataset.tooltip).toContain("ChatGPT account");
    expect(effort(chip)?.hidden).toBe(true);
    chip.click();
    expect(opened[0].slider).toBeUndefined();
    const apps = opened[0].search?.filter("acp") ?? [];
    expect(apps).toMatchObject([
      { label: "Claude Code", pill: "ACP", data: { vendor: "anthropic" } },
      { label: "Managed at startup", detail: "Claude account" },
      { label: "Codex", pill: "ACP", data: { vendor: "chatgpt" } },
      { label: "Managed at startup", detail: "ChatGPT account" },
    ]);
    expect(apps[0].group).not.toBe(apps[2].group);
    expect(apps[2].group).toBe(apps[3].group);
    const checked = opened[0].items?.filter((row) => row.checked?.(context, undefined));
    expect(checked).toMatchObject([{ label: "Managed at startup", group: apps[2].group }]);
    expect(opened[0].search?.filter("claude").map((row) => row.label)).toEqual([
      "Claude Code",
      "Managed at startup",
      "Anthropic",
      "claude-sonnet-5",
      "claude-opus-5",
    ]);
    chatPick.follow("", { available, choose });
    expect(name(chip)).toBe("claude-opus-5");
    expect(effort(chip)?.hidden).toBe(false);
    expect(chat("").model.get()).toBe("anthropic/claude-opus-5");
    expect(chat("").effort.get()).toBe("high");
  });

  it("offers enabled account models and keeps following Default distinct from pinning the same model", async () => {
    const { chatPick, modelLists, chip, name, opened, defaultButton } = wire("lmstudio/qwen/q", "");
    await modelLists.refresh();
    const choose = vi.fn();
    const thread = {
      available: ["claude-subscription", "codex"] as const,
      agent: "claude-subscription" as const,
      choose,
      agentModels: {
        "claude-subscription": {
          models: [
            { id: "sonnet", name: "Sonnet" },
            { id: "opus", name: "Opus" },
          ],
          enabled: ["sonnet"],
        },
        codex: {
          models: [
            { id: "gpt/fast", name: "Fast" },
            { id: "gpt/full", name: "Full" },
          ],
        },
      },
    };
    const checked = () => opened.at(-1)?.items?.filter((row) => row.checked?.(context, undefined));
    chatPick.follow("", thread);
    expect(name(chip)).toBe("Choose model");
    expect(chip.dataset.tooltip).toContain("Claude Code");
    expect(chatPick.needsPick()).toBe(true);
    chip.click();
    const rows = opened[0].search?.filter("acp");
    expect(rows?.map((row) => row.label)).toEqual(["Claude Code", "Sonnet", "Codex", "Fast", "Full"]);
    expect(checked()).toEqual([]);
    pickRow(rows, "Sonnet");
    expect(choose).toHaveBeenLastCalledWith("claude-subscription", undefined, "sonnet");
    pickRow(rows, "Fast");
    expect(choose).toHaveBeenLastCalledWith("codex", undefined, "gpt/fast");
    chatPick.follow("", { ...thread, agentModel: "sonnet" });
    expect(chatPick.needsPick()).toBe(false);
    expect(name(chip)).toBe("Sonnet");
    expect(chip.dataset.tooltip).toContain("Claude Code");
    expect(chip.dataset.tooltip).not.toContain("Default");
    chip.click();
    expect(checked()).toMatchObject([{ label: "Sonnet" }]);
    expect(chat("").model.get()).toBe("lmstudio/qwen/q");
    defaultButton.click();
    expect(opened[2].search?.filter("acp")).toEqual([]);
    expect(postDefaultModel).not.toHaveBeenCalled();
  });

  it.each([
    ["fast", "Fast"],
    ["missing/id", "missing/id"],
  ])(
    "keeps an unavailable saved account model %s visible and checked until the user chooses",
    async (agentModel, label) => {
      const { chatPick, modelLists, chip, name, opened } = wire("", "");
      await modelLists.refresh();
      const choose = vi.fn();
      const thread = {
        agent: "codex" as const,
        available: ["codex"] as const,
        choose,
        agentModels: { codex: { models: [{ id: "fast", name: "Fast" }], enabled: [] } },
      };
      chatPick.follow("", { ...thread, agentModel });
      expect(chatPick.needsPick()).toBe(true);
      expect(name(chip)).toBe(label);
      expect(chip.classList.contains("unconfigured")).toBe(true);
      expect(chip.dataset.tooltip).toContain("unavailable");
      chip.click();
      const rows = opened[0].search?.filter("acp") ?? [];
      expect(rows.map((row) => row.label)).toEqual(["Codex", `${label} (unavailable)`]);
      expect(rows[1].disabled?.(context, undefined)).toBe(true);
      expect(rows.filter((row) => row.checked?.(context, undefined))).toEqual([rows[1]]);
      rows[1].run?.(context, undefined);
      expect(choose).not.toHaveBeenCalled();
    },
  );

  it("offers an agent started with flags as one row, which no default can name", async () => {
    const { chatPick, modelLists, chip, name, opened, defaultButton, chatAgents, agentModels } = wire("", "");
    await modelLists.refresh();
    const choose = vi.fn();
    const lists = { codex: { models: [], fixed: true as const } };
    const thread = { available: ["codex"] as const, choose, agentModels: lists };
    chatPick.follow("", thread);
    chip.click();
    const rows = opened[0].search?.filter("acp");
    expect(rows?.map((row) => row.label)).toEqual(["Codex", "Managed at startup"]);
    pickRow(rows, "Managed at startup");
    expect(choose).toHaveBeenCalledExactlyOnceWith("codex", undefined, undefined);
    chatPick.follow("", { ...thread, agent: "codex" });
    expect(name(chip)).toBe("Codex");
    expect(chatPick.needsPick()).toBe(false);
    chip.click();
    expect(opened[1].items?.filter((row) => row.checked?.(context, undefined))).toMatchObject([
      { label: "Managed at startup" },
    ]);
    chatAgents.set(["codex"]);
    agentModels.set(lists);
    defaultButton.click();
    expect(opened[2].search?.filter("acp")).toEqual([]);
  });

  it("keeps Antigravity distinct from Gemini in chat and in the shared text default", async () => {
    const { chatPick, modelLists, chip, opened, defaultButton, chatAgents, agentModels } = wire("", "");
    await modelLists.refresh();
    const choose = vi.fn();
    const lists = { antigravity: { models: [{ id: "gemini-pro-latest", name: "Gemini Pro" }] } };
    chatAgents.set(["antigravity"]);
    agentModels.set(lists);
    chatPick.follow("", { available: chatAgents.get(), agentModels: lists, choose });
    chip.click();
    const rows = opened[0].search?.filter("Google account");
    expect(rows).toMatchObject([
      { label: "Antigravity", pill: "ACP", data: { vendor: "google" } },
      { label: "Gemini Pro", group: "acp/antigravity" },
    ]);
    pickRow(rows, "Gemini Pro");
    expect(choose).toHaveBeenCalledExactlyOnceWith("antigravity", undefined, "gemini-pro-latest");
    defaultButton.click();
    const defaults = opened[1].search?.filter("antigravity");
    expect(defaults).toMatchObject([{ label: "Antigravity", pill: "ACP" }, { label: "Gemini Pro" }]);
    expect(opened[1].items?.map((row) => row.label)).toContain("gemini-pro-latest");
    pickRow(defaults, "Gemini Pro");
    await vi.waitFor(() =>
      expect(defaultButton.dataset.tooltip).toContain("Antigravity · Google account · Gemini Pro"),
    );
    expect(postDefaultModel).toHaveBeenCalledExactlyOnceWith("/acp/antigravity/gemini-pro-latest", "one");
  });

  it("offers connected agents in the text default and keeps model IDs scoped to their connection", async () => {
    vi.mocked(fetchModels).mockImplementation(async () => ({
      models: [],
      providers: [],
      defaultModel: saved.text,
      defaultEffort: null,
    }));
    const { defaultButton, chatAgents, agentModels, name, opened, modelLists } = wire("", "");
    await modelLists.refresh();
    chatAgents.set(["claude-subscription", "codex"]);
    agentModels.set({
      "claude-subscription": {
        models: [
          { id: "family/opus", name: "Opus" },
          { id: "fast", name: "Haiku" },
        ],
        enabled: ["family/opus"],
      },
      codex: { models: [{ id: "family/opus", name: "Astra" }] },
    });
    const checked = () => opened.at(-1)?.items?.filter((row) => row.checked?.(context, undefined));
    defaultButton.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    expect(opened[0]).toMatchObject({ anchor: defaultButton, align: "end", ariaLabel: "Default text model" });
    expect(opened[0].search?.filter("acp").map((row) => row.label)).toEqual(["Claude Code", "Opus", "Codex", "Astra"]);
    pickRow(opened[0].items, "Opus");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("Opus"));
    expect(postDefaultModel).toHaveBeenLastCalledWith(agentModelRef("claude-subscription", "family/opus"), "one");
    expect(defaultButton.dataset.vendor).toBe("anthropic");
    defaultButton.click();
    expect(checked()).toMatchObject([{ label: "Opus" }]);
    pickRow(opened[1].items, "Astra");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("Astra"));
    expect(postDefaultModel).toHaveBeenLastCalledWith(agentModelRef("codex", "family/opus"), "one");
    defaultButton.click();
    expect(checked()).toMatchObject([{ label: "Astra" }]);
    pickRow(opened[2].items, "None");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("None"));
    expect(postDefaultModel).toHaveBeenLastCalledWith("");
  });

  it("keeps project overrides and their level when the global default changes to an agent", async () => {
    const { chip, defaultButton, chatAgents, agentModels, name, effort, modelLists, opened } = wire(
      "anthropic/claude-opus-5",
      "anthropic/claude-sonnet-5",
      "high",
    );
    chatAgents.set(["codex"]);
    agentModels.set({ codex: { models: [{ id: "astra", name: "Astra" }] } });
    await modelLists.refresh();
    defaultButton.click();
    pickRow(opened[0].search?.filter("codex"), "Astra");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("Astra"));
    expect(name(chip)).toBe("claude-opus-5");
    expect(effort(chip)?.textContent).toContain("High");
    expect(effort(defaultButton)?.hidden).toBe(true);
    defaultButton.click();
    expect(opened[1].slider).toBeUndefined();
    expect(opened[1].items?.filter((row) => row.checked?.(context, undefined))).toMatchObject([
      { label: "Astra", group: "acp/codex" },
    ]);
    expect(chat("").model.get()).toBe("anthropic/claude-opus-5");
  });

  it("protects the default across disconnects, save failures and stale menus after a space switch", async () => {
    const { defaultButton, defaultsError, chatAgents, agentModels, name, modelLists, opened, agentSpace } = wire(
      "",
      agentModelRef("codex", "astra"),
    );
    const lists = { codex: { models: [{ id: "astra", name: "Astra" }] } };
    await modelLists.refresh();
    expect(defaultButton.classList.contains("unconfigured")).toBe(true);
    defaultButton.click();
    const stale = opened[0].items?.find((row) => row.checked?.(context, undefined));
    expect(stale?.label).toBe("astra (unavailable)");
    expect(stale?.disabled?.(context, undefined)).toBe(true);
    stale?.run?.(context, undefined);
    expect(postDefaultModel).not.toHaveBeenCalled();
    chatAgents.set(["codex", "claude-subscription"]);
    agentModels.set({ ...lists, "claude-subscription": { models: [{ id: "opus", name: "Opus" }] } });
    expect(defaultButton.classList.contains("unconfigured")).toBe(false);
    defaultButton.click();
    vi.mocked(postDefaultModel).mockRejectedValueOnce(new Error("Disconnected"));
    pickRow(opened[1].items, "claude-opus-5");
    await vi.waitFor(() => expect(defaultsError.hidden).toBe(false));
    expect(defaultsError.textContent).toBe("Disconnected");
    expect(name(defaultButton)).toBe("Astra");
    agentSpace.set("two");
    pickRow(opened[1].search?.filter("Claude Code"), "Opus");
    await Promise.resolve();
    expect(postDefaultModel).toHaveBeenCalledOnce();
    expect(name(defaultButton)).toBe("Astra");
  });

  it("keeps a disabled account model visible until the user chooses another one", async () => {
    const ref = agentModelRef("codex", "saved/id");
    const { defaultButton, chatAgents, agentModels, name, opened, modelLists } = wire("", ref);
    await modelLists.refresh();
    defaultButton.click();
    expect(opened[0].search?.filter("acp").map((row) => row.label)).toEqual(["Codex", "saved/id (unavailable)"]);
    chatAgents.set(["codex"]);
    const models = [{ id: "saved/id", name: "Fast" }];
    agentModels.set({ codex: { models, enabled: [] } });
    expect(name(defaultButton)).toBe("Fast");
    expect(defaultButton.classList.contains("unconfigured")).toBe(true);
    agentModels.set({ codex: { models } });
    expect(defaultButton.classList.contains("unconfigured")).toBe(false);
    expect(modelLists.defaultOf("text")).toBe(ref);
    expect(postDefaultModel).not.toHaveBeenCalled();
  });

  it("uses the thread's built-in model for the label, effort and request, keeping the scope pick intact", async () => {
    const { chip, effort, name, opened, chatPick, modelLists } = wire(
      "lmstudio/qwen/q",
      "anthropic/claude-sonnet-5",
      "xhigh",
    );
    await modelLists.refresh();
    const thread = { available: [], choose: vi.fn() };
    chatPick.follow("", { ...thread, model: "gemini/gemini-pro-latest" });
    expect(name(chip)).toBe("gemini-pro-latest");
    expect(effort(chip)?.textContent).toBe("· High");
    expect(chatPick.request()).toMatchObject({ model: "gemini/gemini-pro-latest", effort: "high" });
    expect(chatPick.needsPick()).toBe(false);
    chip.click();
    expect(opened[0].slider?.stops.at(-1)?.value).toBe("high");
    expect(opened[0].items?.filter((row) => row.checked?.(context, undefined))).toMatchObject([
      { label: "gemini-pro-latest" },
    ]);
    chatPick.follow("", { ...thread, model: "removed/id" });
    expect(chip.classList.contains("unconfigured")).toBe(true);
    expect(chatPick.needsPick()).toBe(true);
    chatPick.follow("", { ...thread, model: "" });
    expect(name(chip)).toBe("claude-sonnet-5");
    expect(chatPick.request().model).toBe("");
    await modelLists.setDefault("text", "");
    expect(chatPick.needsPick()).toBe(true);
    chatPick.follow("", thread);
    expect(chatPick.request().model).toBe("lmstudio/qwen/q");
  });

  it("saves the Settings text default to the server, None included, and chat follows it", async () => {
    const { chip, defaultButton, name, modelLists, opened } = wire("", "");
    await modelLists.refresh();
    expect(name(defaultButton)).toBe("None");
    expect(defaultButton.getAttribute("aria-label")).toBe("Default text model: None");
    expect(defaultButton.hasAttribute("data-vendor")).toBe(false);

    defaultButton.click();
    expect(opened[0]).toMatchObject({ anchor: defaultButton, align: "end", ariaLabel: "Default text model" });
    expect(opened[0].empty).toBeUndefined();
    const items = opened[0].items ?? [];
    expect(items.slice(0, 2).map((item) => item.label)).toEqual(["None", "Anthropic"]);
    expect(items[1].pill).toBe("API");
    expect(items[0].checked?.(context, undefined)).toBe(true);
    expect(items.some((item) => item.detail !== undefined || item.command === "settings.open")).toBe(false);

    pickRow(items, "qwen/q");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("qwen/q"));
    expect(postDefaultModel).toHaveBeenCalledWith("lmstudio/qwen/q");
    expect(defaultButton.dataset.vendor).toBe("");
    expect(defaultButton.dataset.tooltip).toBe("qwen/q (LM Studio)");
    // Chat follows the default it has no pick of its own over.
    expect(name(chip)).toBe("qwen/q");

    defaultButton.click();
    pickRow(opened[1].items, "None");
    await vi.waitFor(() => expect(name(defaultButton)).toBe("None"));
    expect(postDefaultModel).toHaveBeenLastCalledWith("");
    expect(name(chip)).toBe("Choose model");
  });

  it("sends an empty text default to AI Models", async () => {
    vi.mocked(fetchModels).mockResolvedValue({ models: [], providers: [], defaultModel: null, defaultEffort: null });
    const { defaultButton, modelLists, opened, openConnections } = wire("", "");
    await modelLists.refresh();
    defaultButton.click();
    expect(opened[0].items?.[0].description).toBe("Add a provider to choose a text model.");
    pickRow(opened[0].items, "Manage AI Models…");
    expect(openConnections).toHaveBeenCalledOnce();
    expect(postDefaultModel).not.toHaveBeenCalled();
  });

  it("names the Settings image default with its mark once the image list, which carries it, arrives", async () => {
    const { imageButton, name, modelLists } = wire("", "");
    expect(name(imageButton)).toBe("");
    await modelLists.refresh();
    expect(name(imageButton)).toBe("gemini-nano-banana-2.1");
    expect(imageButton.dataset.vendor).toBe("google");
    expect(imageButton.dataset.tooltip).toBe("gemini-nano-banana-2.1 (Gemini)");
    expect(imageButton.getAttribute("aria-label")).toBe("Default image model: gemini-nano-banana-2.1");
  });

  it("saves an image default picked from its menu, None included, and keeps the old one, saying why, when a save fails", async () => {
    const { imageButton, defaultsError, name, modelLists, opened } = wire("", "");
    await modelLists.refresh();
    imageButton.click();
    expect(opened[0]).toMatchObject({ anchor: imageButton, align: "end", ariaLabel: "Default image model" });
    const items = opened[0].items ?? [];
    expect(items.map((item) => item.label)).toEqual([
      "None",
      "Gemini",
      "gemini-nano-banana-2.1",
      "Higgsfield",
      "Soul 2",
    ]);
    expect(items[2].checked?.(context, undefined)).toBe(true);

    pickRow(items, "Soul 2");
    await vi.waitFor(() => expect(name(imageButton)).toBe("Soul 2"));
    expect(postDefaultImageModel).toHaveBeenCalledWith("higgsfield/soul_2");
    expect(postDefaultModel).not.toHaveBeenCalled();
    expect(imageButton.dataset.vendor).toBe("");
    expect(defaultsError.hidden).toBe(true);

    vi.mocked(postDefaultImageModel).mockRejectedValueOnce(new Error("Higgsfield isn't switched on for Flows."));
    imageButton.click();
    pickRow(opened[1].items, "gemini-nano-banana-2.1");
    await vi.waitFor(() => expect(defaultsError.hidden).toBe(false));
    expect(defaultsError.textContent).toBe("Higgsfield isn't switched on for Flows.");
    expect(name(imageButton)).toBe("Soul 2");

    // The next save that lands clears the line.
    imageButton.click();
    pickRow(opened[2].items, "None");
    await vi.waitFor(() => expect(name(imageButton)).toBe("None"));
    expect(postDefaultImageModel).toHaveBeenLastCalledWith("");
    expect(defaultsError.hidden).toBe(true);
  });

  it("says there are no image models yet when there is nothing to pick", async () => {
    vi.mocked(fetchImageModels).mockResolvedValue({ models: [], providers: [], defaultModel: null, failures: [] });
    const { imageButton, modelLists, opened } = wire("", "");
    await modelLists.refresh();
    imageButton.click();
    expect(opened[0].items?.[0].description).toBe(
      "Add an image provider here or connect an image server in Tools & Skills.",
    );
  });

  it("saves a video default picked from its menu, and says there are none yet when there is nothing to pick", async () => {
    const { videoButton, name, modelLists, opened } = wire("", "");
    await modelLists.refresh();
    videoButton.click();
    expect(opened[0].items?.map((item) => item.label)).toEqual(["None", "Higgsfield", "Seedance 1.5 Pro"]);
    pickRow(opened[0].items, "Seedance 1.5 Pro");
    await vi.waitFor(() => expect(postDefaultVideoModel).toHaveBeenCalledWith("higgsfield/seedance1_5"));
    expect(name(videoButton)).toBe("Seedance 1.5 Pro");

    vi.mocked(fetchVideoModels).mockResolvedValue({ models: [], providers: [], defaultModel: null, failures: [] });
    await modelLists.refresh();
    videoButton.click();
    expect(opened[1].items?.[0].description).toBe(
      "Add a video provider here or connect a video server in Tools & Skills.",
    );
  });

  // A default no provider lists any more can still be cleared, with no
  // models left to pick instead.
  it("offers None beside a stale default even with no models", async () => {
    vi.mocked(fetchImageModels).mockResolvedValue({
      models: [],
      providers: [],
      defaultModel: "gone/old",
      failures: [],
    });
    const { imageButton, modelLists, opened } = wire("", "");
    await modelLists.refresh();
    imageButton.click();
    expect(opened[0].items?.map((item) => item.label)).toEqual([
      "None",
      "gone/old (not configured)",
      "Manage AI Models…",
    ]);
  });

  it("names the effort after the model, only once it isn't the default, at the level a turn would send", async () => {
    const { chip, effort, modelLists, opened, chatPick, pickChat } = wire("", "anthropic/claude-sonnet-5", "xhigh");
    // No list yet, so no levels to name and none to send.
    expect(effort(chip)?.hidden).toBe(true);
    expect(chatPick.request().effort).toBeUndefined();

    await modelLists.refresh();
    expect(effort(chip)?.hidden).toBe(false);
    expect(effort(chip)?.textContent).toBe("· Extra high");
    expect(chip.getAttribute("aria-label")).toBe("Chat model: claude-sonnet-5, Effort Extra high");
    expect(chatPick.request()).toEqual({ model: "", effort: "xhigh", mode: "suggesting" });

    // Gemini stops at high: the pick runs there as its nearest level, and
    // comes back once the model takes it again.
    pickChat("gemini-pro-latest");
    expect(effort(chip)?.textContent).toBe("· High");
    expect(chatPick.request().effort).toBe("high");

    pickChat("qwen/q");
    expect(effort(chip)?.hidden).toBe(true);
    expect(chip.getAttribute("aria-label")).toBe("Chat model: qwen/q");
    expect(chatPick.request().effort).toBeUndefined();

    pickChat("Default");
    expect(effort(chip)?.textContent).toBe("· Extra high");
    expect([chat("").model.get(), chat("").effort.get()]).toEqual(["", "xhigh"]);

    chip.click();
    opened.at(-1)?.slider?.change("");
    expect(effort(chip)?.hidden).toBe(true);
    expect(chatPick.request().effort).toBeUndefined();
  });

  it("pins an effort slider under thread's menu for a model that takes levels, and none without one", async () => {
    const { chip, defaultButton, effort, modelLists, opened, pickChat } = wire("gemini/gemini-pro-latest", "");
    await modelLists.refresh();
    chip.click();
    const slider = opened[0].slider;
    expect(slider?.label).toBe("Effort");
    expect(slider?.stops.map((stop) => stop.label)).toEqual(["Default", "Low", "Medium", "High"]);
    expect(slider?.value).toBe("");

    slider?.change("medium");
    expect(chat("").effort.get()).toBe("medium");
    expect(effort(chip)?.textContent).toBe("· Medium");

    pickChat("qwen/q");
    chip.click();
    expect(opened.at(-1)?.slider).toBeUndefined();
    defaultButton.click();
    expect(opened.at(-1)?.slider).toBeUndefined();
  });

  // The effort is the install's, kept with the text default: a thread that
  // follows the default model and picks none runs at it, which the host fills in.
  it("pins an effort slider under the text default's menu, and names its level wherever the default is followed", async () => {
    const { chip, defaultButton, defaultsError, effort, modelLists, opened, chatPick, pickChat } = wire(
      "",
      "anthropic/claude-sonnet-5",
    );
    await modelLists.refresh();
    expect(effort(defaultButton)?.hidden).toBe(true);
    defaultButton.click();
    const slider = opened[0].slider;
    expect(slider?.stops.map((stop) => stop.label)).toEqual(["Default", "Low", "Medium", "High", "Extra high"]);
    expect(slider?.value).toBe("");

    slider?.change("xhigh");
    await vi.waitFor(() => expect(effort(defaultButton)?.textContent).toBe("· Extra high"));
    expect(postDefaultEffort).toHaveBeenLastCalledWith("xhigh");
    expect(defaultButton.getAttribute("aria-label")).toBe("Default text model: claude-sonnet-5, Effort Extra high");
    expect(effort(chip)?.textContent).toBe("· Extra high");
    expect(chatPick.request().effort).toBeUndefined();

    // The thread's own pick wins; on a model of its own, the thread runs it at
    // its own.
    chip.click();
    opened.at(-1)?.slider?.change("low");
    expect(effort(chip)?.textContent).toBe("· Low");
    chip.click();
    opened.at(-1)?.slider?.change("");
    pickChat("claude-opus-5");
    expect(effort(chip)?.hidden).toBe(true);

    // A new default keeps the effort, at its nearest level.
    pickChat("Default");
    await modelLists.setDefault("text", "gemini/gemini-pro-latest");
    expect(effort(defaultButton)?.textContent).toBe("· High");
    expect(effort(chip)?.textContent).toBe("· High");
    await modelLists.setDefault("text", "lmstudio/qwen/q");
    expect(effort(defaultButton)?.hidden).toBe(true);
    expect(effort(chip)?.hidden).toBe(true);
    defaultButton.click();
    expect(opened.at(-1)?.slider).toBeUndefined();

    await modelLists.setDefault("text", "anthropic/claude-sonnet-5");
    vi.mocked(postDefaultEffort).mockRejectedValueOnce(new Error("Couldn't save the default effort"));
    defaultButton.click();
    opened.at(-1)?.slider?.change("low");
    await vi.waitFor(() => expect(defaultsError.hidden).toBe(false));
    expect(defaultsError.textContent).toBe("Couldn't save the default effort");
    expect(effort(defaultButton)?.textContent).toBe("· Extra high");
  });

  it("names an image card's model, its pick or else the image default, and every card's follows one pick", async () => {
    const { chatPick, modelLists, name, opened, settings } = wire("", "");
    const first = chatPick.imageModel();
    await modelLists.refresh();
    expect(name(first.button)).toBe("gemini-nano-banana-2.1");
    expect(first.button.dataset.tooltip).toBe("Default image model: gemini-nano-banana-2.1 (Gemini)");
    expect(first.ref()).toBe("");
    expect(first.needsPick()).toBe(false);

    first.button.click();
    expect(opened[0]).toMatchObject({ anchor: first.button, ariaLabel: "Image model" });
    const items = opened[0].items ?? [];
    expect(items[0]).toMatchObject({ label: "Default", detail: "gemini-nano-banana-2.1" });
    expect(items.at(-1)).toMatchObject({ command: "settings.open", arg: "models" });
    pickRow(items, "Soul 2");
    expect(settings.chatImageModel.get()).toBe("higgsfield/soul_2");
    expect(postDefaultImageModel).not.toHaveBeenCalled();

    // A card opened later starts on the last pick, and an earlier card shows it too.
    const second = chatPick.imageModel();
    expect([name(first.button), name(second.button)]).toEqual(["Soul 2", "Soul 2"]);
    expect(second.ref()).toBe("higgsfield/soul_2");
  });

  it("names a made image's model by its provider and its own name, again once the list arrives", async () => {
    const { chatPick, modelLists } = wire("", "");
    const caption = document.createElement("figcaption");
    chatPick.nameImageModel(caption, "higgsfield/soul_2");
    await modelLists.refresh();
    expect(caption.textContent).toBe("Higgsfield · Soul 2");
  });

  it("tells an image card how many references the model it names takes, and when that changes", async () => {
    const { chatPick, modelLists, settings } = wire("", "");
    const pick = chatPick.imageModel();
    const changed = vi.fn();
    pick.onChange(changed);
    await modelLists.refresh();
    expect(pick.takes()).toEqual({ model: "gemini-nano-banana-2.1", images: 14 });
    changed.mockClear();
    settings.chatImageModel.set("higgsfield/soul_2");
    expect(changed).toHaveBeenCalled();
    expect(pick.takes()).toEqual({ model: "Soul 2", images: undefined });
    settings.chatImageModel.set("gone/model");
    expect(pick.takes()).toBeUndefined();
  });

  it("waits for an image card's pick only while there are image models and no default names one", async () => {
    saved.image = null;
    const { chatPick, modelLists, opened, settings } = wire("", "");
    const pick = chatPick.imageModel();
    await modelLists.refresh();
    expect(pick.needsPick()).toBe(true);
    settings.chatImageModel.set("higgsfield/soul_2");
    expect(pick.needsPick()).toBe(false);

    settings.chatImageModel.set("");
    vi.mocked(fetchImageModels).mockResolvedValue({ models: [], providers: [], defaultModel: null, failures: [] });
    await modelLists.refresh();
    // Generate goes on, and the server says what to set up.
    expect(pick.needsPick()).toBe(false);
    pick.button.click();
    expect(opened[0].empty).toBe("Add a provider in AI Models or connect an image server in Tools & Skills.");
  });

  it("names the assistant's mode on its chip, offers each with what it does, and sends the pick", async () => {
    const { settings, opened, chatPick } = wire("", "anthropic/claude-sonnet-5", "", "viewing");
    const modeChip = document.querySelector<HTMLButtonElement>("#chat-mode-button") as HTMLButtonElement;
    expect([modeChip.dataset.chatMode, modeChip.textContent.trim()]).toEqual(["viewing", "Viewing"]);
    expect(modeChip.getAttribute("aria-label")).toBe("Assistant mode: Viewing");
    expect(chatPick.request().mode).toBe("viewing");

    modeChip.click();
    expect(opened[0]).toMatchObject({ anchor: modeChip, ariaLabel: "Assistant mode", className: "chat-mode-menu" });
    const items = opened[0].items ?? [];
    expect(items.map((item) => item.label)).toEqual(["Viewing", "Suggesting", "Editing"]);
    expect(items[1].description).toBe(
      "Changes to your documents wait for your approval. Connected tools run right away.",
    );
    expect(items.map((item) => item.data)).toEqual([
      { chatMode: "viewing" },
      { chatMode: "suggesting" },
      { chatMode: "editing" },
    ]);
    expect(items.map((item) => item.checked?.(context, undefined))).toEqual([true, false, false]);

    pickRow(items, "Editing");
    expect(settings.chatMode.get()).toBe("editing");
    expect([modeChip.dataset.chatMode, modeChip.textContent.trim()]).toEqual(["editing", "Editing"]);
    expect(chatPick.request().mode).toBe("editing");
    expect(document.activeElement?.id).toBe("chat-input");
  });

  it.each(["claude-code", "claude-subscription", "codex", "antigravity"] as const)(
    "says what each mode lets Pragma's own tools do for %s",
    (agent) => {
      const { opened, chatPick } = wire("", "", "", "viewing");
      const modeChip = document.querySelector<HTMLButtonElement>("#chat-mode-button") as HTMLButtonElement;
      chatPick.follow("", { agent, available: [agent], choose: vi.fn() });
      modeChip.click();
      expect(chatPick.mode()).toBe("viewing");
      const items = opened[0].items ?? [];
      expect(opened[0].ariaLabel).toBe("Pragma tool access");
      expect(items[0].description).toContain("Pragma tools can only read");
      expect(items[1].description).toContain("Pragma tools leave changes for you to review");
      expect(items[2].description).toContain("Pragma tools change files right away");
      expect(items.every((item) => item.description?.includes("separate permissions"))).toBe(true);
      expect(modeChip.dataset.tooltip).toBe(items[0].description);
      for (const label of ["Suggesting", "Editing", "Viewing"]) {
        pickRow(items, label);
        expect(modeChip.textContent.trim()).toBe(label);
        expect(modeChip.ariaLabel).toBe(`Pragma tool access: ${label}`);
        expect(modeChip.dataset.tooltip).toBe(items.find((item) => item.label === label)?.description);
      }
      chatPick.follow("");
      expect(modeChip.ariaLabel).toBe("Assistant mode: Viewing");
      expect(modeChip.dataset.tooltip).toBeUndefined();
    },
  );
});
