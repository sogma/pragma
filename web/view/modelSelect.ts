// The agent and its model belong to the thread. Leave the scope's
// built-in model and effort intact when switching away.

import { agentModelOf, agentModelRef, isFlowAgent } from "../../src/protocol/agentSetup.ts";
import { type ChatMode, effortFor } from "../../src/protocol/api.ts";
import type { ChatRequestBody } from "../core/apiClient.ts";
import { agentName, type ChatAgent } from "../core/chatAgents.ts";
import { type AgentSelection, agentChoices, agentConnections, renderAgent } from "../lib/agentModelPicker.ts";
import { must } from "../lib/dom.ts";
import { effortSlider } from "../lib/effort.ts";
import {
  CHOOSE_MODEL,
  createModelPickerButton,
  type ModelKind,
  type ModelList,
  type ModelMenu,
  NONE_LABEL,
  namedDefaultLabel,
  providerAndModelOf,
  renderModelLabel,
  renderModelPicker,
  toggleModelMenu,
} from "../lib/modelPicker.ts";
import { wirePickerKeys } from "../lib/picker.ts";
import type { ImageModelPick } from "../services/chatImageCards.ts";
import { createScopeChatModels } from "../services/chatModels.ts";
import { contextChatModel } from "../services/contextPicks.ts";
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
  spaceChanges: Pick<SpaceChanges, "chatAgents" | "agentModels" | "agentSpace">;
}

interface ThreadModels extends AgentSelection {
  model?: string;
  // The default a new thread follows.
  initial?: string;
  // Its first message is sent, so it keeps its model when the default moves.
  started?: boolean;
  // Only commit a provider pick once the thread can use it.
  choose(agent: ChatAgent | undefined, commit?: () => void, agentModel?: string, followDefault?: () => boolean): void;
}

/** What a chat turn names: the chat model, blank to run on the default, the
 * effort that model runs at, and what the assistant may change. */
