// What a user adds to an assistant turn besides its words: an entry dragged
// from the space, a file dropped from the desktop or pasted, or one of the
// thread's own images. Each shows as a chip above the prompt until the turn is
// sent, and under the message once it is. A picture's chip opens it over the
// open tab, as a thread's made images open.
//
// A file from outside the space is kept with the thread, never in the space,
// and goes up only as the turn is sent, so a chip taken off costs nothing.
//
// The prompt names a picture by `@image_1` on, its chip showing that mention
// with its path in the tooltip. Opened from its chip, a picture takes
// regions, selected over it, which its chip counts and the prompt names by
// `@` too (pictureRegions.ts). Removing a picture, or renaming or removing a
// region, rewrites the prompt's mentions of every one whose mention moves.
import type { AgentChatImage, ChatAttachment, ChatRequestBody, LibraryRow } from "../../src/protocol/api.ts";
import {
  CHAT_ATTACHMENTS_MAX,
  CHAT_FILE_KINDS,
  CHAT_TURN_IMAGE_MAX_BYTES,
  chatFileMaxBytes,
  isAgentCommand,
  isChatUpload,
} from "../../src/protocol/chatFiles.ts";
import { uploadedFileName } from "../../src/protocol/entryName.ts";
import {
  attachmentMentions,
  isPictureAttachment,
  type MentionedAttachment,
  type PictureRegion,
} from "../../src/protocol/pictureRegions.ts";
import {
  basenameOf,
  formatRootedPath,
  isLibraryPath,
  isLibraryRoot,
  parseRootedPath,
} from "../../src/protocol/rootedPath.ts";
import {
  isCanvasFile,
  rasterImageMediaTypeForPath,
  splitDocumentName,
  videoMediaTypeForPath,
} from "../../src/protocol/types.ts";
import { canvasPictureUrl, chatImageUrl, fetchAgentPicture, postChatFile, rawFileUrl } from "../core/apiClient.ts";
import { libraryRowOf } from "../core/libraries.ts";
import {
  type ChatImageRef,
  carriesChatImage,
  carriesDesktopFiles,
  carriesEntries,
  DRAGGED_ENTRY_TYPE,
  desktopFiles,
  droppedChatImage,
  readDraggedPath,
  SELECTION_DRAG_TYPE,
  writeChatImageDrag,
} from "../core/paths.ts";
import { pathNames } from "../core/spaceTree.ts";
import { createEntryIcon, el, iconButton } from "../lib/dom.ts";
import type { ChipTarget } from "../lib/fileChip.ts";
import { attachMentionSuggestions, type MentionOffer } from "../lib/mentionSuggestions.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import type { RegionEditing } from "../lib/regionLayer.ts";
import type { SuggestionAnchor } from "../lib/suggestionList.ts";
import type { LocalPicture, RegionsAt } from "./stagePreview.ts";

// A chip's thing before the turn goes: an entry, a file still on this
// computer with its picture's address while it shows, or a file the thread
// keeps; a picture's regions with it. Each, and each region, by an id that
// outlives a change, its mention following it.
type Held = (
  | { kind: "entry"; path: string; folder: boolean }
  | { kind: "desktop"; file: File; url?: string }
  | { kind: "kept"; thread: string; name: string }
) & { id: number; regions: { id: number; region: PictureRegion }[] };

/** What a chip opens: its picture, over the editor, with the regions it
 * edits there when it is going with the turn; an entry's file chip menu on a
 * right-click. And what a refusal opens: the Properties of a library the
 * assistant can't see. */
export interface AttachmentOpen {
  /** One the thread keeps. */
  chatImage(image: ChatImageRef, regions?: RegionEditing): void;
  /** An entry of the space. */
  entry(path: string, regions?: RegionEditing): void;
  /** Ones still on this computer, the one clicked at `index`. */
  pictures(pictures: readonly LocalPicture[], index: number, regions?: RegionsAt): void;
  /** A library's Properties, opened on the assistant's access to it. */
  library(row: LibraryRow): void;
  /** The file chip menu, at the right-click. */
  menu(at: { x: number; y: number }, target: ChipTarget): void;
}

