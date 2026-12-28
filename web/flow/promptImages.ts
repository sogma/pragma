// A Prompt's own images on its card and in App mode (docs/flow-nodes.md,
// prompt): the thumbnails above its text, each of their mentions drawn as
// its picture, and a tree drop onto the text that adds one. On its card, also
// the media a prompt wired into it brought.
import {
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
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { PreviewedPrompt, PromptValue } from "../../src/protocol/flowExecutors.ts";
import {
  IMAGE_REFERENCE_SLOTS,
  IMAGE_REFERENCES_MAX,
  PROMPT_IMAGES_KEY,
  promptImagePaths,
} from "../../src/protocol/flowNodes.ts";
import type { Media } from "../../src/protocol/mediaValue.ts";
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
import { readUrl } from "./imageUrl.ts";
import { pictureElement } from "./livePictures.ts";
import { createMediaThumb } from "./mediaThumb.ts";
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
}

export interface PromptImages {
  // The thumbnails, each numbered as its mention is, in a run's order: a
  // wired prompt's images, then the Prompt's own.
  strip: HTMLElement;
  // For the Prompt's text editor: mentions drawn as pictures, and the drop.
  editor: Extension;
  // Shows the media the wired prompt brought. Its text is receivedPrompt.ts's.
  showReceived(prompt: PromptValue | undefined): void;
  dispose(): void;
}

// What the editor knows of each image: where it is, and its picture once
// read.
interface HeldImage {
  clip?: "video" | "audio";
  path?: string;
  picture?: string | Media;
  missing?: string;
  // Opens the image's preview, as its thumbnail does; absent where none can.
  open?: () => void;
}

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
      other.image.path === this.image.path &&
      other.image.picture === this.image.picture &&
      other.image.missing === this.image.missing
    );
  }

  toDOM(): HTMLElement {
    const { missing, path = "" } = this.image;
    return chipOf(`@${IMAGE_REFERENCE_SLOTS.portId(this.pin)}`, this.image, missing ?? path);
  }
}

// One file drawn where its text names it: its picture and the mention as
// written. Its file's name would hide which thumbnail, or which line of a
// prompt's list of its files, the text means. Hover gives the path.
//
// A click opens its preview, so in an editor the cursor goes by the words
// either side; a press is kept from moving it.
function chipOf(mention: string, image: HeldImage, tooltip: string): HTMLElement {
  const chip = document.createElement("span");
  chip.className = "flow-prompt-chip";
  chip.classList.toggle("missing", image.missing !== undefined);
  chip.dataset.tooltip = tooltip;
  if (image.clip) chip.dataset.clip = image.clip;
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
  name.textContent = mention;
  chip.appendChild(name);
  return chip;
}

// A media mention of a prompt a run made, and the file drawn in its place.
interface PromptChip {
  start: number;
  end: number;
  draw(): HTMLElement;
}

// A run's path as the tree spells it, which has no leading slash.
const treePath = (path: string): string => path.replace(/^\//, "");

// Where a file a run's prompt carries came from, its path under it.
function originOf(kind: string, { path = "", note, pin }: { path?: string; note?: string; pin?: number }): string {
  if (note) return `From context, in ${basenameOf(note)}\n${path}`;
  if (pin !== undefined) return [`Wired into ${kind}_${pin}`, path].filter(Boolean).join("\n");
  return path && `From the prompt\n${path}`;
}

// A prompt's media mentions in text order, each drawn as the file it names.
// One that names none stays as written. A clip stays on the host until
// previewed.
function promptChips(prompt: PreviewedPrompt, open?: (path: string) => void): PromptChip[] {
  const opens = (path: string | undefined) => (open && path ? () => open(treePath(path)) : undefined);
  return mediaMentions(prompt.text).flatMap(({ start, end, pin, kind }): PromptChip[] => {
    const mention = prompt.text.slice(start, end);
    if (kind !== "image") {
      const clip = (kind === "video" ? prompt.videos : prompt.audio)?.[pin - 1];
      if (!clip) return [];
      const held = { clip: kind, open: opens(clip.path) };
      return [{ start, end, draw: () => chipOf(mention, held, originOf(kind, clip)) }];
    }
    const image = prompt.images[pin - 1];
    if (!image) return [];
    const held = { picture: image, open: opens(image.path) };
    return [{ start, end, draw: () => chipOf(mention, held, originOf(kind, image)) }];
  });
}

type ThumbDeps = Pick<PromptImagesDeps, "openChipMenu" | "previewResult">;

// One thumbnail. Its hover opens with the mention, since each kind counts
// from 1 and the number alone doesn't say which is meant. A received image
// with no file, such as one just generated, offers no preview and no menu.
function thumbnail(held: HeldImage, index: number, deps: ThumbDeps, menu: { remove?: () => void } = {}): HTMLElement {
  const { path, picture, missing, clip: kind = "image" } = held;
  const { previewResult } = deps;
  const thumb = createMediaThumb({
    kind,
    index,
    picture,
    missing: missing !== undefined,
    name: path && promptImageName(path),
    open: path !== undefined && previewResult ? () => previewResult(path) : undefined,
  });
  thumb.dataset.tooltip = [`@${kind}_${index}`, missing ?? path].filter(Boolean).join("\n");
  if (path !== undefined && deps.openChipMenu) {
    thumb.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      event.stopPropagation();
      deps.openChipMenu?.(event.clientX, event.clientY, { file: path, ...menu });
    });
  }
  return thumb;
}

