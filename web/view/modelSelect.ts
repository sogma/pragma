// The chat composer's model and mode pickers, an image card's model, and
// Settings' default models, over the lists every model picker shares.
// Chat's model menu leads with a row that follows the default; a default's own
// menu leads with None instead. Chat's and the text default's also pin the
// effort slider under the list, for a model that takes levels.
//
// Chat's model and effort are the showing scope's; its mode is the install's.

import { type ChatMode, effortFor, isChatAgent } from "../../src/protocol/api.ts";
import type { ChatRequestBody } from "../core/apiClient.ts";
import { must } from "../lib/dom.ts";
import { effortSlider } from "../lib/effort.ts";
import {
  createModelPickerButton,
  type ModelKind,
  type ModelList,
  NONE_LABEL,
  providerAndModelOf,
  renderModelPicker,
  toggleModelMenu,
} from "../lib/modelPicker.ts";
import type { ImageModelPick } from "../services/chatImageCards.ts";
import { createScopeChatModels } from "../services/chatModels.ts";
import type { ContextMenuService } from "../services/menus.ts";
import type { ModelLists } from "../services/modelLists.ts";
import type { Setting } from "../services/settings.ts";

// The settings these pickers read and write; main.ts hands in the settings
// module itself.
export interface ComposerSettings {
  chatMode: Setting<ChatMode>;
  chatImageModel: Setting<string>;
}

export interface ModelPickerDeps {
  // Settings → AI Models: its default pickers, and the line under them that says
  // why a save failed.
  settingsModels: HTMLElement;
  // The chat composer: its model and mode chips, and the field typing resumes
  // in once a model is picked.
  chatComposer: HTMLElement;
  settings: ComposerSettings;
  contextMenu: ContextMenuService;
  modelLists: ModelLists;
}

/** What a chat turn names: chat's model, blank to run on the default, the
 * effort that model runs at, and what the copilot may change. */
export interface ChatPick {
  mode(): ChatMode;
  request(): Pick<ChatRequestBody, "model" | "effort" | "mode">;
  /** Names the model and effort `scope`'s chat runs on from now on. */
  follow(scope: string): void;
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
  text: { button: "#setting-default-model", role: "Default text model", empty: "No models yet: add a provider below." },
  image: {
    button: "#setting-default-image-model",
    role: "Default image model",
    empty: "No image models yet: add a provider below, or an MCP server that makes images.",
  },
  video: {
    button: "#setting-default-video-model",
    role: "Default video model",
    empty: "No video models yet: add an MCP server that makes videos.",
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

/**
 * Wires the pickers to the shared lists, loading them if nothing has yet.
 * Until a list arrives, and after a fetch fails, each menu lists nothing
 * beyond its first row and a stored pick, no picker flags a stored model or
 * names a default, and no menu has an effort slider.
 */
export function wireModelPickers(deps: ModelPickerDeps): ChatPick {
  const { settings, modelLists } = deps;
  const scoped = createScopeChatModels();
  const chatModelButton = must<HTMLButtonElement>("#chat-model-button", deps.chatComposer);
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
  // The levels of the model chat sends, which its slider offers.
  const chatLevels = () => levelsOf(scoped.model.get() || modelLists.defaultOf("text"));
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
          empty: "No image models yet: add a provider in Settings, or an MCP server that makes images.",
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

  // Chat sends its own pick, else the default, so that is the model its chip
  // names, with the effort it runs at, the default's own where it picks none.
  function renderPickers(): void {
    const stored = scoped.model.get();
    renderModelPicker(chatModelButton, stored || modelLists.defaultOf("text"), modelLists.get("text"), {
      role: "Chat model",
      none: "No model",
      follows: stored ? undefined : "text",
      effort: modelLists.effortOf(stored, scoped.effort.get()),
    });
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

  chatModelButton.addEventListener("click", () => {
    const levels = chatLevels();
    const menu = {
      stored: scoped.model.get(),
      pick: (ref: string) => {
        scoped.model.set(ref);
        chatInput.focus();
      },
      defaultRow: { fallback: modelLists.defaultOf("text") },
      settingsRow: true,
      slider: levels?.length ? effortSlider(levels, scoped.effort.get(), (pick) => scoped.effort.set(pick)) : undefined,
    };
    toggleModelMenu(deps.contextMenu, chatModelButton, listOf("text"), menu, { ariaLabel: "Chat model" });
  });

  // The defaults are config.json's, not this browser's: a run with no one
  // present uses them too. A failed save keeps the default it had and says
  // why under the rows.
  async function saveDefault(save: () => Promise<void>): Promise<void> {
    defaultsError.hidden = true;
    try {
      await save();
    } catch (error) {
      defaultsError.textContent = error instanceof Error ? error.message : String(error);
      defaultsError.hidden = false;
    }
  }
  for (const kind of KINDS) {
    const button = defaultButtons[kind];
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
        // Only with no models: under a query that matches nothing, the menu's
        // own "No matches" is the truer line.
        ...(list.models.length === 0 && { empty: DEFAULTS[kind].empty }),
      };
      toggleModelMenu(deps.contextMenu, button, list, menu, { ariaLabel: DEFAULTS[kind].role, align: "end" });
    });
  }

  scoped.model.subscribe(renderPickers);
  scoped.effort.subscribe(renderPickers);
  settings.chatImageModel.subscribe(renderPickers);
  modelLists.subscribe(renderPickers);
  modelLists.load("text");
  modelLists.load("image");
  modelLists.load("video");

  settings.chatMode.subscribe((mode) => {
    chatModeButton.dataset.chatMode = mode;
    must<HTMLElement>(".chat-mode-name", chatModeButton).textContent = CHAT_MODE_TEXT[mode].label;
    chatModeButton.setAttribute("aria-label", `Copilot mode: ${CHAT_MODE_TEXT[mode].label}`);
  });
  chatModeButton.addEventListener("click", () => {
    if (deps.contextMenu.isOpen(chatModeButton)) {
      deps.contextMenu.close();
      return;
    }
    const external = isChatAgent(deps.chatComposer.dataset.chatAgent);
    deps.contextMenu.open({
      items: (Object.keys(CHAT_MODE_TEXT) as ChatMode[]).map((mode) => ({
        label: CHAT_MODE_TEXT[mode].label,
        description: external
          ? mode === "viewing"
            ? "Pragma tools can only read. The agent’s own tools have separate permissions."
            : "Pragma stages edits for review. The agent’s direct edits can take effect immediately."
          : CHAT_MODE_TEXT[mode].description,
        icon: true,
        data: { chatMode: mode },
        checked: () => settings.chatMode.get() === mode,
        run: () => {
          settings.chatMode.set(mode);
          chatInput.focus();
        },
      })),
      anchor: chatModeButton,
      ariaLabel: external ? "Pragma tool access" : "Copilot mode",
      className: "chat-mode-menu",
    });
  });

  return {
    mode: () => settings.chatMode.get(),
    request: () => ({
      model: scoped.model.get(),
      effort: chatEffortLevel(),
      mode: settings.chatMode.get(),
    }),
    follow: (scope) => scoped.show(scope),
    imageModel,
    nameImageModel,
  };
}
