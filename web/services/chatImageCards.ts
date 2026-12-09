// A chat's image card: the copilot's prompt for the writer to change, the
// images it is made from, the image model, the aspect ratio and Generate,
// each image made a tile under them. A reopened chat's card keeps its tiles
// but not Generate.
//
// A tile is copied into a folder by a drop on a tree; a drop outside the
// window takes the browser's own copy. A click shows it where there is room.
import type {
  ChatImage,
  ChatImageReference,
  ChatImageResponse,
  ChatSentence,
  ProposedImage,
} from "../../src/protocol/api.ts";
import { IMAGE_ASPECT_RATIOS } from "../../src/protocol/aspectRatio.ts";
import { IMAGE_REFERENCES_MAX } from "../../src/protocol/flowNodes.ts";
import { mentionedPins } from "../../src/protocol/referenceMentions.ts";
import { formatRootedPath } from "../../src/protocol/rootedPath.ts";
import { type SetupNeed, setupNeedOf } from "../../src/protocol/setupNeed.ts";
import { rasterImageMediaTypeForPath } from "../../src/protocol/types.ts";
import { chatImageUrl, postChatImage, rawFileUrl } from "../core/apiClient.ts";
import {
  type ChatImageRef,
  carriesChatImage,
  DRAGGED_ENTRY_TYPE,
  draggedPathInFlight,
  droppedChatImage,
  readDraggedPath,
  writeChatImageDrag,
} from "../core/paths.ts";
import { pathNames } from "../core/spaceTree.ts";
import { countText, iconButton } from "../lib/dom.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { labeledPaths } from "../lib/labeledPaths.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { wireChoicePicker } from "../lib/picker.ts";
import { sweep } from "../lib/sweep.ts";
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
  /** The model a Generate goes to, by its name, and how many reference
   * images it takes, undefined where unknown; undefined with no model. */
  takes(): { model: string; images: number | undefined } | undefined;
  /** Calls `listener` as the pick, or the models it's among, change. */
  onChange(listener: () => void): void;
}

export interface ChatImageCardsDeps {
  imageModel(): ImageModelPick;
  contextMenu: ContextMenuService;
  /** A card's words as they show. */
  drawn(sentence: ChatSentence): (string | Node)[];
  /** A click on an image: shows it where there is room for it. */
  open(image: ChatImageRef): void;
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
  /** Marks an image on its way from the card, until the returned done. */
  making(): () => void;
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

/** An image of the chat by its name: it is in no folder a path could show. */
export function chatImageName(name: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "chat-looked-at-name";
  el.textContent = name;
  return el;
}

// Where an image's copies went, as "Looked at:" names what the copilot saw.
function savedRow(paths: readonly string[]): HTMLElement {
  return labeledPaths(
    "Saved as:",
    paths.map((path) => createPathLabel(path, pathNames, { compact: true })),
  );
}

// What an image was made from, named as the chat names images.
function madeFromRow(references: readonly ChatImageReference[]): HTMLElement {
  const row = part("chat-image-made-from");
  row.append(
    labeledPaths(
      "Made from:",
      references.map((reference) =>
        "image" in reference
          ? chatImageName(reference.image)
          : createPathLabel(reference.path, pathNames, { compact: true }),
      ),
    ),
  );
  return row;
}

const mention = (pin: number) => `@image_${pin}`;

// The words a card shows when the model it goes to takes fewer references
// than the card has: those past its count are left out, as the host leaves
// them out. Nothing when the count is unknown.
function overLimit(model: ReturnType<ImageModelPick["takes"]>, pins: readonly number[]): string {
  const limit = model?.images;
  if (!model || limit === undefined || pins.length <= limit) return "";
  if (limit === 0) return `${model.model} takes no reference images, so none will be sent.`;
  const leftOut = pins.slice(limit).map(mention).join(", ");
  return `${model.model} takes ${countText(limit, "reference image")}, so ${leftOut} won't be sent.`;
}

// The words a card shows when its prompt names a reference it doesn't hold,
// which Generate would be refused for.
function unheld(prompt: string, pins: readonly number[]): string {
  const missing = mentionedPins(prompt, "image")
    .filter((pin) => !pins.includes(pin))
    .sort((a, b) => a - b)
    .map(mention);
  if (missing.length === 0) return "";
  const named = missing.length === 1 ? missing[0] : `${missing.slice(0, -1).join(", ")} and ${missing.at(-1)}`;
  return missing.length === 1
    ? `The prompt names ${named}, but this card has no image for it.`
    : `The prompt names ${named}, but this card has no images for them.`;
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
    figure.dataset.image = image.name;
    const picture = document.createElement("img");
    picture.className = "chat-image-picture";
    picture.src = chatImageUrl(place.chat, image.name);
    picture.alt = image.prompt;
    picture.draggable = true;
    picture.addEventListener("dragstart", (event) => {
      if (event.dataTransfer) writeChatImageDrag(event.dataTransfer, ref, picture.src);
    });
    picture.addEventListener("click", () => deps.open(ref));
    const caption = document.createElement("figcaption");
    caption.className = "chat-image-name";
    caption.textContent = image.name;
    const copies = part("chat-image-copies");
    savedPaths.set(copies, [...(image.saved ?? [])]);
    if (image.saved?.length) copies.append(savedRow(image.saved));
    const lists = copyLists.get(keyOf(ref)) ?? new Set();
    lists.add(new WeakRef(copies));
    copyLists.set(keyOf(ref), lists);
    figure.append(
      picture,
      caption,
      ...(image.references?.length ? [madeFromRow(image.references)] : []),
      ...warnings.map((warning) => part("chat-image-warning", warning)),
      copies,
    );
    return figure;
  }