/** The media a prompt brought, each kind numbered as its mentions are. A gap
 * draws nothing and keeps its number. */
export function receivedThumbs({ images, videos = [], audio = [] }: PreviewedPrompt, deps: ThumbDeps) {
  const clips = (clip: "video" | "audio", files: readonly ({ path: string } | undefined)[]) =>
    files.flatMap((file, index) => (file ? [thumbnail({ clip, path: treePath(file.path) }, index + 1, deps)] : []));
  return {
    images: images.flatMap((image, index) => {
      if (!image) return [];
      const { path } = image;
      return [thumbnail({ path: path ? treePath(path) : undefined, picture: image }, index + 1, deps)];
    }),
    clips: [...clips("video", videos), ...clips("audio", audio)],
  };
}

/** A prompt's text with its chips, for a box that only shows it. */
export function renderPromptText(prompt: PreviewedPrompt, open?: (path: string) => void): Node[] {
  const nodes: Node[] = [];
  let from = 0;
  for (const { start, end, draw } of promptChips(prompt, open)) {
    if (start > from) nodes.push(document.createTextNode(prompt.text.slice(from, start)));
    nodes.push(draw());
    from = end;
  }
  if (from < prompt.text.length) nodes.push(document.createTextNode(prompt.text.slice(from)));
  return nodes;
}

// A picture once read, else the image glyph in its place.
function pictureOf(image: Pick<HeldImage, "picture" | "clip">): HTMLElement {
  const glyph = document.createElement("span");
  glyph.className = "flow-prompt-picture-glyph";
  if (image.clip) glyph.dataset.clip = image.clip;
  if (!image.picture) return glyph;
  // Its file may be gone since the run that read it.
  const shown = pictureElement(image.picture, () => shown.replaceWith(glyph));
  shown.draggable = false;
  return shown;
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
      ...read.get(path),
      path: shown(path),
      open: deps.previewResult ? () => deps.previewResult?.(shown(path)) : undefined,
    }));

  function render(): void {
    const own = heldImages();
    const brought = receivedThumbs(received ?? { text: "", images: [] }, deps);
    const before = received?.images.length ?? 0;
    strip.replaceChildren(
      ...brought.images,
      ...own.map((held, index) => thumbnail(held, before + index + 1, deps, { remove: () => remove(index + 1) })),
      ...brought.clips,
    );
    view?.dispatch({ effects: setHeld.of(own) });
  }

  function showReceived(prompt: PromptValue | undefined): void {
    if (!prompt && !received) return;
    received = prompt;
    render();
    deps.changed?.();
  }

  // Through the grant a run asks for, so a drop's Allow is the run's too.
  async function load(path: string, consented = false): Promise<void> {
    if (!rasterImageMediaTypeForPath(path)) {
      read.set(path, { missing: notARasterImage(path) });
      reportMissing();
      render();
      return;
    }
    if (!(await deps.ensureCapability({ type: "readFile", path }, consented)) || disposed) return;
    try {
      const result = await deps.read(path);
      if (result?.kind !== "image") return;
      read.set(path, { picture: readUrl(shown(path), result) });
    } catch (error) {
      if (!isMissingFile(error)) return;
      read.set(path, { missing: error.message });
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
    dispose: () => {
      disposed = true;
    },
  };
}
