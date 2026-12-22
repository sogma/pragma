// The agent and its model belong to the thread. Leave the scope's
// built-in model and effort intact when switching away.

import type { AgentModelList } from "../../src/protocol/agentSetup.ts";
import { type ChatMode, type ChatModelChoice, effortFor } from "../../src/protocol/api.ts";
import type { ChatRequestBody } from "../core/apiClient.ts";
import { agentDefaultName, CHAT_AGENTS, type ChatAgent } from "../core/chatAgents.ts";
import { must } from "../lib/dom.ts";
import { effortSlider } from "../lib/effort.ts";
import {
  connectionDefaultLabel,
  createModelPickerButton,
  type ModelKind,
  type ModelList,
  type ModelMenu,
  NONE_LABEL,
  providerAndModelOf,
  renderModelLabel,
  renderModelPicker,
  toggleModelMenu,
} from "../lib/modelPicker.ts";
import { wirePickerKeys } from "../lib/picker.ts";
import type { ImageModelPick } from "../services/chatImageCards.ts";
import { createScopeChatModels } from "../services/chatModels.ts";
import type { ContextMenuService } from "../services/menus.ts";
import type { ModelLists } from "../services/modelLists.ts";
import type { Setting } from "../services/settings.ts";
import type { SpaceChanges } from "../services/spaceChanges.ts";

// The settings these pickers read and write; main.ts hands in the settings
// module itself.
export interface ComposerSettings {
  chatMode: Setting<ChatMode>;
  chatImageModel: Setting<string>;
}

export interface ModelPickerDeps {
  openConnections(): void;
  // The default pickers and their shared error message in AI Models.
  settingsModels: HTMLElement;
  // The chat composer: its model and mode chips, and the field typing resumes
  // in once a model is picked.
  chatComposer: HTMLElement;
  settings: ComposerSettings;
  contextMenu: ContextMenuService;
  modelLists: ModelLists;
  spaceChanges: Pick<SpaceChanges, "chatAgents" | "agentModels" | "chatDefault">;
}

interface AgentSelection {
  agent?: ChatAgent;
  agentModel?: string;
  agentModels?: Partial<Record<ChatAgent, AgentModelList>>;
  available: readonly ChatAgent[];
}

interface ThreadModels extends AgentSelection {
  model?: string;
  sandbox?(): boolean;
  // Only commit a provider pick once the thread can use it.
  choose(agent: ChatAgent | undefined, commit?: () => void, agentModel?: string): void;
}

function agentChoices(selection: AgentSelection, agent: ChatAgent) {
  const disconnected = !selection.available.includes(agent);
  const list = disconnected ? undefined : selection.agentModels?.[agent];
  const selected = selection.agent === agent ? selection.agentModel : undefined;
  const defaultName = agentDefaultName(list);
  const models = list?.models.filter(({ id }) => !list.enabled || list.enabled.includes(id)) ?? [];
  if (selected === undefined) return { defaultName, models, name: defaultName, unavailable: disconnected };
  const chosen = models.find(({ id }) => id === selected);
  if (chosen) return { defaultName, models, name: chosen.name };
  // Retain a disabled selection until the user picks its replacement.
  const name = list?.models.find(({ id }) => id === selected)?.name ?? selected;
  return { defaultName, models: [...models, { id: selected, name, unavailable: true }], name, unavailable: true };
}

function agentConnections(
  selection: AgentSelection,
  choose: (agent: ChatAgent, model?: string) => void,
): ModelMenu["connections"] {
  const { available, agent } = selection;
  const agents = agent && !available.includes(agent) ? [...available, agent] : available;
  return agents.map((value) => {
    const { name, vendor, billing, connection } = CHAT_AGENTS[value];
    const { models, defaultName } = agentChoices(selection, value);
    return {
      id: `acp/${value}`,
      label: name,
      vendor,
      connection: "acp",
      detail: billing,
      tooltip: `${name} · ${billing} · Agent Client Protocol${connection === "subscription" ? " · Subscription" : ""}`,
      models,
      defaultName,
      disconnected: !available.includes(value),
      checked: (model) => agent === value && selection.agentModel === model,
      run: (model) => choose(value, model),
    };
  });
}