  function tiles(place: ImageCardPlace, images: readonly ChatImage[]): HTMLElement {
    const list = part("chat-image-tiles");
    list.append(...images.map((image) => tile(place, image)));
    return list;
  }

  // Where an image being made will land, in the shape asked for. The chat's
  // dots juggle for it, not anything in here.
  function pending(aspectRatio: string): HTMLElement {
    const [width, height] = aspectRatio.split(":").map(Number);
    const el = part("chat-image-pending");
    el.style.setProperty("--chat-image-ratio", String(width / height));
    return el;
  }

  // A card's references, each a thumbnail named by the mention its prompt
  // uses. No pin is handed out twice on a card, so a prompt still naming a
  // removed reference is refused rather than sent with another image.
  function referenceRow(place: ImageCardPlace, given: readonly ChatImageReference[], changed: () => void) {
    const row = part("chat-image-refs");
    const held: ChatImageReference[] = [];
    let next = 1;
    const draw = (reference: ChatImageReference) => {
      const named = "image" in reference ? reference.image : reference.path;
      const box = part("chat-image-ref");
      box.dataset.tooltip = named;
      const picture = document.createElement("img");
      picture.className = "chat-image-ref-picture";
      picture.src = "image" in reference ? chatImageUrl(place.chat, reference.image) : rawFileUrl(reference.path);
      picture.alt = named;
      picture.draggable = false;
      const remove = iconButton("chat-image-ref-remove", `Remove ${mention(reference.pin)}`);
      remove.addEventListener("click", () => {
        held.splice(held.indexOf(reference), 1);
        box.remove();
        changed();
      });
      const caption = part("chat-image-ref-caption");
      caption.append(part("chat-image-ref-pin", mention(reference.pin)), remove);
      box.append(picture, caption);
      row.append(box);
    };
    for (const reference of given) {
      held.push(reference);
      next = Math.max(next, reference.pin + 1);
      draw(reference);
    }
    return {
      el: row,
      held: () => [...held],
      /** False when the card has handed out every pin a prompt can name. */
      add(reference: { path: string } | { image: string }): boolean {
        const same = (other: ChatImageReference) =>
          "image" in reference
            ? "image" in other && other.image === reference.image
            : "path" in other && other.path === reference.path;
        if (held.some(same)) return true;
        if (next > IMAGE_REFERENCES_MAX) return false;
        const numbered = { ...reference, pin: next++ };
        held.push(numbered);
        draw(numbered);
        changed();
        return true;
      },
      lock: () => {
        for (const remove of row.querySelectorAll(".chat-image-ref-remove")) remove.remove();
      },
    };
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
    const note = part("chat-image-note");
    const references = referenceRow(place, image.references ?? [], () => updateNote());
    const updateNote = () => {
      const pins = references.held().map((reference) => reference.pin);
      note.textContent = [unheld(prompt.value, pins), overLimit(model.takes(), pins)].filter(Boolean).join(" ");
    };
    model.onChange(updateNote);
    updateNote();
    const made = part("chat-image-tiles");
    const actions = part("chat-confirm-actions");
    const generate = button("Generate");
    const decline = button("Don't generate");
    actions.append(generate, decline);
    el.append(label, prompt, references.el, options, note, made, actions);
    place.keep(NOT_GENERATED);

    let count = 0;
    let busy = false;
    let closed = false;
    let problem: HTMLElement | undefined;
    const sync = () => {
      generate.disabled = busy || !prompt.value.trim();
      decline.disabled = busy;
    };
    const fail = (message: string, need?: SetupNeed) => {
      problem = createInlineError({ message, need });
      actions.before(problem);
    };
    prompt.addEventListener("input", () => {
      sync();
      updateNote();
    });

    decline.addEventListener("click", () => {
      closed = true;
      label.textContent = NOT_GENERATED.join("");
      place.keep(NOT_GENERATED, "(The writer decided not to generate the image.)");
      prompt.readOnly = true;
      problem?.remove();
      references.lock();
      options.remove();
      note.remove();
      actions.remove();
    });

    // An image dragged from a tree, or one of this chat's, joins the
    // references. A chat's image can't be told apart during the drag, so one
    // from another chat is turned down at the drop.
    const takesDrag = (event: DragEvent): boolean => {
      if (closed) return false;
      if (carriesChatImage(event)) return true;
      const dragged = draggedPathInFlight();
      return (
        (event.dataTransfer?.types ?? []).includes(DRAGGED_ENTRY_TYPE) &&
        dragged !== undefined &&
        rasterImageMediaTypeForPath(formatRootedPath(dragged)) !== undefined
      );
    };
    el.addEventListener("dragover", (event) => {
      if (!takesDrag(event)) return;
      // The effect stays the drag's own: a tree row allows a move alone, and
      // any other would refuse the drop.
      event.preventDefault();
      el.classList.add("drag-over");
    });
    el.addEventListener("dragleave", (event) => {
      if (!el.contains(event.relatedTarget as Node | null)) el.classList.remove("drag-over");
    });
    el.addEventListener("drop", (event) => {
      el.classList.remove("drag-over");
      if (!takesDrag(event)) return;
      // Kept from the prompt too, which would take the path as text.
      event.preventDefault();
      problem?.remove();
      const ours = droppedChatImage(event);
      const dragged = ours ? undefined : readDraggedPath(event);
      const path = dragged && formatRootedPath(dragged);
      if (ours && ours.chat !== place.chat)
        return fail("An image from another chat goes in once it's saved to a folder.");
      const reference = ours ? { image: ours.name } : path && rasterImageMediaTypeForPath(path) ? { path } : undefined;
      if (reference && !references.add(reference)) {
        fail(`A card takes up to ${IMAGE_REFERENCES_MAX} reference images.`);
      }
    });

    generate.addEventListener("click", () => {
      void (async () => {
        problem?.remove();
        if (model.needsPick()) return fail("Pick an image model first.");
        busy = true;
        generate.textContent = "Generating…";
        sync();
        const waiting = pending(ratio.value);
        const landed = place.making();
        made.append(waiting);
        // The buttons too, so a card at the chat's end leaves the room under
        // it to the chat's dots rather than juggling over Generating….
        waiting.scrollIntoView({ block: "nearest" });
        actions.scrollIntoView({ block: "nearest" });
        let result: ChatImageResponse;
        try {
          result = await postChatImage({
            id: place.chat,
            card: place.card,
            prompt: prompt.value.trim(),
            ...(model.ref() && { model: model.ref() }),
            aspectRatio: ratio.value,
            ...(references.held().length && { references: references.held() }),
          });
        } catch (error) {
          fail(error instanceof Error ? error.message : "Failed to generate the image.", setupNeedOf(error));
          return;
        } finally {
          landed();
          waiting.remove();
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
