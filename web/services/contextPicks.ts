// Each context's guides, look, row card mode, gallery layout, canvas mode and
// chat model on this install: read from the server the first time something seen in
// that context shows, and kept there on every change. Every surface seen in
// one context shares them, so a pick in one shows in all of them while
// another context's stay as they were. A context never picked for shows none.
import {
  type CanvasMode,
  type CardMode,
  type GalleryLayout,
  isCanvasMode,
  isCardMode,
  isEffortLevel,
  isGalleryLayout,
} from "../../src/protocol/api.ts";
import { fetchContextPicks, postContextPicks } from "../core/apiClient.ts";
import type { ContextView } from "../lib/contextView.ts";
import { Emitter } from "../lib/emitter.ts";
import { type Guides, NO_GUIDES, readGuides } from "../lib/videoGuides.ts";
import { type Look, NO_LOOK, readLook } from "../lib/videoLut.ts";
import { createLookChoice } from "./looks.ts";
import type { Setting } from "./settings.ts";

interface Kept {
  view: ContextView;
  cardMode: Setting<CardMode | undefined>;
  gallery: ContextGalleryLayout;
  canvas: ContextCanvasMode;
  chat: ContextChatModel;
}

/** The layout every gallery seen in a context draws, undefined until one is
 * picked there; `read` settles once the server's answer has landed or
 * failed, so a gallery can wait to draw in the right one. */
export interface ContextGalleryLayout {
  layout: Setting<GalleryLayout | undefined>;
  read: Promise<void>;
}

/** The mode last switched to on a canvas in a context, which a new canvas
 * there starts in; undefined until one is switched. `read` settles as the
 * gallery's does. */
export interface ContextCanvasMode {
  mode: Setting<CanvasMode | undefined>;
  read: Promise<void>;
}

/** The model `context`'s threads run on, a "<providerId>/<model>" ref, and the
 * effort it runs at, a level; each blank for the default's. */
export interface ContextChatModel {
  model: Setting<string>;
  effort: Setting<string>;
  state: Setting<"loading" | "ready" | "failed">;
}

const contexts = new Map<string, Kept>();

/** `context`'s guides and look, shared by every surface seen in it. */
export function contextView(context: string): ContextView {
  return keptFor(context).view;
}

/** The mode a row's card was last switched to in `context`, which every
 * card seen there opens in; undefined until one is switched. */
export function contextCardMode(context: string): Setting<CardMode | undefined> {
  return keptFor(context).cardMode;
}

export function contextGalleryLayout(context: string): ContextGalleryLayout {
  return keptFor(context).gallery;
}

export function contextCanvasMode(context: string): ContextCanvasMode {
  return keptFor(context).canvas;
}

export function contextChatModel(context: string): ContextChatModel {
  return keptFor(context).chat;
}

function keptFor(context: string): Kept {
  let kept = contexts.get(context);
  if (kept === undefined) {
    kept = read(context);
    contexts.set(context, kept);
  }
  return kept;
}

function read(context: string): Kept {
  const guides = keptOnServer<Guides>(NO_GUIDES, (value) => postContextPicks({ context, guides: value }));
  const look = keptOnServer<Look>(NO_LOOK, (value) => postContextPicks({ context, look: value }));
  const cardMode = keptOnServer<CardMode | undefined>(undefined, (value) =>
    postContextPicks({ context, cardMode: value }),
  );
  const galleryLayout = keptOnServer<GalleryLayout | undefined>(undefined, (value) =>
    postContextPicks({ context, galleryLayout: value }),
  );
  const canvasMode = keptOnServer<CanvasMode | undefined>(undefined, (value) =>
    postContextPicks({ context, canvasMode: value }),
  );
  const chatModel = keptOnServer("", (value) => postContextPicks({ context, chatModel: value }));
  const state = new Emitter<"loading" | "ready" | "failed">("loading");
  const chatEffort = keptOnServer("", (value) =>
    postContextPicks({ context, chatEffort: isEffortLevel(value) ? value : "" }),
  );
  const answered = fetchContextPicks(context).then(
    (answer) => {
      guides.arrived(readGuides(answer.guides));
      look.arrived(readLook(answer.look));
      cardMode.arrived(isCardMode(answer.cardMode) ? answer.cardMode : undefined);
      galleryLayout.arrived(isGalleryLayout(answer.galleryLayout) ? answer.galleryLayout : undefined);
      canvasMode.arrived(isCanvasMode(answer.canvasMode) ? answer.canvasMode : undefined);
      chatModel.arrived(answer.chatModel ?? "");
      chatEffort.arrived(answer.chatEffort ?? "");
      state.set("ready");
    },
    () => {
      if (state.get() === "loading") state.set("failed");
    },
  );
  return {
    view: { guides: guides.setting, look: createLookChoice(look.setting) },
    cardMode: cardMode.setting,
    gallery: { layout: galleryLayout.setting, read: answered },
    canvas: { mode: canvasMode.setting, read: answered },
    chat: { model: chatModel.setting, effort: chatEffort.setting, state },
  };
}

// A setting the server keeps: a change shows at once and goes there in
// order, only the latest of a run of changes once one is on its way, so a
// dragged slider can't land an older value last. What the first read brings
// is passed over once something was picked, so a pick made while it loads
// stands. Best-effort: a failed send costs the pick at the next start.
function keptOnServer<T>(initial: T, send: (value: T) => Promise<void>) {
  const emitter = new Emitter<T>(initial);
  let picked = false;
  let next: { value: T } | undefined;
  let sending = false;
  const pump = async () => {
    sending = true;
    while (next) {
      const { value } = next;
      next = undefined;
      await send(value).catch(() => undefined);
    }
    sending = false;
  };
  const setting: Setting<T> = {
    get: () => emitter.get(),
    set(value) {
      picked = true;
      emitter.set(value);
      next = { value };
      if (!sending) void pump();
    },
    subscribe: (listener) => emitter.subscribe(listener),
  };
  return {
    setting,
    arrived(value: T) {
      if (!picked) emitter.set(value);
    },
  };
}
