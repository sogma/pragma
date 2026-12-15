// A canvas's tab (docs/protocol.md's "Canvases"): the canvas on a plain
// stage, panned and zoomed as a Flow's graph is, its layers and its size
// settings in the inspector's Layers tab and its facts in Info.
//
// The stage draws the parsed canvas with the file's own stylesheet and each
// layer's derived style, built here, never by mounting the file's bytes, so a
// hostile file runs nothing. Each image comes through the still route, under
// its version, so a replaced image draws anew and the edits stay.
//
// A save patches the file's text, as the format's writer does everywhere. The
// writer reads with an HTML parser, loaded with the first canvas opened.
import type { CanvasFileResponse, CanvasLayerImage } from "../../../src/protocol/api.ts";
import { formatAspectRatio } from "../../../src/protocol/aspectRatio.ts";
import type {
  BlendMode,
  CanvasGroup,
  CanvasImageLayer,
  CanvasLayer,
  ParsedCanvas,
} from "../../../src/protocol/canvasFile.ts";
import { copyName, entryNameKey } from "../../../src/protocol/entryName.ts";
import { basenameOf, dirnameOf, formatRootedPath, parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { imageMediaTypeForPath } from "../../../src/protocol/types.ts";
import {
  type CanvasImagesResponse,
  canvasPictureUrl,
  type FileResponse,
  fetchCanvasImages,
  fetchFile,
  postUploadFile,
  stillFileUrl,
  type Tab,
} from "../../core/apiClient.ts";
import {
  BLEND_GROUPS,
  blendName,
  freshCopy,
  insertAt,
  isWithin,
  type LayerNode,
  type LayerPath,
  layerAtPath,
  layerNodes,
  moveLayer,
  removeAt,
  replaceAt,
  samePath,
} from "../../core/canvasLayerTree.ts";
import { draggedPathInFlight, isEntryDrop, readDraggedPath, stripExtension } from "../../core/paths.ts";
import { pathNames, writePathFrom } from "../../core/spaceTree.ts";
import { appendMetaRow, createInspectorSection, el, formatDimensions, iconButton } from "../../lib/dom.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import { createPanZoom } from "../../lib/panZoom.ts";
import { createPathLabel } from "../../lib/pathLabel.ts";
import { type PickerMenus, wireChoicePicker } from "../../lib/picker.ts";
import { createZoomControls } from "../../lib/zoomControls.ts";
import { exportCanvasPng, type LeftOutLayer } from "../../services/canvasExport.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import { type DialogService, dialogsOver } from "../../services/dialog.ts";
import type { EditorPane, EditorPaneDescriptor, OpenContext, PaneGroup } from "../../services/editorPanes.ts";
import type { MenuRegistry } from "../../services/menus.ts";
import { namesIn, writableRoots } from "../../services/saveFrame.ts";
import type { SaveQueue } from "../../services/saveQueue.ts";
import { lastCanvasSize } from "../../services/settings.ts";
import type { Tabs } from "../../services/tabs.ts";
import { openTreePicker } from "../../services/treePicker.ts";

type CanvasFormat = typeof import("../../../src/protocol/canvasFile.ts");
let formatModule: Promise<CanvasFormat> | undefined;
const loadFormat = () => (formatModule ??= import("../../../src/protocol/canvasFile.ts"));

// A picture needs to zoom far past what a graph does to reach single pixels.
const MIN_ZOOM = 0.02;
const MAX_ZOOM = 32;
const FIT_MARGIN = 32;

// Which of the Layers tab's two sections are open, held across canvases.
const sections = { list: true, settings: true };

// The ratio tiles, each keeping the long edge.
const RATIOS: readonly (readonly [number, number])[] = [
  [1, 1],
  [4, 5],
  [3, 4],
  [2, 3],
  [9, 16],
  [16, 9],
  [4, 3],
  [3, 2],
  [1.91, 1],
  [2.39, 1],
];
const MIN_SIDE = 16;
const MAX_SIDE = 16000;
const MAX_PPI = 2400;
const ANCHOR_ROWS = ["top", "middle", "bottom"];
const ANCHOR_COLUMNS = ["left", "center", "right"];
// How far each group's layers sit in from it in the list.
const INDENT = 14;
// The most a layer is scaled to, each side.
const MAX_LAYER_SIDE = 16000;
// The selected layer's corners, each with the corner across from it, which a
// drag on it holds still.
const CORNERS = [
  { name: "top-left", x: 0, y: 0 },
  { name: "top-right", x: 1, y: 0 },
  { name: "bottom-left", x: 0, y: 1 },
  { name: "bottom-right", x: 1, y: 1 },
] as const;

type LayerChange = Partial<
  Pick<CanvasImageLayer, "name" | "src" | "x" | "y" | "width" | "height" | "opacity" | "blend" | "hidden">
> & {
  isolation?: CanvasGroup["isolation"];
};

const pathKey = (at: LayerPath) => at.join(".");
const parsePath = (key: string): LayerPath => key.split(".").map(Number);

// A group folded in the list carries this mark. An edit's copies spread it
// along with the group, and a commit hands it to the groups it reads back.
const FOLDED = Symbol("folded");
type Foldable = CanvasGroup & { [FOLDED]?: true };
const isFolded = (group: CanvasGroup) => (group as Foldable)[FOLDED] === true;
function setFolded(group: CanvasGroup, folded: boolean): void {
  if (folded) (group as Foldable)[FOLDED] = true;
  else delete (group as Foldable)[FOLDED];
}

// Folds each group in `to` as the group in the same place in `from` is.
function carryFolds(from: readonly CanvasLayer[], to: readonly CanvasLayer[]): void {
  to.forEach((layer, index) => {
    const was = from[index];
    if (layer.kind !== "group" || was?.kind !== "group") return;
    setFolded(layer, isFolded(was));
    carryFolds(was.layers, layer.layers);
  });
}

// The tile whose ratio a size has, allowing for each side's rounding to
// whole pixels.
function tileRatio(width: number, height: number): string | undefined {
  const tile = RATIOS.find(([a, b]) => Math.abs(width / height - a / b) < 0.004);
  return tile && `${tile[0]}:${tile[1]}`;
}

/** The size `width` × `height` prints at, at `ppi`, in centimeters. */
function printSize(width: number, height: number, ppi: number): string {
  const cm = (px: number) => ((px / ppi) * 2.54).toFixed(1).replace(/\.0$/, "");
  return `${cm(width)} × ${cm(height)} cm`;
}

export interface CanvasPaneDeps {
  loadFile(path: string): Promise<FileResponse>;
  fetchImages(path: string, srcs: readonly string[]): Promise<CanvasImagesResponse>;
  noteRevision(path: string, revision: string): void;
  scheduleSave(path: string, content: string): void;
  /** Writes `path`'s pending save now; false while it is still unwritten. */
  flush(path: string): Promise<boolean>;
  dialog(): DialogService;
  contextMenu: PickerMenus;
  openPath(path: string): void;
  /** Opens a picker of the space's images under `anchor`. */
  pickImage(anchor: HTMLElement, label: string, reveal: string, onPick: (path: string) => void): void;
  /** The canvas's flattened picture, for Export. */
  fetchPicture(path: string): Promise<Blob>;
  upload(folder: string, name: string, picture: Blob): Promise<unknown>;
  /** The size the last canvas was given, which a blank one opens at. */
  lastSize: { get(): Size | undefined; set(size: Size): void };
}

export interface CanvasPane extends EditorPane {
  /** Whether a canvas is open and read, read-only or not. */
  isOpen(): boolean;
  /** Whether the open canvas can be changed: open, read, and not read-only. */
  canEdit(): boolean;
  addImage(anchor?: HTMLElement): void;
  /** Wraps the selected layer in a new group, or adds an empty one on top. */
  newGroup(): void;
  exportPng(): Promise<void>;
  /** Shows Canvas settings in the Layers tab, its width field focused. */
  showCanvasSettings(): void;
}

export function isCanvasPane(pane: EditorPane | undefined): pane is CanvasPane {
  return pane?.kind === "canvas";
}

const CHROME = { toolbar: true, readingView: false, statusbar: true, actions: [] } as const;

export interface CanvasPaneWiring {
  saveQueue: Pick<SaveQueue, "noteRevision" | "schedule" | "flush">;
  dialog(): DialogService;
  contextMenu: PickerMenus;
  tabs(): Pick<Tabs, "openSpacePath">;
}

export function canvasPane(
  commands: Pick<CommandRegistry, "register">,
  menus: Pick<MenuRegistry, "register">,
  { saveQueue, dialog, contextMenu, tabs }: CanvasPaneWiring,
): EditorPaneDescriptor {
  const canvasOf = (pane: EditorPane | undefined) => (isCanvasPane(pane) ? pane : undefined);
  commands.register({
    id: "canvas.exportPng",
    label: "Export as PNG…",
    when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
    run: (context) => canvasOf(context.pane)?.exportPng(),
  });
  commands.register({
    id: "canvas.size",
    label: "Canvas size…",
    when: (context) => canvasOf(context.pane)?.isOpen() ?? false,
    run: (context) => canvasOf(context.pane)?.showCanvasSettings(),
  });
  commands.register({
    id: "canvas.addImage",
    label: "Add image…",
    when: (context) => canvasOf(context.pane)?.canEdit() ?? false,
    run: (context) => canvasOf(context.pane)?.addImage(),
  });
  commands.register({
    id: "canvas.newGroup",
    label: "New group",
    when: (context) => canvasOf(context.pane)?.canEdit() ?? false,
    run: (context) => canvasOf(context.pane)?.newGroup(),
  });
  menus.register("editor.toolbar", (context) =>
    context.tab.kind === "canvas"
      ? [
          { command: "canvas.exportPng", group: "canvas-export", glyph: "var(--icon-image)" },
          { command: "canvas.size", group: "canvas-size", glyph: "var(--icon-frame)" },
          { command: "canvas.addImage", group: "canvas-add", glyph: "var(--icon-plus)" },
          { command: "canvas.newGroup", group: "canvas-add", glyph: "var(--icon-folder)" },
        ]
      : [],
  );
  return {
    kind: "canvas",
    chrome: CHROME,
    create: (group) =>
      createCanvasPane(group, {
        noteRevision: saveQueue.noteRevision,
        scheduleSave: (path, content) => saveQueue.schedule(path, content),
        flush: (path) => saveQueue.flush(path),
        dialog,
        contextMenu,
        openPath: (path) => void tabs().openSpacePath(path),
        loadFile: fetchFile,
        fetchImages: fetchCanvasImages,
        pickImage: (anchor, label, reveal, onPick) =>
          openTreePicker({
            anchor,
            picks: "files",
            offers: (path) => imageMediaTypeForPath(path) !== undefined,
            reveal,
            label,
            onPick,
          }),
        fetchPicture,
        upload: postUploadFile,
        lastSize: lastCanvasSize,
      }),
  };
}

async function fetchPicture(path: string): Promise<Blob> {
  const response = await fetch(canvasPictureUrl(path));
  if (!response.ok) throw new Error((await response.text()) || "The canvas couldn't be drawn.");
  return response.blob();
}

interface Size {
  width: number;
  height: number;
}

export function createCanvasPane(
  group: Pick<PaneGroup, "element" | "reportReadout" | "announce" | "rendered" | "showLayers">,
  deps: CanvasPaneDeps,
): CanvasPane {
  let format: CanvasFormat | undefined;
  let path: string | undefined;
  let parsed: ParsedCanvas | undefined;
  let layers: CanvasLayer[] = [];
  let images: Record<string, CanvasLayerImage> = {};
  let selected: LayerPath | undefined;
  // The settings section shows the canvas's own, not a layer's.
  let showingCanvas = false;
  // Canvas settings' ratio lock and anchor, kept as the pane shows another
  // canvas. The anchor is where the layers stay as the size changes, as a
  // share of each side.
  const sizing = { lock: true, anchor: [0.5, 0.5] as [number, number] };
  // A layer's Size fields keep its proportions while this holds.
  let layerLock = true;
  let loads = 0;
  // Each image's size as the browser draws it, its stored orientation
  // applied, by its still's address.
  const sizes = new Map<string, Size>();
  // The elements drawing each still, kept across draws so a redraw never
  // reloads one: a still two layers draw takes an element for each.
  const elements = new Map<string, HTMLImageElement[]>();
  // Each layer's element on the stage, by its path.
  const stageItems = new Map<string, HTMLElement>();

  // ---- The stage ----

  const element = el("div", "editor-canvas");
  const sheet = el("style");
  const stage = el("div", "canvas-stage");
  const viewport = el("div", "canvas-viewport");
  const box = el("ol", "canvas-box");
  box.dataset.role = "layers";
  const outline = el("div", "canvas-selection");
  outline.hidden = true;
  const handles = CORNERS.map((corner) => {
    const handle = el("div", `canvas-handle canvas-handle-${corner.name} nopan`);
    handle.addEventListener("pointerdown", (event) => scaleFrom(corner, event));
    outline.append(handle);
    return handle;
  });
  viewport.append(box, outline);
  stage.append(viewport);
  const hint = el("p", "canvas-hint", "Drop an image here from the space, or add one in the Layers tab.");
  hint.hidden = true;
  const notice = el("div", "canvas-notice inline-warning");
  notice.hidden = true;
  const zoom = createZoomControls({ min: 0.05, max: MAX_ZOOM, logarithmic: true });
  element.append(sheet, stage, hint, notice, zoom.element);

  let view = { x: 0, y: 0, zoom: 1 };
  // Fitted until a gesture moves it: a fitted canvas fits again as the
  // stage or the canvas resizes.
  let fitted = true;
  let fittedView = view;

  function apply(next: typeof view): void {
    view = next;
    viewport.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
    viewport.style.setProperty("--canvas-zoom", String(next.zoom));
    box.classList.toggle("canvas-box-pixels", next.zoom >= 2);
    zoom.show(next.zoom);
  }
  const panZoom = createPanZoom({
    domNode: stage,
    minZoom: MIN_ZOOM,
    maxZoom: MAX_ZOOM,
    viewport: view,
    onPanZoom: apply,
    onPanZoomEnd: (next) => {
      if (next.x !== fittedView.x || next.y !== fittedView.y || next.zoom !== fittedView.zoom) fitted = false;
    },
  });
  apply(view);

  function canvasSize(): Size {
    return { width: parsed?.width ?? 0, height: parsed?.height ?? 0 };
  }

  function fitCanvas(): void {
    const { width, height } = canvasSize();
    const rect = stage.getBoundingClientRect();
    if (!width || !height || !rect.width || !rect.height) return;
    const scale = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Math.min((rect.width - FIT_MARGIN * 2) / width, (rect.height - FIT_MARGIN * 2) / height)),
    );
    const next = { x: (rect.width - width * scale) / 2, y: (rect.height - height * scale) / 2, zoom: scale };
    fitted = true;
    fittedView = next;
    void panZoom.setViewport(next);
    apply(next);
  }
  zoom.connect({
    zoom: (scale) => void panZoom.scaleTo(scale),
    reset: () => void panZoom.scaleTo(1, { duration: 200 }),
    fit: fitCanvas,
  });
  stage.addEventListener("dblclick", () => (fitted ? void panZoom.scaleTo(1, { duration: 200 }) : fitCanvas()));
  const resizes = new ResizeObserver(() => {
    if (fitted) fitCanvas();
  });
  resizes.observe(stage);

  function imageOf(layer: CanvasLayer): CanvasLayerImage | undefined {
    return layer.kind === "group" ? undefined : images[layer.src];
  }

  function stillOf(image: CanvasLayerImage): string {
    return stillFileUrl(image.path, image.version);
  }

  // The element for the `nth` use of a still in one draw.
  function pictureOf(image: CanvasLayerImage, nth: number): HTMLImageElement {
    const url = stillOf(image);
    const held = elements.get(url) ?? [];
    elements.set(url, held);
    const kept = held[nth];
    if (kept) return kept;
    const img = el("img");
    img.alt = "";
    img.draggable = false;
    img.addEventListener("load", () => {
      sizes.set(url, { width: img.naturalWidth, height: img.naturalHeight });
      drawSelection();
      drawSettings();
    });
    img.src = url;
    held.push(img);
    return img;
  }

  // The size its image has of its own: an SVG's as the server reads it, since
  // a browser gives one that sets none a size of its own choosing.
  function ownSize(layer: CanvasLayer): Size | undefined {
    const image = imageOf(layer);
    return image && (image.size ?? sizes.get(stillOf(image)));
  }

  // What Reset, and a new link, set a layer's size to: a vector image's own,
  // which the layer always holds so the file draws it the same in a browser,
  // or none, so a raster image follows its file.
  function startingSize(image: CanvasLayerImage): Pick<CanvasImageLayer, "width" | "height"> {
    return { width: image.size?.width, height: image.size?.height };
  }

  // The size it is drawn at.
  function sizeOf(layer: CanvasLayer): Size | undefined {
    if (layer.kind !== "group" && layer.width !== undefined && layer.height !== undefined) {
      return { width: layer.width, height: layer.height };
    }
    return ownSize(layer);
  }

  // `tree` stands in for the layers while an edit is previewed.
  function drawStage(tree: readonly CanvasLayer[] = layers): void {
    if (!format) return;
    const drawn = format;
    const { width, height } = canvasSize();
    box.setAttribute("style", drawn.listStyle(width, height));
    const stacks = drawn.stackPositions(tree);
    const uses = new Map<string, number>();
    stageItems.clear();
    const items = (list: readonly CanvasLayer[], parent: LayerPath): HTMLElement[] =>
      list.map((layer, index) => {
        const at = [...parent, index];
        // A press on a layer drags it, so the pan leaves it alone.
        const item = el("li", canEdit() ? "nopan" : undefined);
        item.dataset.name = layer.name;
        stageItems.set(pathKey(at), item);
        if (layer.kind === "group") {
          item.dataset.kind = "group";
          const style = drawn.groupStyle(layer, stacks.get(layer));
          if (style) item.setAttribute("style", style);
          const inner = el("ol");
          inner.append(...items(layer.layers, at));
          item.append(inner);
          return item;
        }
        item.setAttribute("style", drawn.layerStyle(layer, stacks.get(layer) ?? 1));
        const image = imageOf(layer);
        if (image) {
          const url = stillOf(image);
          const nth = uses.get(url) ?? 0;
          uses.set(url, nth + 1);
          item.append(sized(pictureOf(image, nth), layer));
        }
        return item;
      });
    box.replaceChildren(...items(tree, []));
    for (const [url, held] of elements) {
      const used = uses.get(url) ?? 0;
      if (used === 0) elements.delete(url);
      else held.length = Math.min(held.length, used);
    }
    hint.hidden = !parsed || parsed.readOnly !== undefined || layers.length > 0;
    drawSelection();
  }

  // The element sized as the file's `<img>` is.
  function sized(img: HTMLImageElement, layer: CanvasImageLayer): HTMLImageElement {
    const size = format?.imageSize(layer);
    for (const side of ["width", "height"] as const) {
      if (size) img.setAttribute(side, size[side]);
      else img.removeAttribute(side);
    }
    return img;
  }

  function selectedLayer(): CanvasLayer | undefined {
    return selected && layerAtPath(layers, selected);
  }

  // The image layers drawn, in groups that are shown too, top first.
  function drawnNodes(): (LayerNode & { layer: CanvasImageLayer })[] {
    const drawn = new Set<CanvasLayer>(format?.drawnImages(layers) ?? []);
    return layerNodes(layers).filter((node): node is LayerNode & { layer: CanvasImageLayer } => drawn.has(node.layer));
  }

  // Every image layer, in groups too, top first.
  function imageNodes(): (LayerNode & { layer: CanvasImageLayer })[] {
    return layerNodes(layers).filter(
      (node): node is LayerNode & { layer: CanvasImageLayer } => node.layer.kind !== "group",
    );
  }

  // Where `layer` is drawn, in canvas pixels: a group's, around every layer
  // it draws. `at` stands in for an image layer's offset while it is dragged.
  function boundsOf(layer: CanvasLayer, at?: { x: number; y: number }): DOMRect | undefined {
    if (layer.hidden) return undefined;
    if (layer.kind !== "group") {
      const size = sizeOf(layer);
      return size && new DOMRect(at?.x ?? layer.x, at?.y ?? layer.y, size.width, size.height);
    }
    const inner = layer.layers.flatMap((each) => boundsOf(each) ?? []);
    if (!inner.length) return undefined;
    const left = Math.min(...inner.map((rect) => rect.left));
    const top = Math.min(...inner.map((rect) => rect.top));
    const right = Math.max(...inner.map((rect) => rect.right));
    const bottom = Math.max(...inner.map((rect) => rect.bottom));
    return new DOMRect(left, top, right - left, bottom - top);
  }

  // `at` stands in for where the selected layer is, and `scaled` for where
  // and how large, while a drag changes them.
  function drawSelection(at?: { x: number; y: number }, scaled?: DOMRect): void {
    const layer = selectedLayer();
    const shown = layer !== undefined && drawnSelection(layer);
    const rect = shown ? (scaled ?? boundsOf(layer, at)) : undefined;
    outline.hidden = !rect;
    if (!rect) return;
    const scalable = layer?.kind !== "group" && canEdit();
    for (const handle of handles) handle.hidden = !scalable;
    Object.assign(outline.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
  }

  // Whether the selected layer is drawn: shown, in groups that are shown.
  function drawnSelection(layer: CanvasLayer): boolean {
    if (!selected) return false;
    for (let depth = 1; depth < selected.length; depth++) {
      if (layerAtPath(layers, selected.slice(0, depth))?.hidden) return false;
    }
    return !layer.hidden;
  }

  // Whether `layer` is drawn at the pointer, in canvas pixels.
  function covers(layer: CanvasImageLayer, event: MouseEvent): boolean {
    const size = sizeOf(layer);
    const rect = box.getBoundingClientRect();
    const x = (event.clientX - rect.left) / view.zoom;
    const y = (event.clientY - rect.top) / view.zoom;
    return size !== undefined && x >= layer.x && y >= layer.y && x < layer.x + size.width && y < layer.y + size.height;
  }

  // The top image layer drawn under the pointer.
  function layerAt(event: MouseEvent): LayerPath | undefined {
    return drawnNodes().find((node) => covers(node.layer, event))?.path;
  }

  // A drag ends in a click, which mustn't select the layer on top.
  let dragEnded = false;
  stage.addEventListener("click", (event) => {
    if (dragEnded) return;
    const at = layerAt(event);
    if (at) select(at);
  });

  // A press on the selected image layer, or else on the top one under the
  // pointer, drags that layer once it has moved a few pixels, drawn as it
  // moves and saved where it stops.
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !canEdit() || !format) return;
    if (!(event.target as Element).closest(".canvas-box li")) return;
    const current = selectedLayer();
    const onSelected =
      selected &&
      current &&
      current.kind !== "group" &&
      drawnNodes().some((node) => node.layer === current) &&
      covers(current, event);
    const at = onSelected ? selected : layerAt(event);
    const layer = at && layerAtPath(layers, at);
    const item = at && stageItems.get(pathKey(at));
    if (!at || !layer || layer.kind === "group" || !item) return;
    const drawn = format;
    const stack = drawn.stackPositions(layers).get(layer) ?? 1;
    const start = { x: event.clientX, y: event.clientY };
    let offset = { x: layer.x, y: layer.y };
    let moving = false;
    const place = (next: typeof offset) => {
      item.setAttribute("style", drawn.layerStyle({ ...layer, ...next }, stack));
      drawSelection(next);
    };
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      if (!moving && Math.hypot(dx, dy) < 4) return;
      if (!moving && !samePath(selected, at)) select(at);
      moving = true;
      offset = { x: layer.x + Math.round(dx / view.zoom), y: layer.y + Math.round(dy / view.zoom) };
      place(offset);
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!moving) return;
      dragEnded = true;
      window.setTimeout(() => {
        dragEnded = false;
      });
      if (keep && (offset.x !== layer.x || offset.y !== layer.y)) changeLayer(at, offset);
      else place(layer);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });

  // A drag on a corner scales the selected layer from the corner across from
  // it, keeping its proportions unless Shift is held. Drawn as it moves,
  // saved where it stops.
  function scaleFrom(corner: (typeof CORNERS)[number], event: PointerEvent): void {
    if (event.button !== 0 || !canEdit() || !format || !selected) return;
    const at = selected;
    const layer = selectedLayer();
    const from = layer && sizeOf(layer);
    const item = stageItems.get(pathKey(at));
    if (!layer || layer.kind === "group" || !from || !item) return;
    event.preventDefault();
    event.stopPropagation();
    const drawn = format;
    const stack = drawn.stackPositions(layers).get(layer) ?? 1;
    const img = item.querySelector("img");
    const start = { x: event.clientX, y: event.clientY };
    // Which way each side grows as the corner moves out, and the corner held.
    const out = { x: corner.x ? 1 : -1, y: corner.y ? 1 : -1 };
    const held = { x: layer.x + (corner.x ? 0 : from.width), y: layer.y + (corner.y ? 0 : from.height) };
    let next = { x: layer.x, y: layer.y, width: from.width, height: from.height };
    let moved = false;
    const side = (n: number) => Math.max(1, Math.min(MAX_LAYER_SIDE, Math.round(n)));
    const place = (rect: typeof next) => {
      item.setAttribute("style", drawn.layerStyle({ ...layer, ...rect }, stack));
      if (img) sized(img, { ...layer, ...rect });
      drawSelection(undefined, new DOMRect(rect.x, rect.y, rect.width, rect.height));
    };
    const move = (moveEvent: PointerEvent) => {
      const dx = ((moveEvent.clientX - start.x) / view.zoom) * out.x;
      const dy = ((moveEvent.clientY - start.y) / view.zoom) * out.y;
      if (!moved && Math.hypot(dx, dy) * view.zoom < 2) return;
      moved = true;
      let width = side(from.width + dx);
      let height = side(from.height + dy);
      if (!moveEvent.shiftKey) {
        const scale = Math.max((from.width + dx) / from.width, (from.height + dy) / from.height);
        width = side(from.width * scale);
        height = side(from.height * scale);
      }
      next = {
        x: corner.x ? held.x : held.x - width,
        y: corner.y ? held.y : held.y - height,
        width,
        height,
      };
      place(next);
    };
    const stop = (keep: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      if (!moved) return;
      dragEnded = true;
      window.setTimeout(() => {
        dragEnded = false;
      });
      if (keep && (next.width !== from.width || next.height !== from.height)) changeLayer(at, next);
      else drawStage();
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  // ---- Drops from the tree ----

  const droppable = (dragged: string | undefined) =>
    dragged !== undefined && imageMediaTypeForPath(dragged) !== undefined && canEdit();
  stage.addEventListener("dragover", (event) => {
    const dragged = draggedPathInFlight();
    if (!droppable(dragged && formatRootedPath(dragged))) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  });
  stage.addEventListener("drop", (event) => {
    const dragged = readDraggedPath(event);
    const target = dragged && formatRootedPath(dragged);
    if (!isEntryDrop(event) || !droppable(target) || target === undefined) return;
    event.preventDefault();
    void addImageFrom(target);
  });

  // ---- Edits ----

  function canEdit(): boolean {
    return parsed !== undefined && parsed.readOnly === undefined;
  }

  // A blank file is a new canvas whose size isn't written yet: it shows the
  // last size made, and its first image sizes it.
  function isBlank(): boolean {
    return parsed !== undefined && parsed.source === undefined && parsed.readOnly === undefined;
  }

  // Writes the layers, size and resolution into the file's text, reads that
  // back, so the next edit patches what was written, and saves it. A `ppi`
  // left out keeps the file's.
  function commit(next: readonly CanvasLayer[], size: Size = canvasSize(), ppi?: number | null): void {
    if (!format || !parsed || !path || !canEdit()) return;
    const content = format.writeCanvas(parsed, { ...size, ppi, layers: next }, path);
    const read = format.parseCanvasFile(content);
    if (!read) return;
    const changed = content !== parsed.html;
    parsed = read;
    layers = [...read.layers];
    carryFolds(next, layers);
    if (changed) deps.scheduleSave(path, content);
    draw();
  }

  // Selecting a layer opens the groups it sits in.
  function select(at: LayerPath | undefined): void {
    for (let depth = 1; at && depth < at.length; depth++) {
      const group = layerAtPath(layers, at.slice(0, depth));
      if (group?.kind === "group") setFolded(group, false);
    }
    selected = at;
    showingCanvas = false;
    drawList();
    drawSettings();
    drawSelection();
  }

  function moveTo(from: LayerPath, to: LayerPath): void {
    const moved = moveLayer(layers, from, to);
    if (samePath(moved.at, from)) return;
    commit(moved.layers);
    select(moved.at);
  }

  function changeLayer(at: LayerPath, change: LayerChange): void {
    const layer = layerAtPath(layers, at);
    if (layer) commit(replaceAt(layers, at, { ...layer, ...change } as CanvasLayer));
  }

  function takenNames(): Set<string> {
    return new Set(layerNodes(layers).map(({ layer }) => entryNameKey(layer.name)));
  }

  function duplicateLayer(at: LayerPath): void {
    const layer = layerAtPath(layers, at);
    if (!layer) return;
    commit(insertAt(layers, at, { ...freshCopy(layer), name: copyName(layer.name, "", takenNames()) }));
    select(at);
  }

  // The layer below takes the selection, or the one above when it was last,
  // or the group it was in.
  function deleteLayer(at: LayerPath): void {
    if (!layerAtPath(layers, at)) return;
    commit(removeAt(layers, at));
    const parent = at.slice(0, -1);
    const index = at[at.length - 1];
    if (layerAtPath(layers, at)) select(at);
    else if (index > 0) select([...parent, index - 1]);
    else select(parent.length ? parent : undefined);
  }

  // Wraps the selected layer in a new group, or adds an empty group on top.
  function newGroup(): void {
    if (!canEdit()) return;
    const taken = takenNames();
    let n = 1;
    while (taken.has(entryNameKey(`Group ${n}`))) n++;
    const wrapped = selectedLayer();
    const at = wrapped && selected ? selected : [0];
    const group: CanvasGroup = {
      kind: "group",
      name: `Group ${n}`,
      opacity: 1,
      isolation: "pass-through",
      layers: wrapped ? [wrapped] : [],
    };
    commit(wrapped ? replaceAt(layers, at, group) : insertAt(layers, at, group));
    select(at);
  }

  // The image's size as the browser draws it, read before it is placed.
  function measure(image: CanvasLayerImage): Promise<Size | undefined> {
    if (image.size) return Promise.resolve(image.size);
    const url = stillOf(image);
    const known = sizes.get(url);
    if (known) return Promise.resolve(known);
    return new Promise((resolve) => {
      const probe = new Image();
      probe.addEventListener("load", () => {
        const size = { width: probe.naturalWidth, height: probe.naturalHeight };
        sizes.set(url, size);
        resolve(size);
      });
      probe.addEventListener("error", () => resolve(undefined));
      probe.src = url;
    });
  }

  // How the canvas writes the path to `target`, and where that lands.
  async function linkTo(target: string): Promise<{ src: string; image: CanvasLayerImage } | undefined> {
    if (!path) return undefined;
    const src = writePathFrom(dirnameOf(path), parseRootedPath(target));
    if (src === undefined) {
      group.announce("A canvas in a library can only link images in that library.");
      return undefined;
    }
    const found = (await deps.fetchImages(path, [src])).images[src];
    if (!found) {
      group.announce(`${basenameOf(target)} isn't an image Pragma can draw.`);
      return undefined;
    }
    images = { ...images, [src]: found };
    return { src, image: found };
  }

  // The first image sizes a blank canvas; each later one, and any image on a
  // canvas whose size is written, comes in at its own size, centered, above
  // the selected layer.
  async function addImageFrom(target: string): Promise<void> {
    const opened = path;
    const linked = await linkTo(target);
    if (!linked || opened !== path) return;
    const size = await measure(linked.image);
    if (!size || opened !== path || !canEdit()) return;
    const empty = isBlank();
    const canvas = empty ? size : canvasSize();
    if (empty) deps.lastSize.set(size);
    const layer: CanvasImageLayer = {
      name: stripExtension(basenameOf(target)),
      src: linked.src,
      x: empty ? 0 : Math.floor((canvas.width - size.width) / 2),
      y: empty ? 0 : Math.floor((canvas.height - size.height) / 2),
      ...(linked.image.size ? linked.image.size : {}),
      opacity: 1,
    };
    const at = selected && selectedLayer() ? selected : [0];
    commit(insertAt(layers, at, layer), canvas);
    if (empty) fitCanvas();
    select(at);
  }

  async function relink(at: LayerPath, target: string): Promise<void> {
    const linked = await linkTo(target);
    if (linked) changeLayer(at, { src: linked.src, ...startingSize(linked.image) });
  }

  function addImage(anchor: HTMLElement = addButton): void {
    if (!path || !canEdit()) return;
    deps.pickImage(anchor, "Choose an image to add", dirnameOf(path), (target) => void addImageFrom(target));
  }

  // ---- The Layers tab ----

  const layersPart = el("div", "canvas-layers");
  const head = el("div", "canvas-layers-head");
  const listToggle = sectionToggle("Layers", "list");
  const addButton = iconButton("canvas-layers-add", "Add a layer", "Add a layer");
  addButton.setAttribute("aria-haspopup", "menu");
  addButton.append(el("span", "canvas-layers-add-glyph"));
  head.append(listToggle, addButton);
  const listWrap = el("div", "canvas-layer-list-wrap");
  const list = el("div", "canvas-layer-list");
  list.setAttribute("role", "tree");
  list.setAttribute("aria-label", "Layers");
  list.tabIndex = 0;
  const dropLine = el("div", "canvas-layer-drop");
  dropLine.hidden = true;
  listWrap.append(list, dropLine);
  const settings = el("div", "canvas-layer-settings");
  const settingsToggle = sectionToggle("Layer", "settings");
  const settingsHeading = settingsToggle.lastElementChild as HTMLElement;
  const settingsBody = el("div", "canvas-layer-settings-body");
  settings.append(settingsToggle, settingsBody);
  layersPart.append(head, listWrap, settings);

  function sectionToggle(label: string, which: keyof typeof sections): HTMLButtonElement {
    const toggle = el("button", "canvas-section-toggle");
    toggle.type = "button";
    toggle.append(el("span", "disclosure"), el("span", "section-label", label));
    toggle.addEventListener("click", () => {
      sections[which] = !sections[which];
      applySections();
    });
    return toggle;
  }

  function applySections(): void {
    listToggle.setAttribute("aria-expanded", String(sections.list));
    settingsToggle.setAttribute("aria-expanded", String(sections.settings));
    listWrap.hidden = !sections.list;
    settingsBody.hidden = !sections.settings;
  }
  applySections();

  addButton.addEventListener("click", () => {
    deps.contextMenu.open({
      anchor: addButton,
      ariaLabel: "Add a layer",
      items: [
        { label: "Image…", glyph: "var(--icon-image)", run: () => addImage(addButton) },
        { label: "Group", glyph: "var(--icon-folder)", run: newGroup },
      ],
    });
  });

  function detailOf(layer: CanvasLayer): string {
    if (layer.kind !== "group" && !imageOf(layer)) return "Missing";
    return [
      layer.kind === "group" && format?.isIsolated(layer) ? "Isolated" : "",
      layer.blend && layer.blend !== "normal" ? blendName(layer.blend) : "",
      layer.opacity < 1 ? `${Math.round(layer.opacity * 100)}%` : "",
    ]
      .filter(Boolean)
      .join(" · ");
  }

  // The layer whose name is being typed in its row.
  let renaming: LayerPath | undefined;

  function nameField(at: LayerPath, layer: CanvasLayer): HTMLInputElement {
    const input = el("input", "canvas-layer-rename");
    input.type = "text";
    input.value = layer.name;
    input.spellcheck = false;
    input.setAttribute("aria-label", "Layer name");
    // Enter and Escape hand the keys back to the list; a click away leaves
    // the focus where it went.
    const settle = (name?: string) => {
      const typing = document.activeElement === input;
      renaming = undefined;
      if (name && name !== layer.name) changeLayer(at, { name });
      else drawList();
      if (typing) list.focus();
    };
    attachEditInputHandlers(
      input,
      (value) => settle(value.trim()),
      () => settle(),
    );
    return input;
  }

  function startRename(at: LayerPath): void {
    if (!layerAtPath(layers, at) || !canEdit()) return;
    renaming = at;
    drawList();
    const input = list.querySelector<HTMLInputElement>(".canvas-layer-rename");
    input?.focus();
    input?.select();
  }

  function eyeButton(at: LayerPath, layer: CanvasLayer): HTMLButtonElement {
    const eye = iconButton("canvas-layer-eye", `${layer.hidden ? "Show" : "Hide"} ${layer.name}`);
    eye.append(el("span", "canvas-layer-eye-glyph"));
    eye.disabled = !canEdit();
    eye.addEventListener("click", () => changeLayer(at, { hidden: !layer.hidden }));
    return eye;
  }

  // Folding a group with the selection inside selects the group.
  function fold(at: LayerPath, group: CanvasGroup, folded: boolean): void {
    setFolded(group, folded);
    if (folded && selected && selected.length > at.length && isWithin(selected, at)) select(at);
    else drawList();
  }

  function foldButton(at: LayerPath, group: CanvasGroup): HTMLButtonElement {
    const open = !isFolded(group);
    const button = iconButton("canvas-layer-fold", `${open ? "Collapse" : "Expand"} ${group.name}`);
    button.setAttribute("aria-expanded", String(open));
    button.append(el("span", "canvas-layer-fold-glyph"));
    button.addEventListener("click", () => fold(at, group, open));
    return button;
  }

  function thumbOf(layer: CanvasLayer): HTMLElement {
    if (layer.kind === "group") {
      const thumb = el("span", "canvas-layer-thumb group");
      thumb.append(el("span", "canvas-layer-group-glyph"));
      return thumb;
    }
    const image = imageOf(layer);
    const thumb = el("span", image ? "canvas-layer-thumb" : "canvas-layer-thumb missing");
    if (!image) {
      thumb.append(el("span", "canvas-layer-missing-glyph"));
      return thumb;
    }
    const picture = el("img");
    picture.alt = "";
    picture.draggable = false;
    picture.src = stillOf(image);
    thumb.append(picture);
    return thumb;
  }

  function drawList(): void {
    list.replaceChildren(
      ...layerNodes(layers, isFolded).map(({ layer, path: at, depth }) => {
        const row = el("div", "canvas-layer-row");
        row.setAttribute("role", "treeitem");
        row.setAttribute("aria-level", String(depth + 1));
        row.setAttribute("aria-selected", String(samePath(at, selected)));
        row.dataset.path = pathKey(at);
        row.style.setProperty("--indent", `${depth * INDENT}px`);
        row.classList.toggle("concealed", layer.hidden === true);
        if (layer.kind === "group") {
          row.classList.add("group");
          row.setAttribute("aria-expanded", String(!isFolded(layer)));
        } else {
          row.classList.toggle("missing", !imageOf(layer));
          row.dataset.tooltip = imageOf(layer) ? layer.src : `${layer.src}, missing`;
        }
        row.append(
          layer.kind === "group" ? foldButton(at, layer) : el("span", "canvas-layer-fold"),
          thumbOf(layer),
          samePath(at, renaming) ? nameField(at, layer) : el("span", "canvas-layer-name", layer.name),
          el("span", "canvas-layer-detail", detailOf(layer)),
          eyeButton(at, layer),
        );
        return row;
      }),
    );
    layersPart.toggleAttribute("data-empty", !parsed);
    addButton.disabled = !canEdit();
  }

  const rowPath = (row: HTMLElement): LayerPath => parsePath(row.dataset.path ?? "");

  // A row pressed and dragged past a few pixels moves; pressed and let go, it
  // selects.
  list.addEventListener("pointerdown", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".canvas-layer-row");
    if (!row || event.button !== 0 || (event.target as Element).closest("button, input")) return;
    const from = rowPath(row);
    const startY = event.clientY;
    let to: LayerPath | undefined;
    let dragging = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragging && (Math.abs(moveEvent.clientY - startY) < 4 || !canEdit())) return;
      dragging = true;
      row.classList.add("dragging");
      to = dropTarget(moveEvent.clientX, moveEvent.clientY, from);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      row.classList.remove("dragging");
      dropLine.hidden = true;
      if (!dragging) select(from);
      else if (to) moveTo(from, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    event.preventDefault();
    list.focus();
  });

  // Where a row dragged to (`x`, `y`) lands, counted before it is taken out,
  // and the line that shows it. Just below an open group is its top. Where
  // groups end, the pointer's distance from the list's left edge picks how
  // many of them the layer lands in; none of them is the dragged layer.
  function dropTarget(x: number, y: number, from: LayerPath): LayerPath | undefined {
    const nodes = layerNodes(layers, isFolded);
    const rows = [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    let gap = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    if (gap === -1) gap = rows.length;
    const above = nodes[gap - 1];
    const below = nodes[gap];
    let target: LayerPath;
    let depth: number;
    if (above?.layer.kind === "group" && !isFolded(above.layer)) {
      target = [...above.path, 0];
      depth = above.depth + 1;
    } else {
      const floor = below?.depth ?? 0;
      const reach = Math.floor((x - list.getBoundingClientRect().left) / INDENT) - 1;
      depth = Math.max(floor, Math.min(above?.depth ?? 0, reach));
      if (below && depth === floor) target = below.path;
      else if (above) target = [...above.path.slice(0, depth), above.path[depth] + 1];
      else target = [0];
    }
    if (isWithin(target, from)) {
      dropLine.hidden = true;
      return undefined;
    }
    const wrap = listWrap.getBoundingClientRect();
    const edge =
      gap < rows.length
        ? rows[gap].getBoundingClientRect().top
        : (rows.at(-1)?.getBoundingClientRect().bottom ?? wrap.top);
    dropLine.style.top = `${edge - wrap.top - 1}px`;
    dropLine.style.setProperty("--indent", `${depth * INDENT}px`);
    dropLine.hidden = false;
    return target;
  }

  list.addEventListener("contextmenu", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".canvas-layer-row");
    if (!row || (event.target as Element).closest("input")) return;
    event.preventDefault();
    const at = rowPath(row);
    if (!samePath(at, selected)) select(at);
    if (!canEdit()) return;
    deps.contextMenu.open({
      at: { x: event.clientX, y: event.clientY },
      ariaLabel: "Layer",
      items: [
        { label: "Rename…", glyph: "var(--icon-text-cursor)", group: "name", run: () => startRename(at) },
        { label: "Duplicate", glyph: "var(--icon-copy-plus)", group: "layer", run: () => duplicateLayer(at) },
        { label: "Delete", glyph: "var(--icon-trash)", group: "layer", danger: true, run: () => deleteLayer(at) },
      ],
    });
  });

  // Up and Down step through the rows shown; Left folds a group or steps
  // out to the one holding the layer, Right opens a group or steps into it.
  list.addEventListener("keydown", (event) => {
    const layer = selectedLayer();
    if (event.key === "F2" && selected && layer) {
      event.preventDefault();
      startRename(selected);
      return;
    }
    if ((event.key === "ArrowLeft" || event.key === "ArrowRight") && selected && layer) {
      event.preventDefault();
      const opening = event.key === "ArrowRight";
      if (layer.kind === "group" && isFolded(layer) === opening) fold(selected, layer, !opening);
      else if (!opening && selected.length > 1) select(selected.slice(0, -1));
      else if (opening && layer.kind === "group" && layer.layers.length) select([...selected, 0]);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const nodes = layerNodes(layers, isFolded);
    if (nodes.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const current = nodes.findIndex((node) => samePath(node.path, selected));
    const next = current === -1 ? (step > 0 ? 0 : nodes.length - 1) : current + step;
    select(nodes[Math.max(0, Math.min(nodes.length - 1, next))].path);
  });

  // ---- The selected layer's settings ----

  // `place` sets the label at the top of a field taller than one control, or
  // above one that needs the whole width.
  function field(label: string, control: HTMLElement, place?: "top" | "above"): HTMLElement {
    const row = el("div", place ? `canvas-field canvas-field-${place}` : "canvas-field");
    row.append(el("span", "canvas-field-label", label), control);
    return row;
  }

  function numberInput(label: string, value: number, apply: (value: number) => void): HTMLInputElement {
    const input = el("input", "form-input");
    input.type = "number";
    input.step = "1";
    input.value = String(value);
    input.setAttribute("aria-label", label);
    input.disabled = !canEdit();
    input.addEventListener("change", () => {
      const next = Math.round(Number(input.value));
      if (Number.isFinite(next)) apply(next);
    });
    return input;
  }

  function opacityField(at: LayerPath, layer: CanvasLayer): HTMLElement {
    const percent = Math.round(layer.opacity * 100);
    const slider = el("div", "canvas-slider");
    const input = el("input", "settings-slider");
    input.type = "range";
    input.min = "0";
    input.max = "100";
    input.step = "1";
    input.value = String(percent);
    input.setAttribute("aria-label", "Opacity");
    input.disabled = !canEdit();
    const output = el("output", "", `${percent}%`);
    // Drawn as it moves, saved where it stops.
    input.addEventListener("input", () => {
      const value = Number(input.value);
      output.textContent = `${value}%`;
      drawStage(replaceAt(layers, at, { ...layer, opacity: value / 100 }));
    });
    input.addEventListener("change", () => changeLayer(at, { opacity: Number(input.value) / 100 }));
    slider.append(input, output);
    return field("Opacity", slider);
  }

  // W and H, kept in proportion while the lock holds, and Reset, which draws
  // the layer at its image's own size again.
  function sizeField(at: LayerPath, layer: CanvasImageLayer): HTMLElement {
    const size = sizeOf(layer);
    if (!size) return field("Size", el("span", "", "…"));
    const side = (n: number) => Math.max(1, Math.min(MAX_LAYER_SIDE, Math.round(n)));
    const resize = (width: number, height: number) => changeLayer(at, { width: side(width), height: side(height) });
    const pair = el("div", "canvas-pair canvas-size");
    const widthLabel = el("label", "", "W ");
    widthLabel.append(
      numberInput("Layer width", size.width, (width) =>
        resize(width, layerLock ? (width * size.height) / size.width : size.height),
      ),
    );
    const heightLabel = el("label", "", "H ");
    heightLabel.append(
      numberInput("Layer height", size.height, (height) =>
        resize(layerLock ? (height * size.width) / size.height : size.width, height),
      ),
    );
    const lockButton = iconButton("canvas-lock", "Lock the ratio");
    const glyph = el("span", "canvas-lock-glyph");
    glyph.style.setProperty("--glyph", layerLock ? "var(--icon-link)" : "var(--icon-unlink)");
    lockButton.append(glyph);
    lockButton.setAttribute("aria-pressed", String(layerLock));
    lockButton.disabled = !canEdit();
    lockButton.addEventListener("click", () => {
      layerLock = !layerLock;
      drawSettings();
    });
    pair.append(widthLabel, lockButton, heightLabel);
    for (const input of pair.querySelectorAll("input")) input.min = "1";
    const image = imageOf(layer);
    const own = image && startingSize(image);
    const reset = el("button", "btn canvas-size-reset", "Reset");
    reset.type = "button";
    reset.dataset.tooltip = "Draw it at its image's own size";
    reset.disabled = !own || !canEdit() || (layer.width === own.width && layer.height === own.height);
    reset.addEventListener("click", () => own && changeLayer(at, own));
    const control = el("div", "canvas-layer-size");
    control.append(pair, reset);
    return field("Size", control, "top");
  }

  function pickerButton(): HTMLButtonElement {
    const button = el("button", "form-input settings-select");
    button.disabled = !canEdit();
    return button;
  }

  // Normal stands alone; every other mode sits in its family. Pointing at a
  // mode draws the layer in it, and only a pick saves.
  function blendField(at: LayerPath, layer: CanvasLayer): HTMLElement {
    const button = pickerButton();
    const choices = BLEND_GROUPS.flatMap(([family, modes]) =>
      modes.map(([mode, name]) => ({ value: mode, label: name, group: family })),
    );
    const blendOf = (value: string) => (value === "normal" ? undefined : (value as BlendMode));
    wireChoicePicker(button, choices, {
      role: "Blend mode",
      contextMenu: deps.contextMenu,
      pick: (value) => changeLayer(at, { blend: blendOf(value) }),
      preview: {
        show: (value) => drawStage(replaceAt(layers, at, { ...layer, blend: blendOf(value) })),
        end: () => drawStage(),
      },
    }).show(layer.blend ?? "normal");
    return field("Blend", button);
  }

  // A group below full opacity, or blended, is isolated whatever it is
  // marked, so Pass through is offered only where it can draw that way.
  function modeField(at: LayerPath, group: CanvasGroup): HTMLElement {
    const button = pickerButton();
    const choices = [
      { value: "pass-through", label: "Pass through", disabled: () => group.opacity < 1 },
      { value: "isolate", label: "Isolated" },
    ];
    wireChoicePicker(button, choices, {
      role: "Group mode",
      contextMenu: deps.contextMenu,
      pick: (value) =>
        changeLayer(
          at,
          value === "isolate" ? { isolation: "isolate" } : { isolation: "pass-through", blend: undefined },
        ),
    }).show(format?.isIsolated(group) ? "isolate" : "pass-through");
    return field("Mode", button);
  }

  function groupSettings(at: LayerPath, group: CanvasGroup): HTMLElement[] {
    const isolated = format?.isIsolated(group) ?? true;
    return [
      modeField(at, group),
      isolated
        ? blendField(at, group)
        : el("p", "canvas-caption", "Its layers blend with everything beneath the group."),
      opacityField(at, group),
      ...(group.opacity < 1 ? [el("p", "canvas-caption", "Below 100% opacity a group is isolated.")] : []),
    ];
  }

  function drawSettings(): void {
    const layer = selectedLayer();
    if (!parsed) {
      settings.hidden = true;
      return;
    }
    settings.hidden = false;
    settingsHeading.textContent = showingCanvas ? "Canvas" : layer?.kind === "group" ? "Group" : "Layer";
    if (showingCanvas) {
      if (settingsBody.firstChild !== canvasFields) settingsBody.replaceChildren(canvasFields);
      drawCanvasFields();
      return;
    }
    if (!selected || !layer) {
      settingsBody.replaceChildren(
        el("p", "canvas-caption", layers.length ? "Select a layer." : "Add an image to start the canvas."),
      );
      return;
    }
    const at = selected;
    if (layer.kind === "group") {
      settingsBody.replaceChildren(...groupSettings(at, layer));
      return;
    }
    const image = imageOf(layer);
    if (!image) {
      const warning = el("div", "inline-warning", `${layer.src} isn't in the space. The canvas draws without it.`);
      const button = el("button", "btn", "Relink…");
      button.type = "button";
      button.disabled = !canEdit();
      button.addEventListener("click", () => {
        if (!path) return;
        deps.pickImage(button, "Choose the image to link", dirnameOf(path), (target) => void relink(at, target));
      });
      settingsBody.replaceChildren(warning, button);
      return;
    }
    const position = el("div", "canvas-pair");
    const xLabel = el("label", "", "X ");
    xLabel.append(numberInput("X", layer.x, (x) => changeLayer(at, { x })));
    const yLabel = el("label", "", "Y ");
    yLabel.append(numberInput("Y", layer.y, (y) => changeLayer(at, { y })));
    position.append(xLabel, yLabel);
    const linked = el("button", "canvas-linked");
    linked.type = "button";
    linked.append(createPathLabel(image.path, pathNames, { type: "file" }));
    linked.addEventListener("click", () => deps.openPath(image.path));
    settingsBody.replaceChildren(
      blendField(at, layer),
      opacityField(at, layer),
      field("Position", position),
      sizeField(at, layer),
      field("Linked", linked),
    );
  }

  // ---- Canvas settings ----

  // Built once and kept, so a field keeps its focus as an edit redraws, and
  // a field being typed in keeps its text until it is applied.
  const canvasFields = el("div", "canvas-settings");
  const typing = new Set<HTMLInputElement>();
  function typedIn(input: HTMLInputElement): HTMLInputElement {
    input.addEventListener("input", () => typing.add(input));
    input.addEventListener("blur", () => typing.delete(input));
    return input;
  }
  function showValue(input: HTMLInputElement, value: string): void {
    if (!typing.has(input)) input.value = value;
  }

  const ratioTiles = RATIOS.map(([a, b]) => {
    const ratio = `${a}:${b}`;
    const tile = el("button", "canvas-ratio");
    tile.type = "button";
    tile.dataset.ratio = ratio;
    tile.dataset.tooltip = `${ratio}, keeps the long edge`;
    const scale = 18 / Math.max(a, b);
    const shape = el("span", "canvas-ratio-shape");
    shape.style.width = `${(a * scale).toFixed(1)}px`;
    shape.style.height = `${(b * scale).toFixed(1)}px`;
    tile.append(shape, el("span", "", ratio));
    tile.addEventListener("click", () => {
      const { width, height } = canvasSize();
      const long = Math.max(width, height);
      if (a >= b) resize(long, (long * b) / a);
      else resize((long * a) / b, long);
    });
    return tile;
  });
  const ratios = el("div", "canvas-ratios");
  ratios.append(...ratioTiles);
  const customRatio = el("p", "canvas-caption");

  function sideInput(label: string): HTMLInputElement {
    const input = el("input", "form-input");
    input.type = "number";
    input.min = String(MIN_SIDE);
    input.max = String(MAX_SIDE);
    input.step = "1";
    input.setAttribute("aria-label", label);
    return typedIn(input);
  }
  const widthInput = sideInput("Canvas width");
  const heightInput = sideInput("Canvas height");
  // On Enter or blur: a side typed with the ratio locked takes the other
  // along.
  for (const [input, side] of [
    [widthInput, "width"],
    [heightInput, "height"],
  ] as const) {
    input.addEventListener("change", () => {
      typing.delete(input);
      const value = Math.round(Number(input.value));
      const { width, height } = canvasSize();
      if (!input.value.trim() || !Number.isFinite(value)) drawCanvasFields();
      else if (side === "width") resize(value, sizing.lock ? (value * height) / width : height);
      else resize(sizing.lock ? (value * width) / height : width, value);
    });
  }
  const lock = iconButton("canvas-lock", "Lock the ratio");
  const lockGlyph = el("span", "canvas-lock-glyph");
  lock.append(lockGlyph);
  lock.addEventListener("click", () => {
    sizing.lock = !sizing.lock;
    drawCanvasFields();
  });
  const sizePair = el("div", "canvas-pair canvas-size");
  const widthLabel = el("label", "", "W ");
  widthLabel.append(widthInput);
  const heightLabel = el("label", "", "H ");
  heightLabel.append(heightInput);
  sizePair.append(widthLabel, lock, heightLabel);

  const anchorCells = [0, 0.5, 1].flatMap((y) =>
    [0, 0.5, 1].map((x) => {
      const cell = el("button", "canvas-anchor-cell");
      cell.type = "button";
      cell.setAttribute("aria-label", `Anchor ${ANCHOR_ROWS[y * 2]} ${ANCHOR_COLUMNS[x * 2]}`);
      cell.addEventListener("click", () => {
        sizing.anchor = [x, y];
        drawCanvasFields();
      });
      return { cell, x, y };
    }),
  );
  const anchorGrid = el("div", "canvas-anchor");
  anchorGrid.setAttribute("role", "group");
  anchorGrid.setAttribute("aria-label", "Anchor");
  anchorGrid.append(...anchorCells.map(({ cell }) => cell));
  const anchorRow = el("div", "canvas-anchor-row");
  anchorRow.append(anchorGrid, el("p", "canvas-caption", "Where the layers stay when the size changes."));

  const ppiInput = typedIn(el("input", "form-input"));
  ppiInput.type = "number";
  ppiInput.min = "1";
  ppiInput.max = String(MAX_PPI);
  ppiInput.step = "1";
  ppiInput.placeholder = "None";
  ppiInput.setAttribute("aria-label", "Resolution");
  ppiInput.addEventListener("change", () => {
    typing.delete(ppiInput);
    const value = Math.round(Number(ppiInput.value));
    const ppi = ppiInput.value.trim() && value >= 1 ? Math.min(value, MAX_PPI) : null;
    commit(layers, canvasSize(), ppi);
  });
  const resolution = el("div", "canvas-pair");
  const ppiLabel = el("label");
  ppiLabel.append(ppiInput, " ppi");
  resolution.append(ppiLabel);
  const printCaption = el("p", "canvas-caption");

  const match = el("select", "form-input");
  match.setAttribute("aria-label", "Match a layer's size");
  match.addEventListener("change", () => {
    const layer = match.value ? layerAtPath(layers, parsePath(match.value)) : undefined;
    const size = layer && sizeOf(layer);
    match.value = "";
    if (layer && layer.kind !== "group" && size) resize(size.width, size.height, { x: -layer.x, y: -layer.y });
  });

  canvasFields.append(
    field("Ratio", ratios, "above"),
    customRatio,
    field("Size", sizePair),
    field("Anchor", anchorRow, "top"),
    field("Resolution", resolution),
    printCaption,
    field("Match", match),
    el("p", "canvas-caption", "Shrinking keeps what falls outside the canvas, so a later resize brings it back."),
  );

  // Sizes the canvas, each side kept to whole pixels from 16 to 16000. The
  // layers move by the anchor's share of the change, measured from the
  // anchor point rounded down, so growing and shrinking back puts each where
  // it was; `shift` moves them by that instead.
  function resize(width: number, height: number, shift?: { x: number; y: number }): void {
    const side = (n: number) => Math.max(MIN_SIDE, Math.min(MAX_SIDE, Math.round(n)));
    const next = { width: side(width), height: side(height) };
    const was = canvasSize();
    const [ax, ay] = sizing.anchor;
    const dx = shift?.x ?? Math.floor(next.width * ax) - Math.floor(was.width * ax);
    const dy = shift?.y ?? Math.floor(next.height * ay) - Math.floor(was.height * ay);
    if (!format) return;
    commit(
      format.mapImages(layers, (layer) => ({ ...layer, x: layer.x + dx, y: layer.y + dy })),
      next,
    );
    deps.lastSize.set(next);
    drawCanvasFields();
    if (fitted) fitCanvas();
  }

  function drawCanvasFields(): void {
    const { width, height } = canvasSize();
    const editable = canEdit();
    const tile = tileRatio(width, height);
    for (const button of ratioTiles) {
      button.setAttribute("aria-pressed", String(button.dataset.ratio === tile));
      button.disabled = !editable;
    }
    customRatio.hidden = tile !== undefined;
    customRatio.textContent = `Custom ratio, ${formatAspectRatio(width, height)}.`;
    showValue(widthInput, String(width));
    showValue(heightInput, String(height));
    lock.setAttribute("aria-pressed", String(sizing.lock));
    lockGlyph.style.setProperty("--glyph", sizing.lock ? "var(--icon-link)" : "var(--icon-unlink)");
    for (const { cell, x, y } of anchorCells) {
      cell.setAttribute("aria-pressed", String(x === sizing.anchor[0] && y === sizing.anchor[1]));
      cell.disabled = !editable;
    }
    const ppi = parsed?.ppi;
    showValue(ppiInput, ppi ? String(ppi) : "");
    printCaption.textContent = ppi
      ? `Prints at ${printSize(width, height, ppi)} at ${ppi} ppi.`
      : "No resolution: sized for screens. Set one to print at a size.";
    const sized = imageNodes().flatMap(({ layer, path: at }) => {
      const size = sizeOf(layer);
      return size ? [{ layer, at, size }] : [];
    });
    const placeholder = el("option", "", "A layer's size…");
    placeholder.value = "";
    match.replaceChildren(
      placeholder,
      ...sized.map(({ layer, at, size }) => {
        const option = el("option", "", `${layer.name}, ${size.width} × ${size.height}`);
        option.value = pathKey(at);
        return option;
      }),
    );
    for (const control of [widthInput, heightInput, lock, ppiInput]) control.disabled = !editable;
    match.disabled = !editable || sized.length === 0;
  }

  function showCanvasSettings(focus = true): void {
    if (!parsed) return;
    selected = undefined;
    showingCanvas = true;
    sections.settings = true;
    applySections();
    group.showLayers();
    drawList();
    drawSettings();
    drawSelection();
    if (focus && canEdit()) {
      widthInput.focus();
      widthInput.select();
    }
  }

  // ---- Info ----

  const info = createInspectorSection("Canvas");
  info.body.className = "meta-rows";

  function drawInfo(): void {
    info.section.hidden = !parsed;
    info.body.replaceChildren();
    if (!parsed) return;
    const { width, height } = canvasSize();
    appendMetaRow(info.body, "Dimensions", formatDimensions(width, height));
    if (parsed.ppi)
      appendMetaRow(info.body, "Print size", `${printSize(width, height, parsed.ppi)} at ${parsed.ppi} ppi`);
    const undrawn = parsed.undrawn.length;
    const pictures = imageNodes().length;
    const groups = layerNodes(layers).length - pictures;
    const drawn = [
      `${pictures} ${pictures === 1 ? "image" : "images"}`,
      ...(groups ? [`${groups} ${groups === 1 ? "group" : "groups"}`] : []),
    ].join(", ");
    appendMetaRow(info.body, "Layers", undrawn ? `${drawn}, ${undrawn} Pragma can't draw` : drawn);
    const files = new Set(imageNodes().map(({ layer }) => layer.src));
    const missing = [...files].filter((src) => !images[src]).length;
    const linked = `${files.size} ${files.size === 1 ? "file" : "files"}${missing ? `, ${missing} missing` : ""}`;
    appendMetaRow(info.body, "Linked", linked);
  }

  // ---- Drawing it all ----

  // A selection the layers no longer hold falls to the layer above it, or
  // the group it was in.
  function draw(): void {
    while (selected?.length && !layerAtPath(layers, selected)) {
      const last = selected[selected.length - 1];
      selected = last > 0 ? [...selected.slice(0, -1), last - 1] : selected.slice(0, -1);
    }
    if (selected?.length === 0) selected = undefined;
    const problem =
      path !== undefined && !parsed
        ? "This file isn't a canvas Pragma can read."
        : parsed?.readOnly && `This canvas is read-only. ${parsed.readOnly}`;
    notice.hidden = !problem;
    notice.textContent = problem || "";
    drawStage();
    drawList();
    drawSettings();
    drawInfo();
    const { width, height } = canvasSize();
    const count = layerNodes(layers).length;
    if (!parsed) group.reportReadout("");
    else
      group.reportReadout(`${count} ${count === 1 ? "layer" : "layers"} · ${width} × ${height}`, {
        label: "Canvas size",
        run: () => showCanvasSettings(),
      });
  }

  // Each layer's image where it lands now: one replaced since, or put back,
  // draws again.
  async function refreshImages(): Promise<void> {
    if (!path || !parsed) return;
    const at = path;
    const srcs = [...new Set(imageNodes().map(({ layer }) => layer.src))];
    const found = await deps.fetchImages(at, srcs).catch(() => undefined);
    if (!found || at !== path) return;
    const same = (a: CanvasLayerImage | undefined, b: CanvasLayerImage | undefined) =>
      a?.path === b?.path && a?.version === b?.version;
    if (srcs.every((src) => same(images[src], found.images[src]))) return;
    images = { ...images, ...Object.fromEntries(srcs.map((src) => [src, found.images[src]])) };
    for (const src of srcs) if (!found.images[src]) delete images[src];
    draw();
  }

  function leftOut(): LeftOutLayer[] {
    return [
      ...(format?.drawnImages(layers) ?? [])
        .filter((layer) => !imageOf(layer))
        .map((layer) => ({ name: layer.name, why: "missing" as const })),
      ...(parsed?.undrawn ?? []).map((name) => ({ name, why: "undrawn" as const })),
    ];
  }

  async function exportPng(): Promise<void> {
    if (!path || !parsed) return;
    const at = path;
    if (!(await deps.flush(at))) {
      group.announce("The canvas isn't saved yet, so it can't be exported.");
      return;
    }
    const dialog = () => dialogsOver(deps.dialog(), group.element);
    const written = await exportCanvasPng(
      { dialog, fetchPicture: deps.fetchPicture, upload: deps.upload, roots: writableRoots, namesIn },
      at,
      leftOut(),
    );
    if (written) group.announce(`Exported ${written}`);
  }

  function show(file: CanvasFileResponse, loaded: CanvasFormat): void {
    const opened = file.path !== path;
    format = loaded;
    sheet.textContent = loaded.CANVAS_STYLESHEET;
    path = file.path;
    images = file.images;
    deps.noteRevision(file.path, file.revision);
    const read = loaded.parseCanvasFile(file.content);
    parsed = read;
    if (isBlank()) parsed = { ...(read as ParsedCanvas), ...deps.lastSize.get() };
    const was = layers;
    layers = read ? [...read.layers] : [];
    if (!opened) carryFolds(was, layers);
    renaming = undefined;
    if (opened) {
      selected = layers.length ? [0] : undefined;
      showingCanvas = isBlank();
      fitted = true;
    }
    draw();
    if (fitted) fitCanvas();
    if (opened && isBlank()) showCanvasSettings(false);
  }

  const pane: CanvasPane = {
    kind: "canvas",
    element,
    inspector: info.section,
    layers: layersPart,
    async setInput(tab: Tab, ctx: OpenContext, prefetched?: FileResponse) {
      if (tab.kind !== "canvas") return;
      const load = ++loads;
      const [file, loaded] = await Promise.all([prefetched ?? deps.loadFile(tab.path), loadFormat()]);
      if (!ctx.isCurrent() || load !== loads) return;
      if (file.kind !== "canvas") throw new Error(`${tab.path} isn't a canvas`);
      show(file, loaded);
      group.rendered();
    },
    clearInput() {
      loads++;
      path = undefined;
      parsed = undefined;
      layers = [];
      images = {};
      selected = undefined;
      renaming = undefined;
      showingCanvas = false;
      elements.clear();
      stageItems.clear();
      box.replaceChildren();
      notice.hidden = true;
      hint.hidden = true;
      draw();
    },
    title: () => parsed?.name || undefined,
    spaceChanged: () => void refreshImages(),
    hasTransient: () => zoom.isOpen(),
    dismissTransient: () => zoom.dismiss(),
    selectedFile() {
      const layer = selectedLayer();
      const image = layer && imageOf(layer);
      return image ? { path: image.path, previewing: false } : undefined;
    },
    isOpen: () => parsed !== undefined,
    canEdit,
    addImage,
    newGroup,
    exportPng,
    showCanvasSettings: () => showCanvasSettings(),
    dispose() {
      resizes.disconnect();
      panZoom.destroy();
      zoom.dispose();
    },
  };
  return pane;
}
