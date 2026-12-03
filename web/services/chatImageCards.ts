// A chat's image card: the copilot's prompt for the writer to change, the
// image model, the aspect ratio and Generate, each image made a tile under
// them. A tile is copied into a folder by a drop on a tree; a drop outside
// the window takes the browser's own copy. A reopened chat's card keeps its
// tiles but not Generate.
import type { ChatImage, ChatImageResponse, ChatSentence, ProposedImage } from "../../src/protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../../src/protocol/aspectRatio.ts";
import { type SetupNeed, setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { rasterImageMediaTypeForPath } from "../../src/protocol/types.ts";
import { chatImageUrl, postChatImage } from "../core/apiClient.ts";
import { CHAT_IMAGE_DRAG_TYPE, type ChatImageRef } from "../core/paths.ts";
import { pathNames } from "../core/spaceTree.ts";
import { countText } from "../lib/dom.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { labeledPaths } from "../lib/labeledPaths.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { wireChoicePicker } from "../lib/picker.ts";
import { sweep } from "../lib/sweep.ts";
import { buildUpJuggle } from "../lib/typingJuggle.ts";
import { onChatImageCopied } from "./chatImageCopies.ts";
import type { ContextMenuService } from "./menus.ts";

/** A card's image model picker, which the composer's pickers make, so every
 * card names the one pick. */
export interface ImageModelPick {
  button: HTMLButtonElement;
  /** The ref a Generate sends: the pick, blank to follow the default. */
  ref(): string;
  /** Whether a Generate must wait for a pick: the list has models, and
   * neither a pick nor a default names one. */
  needsPick(): boolean;
}

export interface ChatImageCardsDeps {
  imageModel(): ImageModelPick;
  contextMenu: ContextMenuService;
  /** A card's words as they show. */
  drawn(sentence: ChatSentence): (string | Node)[];
}

/** Where a card stands: its chat, and the scope it was asked in. */
export interface ImageCardPlace {
  chat: string;
  scope: string;
}

/** A proposed image's card, by its id, and the keeper of its words and of
 * the note the copilot is told. */
export interface ProposedImageCard extends ImageCardPlace {
  card: string;
  keep(text: ChatSentence, note?: string): void;
}

export interface ChatImageCards {
  proposed(place: ProposedImageCard, image: ProposedImage): HTMLElement;
  /** A reopened chat's card: its words, and the images made from it. */
  kept(place: ImageCardPlace, text: ChatSentence, images: readonly ChatImage[]): HTMLElement;
}

const NOT_GENERATED: ChatSentence = ["No image generated."];
const ASPECT_RATIOS = IMAGE_ASPECT_RATIOS.map((value) => ({ value, label: value }));

function button(label: string, className = "btn"): HTMLButtonElement {
  const node = document.createElement("button");
  node.type = "button";
  node.className = className;
  node.textContent = label;
  return node;
}

function part(className: string, text = ""): HTMLDivElement {
  const node = document.createElement("div");
  node.className = className;
  node.textContent = text;
  return node;
}

// Where an image's copies went, as "Looked at:" names what the copilot saw.
function savedRow(paths: readonly string[]): HTMLElement {
  return labeledPaths(
    "Saved as:",
    paths.map((path) => createPathLabel(path, pathNames, { compact: true })),
  );
}

export function createChatImageCards(deps: ChatImageCardsDeps): ChatImageCards {
  // Each tile's copies by its image, so a copy saved from any tree is listed
  // there; a tile gone with its chat is let go.
  const copyLists = new Map<string, Set<WeakRef<HTMLElement>>>();
  const savedPaths = new WeakMap<HTMLElement, string[]>();
  const keyOf = (image: ChatImageRef) => `${image.chat}/${image.name}`;
  onChatImageCopied((image, path) => {
    const lists = copyLists.get(keyOf(image));
    for (const held of lists ?? []) {
      const list = held.deref();
      if (!list) {
        lists?.delete(held);
        continue;
      }
      const paths = [...(savedPaths.get(list) ?? []), path];
      savedPaths.set(list, paths);
      list.replaceChildren(savedRow(paths));
      list.scrollIntoView({ block: "nearest" });
    }
  });

  function tile(place: ImageCardPlace, image: ChatImage, warnings: readonly string[] = []): HTMLElement {
    const ref: ChatImageRef = { chat: place.chat, name: image.name };
    const figure = document.createElement("figure");
    figure.className = "chat-image";
    const picture = document.createElement("img");
    picture.className = "chat-image-picture";
    picture.src = chatImageUrl(place.chat, image.name);
    picture.alt = image.prompt;
    picture.draggable = true;
    // Copied wherever it lands. A drop out of the window keeps the image's
    // own name where the browser reads it, instead of one from its address.
    picture.addEventListener("dragstart", (event) => {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      transfer.setData(CHAT_IMAGE_DRAG_TYPE, JSON.stringify(ref));
      const mediaType = rasterImageMediaTypeForPath(image.name);
      if (mediaType) transfer.setData("DownloadURL", `${mediaType}:${image.name}:${picture.src}`);
      transfer.effectAllowed = "copy";
    });
    const caption = document.createElement("figcaption");
    caption.className = "chat-image-name";
    caption.textContent = image.name;
    const copies = part("chat-image-copies");
    savedPaths.set(copies, [...(image.saved ?? [])]);
    if (image.saved?.length) copies.append(savedRow(image.saved));
    const lists = copyLists.get(keyOf(ref)) ?? new Set();
    lists.add(new WeakRef(copies));
    copyLists.set(keyOf(ref), lists);
    figure.append(picture, caption, ...warnings.map((warning) => part("chat-image-warning", warning)), copies);
    return figure;
  }

  function tiles(place: ImageCardPlace, images: readonly ChatImage[]): HTMLElement {
    const list = part("chat-image-tiles");
    list.append(...images.map((image) => tile(place, image)));
    return list;
  }

  // Where an image being made will land, in the shape asked for, the chat's
  // juggling dots in it until it does.
  function pending(aspectRatio: string): { el: HTMLElement; stop(): void } {
    const [width, height] = aspectRatio.split(":").map(Number);
    const el = part("chat-image-pending");
    el.style.setProperty("--chat-image-ratio", String(width / height));
    const dots = part("typing-juggle");
    dots.append(...[0, 1, 2].map(() => document.createElement("span")));
    el.append(dots);
    return { el, stop: buildUpJuggle(dots) };
  }

  function proposed(place: ProposedImageCard, image: ProposedImage): HTMLElement {
    const el = part("card chat-message confirm chat-image-card");
    const label = part("", "Generate an image?");
    const prompt = document.createElement("textarea");
    prompt.className = "form-input chat-image-prompt";
    prompt.value = image.prompt;
    prompt.setAttribute("aria-label", "Prompt");
    const model = deps.imageModel();
    const ratioButton = document.createElement("button");
    ratioButton.className = "flat-button chat-image-chip";
    const ratio = wireChoicePicker(ratioButton, ASPECT_RATIOS, {
      role: "Aspect ratio",
      contextMenu: deps.contextMenu,
      pick: () => {},
    });
    ratio.show(image.aspectRatio ?? "1:1");
    const options = part("chat-image-options");
    options.append(model.button, ratioButton);
    const made = part("chat-image-tiles");
    const actions = part("chat-confirm-actions");
    const generate = button("Generate");
    const decline = button("Don't generate");
    actions.append(generate, decline);
    el.append(label, prompt, options, made, actions);
    place.keep(NOT_GENERATED);

    let count = 0;
    let busy = false;
    let problem: HTMLElement | undefined;
    const sync = () => {
      generate.disabled = busy || !prompt.value.trim();
      decline.disabled = busy;
    };
    const fail = (message: string, need?: SetupNeed) => {
      problem = createInlineError({ message, need });
      actions.before(problem);
    };
    prompt.addEventListener("input", sync);

    decline.addEventListener("click", () => {
      label.textContent = NOT_GENERATED.join("");
      place.keep(NOT_GENERATED, "(The writer decided not to generate the image.)");
      prompt.readOnly = true;
      problem?.remove();
      options.remove();
      actions.remove();
    });

    generate.addEventListener("click", () => {
      void (async () => {
        problem?.remove();
        if (model.needsPick()) return fail("Pick an image model first.");
        busy = true;
        generate.textContent = "Generating…";
        sync();
        const waiting = pending(ratio.value);
        made.append(waiting.el);
        waiting.el.scrollIntoView({ block: "nearest" });
        let result: ChatImageResponse;
        try {
          result = await postChatImage({
            id: place.chat,
            card: place.card,
            prompt: prompt.value.trim(),
            ...(model.ref() && { model: model.ref() }),
            aspectRatio: ratio.value,
          });
        } catch (error) {
          fail(error instanceof Error ? error.message : "Failed to generate the image.", setupNeedOf(error));
          return;
        } finally {
          waiting.stop();
          waiting.el.remove();
          busy = false;
          generate.textContent = count > 0 ? "Generate again" : "Generate";
          sync();
        }
        count++;
        const text: ChatSentence = [`Generated ${countText(count, "image")}.`];
        label.textContent = text.join("");
        generate.textContent = "Generate again";
        place.keep(text);
        decline.remove();
        const box = tile(place, result.image, result.warnings);
        made.append(box);
        sweep(box);
        // In view as it lands, and again once its picture's height is known.
        const reveal = () => box.scrollIntoView({ block: "nearest" });
        reveal();
        box.querySelector("img")?.addEventListener("load", reveal, { once: true });
      })();
    });
    sync();
    return el;
  }

  function kept(place: ImageCardPlace, text: ChatSentence, images: readonly ChatImage[]): HTMLElement {
    const el = part("card chat-message confirm chat-image-card");
    const label = part("");
    label.append(...deps.drawn(text));
    el.append(label, tiles(place, images));
    return el;
  }

  return { proposed, kept };
}
