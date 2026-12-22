// A Prompt's own images on its card and in App mode (docs/flow-nodes.md,
// prompt): the thumbnails above its text, each of their mentions drawn as
// its picture, and a tree drop onto the text that adds one. On its card, also
// what the prompt wired into it brought.
import {
  Compartment,
  type EditorState,
  type Extension,
  RangeSetBuilder,
  StateEffect,
  StateField,
  Transaction,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  dropCursor,
  EditorView,
  placeholder,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { PromptClip, PromptValue } from "../../src/protocol/flowExecutors.ts";
import {
  IMAGE_REFERENCE_SLOTS,
  IMAGE_REFERENCES_MAX,
  PROMPT_IMAGES_KEY,
  promptImagePaths,
} from "../../src/protocol/flowNodes.ts";
import { promptImageName, withoutPromptImage } from "../../src/protocol/promptImages.ts";
import { mediaMentions, referenceMentions } from "../../src/protocol/referenceMentions.ts";
import { basenameOf } from "../../src/protocol/rootedPath.ts";
import {
  type FlowCapabilityDeclaration,
  type FlowNodeInstance,
  notARasterImage,
  rasterImageMediaTypeForPath,
} from "../../src/protocol/types.ts";
import type { FlowReadResult } from "../core/apiClient.ts";
import { draggedPathInFlight, isEntryDrop, readDraggedPath } from "../core/paths.ts";
import type { ChipTarget } from "../lib/fileChip.ts";
import { flowStoredPath, flowTreePath } from "./flowPaths.ts";
import { isMissingFile } from "./pickers.ts";
import { spacedAt } from "./textDrop.ts";

export interface PromptImagesDeps {
  flowPath(): string;
  persistGraph(): void;
  saveGraphNow(): Promise<boolean>;
  ensureCapability(capability: FlowCapabilityDeclaration, consented?: boolean): Promise<boolean>;
  read(path: string): Promise<FlowReadResult | undefined>;
  // App mode passes none: its thumbnails offer nothing.
  openChipMenu?(clientX: number, clientY: number, target: ChipTarget): void;
  previewResult?(path: string): void;
  // The list changed: the card shows or hides its prompt output.
  changed?(): void;
  // A drop it won't take, said where the card says a run's failure.
  refuse?(message: string): void;
  // An image found gone, in the run's words, or found again.
  fileMissing?(message: string | undefined): void;
  // What the empty text box says until it has a received text to show.
  hint?: string;
}

export interface PromptImages {
  // The thumbnails, one per image in list order, captioned with its mention.
  strip: HTMLElement;
  // For the Prompt's text editor: mentions drawn as pictures, and the drop.
  editor: Extension;
  // Shows what the wired prompt brought: its media after the Prompt's own,
  // which typed text doesn't replace, and its text while the box is empty.
  // Never written to the node: typed text wins over what is wired in, so a
  // text filled in here would stand for every later run's.
  showReceived(prompt: PromptValue | undefined): void;
  hasReceived(): boolean;
  dispose(): void;
}

// What the editor knows of each image: its name and where it is, and its
// picture once read.
interface HeldImage {
  name: string;
  clip?: "video" | "audio";
  path?: string;
  src?: string;
  missing?: string;
  // Opens the image's preview, as its thumbnail does; absent where none can.
  open?: () => void;
}

// A chip shows the start of an image's name, the part a user or a model
// wrote; a generated file's name ends in an id. Hover gives the whole path.
const CHIP_NAME_MAX = 16;
const chipName = (name: string): string => (name.length > CHIP_NAME_MAX ? `${name.slice(0, CHIP_NAME_MAX)}…` : name);

const setHeld = StateEffect.define<readonly HeldImage[]>();

const heldField = StateField.define<readonly HeldImage[]>({
  create: () => [],
  update: (held, transaction) => {
    for (const effect of transaction.effects) if (effect.is(setHeld)) return effect.value;
    return held;
  },
});

/** How many images the editor's Prompt holds: their mentions are drawn as
 * pictures, never marked as a Generate node's pins. */
export function heldImageCount(state: EditorState): number {
  return state.field(heldField, false)?.length ?? 0;
}

class ImageChip extends WidgetType {
  constructor(
    readonly pin: number,
    readonly image: HeldImage,
  ) {
    super();
  }

  eq(other: ImageChip): boolean {
    return (
      other.pin === this.pin &&
      other.image.name === this.image.name &&
      other.image.path === this.image.path &&
      other.image.src === this.image.src &&
      other.image.missing === this.image.missing
    );
  }

  toDOM(): HTMLElement {
    const mention = `@${IMAGE_REFERENCE_SLOTS.portId(this.pin)}`;
    return chipOf(this.image, this.image.missing ?? (this.image.path ? `${mention}\n${this.image.path}` : mention));
  }
}

// One image drawn where its text names it: its picture and its name. A
// click opens its preview, so in an editor the cursor goes by the words
// either side; a press is kept from moving it.
function chipOf(image: HeldImage, tooltip: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "flow-prompt-chip";
  chip.classList.toggle("missing", image.missing !== undefined);
  chip.dataset.tooltip = tooltip;
  const { open } = image;
  if (open) {
    chip.classList.add("is-previewable");
    chip.addEventListener("mousedown", (event) => event.preventDefault());
    chip.addEventListener("click", (event) => {
      event.preventDefault();
      open();
    });
  }
  chip.appendChild(pictureOf(image));
  const name = document.createElement("span");
  name.className = "flow-prompt-chip-name";
  name.textContent = chipName(image.name);
  chip.appendChild(name);
  return chip;
}

/** Render mentions in text order. A file stays on the host until previewed. */
export function renderPromptText(prompt: PromptValue, open?: (path: string) => void): Node[] {
  const nodes: Node[] = [];
  let from = 0;
  for (const { start, end, pin, kind } of mediaMentions(prompt.text)) {
    if (kind !== "image") {
      const clip = (kind === "video" ? prompt.videos : prompt.audio)?.[pin - 1];
      if (!clip) continue;
      if (start > from) nodes.push(document.createTextNode(prompt.text.slice(from, start)));
      nodes.push(
        chipOf(
          {
            clip: kind,
            name: promptImageName(clip.path),
            open: open && (() => open(clip.path)),
          },
          `@${kind}_${pin}${clip.note ? ` · ${basenameOf(clip.note)}` : ""}\n${clip.path}`,
        ),
      );
      from = end;
      continue;
    }
    const image = prompt.images[pin - 1];
    if (!image) continue;
    if (start > from) nodes.push(document.createTextNode(prompt.text.slice(from, start)));
    const wiredInto = image.pin === undefined ? undefined : IMAGE_REFERENCE_SLOTS.portId(image.pin);
    const name = image.path ? promptImageName(image.path) : (wiredInto ?? IMAGE_REFERENCE_SLOTS.portId(pin));
    const origin = image.note
      ? `From context, in ${basenameOf(image.note)}\n${image.path ?? ""}`
      : image.path
        ? `From the prompt\n${image.path}`
        : wiredInto
          ? `Wired into ${wiredInto}`
          : "";
    const { path } = image;
    const opens = open && path ? () => open(path) : undefined;
    nodes.push(chipOf({ name, src: `data:${image.mediaType};base64,${image.data}`, open: opens }, origin));
    from = end;
  }
  if (from < prompt.text.length) nodes.push(document.createTextNode(prompt.text.slice(from)));
  return nodes;
}

// A received path as the tree spells it, which has no leading slash.
const receivedPath = (path: string): string => path.replace(/^\//, "");

// The text a wired prompt brought, where an empty box shows its hint, so it
// gives way to the first character typed and is back once the box is empty.
function receivedText(prompt: PromptValue, open?: (path: string) => void): Extension {
  return [
    placeholder(() => {
      const text = document.createElement("span");
      text.className = "flow-prompt-received";
      text.append(...renderPromptText(prompt, open));
      return text;
    }),
    EditorView.contentAttributes.of({ "aria-placeholder": prompt.text }),
  ];
}

// A picture once read, else the image glyph in its place.
function pictureOf(image: HeldImage): HTMLElement {
  if (!image.src) {
    const glyph = document.createElement("span");
    glyph.className = "flow-prompt-picture-glyph";
    if (image.clip) glyph.dataset.clip = image.clip;
    return glyph;
  }
  const img = document.createElement("img");
  img.alt = "";
  img.src = image.src;
  img.draggable = false;
  return img;
}

function chipDecorations(view: EditorView): DecorationSet {
  const held = view.state.field(heldField, false) ?? [];
  const builder = new RangeSetBuilder<Decoration>();
  if (!held.length) return builder.finish();
  for (const { from, to } of view.visibleRanges) {
    const text = view.state.doc.sliceString(from, to);
    for (const { start, end, pin } of referenceMentions(text, "image")) {
      const image = held[pin - 1];
      if (image) builder.add(from + start, from + end, Decoration.replace({ widget: new ImageChip(pin, image) }));
    }
  }
  return builder.finish();
}

const chipPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = chipDecorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.startState.field(heldField, false) !== update.state.field(heldField, false)
      ) {
        this.decorations = chipDecorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

// A mention drawn as its picture is one thing to the caret: it steps over it
// and a delete takes it whole.
const atomicChips = EditorView.atomicRanges.of((view) => view.plugin(chipPlugin)?.decorations ?? Decoration.none);

export function createPromptImages(node: FlowNodeInstance, deps: PromptImagesDeps): PromptImages {
  const strip = document.createElement("div");
  strip.className = "flow-prompt-images nodrag";
  // Pictures by stored path, read once: a drop or a removal draws again.
  const read = new Map<string, HeldImage>();
  let view: EditorView | undefined;
  let received: PromptValue | undefined;
  const emptyBox = new Compartment();
  let disposed = false;
  // Takes back only a message it handed on: the card shows it in the line a
  // run's failure takes, and a run's own failure stays until the next run.
  let reportedMissing = false;
  function reportMissing(): void {
    const message = promptImagePaths(node.config)
      .map((path) => read.get(path)?.missing)
      .find((each) => each !== undefined);
    if (message === undefined && !reportedMissing) return;
    reportedMissing = message !== undefined;
    deps.fileMissing?.(message);
  }

  const shown = (stored: string): string => flowTreePath(deps.flowPath(), stored);
  const heldImages = (): HeldImage[] =>
    promptImagePaths(node.config).map((path) => ({
      ...(read.get(path) ?? { name: promptImageName(path) }),
      path: shown(path),
      open: deps.previewResult ? () => deps.previewResult?.(shown(path)) : undefined,
    }));

  // One thumbnail, captioned as a typed text mentions it. A received image
  // with no file, such as one just generated, offers no preview and no menu.
  function thumbnail(held: HeldImage, name: string, menu: { remove?: () => void } = {}): HTMLElement {
    const { path } = held;
    const figure = document.createElement("figure");
    figure.className = "flow-prompt-image";
    figure.classList.toggle("missing", held.missing !== undefined);
    figure.dataset.tooltip = held.missing ?? path ?? held.name;
    figure.appendChild(pictureOf(held));
    const caption = document.createElement("figcaption");
    caption.textContent = name;
    figure.appendChild(caption);
    if (path === undefined) return figure;
    if (deps.previewResult) {
      figure.classList.add("is-previewable");
      figure.addEventListener("click", () => deps.previewResult?.(path));
    }
    if (deps.openChipMenu) {
      figure.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        event.stopPropagation();
        deps.openChipMenu?.(event.clientX, event.clientY, { file: path, ...menu });
      });
    }
    return figure;
  }

  function receivedThumbnails(own: number): HTMLElement[] {
    if (!received) return [];
    const { images, videos = [], audio = [] } = received;
    const clips = (kind: "video" | "audio", list: readonly PromptClip[]) =>
      list.map(({ path }, index) =>
        thumbnail({ clip: kind, name: promptImageName(path), path: receivedPath(path) }, `${kind}_${index + 1}`),
      );
    return [
      ...images.map(({ path, mediaType, data }, index) => {
        const name = IMAGE_REFERENCE_SLOTS.portId(own + index + 1);
        const src = `data:${mediaType};base64,${data}`;
        return thumbnail(path ? { name: promptImageName(path), path: receivedPath(path), src } : { name, src }, name);
      }),
      ...clips("video", videos),
      ...clips("audio", audio),
    ];
  }

  function render(): void {
    const own = heldImages();
    strip.replaceChildren(
      ...own.map((held, index) =>
        thumbnail(held, IMAGE_REFERENCE_SLOTS.portId(index + 1), { remove: () => remove(index + 1) }),
      ),
      ...receivedThumbnails(own.length),
    );
    view?.dispatch({ effects: setHeld.of(own) });
  }

  const emptyBoxShows = (): Extension => {
    if (!received?.text.trim()) return deps.hint ? placeholder(deps.hint) : [];
    return receivedText(received, deps.previewResult && ((path) => deps.previewResult?.(receivedPath(path))));
  };

  function showReceived(prompt: PromptValue | undefined): void {
    if (!prompt && !received) return;
    received = prompt;
    view?.dispatch({ effects: emptyBox.reconfigure(emptyBoxShows()) });
    render();
    deps.changed?.();
  }

  // Through the grant a run asks for, so a drop's Allow is the run's too.
  async function load(path: string, consented = false): Promise<void> {
    if (!rasterImageMediaTypeForPath(path)) {
      read.set(path, { name: promptImageName(path), missing: notARasterImage(path) });
      reportMissing();
      render();
      return;
    }
    if (!(await deps.ensureCapability({ type: "readFile", path }, consented)) || disposed) return;
    try {
      const result = await deps.read(path);
      if (result?.kind !== "image") return;
      read.set(path, { name: promptImageName(path), src: `data:${result.mediaType};base64,${result.data}` });
    } catch (error) {
      if (!isMissingFile(error)) return;
      read.set(path, { name: promptImageName(path), missing: error.message });
    }
    if (disposed) return;
    reportMissing();
    render();
  }

  function setPaths(paths: string[]): void {
    if (paths.length) node.config[PROMPT_IMAGES_KEY] = paths;
    else delete node.config[PROMPT_IMAGES_KEY];
  }

  // Its mentions go with it and later ones step down, kept out of the text's
  // undo, which would bring back a mention its list no longer holds.
  function remove(pin: number): void {
    const paths = promptImagePaths(node.config);
    paths.splice(pin - 1, 1);
    setPaths(paths);
    const text = view ? view.state.doc.toString() : typeof node.config.text === "string" ? node.config.text : "";
    const next = withoutPromptImage(text, pin);
    if (view && next !== text) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: next },
        annotations: Transaction.addToHistory.of(false),
      });
    } else {
      node.config.text = next;
    }
    render();
    reportMissing();
    deps.changed?.();
    deps.persistGraph();
  }

  // A raster image dragged from a tree: written where it lands as its
  // mention, the one it has if the Prompt holds it already.
  function drop(event: DragEvent, editor: EditorView): boolean {
    const dragged = readDraggedPath(event);
    if (!dragged || !rasterImageMediaTypeForPath(dragged.path)) return false;
    event.preventDefault();
    const consented = isEntryDrop(event);
    const stored = flowStoredPath(deps.flowPath(), dragged);
    const paths = promptImagePaths(node.config);
    let pin = paths.findIndex((path) => shown(path) === shown(stored)) + 1;
    if (!pin) {
      if (paths.length >= IMAGE_REFERENCES_MAX) {
        deps.refuse?.(`A Prompt holds at most ${IMAGE_REFERENCES_MAX} images`);
        return true;
      }
      setPaths([...paths, stored]);
      pin = paths.length + 1;
    }
    const at = editor.posAtCoords({ x: event.clientX, y: event.clientY }) ?? editor.state.selection.main.head;
    const insert = spacedAt(editor.state, at, `@${IMAGE_REFERENCE_SLOTS.portId(pin)}`);
    editor.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length } });
    editor.focus();
    render();
    deps.changed?.();
    deps.persistGraph();
    void (async () => {
      // Recording the grant needs the graph on disk to ask for it already.
      if (await deps.saveGraphNow()) await load(stored, consented);
    })();
    return true;
  }

  const editor: Extension = [
    heldField.init(heldImages),
    emptyBox.of(emptyBoxShows()),
    chipPlugin,
    atomicChips,
    dropCursor(),
    ViewPlugin.define((editorView) => {
      view = editorView;
      return {
        destroy: () => {
          if (view === editorView) view = undefined;
        },
      };
    }),
    EditorView.domEventHandlers({
      dragover: (event) => {
        const dragged = draggedPathInFlight();
        if (!dragged || !rasterImageMediaTypeForPath(dragged.path)) return false;
        event.preventDefault();
        return false;
      },
      drop: (event, editorView) => drop(event, editorView),
    }),
  ];

  render();
  for (const path of promptImagePaths(node.config)) void load(path);

  return {
    strip,
    editor,
    showReceived,
    hasReceived: () => received !== undefined,
    dispose: () => {
      disposed = true;
    },
  };
}