function renderAgent(button: HTMLButtonElement, role: string, selection: AgentSelection, agent: ChatAgent) {
  const { name, vendor, billing } = CHAT_AGENTS[agent];
  const choice = agentChoices(selection, agent);
  const model = selection.agentModel === undefined ? connectionDefaultLabel(choice.name) : choice.name;
  renderModelLabel(button, {
    role,
    name: choice.name ?? name,
    vendor,
    tooltip: `${name} · ${billing} · ${model}${choice.unavailable ? " (unavailable)" : ""}`,
    unlisted: choice.unavailable,
  });
}

/** What a chat turn names: chat's model, blank to run on the default, the
 * effort that model runs at, and what the copilot may change. */
export interface ChatPick {
  mode(): ChatMode;
  needsPick(): boolean;
  request(): Pick<ChatRequestBody, "model" | "effort" | "mode">;
  /** Names the model and effort `scope`'s chat runs on from now on. */
  follow(scope: string, thread?: ThreadModels): void;
  /** A new picker for an image card's model. Every card's names the one
   * pick, the last made on any card, blank to follow the default. */
  imageModel(): ImageModelPick;
  /** Writes image model `ref` into `el` by its provider and its own name,
   * again as the lists change. */
  nameImageModel(el: HTMLElement, ref: string): void;
}

// Settings' defaults: each one's button, what it is called, and what its menu
// says with nothing to pick.
const DEFAULTS: Record<ModelKind, { button: string; role: string; empty: string }> = {
  text: {
    button: "#setting-default-model",
    role: "Default text model",
    empty: "Add a provider to choose a text model.",
  },
  image: {
    button: "#setting-default-image-model",
    role: "Default image model",
    empty: "Add an image provider here or connect an image server in Tools & Skills.",
  },
  video: {
    button: "#setting-default-video-model",
    role: "Default video model",
    empty: "Add a video provider here or connect a video server in Tools & Skills.",
  },
};
const KINDS: ModelKind[] = ["text", "image", "video"];
const CHAT_DEFAULT_ROLE = "Default chat model";

// Each mode as its chip and its menu row name it. The descriptions say what
// connected (MCP) tools do too: Suggesting doesn't hold those back, and the
// name alone would promise that it does.
const CHAT_MODE_TEXT: Record<ChatMode, { label: string; description: string }> = {
  viewing: {
    label: "Viewing",
    description: "Reads and answers, but changes nothing. Uses only connected tools that only read.",
  },
  suggesting: {
    label: "Suggesting",
    description: "Changes to your documents wait for your approval. Connected tools run right away.",
  },
  editing: {
    label: "Editing",
    description: "Changes apply right away, each with an Undo. Connected tools run right away.",
  },
};

