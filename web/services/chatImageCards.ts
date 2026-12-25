// A thread's image card: the assistant's prompt for the user to change, the
// images it is made from, the image model, the aspect ratio and Generate,
// each image made a tile under them. A reopened thread's card keeps its tiles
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
import { chatImageSize, chatImageUrl, postChatImage, rawFileUrl } from "../core/apiClient.ts";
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
import { type ThumbnailFacts, type ThumbnailHud, thumbnailHud } from "../lib/mediaHud.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { wireChoicePicker } from "../lib/picker.ts";
import { startJuggle } from "../lib/typingJuggle.ts";
import { onChatImageCopied } from "./chatImageCopies.ts";
import type { ContextMenuService } from "./menus.ts";
import type { ThreadReviews } from "./threadReviews.ts";

/** A card's image model picker, which the composer's pickers make, so every
 * card names the one pick. */
export interface ImageModelPick {
  button: HTMLButtonElement;
  /** The ref a Generate sends: the pick, blank to follow the default. */
  ref(): string;
  /** Whether a Generate must wait for a pick: the list has models, and
   * neither a pick nor a default names one. */
  needsPick(): boolean;
  /** The model a Generate goes to, by its name, how many reference images
   * it takes, undefined where unknown, and the sizes it lists, by their own
   * names; undefined with no model. */
  takes(): { model: string; images: number | undefined; resolutions?: readonly string[] } | undefined;
  /** Calls `listener` as the pick, or the models it's among, change. */
  onChange(listener: () => void): void;
}

export interface ChatImageCardsDeps {
  reviews?: ThreadReviews;
  imageModel(): ImageModelPick;
  /** Writes a made image's model, by its ref, into `el`. */
  nameModel(el: HTMLElement, ref: string): void;
  contextMenu: ContextMenuService;
  /** A card's words as they show. */
  drawn(sentence: ChatSentence): (string | Node)[];
  /** A click on an image: shows it where there is room for it. */
  open(image: ChatImageRef): void;
  /** A click on a reference from the space or a library: shows
   * `paths[index]` as files show, the arrows stepping through `paths`. */
  openFiles(paths: readonly string[], index: number): void;
}

/** Where a card stands: its thread, and the scope it was asked in. */
export interface ImageCardPlace {
  thread: string;
  scope: string;
}

/** A proposed image's card, by its id, and the keeper of its words and of
 * the note the assistant is told. */
export interface ProposedImageCard extends ImageCardPlace {
  card: string;
  keep(text: ChatSentence, note?: string): void;
}