/** The button beside a line saying the assistant can't see a library, which
 * opens the library's Properties on the assistant's access. */
export function libraryPropertiesButton(open: () => void): HTMLButtonElement {
  const button = el("button", "btn", "Properties…");
  button.type = "button";
  button.addEventListener("click", open);
  return button;
}

export interface ComposerAttachments {
  /** Whether nothing is added. */
  empty(): boolean;
  canSend(text: string): boolean;
  agentImages(
    turn: Required<Pick<ChatRequestBody, "thread" | "scope" | "agent">>,
    signal: AbortSignal,
  ): Promise<AgentChatImage[]>;
  /** Keeps each file from outside the space with the thread and answers what
   * the turn carries. A failed upload throws, the chips left as they were. */
  sendWith(thread: string): Promise<ChatAttachment[]>;
  /** Takes every chip off, as a sent turn does. */
  clear(): void;
  /** Says why something didn't go, under the chips. */
  say(text: string): void;
}

// Why the assistant can't take an entry of the space, or undefined when it
// can, with the library whose Properties would let it.
function entryRefusal(path: string, folder: boolean): { text: string; library?: LibraryRow } | undefined {
  const name = `"${basenameOf(path)}"`;
  if (!folder && videoMediaTypeForPath(path))
    return { text: `The assistant can't watch a video, so ${name} stays out.` };
  const { root } = parseRootedPath(path);
  const library = isLibraryRoot(root) ? libraryRowOf(root.library) : undefined;
  if (library?.assistant === "none")
    return { text: `The assistant can't see the library "${library.label}".`, library };
  return undefined;
}

// Why the assistant can't take a file from outside the space, or undefined.
function fileRefusal(file: Pick<File, "name" | "size">): string | undefined {
  if (!isChatUpload(file.name)) return `"${file.name}" stays out: the assistant takes ${CHAT_FILE_KINDS}.`;
  const max = chatFileMaxBytes(file.name);
  if (file.size > max)
    return `"${file.name}" is over the ${max / (1024 * 1024)} MB the assistant takes of such a file.`;
  if (file.size === 0) return `"${file.name}" is empty.`;
  return undefined;
}

function imageData(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read this image."));
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.readAsDataURL(blob);
  });
}

// A text file's icon, a plain file's included: a chip must show something.
const fileIcon = (name: string) => createEntryIcon({ glyph: pathNames.icon(name, "file").glyph ?? "file" });

function chip(className: string, ...content: Node[]): HTMLElement {
  const box = el("span", `chat-attached-chip ${className}`);
  box.append(...content);
  return box;
}

// How many regions a picture's chip carries, after its name.
function regionCount(box: HTMLElement, count: number): HTMLElement {
  if (count > 0) box.append(el("span", "chat-attached-regions", count === 1 ? "1 region" : `${count} regions`));
  return box;
}

// A button: a click anywhere on the chip but its remove button opens it,
// as Enter or Space does.
function opening(box: HTMLElement, open: () => void): HTMLElement {
  box.classList.add("opens");
  box.setAttribute("role", "button");
  box.tabIndex = 0;
  box.addEventListener("click", (event) => {
    if (!(event.target instanceof Element && event.target.closest(".chat-attached-remove"))) open();
  });
  box.addEventListener("keydown", (event) => {
    if (event.target !== box || (event.key !== "Enter" && event.key !== " ")) return;
    event.preventDefault();
    open();
  });
  return box;
}

// A picture's chip: a look at it and the mention the prompt names it by,
// its path or name in the tooltip, as a path's label keeps its own.
function pictureChip(src: string, mention: string, named: string): { box: HTMLElement; picture: HTMLImageElement } {
  const picture = document.createElement("img");
  picture.className = "chat-attached-picture";
  picture.src = src;
  picture.alt = named;
  const box = chip("chat-attached-image", picture, el("span", "chat-attached-name", `@${mention}`));
  box.dataset.tooltip = named;
  return { box, picture };
}

// Where an entry's picture is shown from: a canvas's is its flattened one.
const entryPictureUrl = (path: string) => (isCanvasFile(path) ? canvasPictureUrl(path) : rawFileUrl(path));