export interface ChatPick {
  mode(): ChatMode;
  defaultFor(scope: string): string | undefined;
  onDefaultChange(listener: () => void): void;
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

const AGENT_MODE_TEXT: Record<ChatMode, string> = {
  viewing: "Pragma tools can only read.",
  suggesting: "Pragma tools leave changes for you to review, then keep or discard.",
  editing: "Pragma tools change files right away, each change with an Undo.",
};

export function wireModelPickers(deps: ModelPickerDeps): ChatPick {
  const { settings, modelLists } = deps;
  const { chatAgents, agentModels, agentSpace } = deps.spaceChanges;
  const scoped = createScopeChatModels();
  const chatModelButton = must<HTMLButtonElement>("#chat-model-button", deps.chatComposer);
  wirePickerKeys(chatModelButton);
  let thread: ThreadModels | undefined;
  const chatModeButton = must<HTMLButtonElement>("#chat-mode-button", deps.chatComposer);
  const chatInput = must<HTMLElement>("#chat-input", deps.chatComposer);
  const defaultButtons: Record<ModelKind, HTMLButtonElement> = {
    text: must<HTMLButtonElement>(DEFAULTS.text.button, deps.settingsModels),
    image: must<HTMLButtonElement>(DEFAULTS.image.button, deps.settingsModels),
    video: must<HTMLButtonElement>(DEFAULTS.video.button, deps.settingsModels),
  };
  const defaultsError = must<HTMLElement>("#setting-default-models-error", deps.settingsModels);
  const listOf = (kind: ModelKind): ModelList => modelLists.get(kind) ?? { models: [], providers: [] };
  const levelsOf = (ref: string) => modelLists.get("text")?.models.find((model) => model.id === ref)?.effortLevels;
  let defaultChanged: (() => void) | undefined;
  let textLoaded = false;
  // An in-progress draft stays on the provider the user saw while typing.
  // Once a different default lands, send the displayed reference explicitly.
  const chatModel = () => {
    if (thread?.model !== undefined) return thread.model;
    if (thread?.initial && !thread.agent && thread.initial !== modelLists.defaultOf("text")) return thread.initial;
    return scoped.model.get();
  };
  const directDefault = () => {
    const ref = thread?.initial ?? modelLists.defaultOf("text");
    return agentModelOf(ref) || scoped.state.get() !== "ready" ? "" : ref;
  };
  const chatLevels = () => levelsOf(chatModel() || directDefault());
  const chatEffortLevel = () => effortFor(scoped.effort.get(), chatLevels());

  // Every image card's picker names the one pick, so each is redrawn as it
  // changes; one gone with its thread is let go. So is each made image's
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
      renderAgent(chatModelButton, "Chat model", thread, thread.agent, !!thread.initial);
      return;
    }
    const stored = chatModel();
    if (
      !stored &&
      !directDefault() &&
      (agentModelOf(modelLists.defaultOf("text")) || scoped.state.get() === "failed")
    ) {
      renderModelLabel(chatModelButton, {
        role: "Chat model",
        name: CHOOSE_MODEL,
        tooltip: "Choose a compatible model for this thread.",
        unlisted: true,
      });
      return;
    }
    renderModelPicker(chatModelButton, stored || directDefault(), modelLists.get("text"), {
      role: "Chat model",
      none: thread?.available.length || listOf("text").models.length ? CHOOSE_MODEL : "No model",
      follows: stored ? undefined : "text",
      effort: modelLists.effortOf(stored, scoped.effort.get()),
    });
  }

  // Flows share this default. It must name a model the user can choose.
  function textSelection(): AgentSelection {
    const lists = agentModels.get();
    return {
      ...agentModelOf(modelLists.defaultOf("text")),
      available: chatAgents.get().filter((agent) => isFlowAgent(agent) && !lists?.[agent]?.fixed),
      agentModels: lists,
    };
  }

  function renderPickers(): void {
    renderChatModel();
    for (const kind of KINDS) {
      if (kind === "text") {
        const selection = textSelection();
        if (selection.agent) {
          renderAgent(defaultButtons.text, DEFAULTS.text.role, selection, selection.agent);
          continue;
        }
      }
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
    const target = agentModelOf(fallback);
    const agent = target?.agent;
    const choice = target && current && agentChoices({ ...current, ...target }, target.agent);
    // A started thread keeps the model it runs on. Default would pick the
    // same one there, and the check could never move to its row.
    const running = current?.started && current.agent === agent && current.agentModel === target?.agentModel;
    const offered = choice?.name && !choice.unavailable && !running ? choice.name : undefined;
    const following = !!offered && current?.initial === fallback;
    const defaultRow = agent
      ? offered
        ? { fallback: agentName(agent), label: namedDefaultLabel(offered) }
        : undefined
      : fallback || chatModel()
        ? { fallback }
        : undefined;
    const menu = {
      // The default's model has a row of its own too. Only the row the user
      // follows is checked.
      connections:
        current &&
        agentConnections(following ? { ...current, agent: undefined } : current, (agent, model) =>
          current.choose(agent, undefined, model),
        ),
      stored: following ? "" : current?.agent || (!chatModel() && agent) ? undefined : chatModel(),
      disableUnlisted: !!current?.model,
      pick: (ref: string) => {
        const commit = () => {
          scoped.model.set(ref);
          chatInput.focus();
        };
        if (!ref && current) {
          current.choose(agent, commit, target?.agentModel, () => modelLists.defaultOf("text") === fallback);
        } else if (current) current.choose(undefined, commit);
        else commit();
      },
      defaultRow,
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
  function refreshAgents() {
    if (deps.contextMenu.isOpen(defaultButtons.text)) deps.contextMenu.close();
    renderPickers();
  }
  chatAgents.subscribe(refreshAgents);
  agentModels.subscribe(refreshAgents);
  agentSpace.subscribe(refreshAgents);
  for (const kind of KINDS) {
    const button = defaultButtons[kind];
    wirePickerKeys(button);
    // At the end of its row, so the menu's right edge meets the button's.
    button.addEventListener("click", () => {
      const list = listOf(kind);
      const levels = kind === "text" ? levelsOf(modelLists.defaultOf("text")) : undefined;
      const selected = kind === "text" ? textSelection() : undefined;
      const space = agentSpace.get();
      const menu: ModelMenu = {
        stored: selected?.agent ? undefined : modelLists.defaultOf(kind),
        connections:
          selected &&
          agentConnections(selected, (agent, model) => {
            if (!model || !space || space !== agentSpace.get() || !chatAgents.get().includes(agent)) return;
            void saveDefault(() => modelLists.setDefault("text", agentModelRef(agent, model), space));
          }),
        pick: (ref: string) => void saveDefault(() => modelLists.setDefault(kind, ref)),
        noneRow: true,
        slider: levels?.length
          ? effortSlider(levels, modelLists.defaultEffort(), (pick) => {
              void saveDefault(() => modelLists.setDefaultEffort(pick));
            })
          : undefined,
        ...(list.models.length === 0 &&
          !selected?.available.length && { settingsRow: { ...manage, description: DEFAULTS[kind].empty } }),
      };
      toggleModelMenu(deps.contextMenu, button, list, menu, { ariaLabel: DEFAULTS[kind].role, align: "end" });
    });
  }

  scoped.model.subscribe(renderChatModel);
  scoped.effort.subscribe(renderChatModel);
  settings.chatImageModel.subscribe(renderPickers);
  scoped.state.subscribe(() => defaultChanged?.());
  let textDefault = modelLists.defaultOf("text");
  modelLists.subscribe(() => {
    renderPickers();
    const ref = modelLists.defaultOf("text");
    if (textDefault !== ref) {
      textDefault = ref;
      defaultChanged?.();
    }
  });
  void modelLists.ready("text").then(() => {
    textLoaded = true;
    if (!textDefault) defaultChanged?.();
  });
  modelLists.load("image");
  modelLists.load("video");

  const modeScope = () => (thread?.agent ? "Pragma tool access" : "Assistant mode");
  function modeDescription(mode: ChatMode) {
    if (thread?.agent) return `${AGENT_MODE_TEXT[mode]} The agent’s own tools have separate permissions.`;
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
    defaultFor(scope) {
      const project = contextChatModel(scope);
      if (project.state.get() === "loading") return undefined;
      if (project.state.get() === "failed") return "";
      if (project.model.get()) return project.model.get();
      if (!textLoaded && !modelLists.get("text")) return undefined;
      return modelLists.defaultOf("text");
    },
    onDefaultChange(listener) {
      defaultChanged = listener;
    },
    // A thread's model must be enabled before it can send another message.
    needsPick() {
      if (thread?.agent) return !!agentChoices(thread, thread.agent).unavailable;
      const list = modelLists.get("text");
      if (thread?.model) return !list?.models.some(({ id }) => id === thread?.model);
      return !chatModel() && !directDefault();
    },
    request: () => ({
      model: chatModel(),
      effort: chatEffortLevel(),
      mode: settings.chatMode.get(),
    }),
    follow(scope, next) {
      thread = next;
      scoped.show(scope);
      renderChatModel();
      renderMode(settings.chatMode.get());
    },
    imageModel,
    nameImageModel,
  };
}