export interface ChatImageCards {
  proposed(place: ProposedImageCard, image: ProposedImage): HTMLElement;
  /** A reopened thread's card: its words, and the images made from it. */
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

/** An image of the thread by its name: it is in no folder a path could show. */
export function chatImageName(name: string): HTMLElement {
  const el = document.createElement("span");
  el.className = "chat-looked-at-name";
  el.textContent = name;
  return el;
}

// Where an image's copies went, as "Looked at:" names what the assistant saw.
function savedRow(paths: readonly string[]): HTMLElement {
  return labeledPaths(
    "Saved as:",
    paths.map((path) => createPathLabel(path, pathNames, { compact: true })),
  );
}

const mention = (pin: number) => `@image_${pin}`;

// A fresh image flashes white and develops to its colors. It holds at the
// white until its pixels are there, so the start never plays over an empty
// box nor shows the finished picture for a frame. A tile drawn again, a
// reopened thread's, comes in as it is.
function develop(tile: HTMLElement): void {
  const picture = tile.querySelector<HTMLImageElement>(".chat-image-picture");
  if (!picture) return;
  const done = () => picture.classList.remove("developing", "loaded");
  picture.classList.add("developing");
  picture.addEventListener("animationend", done, { once: true });
  picture.addEventListener("error", done, { once: true });
  if (picture.complete && picture.naturalWidth > 0) picture.classList.add("loaded");
  else picture.addEventListener("load", () => picture.classList.add("loaded"), { once: true });
}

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

export function createChatImageCards(deps: ChatImageCardsDeps): ChatImageCards {
  // Each tile's copies by its image, so a copy saved from any tree is listed
  // there; a tile gone with its thread is let go.
  const copyLists = new Map<string, Set<WeakRef<HTMLElement>>>();
  const savedPaths = new WeakMap<HTMLElement, string[]>();
  const keyOf = (image: ChatImageRef) => `${image.thread}/${image.name}`;
  onChatImageCopied((image, path, pending) => {
    const lists = copyLists.get(keyOf(image));
    for (const held of lists ?? []) {
      const list = held.deref();
      if (!list) {
        lists?.delete(held);
        continue;
      }
      if (pending) {
        const row = labeledPaths("Pending review", [createPathLabel(path, pathNames, { compact: true })]);
        list.append(row);
        const reviews = deps.reviews;
        if (reviews) {
          let seen = false;
          const stop = reviews.subscribe(() => {
            if (reviews.owner(path) === image.thread) seen = true;
            else if (seen) {
              row.remove();
              stop();
            }
          });
          reviews.refresh();
        }
      } else {
        const paths = [...(savedPaths.get(list) ?? []), path];
        savedPaths.set(list, paths);
        list.replaceChildren(savedRow(paths));
      }
      list.scrollIntoView({ block: "nearest" });
    }
  });

  function tile(place: ImageCardPlace, image: ChatImage, warnings: readonly string[] = []): HTMLElement {
    const ref: ChatImageRef = { thread: place.thread, name: image.name };
    const figure = document.createElement("figure");
    figure.className = "chat-image";
    figure.dataset.image = image.name;
    const picture = document.createElement("img");
    picture.className = "chat-image-picture";
    picture.src = chatImageUrl(place.thread, image.name);
    picture.alt = image.prompt;
    picture.draggable = true;
    picture.addEventListener("dragstart", (event) => {
      if (event.dataTransfer) writeChatImageDrag(event.dataTransfer, ref, picture.src);
    });
    picture.addEventListener("click", () => deps.open(ref));
    const frame = pictureFrame(picture, ref);
    const caption = document.createElement("figcaption");
    caption.className = "ellipsis chat-image-model";
    deps.nameModel(caption, image.model);
    const copies = part("chat-image-copies");
    savedPaths.set(copies, [...(image.saved ?? [])]);
    if (image.saved?.length) copies.append(savedRow(image.saved));
    const lists = copyLists.get(keyOf(ref)) ?? new Set();
    lists.add(new WeakRef(copies));
    copyLists.set(keyOf(ref), lists);
    figure.append(frame, caption, ...warnings.map((warning) => part("chat-image-warning", warning)), copies);
    return figure;
  }

  // The picture in a box of its own, which its hover bars share as a Table's
  // thumbnail's do. The box takes the picture's shape once it has loaded: a
  // box the bars measure can't take its width from what it holds. The file's
  // size is asked for on the first hover that shows the bars.
  function pictureFrame(picture: HTMLImageElement, ref: ChatImageRef): HTMLElement {
    const frame = part("chat-image-frame");
    frame.append(picture);
    const facts: ThumbnailFacts = {};
    let bars: ThumbnailHud | undefined;
    let asked = false;
    picture.addEventListener(
      "load",
      () => {
        const { naturalWidth: width, naturalHeight: height } = picture;
        if (!width || !height) return;
        frame.style.setProperty("--chat-image-ratio", String(width / height));
        frame.style.setProperty("--chat-image-width", `${width}px`);
        frame.classList.add("is-sized");
        Object.assign(facts, { width, height });
        bars = thumbnailHud(frame);
        bars.fill(facts);
      },
      { once: true },
    );
    frame.addEventListener("pointerenter", () => {
      if (!bars?.shown()) return;
      bars.measure();
      if (asked) return;
      asked = true;
      const shown = bars;
      chatImageSize(ref.thread, ref.name).then(
        (size) => {
          if (size === undefined) return;
          facts.size = size;
          shown.fill(facts);
        },
        () => undefined,
      );
    });
    return frame;
  }

  function tiles(place: ImageCardPlace, images: readonly ChatImage[]): HTMLElement {
    const list = part("chat-image-tiles");
    list.append(...images.map((image) => tile(place, image)));
    return list;
  }

  // Where an image being made will land, in the shape asked for, the chat's
  // juggling dots in red, green and blue at its middle until it does.
  function pending(aspectRatio: string): { el: HTMLElement; stop(): void } {
    const [width, height] = aspectRatio.split(":").map(Number);
    const el = part("chat-image-pending");
    el.style.setProperty("--chat-image-ratio", String(width / height));
    const dots = part("typing-juggle making-image");
    dots.append(...[0, 1, 2].map(() => document.createElement("span")));
    el.append(dots);
    return { el, stop: startJuggle(dots) };
  }

  // A card's references, each a thumbnail named by the mention its prompt
  // uses, in pin order, with an empty slot for each mention the card holds no
  // image for. A drop on a slot takes its pin; a drop elsewhere takes one
  // never used on the card, so a prompt still naming a removed reference is
  // refused rather than sent with another image.
  function referenceRow(
    place: ImageCardPlace,
    given: readonly ChatImageReference[],
    prompt: () => string,
    changed: () => void,
  ) {
    const row = part("chat-image-refs");
    const held: { reference: ChatImageReference; box: HTMLElement }[] = [];
    let next = 1;
    let open = true;
    const draw = (reference: ChatImageReference): HTMLElement => {
      const named = "image" in reference ? reference.image : reference.path;
      const box = part("chat-image-ref");
      box.dataset.tooltip = named;
      const picture = document.createElement("img");
      picture.className = "chat-image-ref-picture";
      picture.src = "image" in reference ? chatImageUrl(place.thread, reference.image) : rawFileUrl(reference.path);
      picture.alt = named;
      picture.draggable = false;
      picture.addEventListener("click", () => {
        if ("image" in reference) return deps.open({ thread: place.thread, name: reference.image });
        const paths = held
          .map((each) => each.reference)
          .sort((a, b) => a.pin - b.pin)
          .flatMap((each) => ("path" in each ? [each.path] : []));
        deps.openFiles(paths, paths.indexOf(reference.path));
      });
      const remove = iconButton("chat-image-ref-remove", `Remove ${mention(reference.pin)}`);
      remove.addEventListener("click", () => {
        held.splice(
          held.findIndex((each) => each.reference === reference),
          1,
        );
        render();
        changed();
      });
      const caption = part("chat-image-ref-caption");
      caption.append(part("chat-image-ref-pin", mention(reference.pin)), remove);
      box.append(picture, caption);
      return box;
    };
    const slot = (pin: number): HTMLElement => {
      const box = part("chat-image-ref chat-image-ref-slot");
      box.dataset.pin = String(pin);
      const caption = part("chat-image-ref-caption");
      caption.append(part("chat-image-ref-pin", mention(pin)));
      box.append(part("chat-image-ref-hollow", "Drop an image"), caption);
      return box;
    };
    const render = () => {
      const pins = held.map(({ reference }) => reference.pin);
      const missing = open ? mentionedPins(prompt(), "image").filter((pin) => !pins.includes(pin)) : [];
      const boxes = [
        ...held.map(({ reference, box }) => ({ pin: reference.pin, box })),
        ...missing.map((pin) => ({ pin, box: slot(pin) })),
      ];
      row.replaceChildren(...boxes.sort((a, b) => a.pin - b.pin).map(({ box }) => box));
    };
    for (const reference of given) {
      held.push({ reference, box: draw(reference) });
      next = Math.max(next, reference.pin + 1);
    }
    render();
    return {
      el: row,
      held: () => held.map(({ reference }) => reference),
      /** Redraws the slots for the prompt as it now reads. */
      render,
      /** False when the card has handed out every pin a prompt can name. */
      add(reference: { path: string } | { image: string }, pin?: number): boolean {
        const same = (other: ChatImageReference) =>
          "image" in reference
            ? "image" in other && other.image === reference.image
            : "path" in other && other.path === reference.path;
        if (held.some((each) => same(each.reference))) return true;
        const at = pin ?? next;
        if (at > IMAGE_REFERENCES_MAX) return false;
        next = Math.max(next, at + 1);
        const numbered = { ...reference, pin: at };
        held.push({ reference: numbered, box: draw(numbered) });
        render();
        changed();
        return true;
      },
      lock: () => {
        open = false;
        for (const remove of row.querySelectorAll(".chat-image-ref-remove")) remove.remove();
        render();
      },
    };
  }

  function proposed(place: ProposedImageCard, image: ProposedImage): HTMLElement {
    const el = part("card chat-message confirm chat-image-card");
    const label = part("", "Generate image");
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
    // The sizes the picked model lists, its own first; no chip for a model
    // that lists none, and a pick the next model lacks goes back to its own.
    let size = "";
    const sizeChip = () => {
      const listed = model.takes()?.resolutions ?? [];
      if (!listed.includes(size)) size = "";
      const chip = document.createElement("button");
      chip.className = "flat-button chat-image-chip";
      chip.hidden = listed.length === 0;
      const choices = [{ value: "", label: "Default size" }, ...listed.map((value) => ({ value, label: value }))];
      const picker = wireChoicePicker(chip, choices, {
        role: "Resolution",
        contextMenu: deps.contextMenu,
        pick: (value) => {
          size = value;
        },
      });
      picker.show(size);
      return chip;
    };
    let sizeButton = sizeChip();
    const options = part("chat-image-options");
    options.append(model.button, ratioButton, sizeButton);
    const note = part("chat-image-note");
    const references = referenceRow(
      place,
      image.references ?? [],
      () => prompt.value,
      () => updateNote(),
    );
    const updateNote = () => {
      note.textContent = overLimit(
        model.takes(),
        references.held().map((reference) => reference.pin),
      );
    };
    model.onChange(() => {
      updateNote();
      const next = sizeChip();
      sizeButton.replaceWith(next);
      sizeButton = next;
    });
    updateNote();
    const made = part("chat-image-tiles");
    const actions = part("chat-confirm-actions");
    const generate = button("Generate", "btn generate");
    const decline = button("Skip");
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
      references.render();
    });