// An entry's chip: a picture's, which opens it, or its path's. A file from
// outside the space names nothing to open, so only an entry's has a menu.
function entryChip(
  path: string,
  folder: boolean,
  mention: string | undefined,
  open: Pick<AttachmentOpen, "entry" | "menu">,
  remove?: () => void,
): HTMLElement {
  const type = folder ? "directory" : "file";
  const box =
    mention !== undefined
      ? opening(pictureChip(entryPictureUrl(path), mention, path).box, () => open.entry(path))
      : chip("chat-attached-entry", createPathLabel(path, pathNames, { type, compact: true, standalone: true }));
  box.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const entry = folder ? { folder: path } : { file: path };
    open.menu({ x: event.clientX, y: event.clientY }, remove ? { ...entry, remove } : entry);
  });
  return box;
}

// A file the thread keeps: an image's picture, or a text file's icon and name.
// Either is copied into a folder by a drop on a tree. An image's chip carries
// its name for the thread's list of images it shows.
function keptChip(ref: ChatImageRef, mention: string | undefined, open: (image: ChatImageRef) => void): HTMLElement {
  if (mention === undefined) {
    const box = chip("chat-attached-file", fileIcon(ref.name), el("span", "chat-attached-name", ref.name));
    box.draggable = true;
    box.addEventListener("dragstart", (event) => {
      if (event.dataTransfer) writeChatImageDrag(event.dataTransfer, ref, "");
    });
    return box;
  }
  const { box, picture } = pictureChip(chatImageUrl(ref.thread, ref.name), mention, ref.name);
  picture.addEventListener("dragstart", (event) => {
    if (event.dataTransfer) writeChatImageDrag(event.dataTransfer, ref, picture.src);
  });
  box.dataset.image = ref.name;
  return opening(box, () => open(ref));
}

/** What a sent message carried, as the row under its words. */
export function attachedRow(
  thread: string,
  attached: readonly ChatAttachment[],
  open: Pick<AttachmentOpen, "chatImage" | "entry" | "menu">,
): HTMLElement {
  const row = el("div", "chat-attached sent");
  const mentions = attachmentMentions(attached);
  for (const [at, each] of attached.entries()) {
    const image = mentions[at]?.image;
    const box =
      "file" in each
        ? keptChip({ thread, name: each.file }, image, (picture) => open.chatImage(picture))
        : entryChip(each.path, each.folder === true, image, open);
    row.append(regionCount(box, each.regions?.length ?? 0));
  }
  return row;
}

/** Wires the composer's drops and pastes to chips in `row`, a refusal said
 * in `note` until the next change. */