export function wireModelPickers(deps: ModelPickerDeps): ChatPick {
  const { settings, modelLists } = deps;
  const { chatAgents, agentModels, chatDefault } = deps.spaceChanges;
  const scoped = createScopeChatModels();
  const chatModelButton = must<HTMLButtonElement>("#chat-model-button", deps.chatComposer);
  wirePickerKeys(chatModelButton);
  let thread: ThreadModels | undefined;
  const chatModeButton = must<HTMLButtonElement>("#chat-mode-button", deps.chatComposer);
  const chatInput = must<HTMLElement>("#chat-input", deps.chatComposer);
  const chatDefaultButton = must<HTMLButtonElement>("#setting-default-chat-model", deps.settingsModels);
  const defaultButtons: Record<ModelKind, HTMLButtonElement> = {
    text: must<HTMLButtonElement>(DEFAULTS.text.button, deps.settingsModels),
    image: must<HTMLButtonElement>(DEFAULTS.image.button, deps.settingsModels),
    video: must<HTMLButtonElement>(DEFAULTS.video.button, deps.settingsModels),
  };
  const defaultsError = must<HTMLElement>("#setting-default-models-error", deps.settingsModels);
  const listOf = (kind: ModelKind): ModelList => modelLists.get(kind) ?? { models: [], providers: [] };
  const levelsOf = (ref: string) => modelLists.get("text")?.models.find((model) => model.id === ref)?.effortLevels;
  // Blank follows the text default. An explicit thread choice must survive
  // a late response with the scope's own model.
  const chatModel = () => thread?.model ?? scoped.model.get();
  const chatLevels = () => levelsOf(chatModel() || modelLists.defaultOf("text"));
  const chatEffortLevel = () => effortFor(scoped.effort.get(), chatLevels());

  // Every image card's picker names the one pick, so each is redrawn as it
  // changes; one gone with its chat is let go. So is each made image's
  // model, named once the list that names it arrives.
  const imageButtons = new Set<WeakRef<HTMLButtonElement>>();
  const modelNames = new Set<WeakRef<HTMLElement>>();
  const namedRefs = new WeakMap<HTMLElement, string>();
  function nameImageModel(el: HTMLElement, ref: string): void {
    namedRefs.set(el, ref);
    modelNames.add(new WeakRef(el));
    el.textContent = providerAndModelOf(ref, modelLists.get("image"));
  }
  const imageListeners = new WeakMap<HTMLButtonElement, () => void>();
  function renderImagePicker(button: HTMLButtonElement): void {
    const stored = settings.chatImageModel.get();
    renderModelPicker(button, stored || modelLists.defaultOf("image"), modelLists.get("image"), {
      role: "Image model",
      none: "No model",
      follows: stored ? undefined : "image",
    });
  }

  function imageModel(): ImageModelPick {
    const button = createModelPickerButton("flat-button chat-image-chip");
    button.addEventListener("click", () => {
      const list = listOf("image");
      const menu = {
        stored: settings.chatImageModel.get(),
        pick: (ref: string) => settings.chatImageModel.set(ref),
        defaultRow: { fallback: modelLists.defaultOf("image") },
        settingsRow: true,
        ...(list.models.length === 0 && {
          empty: "Add a provider in AI Models or connect an image server in Tools & Skills.",
        }),
      };
      toggleModelMenu(deps.contextMenu, button, list, menu, { ariaLabel: "Image model" });
    });
    imageButtons.add(new WeakRef(button));
    renderImagePicker(button);
    return {
      button,
      ref: () => settings.chatImageModel.get(),
      takes: () => {
        const ref = settings.chatImageModel.get() || modelLists.defaultOf("image");
        const option = listOf("image").models.find((model) => model.id === ref);
        return option && { model: option.model, images: option.references?.image, resolutions: option.resolutions };
      },
      onChange: (listener) => imageListeners.set(button, listener),
      needsPick: () =>
        !settings.chatImageModel.get() && !modelLists.defaultOf("image") && listOf("image").models.length > 0,
    };
  }

  function renderChatModel(): void {
    if (thread?.agent) {
      renderAgent(chatModelButton, "Chat model", thread, thread.agent);
      return;
    }
    const stored = chatModel();
    renderModelPicker(chatModelButton, stored || modelLists.defaultOf("text"), modelLists.get("text"), {
      role: "Chat model",
      none: thread?.available.length || listOf("text").models.length ? "Choose model" : "No model",
      follows: stored ? undefined : "text",
      effort: modelLists.effortOf(stored, scoped.effort.get()),
    });
  }

  function spaceSelection(choice: ChatModelChoice | null): AgentSelection {
    return {
      ...(choice && "agent" in choice && choice),
      available: chatAgents.get(),
      agentModels: agentModels.get(),
    };
  }

  function renderChatDefault() {
    const saved = chatDefault.get();
    chatDefaultButton.disabled = !saved;
    if (!saved) {
      renderModelLabel(chatDefaultButton, {
        role: CHAT_DEFAULT_ROLE,
        name: saved === undefined ? "Loading…" : "Unavailable",
      });
      return;
    }
    const { choice } = saved;
    if (!choice) {
      const fallback = modelLists.defaultOf("text");
      renderModelLabel(chatDefaultButton, {
        role: CHAT_DEFAULT_ROLE,
        name: DEFAULTS.text.role,
        tooltip: fallback ? providerAndModelOf(fallback, modelLists.get("text")) : undefined,
      });
    } else if ("agent" in choice) {
      renderAgent(chatDefaultButton, CHAT_DEFAULT_ROLE, spaceSelection(choice), choice.agent);
    } else {
      renderModelPicker(chatDefaultButton, choice.model, modelLists.get("text"), {
        role: CHAT_DEFAULT_ROLE,
        none: NONE_LABEL,
      });
    }
  }

  function renderPickers(): void {
    renderChatModel();
    renderChatDefault();
    for (const kind of KINDS) {
      renderModelPicker(defaultButtons[kind], modelLists.defaultOf(kind), modelLists.get(kind), {
        role: DEFAULTS[kind].role,
        none: NONE_LABEL,
        effort: kind === "text" ? modelLists.effortOf("", "") : undefined,
      });
    }
    for (const held of imageButtons) {
      const button = held.deref();
      if (!button) {
        imageButtons.delete(held);
        continue;
      }
      renderImagePicker(button);
      imageListeners.get(button)?.();
    }
    for (const held of modelNames) {
      const el = held.deref();
      const ref = el && namedRefs.get(el);
      if (!el || ref === undefined) {
        modelNames.delete(held);
        continue;
      }
      el.textContent = providerAndModelOf(ref, modelLists.get("image"));
    }
  }

  const manage = { label: "Manage AI Models…", run: deps.openConnections };
  chatModelButton.addEventListener("click", () => {
    const current = thread;
    const levels = current?.agent ? undefined : chatLevels();
    const list = listOf("text");
    const fallback = modelLists.defaultOf("text");
    const label = chatDefault.get()?.choice ? DEFAULTS.text.role : undefined;
    const menu = {
      connections:
        current &&
        agentConnections(current, (agent, model) =>
          model === undefined ? current.choose(agent) : current.choose(agent, undefined, model),
        ),
      stored: current?.agent ? undefined : chatModel(),
      disableUnlisted: !!current?.model,
      pick: (ref: string) => {
        const commit = () => {
          scoped.model.set(ref);
          chatInput.focus();
        };
        if (current) current.choose(undefined, commit);
        else commit();
      },
      defaultRow: fallback || chatModel() ? { fallback, label } : undefined,
      settingsRow: manage,
      slider: levels?.length ? effortSlider(levels, scoped.effort.get(), (pick) => scoped.effort.set(pick)) : undefined,
    };
    toggleModelMenu(deps.contextMenu, chatModelButton, list, menu, { ariaLabel: "Chat model" });
  });

  async function saveDefault(save: () => Promise<void>): Promise<void> {
    defaultsError.hidden = true;
    try {
      await save();
    } catch (error) {
      defaultsError.textContent = error instanceof Error ? error.message : String(error);
      defaultsError.hidden = false;
    }
  }
  wirePickerKeys(chatDefaultButton);
  chatDefaultButton.addEventListener("click", () => {
    const saved = chatDefault.get();
    if (!saved) return;
    const { choice } = saved;
    const list = listOf("text");
    const save = (next: ChatModelChoice | null) => {
      if (chatDefault.get()?.space === saved.space) void saveDefault(() => chatDefault.set(next));
    };
    const menu: ModelMenu = {
      stored: !choice ? "" : "model" in choice ? choice.model : undefined,
      disableUnlisted: true,
      pick: (model) => save(model ? { model } : null),
      connections: agentConnections(spaceSelection(choice), (agent, agentModel) =>
        save(agentModel === undefined ? { agent } : { agent, agentModel }),
      ),
      defaultRow: { label: DEFAULTS.text.role, fallback: modelLists.defaultOf("text") },
      ...(!chatAgents.get().length && !list.models.length && { settingsRow: manage }),
    };
    toggleModelMenu(deps.contextMenu, chatDefaultButton, list, menu, {
      ariaLabel: CHAT_DEFAULT_ROLE,
      align: "end",
    });
  });
  function refreshChatDefault() {
    if (deps.contextMenu.isOpen(chatDefaultButton)) deps.contextMenu.close();
    renderChatDefault();
  }
  chatDefault.subscribe(refreshChatDefault);
  chatAgents.subscribe(refreshChatDefault);
  agentModels.subscribe(refreshChatDefault);
  for (const kind of KINDS) {
    const button = defaultButtons[kind];
    wirePickerKeys(button);
    // At the end of its row, so the menu's right edge meets the button's.
    button.addEventListener("click", () => {
      const list = listOf(kind);
      const levels = kind === "text" ? levelsOf(modelLists.defaultOf("text")) : undefined;
      const menu = {
        stored: modelLists.defaultOf(kind),
        pick: (ref: string) => void saveDefault(() => modelLists.setDefault(kind, ref)),
        noneRow: true,
        slider: levels?.length
          ? effortSlider(levels, modelLists.defaultEffort(), (pick) => {
              void saveDefault(() => modelLists.setDefaultEffort(pick));
            })
          : undefined,
        ...(list.models.length === 0 && { settingsRow: { ...manage, description: DEFAULTS[kind].empty } }),
      };
      toggleModelMenu(deps.contextMenu, button, list, menu, { ariaLabel: DEFAULTS[kind].role, align: "end" });
    });
  }

  scoped.model.subscribe(renderChatModel);
  scoped.effort.subscribe(renderChatModel);
  settings.chatImageModel.subscribe(renderPickers);
  modelLists.subscribe(renderPickers);
  modelLists.load("text");
  modelLists.load("image");
  modelLists.load("video");

  const modeScope = () => (thread?.agent ? "Pragma tool access" : "Copilot mode");
  function modeDescription(mode: ChatMode) {
    if (thread?.agent)
      return mode === "viewing"
        ? "Pragma tools can only read. The agent’s own tools have separate permissions."
        : "Pragma stages edits for review. The agent’s direct edits can take effect immediately.";
    if (thread?.sandbox?.())
      return mode === "viewing"
        ? "Reads and answers without making changes."
        : "In this space, both Suggesting and Editing leave changes for you to review and keep or discard.";
    return CHAT_MODE_TEXT[mode].description;
  }
  function renderMode(mode: ChatMode) {
    const { label } = CHAT_MODE_TEXT[mode];
    chatModeButton.dataset.chatMode = mode;
    must<HTMLElement>(".chat-mode-name", chatModeButton).textContent = label;
    chatModeButton.setAttribute("aria-label", `${modeScope()}: ${label}`);
    if (thread?.agent) chatModeButton.dataset.tooltip = modeDescription(mode);
    else delete chatModeButton.dataset.tooltip;
  }
  settings.chatMode.subscribe(renderMode);
  chatModeButton.addEventListener("click", () => {
    if (deps.contextMenu.isOpen(chatModeButton)) {
      deps.contextMenu.close();
      return;
    }
    deps.contextMenu.open({
      items: (Object.keys(CHAT_MODE_TEXT) as ChatMode[]).map((mode) => ({
        label: CHAT_MODE_TEXT[mode].label,
        description: modeDescription(mode),
        icon: true,
        data: { chatMode: mode },
        checked: () => settings.chatMode.get() === mode,
        run: () => {
          settings.chatMode.set(mode);
          chatInput.focus();
        },
      })),
      anchor: chatModeButton,
      ariaLabel: modeScope(),
      className: "chat-mode-menu",
    });
  });

  return {
    mode: () => settings.chatMode.get(),
    // An ACP default works without a catalog. An explicit model must be
    // enabled before the thread can send another message with it.
    needsPick() {
      if (thread?.agent) return !!agentChoices(thread, thread.agent).unavailable;
      const list = modelLists.get("text");
      if (thread?.model) return !list?.models.some(({ id }) => id === thread?.model);
      return !chatModel() && list?.defaultModel === null;
    },
    request: () => ({
      model: chatModel(),
      effort: chatEffortLevel(),
      mode: settings.chatMode.get(),
    }),
    follow(scope, next) {
      thread = next;
      if (!thread?.agent) scoped.show(scope);
      renderChatModel();
      renderMode(settings.chatMode.get());
    },
    imageModel,
    nameImageModel,
  };
}