    decline.addEventListener("click", () => {
      closed = true;
      label.textContent = NOT_GENERATED.join("");
      place.keep(NOT_GENERATED, "(The user decided not to generate the image.)");
      prompt.readOnly = true;
      problem?.remove();
      references.lock();
      options.remove();
      note.remove();
      actions.remove();
    });

    // An image dragged from a tree, or one of this thread's, joins the
    // references. A thread's image can't be told apart during the drag, so one
    // from another thread is turned down at the drop.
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
    const slotUnder = (event: DragEvent) =>
      event.target instanceof Element ? event.target.closest<HTMLElement>(".chat-image-ref-slot") : null;
    const markSlot = (under: HTMLElement | null) => {
      for (const each of el.querySelectorAll(".chat-image-ref-slot"))
        each.classList.toggle("drag-over", each === under);
    };
    el.addEventListener("dragover", (event) => {
      if (!takesDrag(event)) return;
      // The effect stays the drag's own: a tree row allows a move alone, and
      // any other would refuse the drop.
      event.preventDefault();
      el.classList.add("drag-over");
      markSlot(slotUnder(event));
    });
    el.addEventListener("dragleave", (event) => {
      if (el.contains(event.relatedTarget as Node | null)) return;
      el.classList.remove("drag-over");
      markSlot(null);
    });
    el.addEventListener("drop", (event) => {
      el.classList.remove("drag-over");
      markSlot(null);
      if (!takesDrag(event)) return;
      // Kept from the prompt too, which would take the path as text.
      event.preventDefault();
      problem?.remove();
      const ours = droppedChatImage(event);
      const dragged = ours ? undefined : readDraggedPath(event);
      const path = dragged && formatRootedPath(dragged);
      if (ours && ours.thread !== place.thread)
        return fail("An image from another thread goes in once it's saved to a folder.");
      const reference = ours ? { image: ours.name } : path && rasterImageMediaTypeForPath(path) ? { path } : undefined;
      const slot = slotUnder(event);
      if (reference && !references.add(reference, slot ? Number(slot.dataset.pin) : undefined)) {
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
        made.append(waiting.el);
        waiting.el.scrollIntoView({ block: "nearest" });
        let result: ChatImageResponse;
        try {
          result = await postChatImage({
            id: place.thread,
            card: place.card,
            prompt: prompt.value.trim(),
            ...(model.ref() && { model: model.ref() }),
            aspectRatio: ratio.value,
            ...(size && { resolution: size }),
            ...(references.held().length && { references: references.held() }),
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
        develop(box);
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