export function wireComposerAttachments(
  form: HTMLElement,
  input: HTMLTextAreaElement,
  row: HTMLElement,
  note: HTMLElement,
  showing: () => string,
  open: AttachmentOpen,
  anchor?: () => SuggestionAnchor,
  policy: () => { agent?: string; sandbox: boolean } = () => ({ sandbox: false }),
): ComposerAttachments {
  const held: Held[] = [];
  let nextId = 0;

  const asMentioned = (thing: Held): MentionedAttachment => ({
    ...(thing.kind === "entry"
      ? { path: thing.path, ...(thing.folder && { folder: true as const }) }
      : { file: thing.kind === "desktop" ? thing.file.name : thing.name }),
    regions: thing.regions.map((each) => each.region),
  });

  // Every picture's and region's mention in the turn as it stands, by id.
  function mentionsById(): Map<number, string> {
    const mentions = attachmentMentions(held.map(asMentioned));
    return new Map(
      held.flatMap((thing, at) => {
        const named = mentions[at];
        if (!named) return [];
        const regions = thing.regions.map((each, place): [number, string] => [each.id, named.regions[place]]);
        return [[thing.id, named.image] as [number, string], ...regions];
      }),
    );
  }

  // Runs a change to the pictures or their regions, then rewrites each
  // mention in the prompt that it moved, all at once so two that trade names
  // stay right; a gone one's lose their @. The caret keeps its place in the
  // text around it.
  function changeMentions(change: () => void): void {
    if (input.disabled) return;
    const before = mentionsById();
    change();
    const after = mentionsById();
    const moved = new Map<string, string>();
    for (const [id, mention] of before) {
      const now = after.get(id);
      if (now !== mention) moved.set(mention, now === undefined ? mention : `@${now}`);
    }
    if (moved.size > 0) {
      const caret = input.selectionStart ?? input.value.length;
      let shift = 0;
      input.value = input.value.replace(/(?<![\w@])@(\w+)/g, (whole, mention: string, at: number) => {
        const next = moved.get(mention) ?? whole;
        if (at + whole.length <= caret) shift += next.length - whole.length;
        return next;
      });
      input.setSelectionRange(caret + shift, caret + shift);
    }
    draw();
  }

  // What the preview edits of a picture's regions.
  function editingOf(thing: Held): RegionEditing {
    return {
      regions: () => thing.regions.map((each) => each.region),
      mentions: () => {
        const byId = mentionsById();
        return thing.regions.map((each) => byId.get(each.id) ?? "");
      },
      firstNumber: () =>
        1 + held.slice(0, held.indexOf(thing)).reduce((count, other) => count + other.regions.length, 0),
      add: (region) => changeMentions(() => thing.regions.push({ id: nextId++, region })),
      change: (index, region) =>
        changeMentions(() => {
          thing.regions[index] = { id: thing.regions[index].id, region };
        }),
      remove: (index) => changeMentions(() => thing.regions.splice(index, 1)),
    };
  }

  // Each picture's address, for its chip and the `@` list's look at it.
  const pictureUrl = (thing: Held) =>
    thing.kind === "entry"
      ? entryPictureUrl(thing.path)
      : thing.kind === "kept"
        ? chatImageUrl(thing.thread, thing.name)
        : (thing.url ?? "");

  attachMentionSuggestions(
    input,
    (): MentionOffer[] => {
      const { sandbox, agent } = policy();
      if (sandbox && !agent) return [];
      const byId = mentionsById();
      return held.flatMap((thing) => {
        const image = byId.get(thing.id);
        if (image === undefined) return [];
        const offer = { url: pictureUrl(thing), name: nameOf(thing) };
        const regions = thing.regions.map((each) => ({
          ...offer,
          mention: byId.get(each.id) ?? "",
          box: each.region.box,
        }));
        return [{ ...offer, mention: image }, ...regions];
      });
    },
    anchor,
  );

  function say(text: string, library?: LibraryRow): void {
    note.replaceChildren(el("span", "", text));
    if (library) note.append(libraryPropertiesButton(() => open.library(library)));
    note.hidden = text === "";
  }

  function refusal(thing: Held): string | undefined {
    if (thing.kind === "kept" && thing.thread !== showing())
      return "An image from another thread goes in once it's saved to a folder.";
    const { agent, sandbox } = policy();
    if (agent) {
      if (thing.kind === "entry" && isLibraryPath(thing.path))
        return "A sandbox thread can't attach a library picture.";
      if (!isPictureAttachment(asMentioned(thing))) return `${agent} accepts only images as attachments.`;
    } else if (sandbox) return "The review sandbox accepts text only.";
    return undefined;
  }

  function draw(): void {
    const byId = mentionsById();
    row.replaceChildren(
      ...held.map((thing) => {
        const remove = () => {
          if (input.disabled || !held.includes(thing)) return;
          changeMentions(() => held.splice(held.indexOf(thing), 1));
          if (thing.kind === "desktop" && thing.url) URL.revokeObjectURL(thing.url);
          input.focus();
        };
        const box = regionCount(heldChip(thing, byId.get(thing.id), remove), thing.regions.length);
        const button = iconButton("chat-attached-remove", `Remove ${nameOf(thing)}`);
        button.addEventListener("click", remove);
        box.append(button);
        return box;
      }),
    );
    row.hidden = held.length === 0;
  }

  const nameOf = (thing: Held) =>
    thing.kind === "entry" ? basenameOf(thing.path) : thing.kind === "desktop" ? thing.file.name : thing.name;

  // The pictures still on this computer, in the order their chips show.
  function localPictures(): { thing: Held; picture: LocalPicture }[] {
    return held.flatMap((thing) =>
      thing.kind === "desktop" && thing.url ? [{ thing, picture: { name: thing.file.name, url: thing.url } }] : [],
    );
  }

  // A thing's chip, `mention` a picture's.
  function heldChip(thing: Held, mention: string | undefined, remove: () => void): HTMLElement {
    if (thing.kind === "entry") {
      const opens = { entry: (path: string) => open.entry(path, editingOf(thing)), menu: open.menu };
      return entryChip(thing.path, thing.folder, mention, opens, remove);
    }
    if (mention === undefined) {
      const name = nameOf(thing);
      return chip("chat-attached-file", fileIcon(name), el("span", "chat-attached-name", name));
    }
    const { box } = pictureChip(pictureUrl(thing), mention, nameOf(thing));
    if (thing.kind === "kept") {
      const ref = { thread: thing.thread, name: thing.name };
      return opening(box, () => open.chatImage(ref, editingOf(thing)));
    }
    return opening(box, () => {
      const pictures = localPictures();
      open.pictures(
        pictures.map((each) => each.picture),
        pictures.findIndex((each) => each.thing === thing),
        (index) => {
          const shown = pictures[index]?.thing;
          return shown && editingOf(shown);
        },
      );
    });
  }

  // False once the turn holds as many things as it carries.
  function add(thing: Held): boolean {
    const refused = refusal(thing);
    if (refused) {
      say(refused);
      return true;
    }
    if (held.length >= CHAT_ATTACHMENTS_MAX) {
      say(`A message carries at most ${CHAT_ATTACHMENTS_MAX} things.`);
      return false;
    }
    const same = (other: Held) =>
      (thing.kind === "entry" && other.kind === "entry" && other.path === thing.path) ||
      (thing.kind === "kept" && other.kind === "kept" && other.name === thing.name);
    if (!held.some(same)) {
      if (thing.kind === "desktop" && rasterImageMediaTypeForPath(thing.file.name))
        thing.url = URL.createObjectURL(thing.file);
      held.push(thing);
    }
    return true;
  }

  function addFiles(files: readonly File[]): void {
    const refusals: string[] = [];
    for (const file of files) {
      const refused = fileRefusal(file);
      if (refused) {
        refusals.push(refused);
        continue;
      }
      if (!add({ kind: "desktop", id: nextId++, file, regions: [] })) break;
    }
    if (refusals.length > 0) say(refusals.join(" "));
    draw();
  }

  // A drop the composer takes: an entry, a thread's image, or files from the
  // desktop. Anything else, plain text dragged in, falls through to the
  // prompt.
  const takes = (event: DragEvent) => carriesEntries(event) || carriesChatImage(event) || carriesDesktopFiles(event);

  form.addEventListener("dragover", (event) => {
    if (!takes(event)) return;
    // The effect stays the drag's own, but for the desktop's: a tree row
    // allows a move alone, and any other would refuse the drop.
    event.preventDefault();
    if (carriesDesktopFiles(event) && event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    form.classList.add("drag-over");
  });
  form.addEventListener("dragleave", (event) => {
    if (!form.contains(event.relatedTarget as Node | null)) form.classList.remove("drag-over");
  });
  form.addEventListener("drop", (event) => {
    form.classList.remove("drag-over");
    if (!takes(event)) return;
    // Kept from the prompt too, which would take a path as text.
    event.preventDefault();
    if (input.disabled) return;
    say("");
    const files = desktopFiles(event);
    if (files.length > 0) return addFiles(files);
    const ours = droppedChatImage(event);
    if (ours) {
      add({ kind: "kept", id: nextId++, thread: ours.thread, name: ours.name, regions: [] });
      return draw();
    }
    if ((event.dataTransfer?.types ?? []).includes(SELECTION_DRAG_TYPE)) {
      return say("Drag the files in one at a time.");
    }
    const dragged = readDraggedPath(event);
    if (!dragged) return;
    const path = formatRootedPath(dragged);
    const folder = event.dataTransfer?.getData(DRAGGED_ENTRY_TYPE) === "directory";
    const refused = entryRefusal(path, folder);
    if (refused) return say(refused.text, refused.library);
    add({ kind: "entry", id: nextId++, path, folder, regions: [] });
    draw();
  });

  // A picture pasted, as a screenshot is, goes in as a file; text pastes as
  // text.
  input.addEventListener("paste", (event) => {
    const files = Array.from(event.clipboardData?.files ?? []);
    if (files.length === 0 || event.clipboardData?.types.includes("text/plain")) return;
    event.preventDefault();
    if (input.disabled) return;
    say("");
    addFiles(files.map((file) => (file.name ? file : new File([file], pastedName(file), { type: file.type }))));
  });

  input.addEventListener("input", () => say(""));

  return {
    empty: () => held.length === 0,
    canSend(text) {
      for (const thing of held) {
        const refused = refusal(thing);
        if (refused) {
          say(`${refused} Remove attachments that can't be sent.`);
          return false;
        }
      }
      if (held.length && policy().agent && isAgentCommand(text)) {
        say("Remove the images before sending an agent command.");
        return false;
      }
      return true;
    },
    async agentImages(turn, signal) {
      const images: AgentChatImage[] = [];
      let total = 0;
      for (const [at, thing] of held.entries()) {
        signal.throwIfAborted();
        if (thing.kind === "entry") {
          const refused = entryRefusal(thing.path, thing.folder);
          if (refused) throw new Error(refused.text);
        }
        const picture =
          thing.kind === "desktop"
            ? thing.file
            : await fetchAgentPicture(
                turn,
                thing.kind === "entry" ? { path: thing.path } : { file: thing.name },
                signal,
              );
        signal.throwIfAborted();
        let name = uploadedFileName(nameOf(thing));
        if (isCanvasFile(name)) name = `${splitDocumentName(name).stem}.png`;
        else if (picture.type === "image/webp" && rasterImageMediaTypeForPath(name) === "image/avif")
          name = `${splitDocumentName(name).stem}.webp`;
        const refused = fileRefusal({ name, size: picture.size });
        if (refused) throw new Error(refused);
        total += picture.size;
        if (total > CHAT_TURN_IMAGE_MAX_BYTES)
          throw new Error(`Attach at most ${CHAT_TURN_IMAGE_MAX_BYTES / (1024 * 1024)} MB of images per prompt.`);
        const data = await imageData(picture);
        if (held[at] !== thing) throw new Error("Attachments changed during upload.");
        const regions = thing.regions.map((each) => each.region);
        images.push({ name, data, ...(regions.length && { regions }) });
      }
      return images;
    },
    // A file that went up turns into one the thread keeps, so sending again
    // after a later one fails doesn't keep it twice.
    async sendWith(thread) {
      const attached: ChatAttachment[] = [];
      try {
        for (const [at, thing] of held.entries()) {
          const regions = thing.regions.map((each) => each.region);
          const selected = regions.length > 0 ? { regions } : {};
          if (thing.kind === "entry")
            attached.push({ path: thing.path, ...(thing.folder && { folder: true as const }), ...selected });
          else if (thing.kind === "kept") attached.push({ file: thing.name, ...selected });
          else {
            const name = await postChatFile(thread, thing.file);
            if (held[at] !== thing) throw new Error("Attachments changed during upload.");
            if (thing.url) URL.revokeObjectURL(thing.url);
            held[at] = { kind: "kept", id: thing.id, thread, name, regions: thing.regions };
            attached.push({ file: name, ...selected });
          }
        }
      } catch (error) {
        draw();
        throw error;
      }
      return attached;
    },
    clear() {
      for (const thing of held) if (thing.kind === "desktop" && thing.url) URL.revokeObjectURL(thing.url);
      held.length = 0;
      say("");
      draw();
    },
    say,
  };
}

// A pasted picture comes with no name of its own, or a generic one.
function pastedName(file: File): string {
  const extension = file.type === "image/jpeg" ? "jpg" : (file.type.split("/")[1] ?? "png");
  return `Pasted image.${extension}`;
}
