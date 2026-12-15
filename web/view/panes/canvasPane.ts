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
import type { CanvasLayer, ParsedCanvas } from "../../../src/protocol/canvasFile.ts";
import { copyName, entryNameKey } from "../../../src/protocol/entryName.ts";
import { basenameOf, dirnameOf, formatRootedPath, parseRootedPath } from "../../../src/protocol/rootedPath.ts";
import { rasterImageMediaTypeForPath } from "../../../src/protocol/types.ts";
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
import { draggedPathInFlight, isEntryDrop, readDraggedPath, stripExtension } from "../../core/paths.ts";
import { pathNames, writePathFrom } from "../../core/spaceTree.ts";
import { appendMetaRow, createInspectorSection, el, formatDimensions, iconButton } from "../../lib/dom.ts";
import { attachEditInputHandlers } from "../../lib/inlineEdit.ts";
import { createPanZoom } from "../../lib/panZoom.ts";
import { createPathLabel } from "../../lib/pathLabel.ts";
import { createZoomControls } from "../../lib/zoomControls.ts";
import { exportCanvasPng, type LeftOutLayer } from "../../services/canvasExport.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import { type DialogService, dialogsOver } from "../../services/dialog.ts";
import type { EditorPane, EditorPaneDescriptor, OpenContext, PaneGroup } from "../../services/editorPanes.ts";
import type { ContextMenuService, MenuRegistry } from "../../services/menus.ts";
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
  contextMenu: Pick<ContextMenuService, "open">;
  openPath(path: string): void;
  /** Opens a picker of the space's raster images under `anchor`. */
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
  contextMenu: Pick<ContextMenuService, "open">;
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
  menus.register("editor.toolbar", (context) =>
    context.tab.kind === "canvas"
      ? [
          { command: "canvas.exportPng", group: "canvas-export", glyph: "var(--icon-image)" },
          { command: "canvas.size", group: "canvas-size", glyph: "var(--icon-frame)" },
          { command: "canvas.addImage", group: "canvas-add", glyph: "var(--icon-plus)" },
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
            offers: (path) => rasterImageMediaTypeForPath(path) !== undefined,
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
  let selected: number | undefined;
  // The settings section shows the canvas's own, not a layer's.
  let showingCanvas = false;
  // Canvas settings' ratio lock and anchor, kept as the pane shows another
  // canvas. The anchor is where the layers stay as the size changes, as a
  // share of each side.
  const sizing = { lock: true, anchor: [0.5, 0.5] as [number, number] };
  let loads = 0;
  // Each image's size as the browser draws it, its stored orientation
  // applied, by its still's address.
  const sizes = new Map<string, Size>();
  const elements = new Map<string, HTMLImageElement>();

  // ---- The stage ----

  const element = el("div", "editor-canvas");
  const sheet = el("style");
  const stage = el("div", "canvas-stage");
  const viewport = el("div", "canvas-viewport");
  const box = el("ol", "canvas-box");
  box.dataset.role = "layers";
  const outline = el("div", "canvas-selection");
  outline.hidden = true;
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
    return images[layer.src];
  }

  function stillOf(image: CanvasLayerImage): string {
    return stillFileUrl(image.path, image.version);
  }

  // One element per still, kept across draws so a redraw never reloads it.
  function pictureOf(image: CanvasLayerImage): HTMLImageElement {
    const url = stillOf(image);
    let img = elements.get(url);
    if (!img) {
      img = el("img");
      img.alt = "";
      img.draggable = false;
      img.addEventListener("load", () => {
        if (!img) return;
        sizes.set(url, { width: img.naturalWidth, height: img.naturalHeight });
        drawSelection();
        drawSettings();
      });
      img.src = url;
      elements.set(url, img);
    }
    return img;
  }

  function sizeOf(layer: CanvasLayer): Size | undefined {
    const image = imageOf(layer);
    return image && sizes.get(stillOf(image));
  }

  function drawStage(): void {
    if (!format) return;
    const { width, height } = canvasSize();
    box.setAttribute("style", format.listStyle(width, height));
    box.replaceChildren(
      ...layers.map((layer, index) => {
        // A press on a layer drags it, so the pan leaves it alone.
        const item = el("li", canEdit() ? "nopan" : undefined);
        item.dataset.name = layer.name;
        item.setAttribute("style", format?.layerStyle(layer, layers.length - index) ?? "");
        const image = imageOf(layer);
        if (image) item.append(pictureOf(image));
        return item;
      }),
    );
    const live = new Set(
      layers.flatMap((layer) => (imageOf(layer) ? [stillOf(imageOf(layer) as CanvasLayerImage)] : [])),
    );
    for (const url of elements.keys()) if (!live.has(url)) elements.delete(url);
    hint.hidden = !parsed || parsed.readOnly !== undefined || layers.length > 0;
    drawSelection();
  }

  // `at` stands in for the selected layer's offset while it is dragged.
  function drawSelection(at?: { x: number; y: number }): void {
    const layer = selected === undefined ? undefined : layers[selected];
    const size = layer && sizeOf(layer);
    outline.hidden = !layer || !size || layer.hidden === true;
    if (!layer || !size) return;
    Object.assign(outline.style, {
      left: `${at?.x ?? layer.x}px`,
      top: `${at?.y ?? layer.y}px`,
      width: `${size.width}px`,
      height: `${size.height}px`,
    });
  }

  // Whether `layer` is drawn at the pointer, in canvas pixels.
  function covers(layer: CanvasLayer, event: MouseEvent): boolean {
    const size = sizeOf(layer);
    const rect = box.getBoundingClientRect();
    const x = (event.clientX - rect.left) / view.zoom;
    const y = (event.clientY - rect.top) / view.zoom;
    return (
      !layer.hidden &&
      size !== undefined &&
      x >= layer.x &&
      y >= layer.y &&
      x < layer.x + size.width &&
      y < layer.y + size.height
    );
  }

  // The top layer drawn under the pointer.
  function layerAt(event: MouseEvent): number | undefined {
    const index = layers.findIndex((layer) => covers(layer, event));
    return index === -1 ? undefined : index;
  }

  // A drag ends in a click, which mustn't select the layer on top.
  let dragEnded = false;
  stage.addEventListener("click", (event) => {
    if (dragEnded) return;
    const index = layerAt(event);
    if (index !== undefined) select(index);
  });

  // A press on the selected layer, or else on the top layer under the
  // pointer, drags that layer once it has moved a few pixels, drawn as it
  // moves and saved where it stops.
  stage.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !canEdit() || !format) return;
    if (!(event.target as Element).closest(".canvas-box > li")) return;
    const index = selected !== undefined && covers(layers[selected], event) ? selected : layerAt(event);
    const layer = index === undefined ? undefined : layers[index];
    const item = index === undefined ? undefined : (box.children[index] as HTMLElement | undefined);
    if (index === undefined || !layer || !item) return;
    const drawn = format;
    const start = { x: event.clientX, y: event.clientY };
    let at = { x: layer.x, y: layer.y };
    let moving = false;
    const place = (next: typeof at) => {
      item.setAttribute("style", drawn.layerStyle({ ...layer, ...next }, layers.length - index));
      drawSelection(next);
    };
    const move = (moveEvent: PointerEvent) => {
      const dx = moveEvent.clientX - start.x;
      const dy = moveEvent.clientY - start.y;
      if (!moving && Math.hypot(dx, dy) < 4) return;
      if (!moving && selected !== index) select(index);
      moving = true;
      at = { x: layer.x + Math.round(dx / view.zoom), y: layer.y + Math.round(dy / view.zoom) };
      place(at);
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
      if (keep && (at.x !== layer.x || at.y !== layer.y)) changeLayer(index, at);
      else place(layer);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  });

  // ---- Drops from the tree ----

  const droppable = (dragged: string | undefined) =>
    dragged !== undefined && rasterImageMediaTypeForPath(dragged) !== undefined && canEdit();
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
    if (changed) deps.scheduleSave(path, content);
    draw();
  }

  function select(index: number | undefined): void {
    selected = index;
    showingCanvas = false;
    drawList();
    drawSettings();
    drawSelection();
  }

  function moveLayer(from: number, to: number): void {
    if (from === to) return;
    const next = [...layers];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    commit(next);
    select(to);
  }

  function changeLayer(
    index: number,
    change: Partial<Pick<CanvasLayer, "name" | "src" | "x" | "y" | "opacity" | "hidden">>,
  ): void {
    const layer = layers[index];
    if (!layer) return;
    const next = [...layers];
    next[index] = { ...layer, ...change };
    commit(next);
  }

  // The copy is a new element, so it carries no key of the one it copies.
  function duplicateLayer(index: number): void {
    const layer = layers[index];
    if (!layer) return;
    const { key: _key, ...copy } = layer;
    const taken = new Set(layers.map((each) => entryNameKey(each.name)));
    const next = [...layers];
    next.splice(index, 0, { ...copy, name: copyName(layer.name, "", taken) });
    commit(next);
    select(index);
  }

  // The layer below takes the selection, or the one above when it was last.
  function deleteLayer(index: number): void {
    if (!layers[index]) return;
    const next = layers.filter((_, at) => at !== index);
    commit(next);
    select(next.length ? Math.min(index, next.length - 1) : undefined);
  }

  // The image's size as the browser draws it, read before it is placed.
  function measure(image: CanvasLayerImage): Promise<Size | undefined> {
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
    const at = path;
    const linked = await linkTo(target);
    if (!linked || at !== path) return;
    const size = await measure(linked.image);
    if (!size || at !== path || !canEdit()) return;
    const empty = isBlank();
    const canvas = empty ? size : canvasSize();
    if (empty) deps.lastSize.set(size);
    const layer: CanvasLayer = {
      name: stripExtension(basenameOf(target)),
      src: linked.src,
      x: empty ? 0 : Math.floor((canvas.width - size.width) / 2),
      y: empty ? 0 : Math.floor((canvas.height - size.height) / 2),
      opacity: 1,
    };
    const index = selected ?? 0;
    const next = [...layers];
    next.splice(index, 0, layer);
    commit(next, canvas);
    if (empty) fitCanvas();
    select(index);
  }

  async function relink(index: number, target: string): Promise<void> {
    const linked = await linkTo(target);
    if (linked) changeLayer(index, { src: linked.src });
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
  list.setAttribute("role", "listbox");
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
      items: [{ label: "Image…", glyph: "var(--icon-image)", run: () => addImage(addButton) }],
    });
  });

  function detailOf(layer: CanvasLayer): string {
    if (!imageOf(layer)) return "Missing";
    return layer.opacity < 1 ? `${Math.round(layer.opacity * 100)}%` : "";
  }

  // The layer whose name is being typed in its row.
  let renaming: number | undefined;

  function nameField(index: number, layer: CanvasLayer): HTMLInputElement {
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
      if (name && name !== layer.name) changeLayer(index, { name });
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

  function startRename(index: number): void {
    if (!layers[index] || !canEdit()) return;
    renaming = index;
    drawList();
    const input = list.querySelector<HTMLInputElement>(".canvas-layer-rename");
    input?.focus();
    input?.select();
  }

  function eyeButton(index: number, layer: CanvasLayer): HTMLButtonElement {
    const eye = iconButton("canvas-layer-eye", `${layer.hidden ? "Show" : "Hide"} ${layer.name}`);
    eye.append(el("span", "canvas-layer-eye-glyph"));
    eye.disabled = !canEdit();
    eye.addEventListener("click", () => changeLayer(index, { hidden: !layer.hidden }));
    return eye;
  }

  function drawList(): void {
    list.replaceChildren(
      ...layers.map((layer, index) => {
        const image = imageOf(layer);
        const row = el("div", "canvas-layer-row");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(index === selected));
        row.dataset.index = String(index);
        row.classList.toggle("missing", !image);
        row.classList.toggle("concealed", layer.hidden === true);
        row.dataset.tooltip = image ? layer.src : `${layer.src}, missing`;
        const thumb = el("span", image ? "canvas-layer-thumb" : "canvas-layer-thumb missing");
        if (image) {
          const picture = el("img");
          picture.alt = "";
          picture.draggable = false;
          picture.src = stillOf(image);
          thumb.append(picture);
        } else thumb.append(el("span", "canvas-layer-missing-glyph"));
        row.append(
          thumb,
          index === renaming ? nameField(index, layer) : el("span", "canvas-layer-name", layer.name),
          el("span", "canvas-layer-detail", detailOf(layer)),
          eyeButton(index, layer),
        );
        return row;
      }),
    );
    layersPart.toggleAttribute("data-empty", !parsed);
    addButton.disabled = !canEdit();
  }

  // A row pressed and dragged past a few pixels moves; pressed and let go, it
  // selects.
  list.addEventListener("pointerdown", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".canvas-layer-row");
    if (!row || event.button !== 0 || (event.target as Element).closest("button, input")) return;
    const from = Number(row.dataset.index);
    const startY = event.clientY;
    let to: number | undefined;
    let dragging = false;
    const move = (moveEvent: PointerEvent) => {
      if (!dragging && (Math.abs(moveEvent.clientY - startY) < 4 || !canEdit())) return;
      dragging = true;
      row.classList.add("dragging");
      to = dropIndex(moveEvent.clientY, from);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      row.classList.remove("dragging");
      dropLine.hidden = true;
      if (!dragging) select(from);
      else if (to !== undefined) moveLayer(from, to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    event.preventDefault();
    list.focus();
  });

  // Where a row dragged to `y` lands, as an index once it is taken out, and
  // the line that shows it.
  function dropIndex(y: number, from: number): number {
    const rows = [...list.querySelectorAll<HTMLElement>(".canvas-layer-row")];
    let gap = rows.findIndex((row) => {
      const rect = row.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    if (gap === -1) gap = rows.length;
    const wrap = listWrap.getBoundingClientRect();
    const edge =
      gap < rows.length
        ? rows[gap].getBoundingClientRect().top
        : (rows.at(-1)?.getBoundingClientRect().bottom ?? wrap.top);
    dropLine.style.top = `${edge - wrap.top - 1}px`;
    dropLine.hidden = false;
    return gap > from ? gap - 1 : gap;
  }

  list.addEventListener("contextmenu", (event) => {
    const row = (event.target as Element).closest<HTMLElement>(".canvas-layer-row");
    if (!row || (event.target as Element).closest("input")) return;
    event.preventDefault();
    const index = Number(row.dataset.index);
    if (index !== selected) select(index);
    if (!canEdit()) return;
    deps.contextMenu.open({
      at: { x: event.clientX, y: event.clientY },
      ariaLabel: "Layer",
      items: [
        { label: "Rename…", glyph: "var(--icon-text-cursor)", group: "name", run: () => startRename(index) },
        { label: "Duplicate", glyph: "var(--icon-copy-plus)", group: "layer", run: () => duplicateLayer(index) },
        { label: "Delete", glyph: "var(--icon-trash)", group: "layer", danger: true, run: () => deleteLayer(index) },
      ],
    });
  });

  list.addEventListener("keydown", (event) => {
    if (event.key === "F2" && selected !== undefined) {
      event.preventDefault();
      startRename(selected);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (layers.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const at = selected === undefined ? (step > 0 ? 0 : layers.length - 1) : selected + step;
    select(Math.max(0, Math.min(layers.length - 1, at)));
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

  function opacityField(index: number, layer: CanvasLayer): HTMLElement {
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
    const show = (value: number) => {
      output.textContent = `${value}%`;
    };
    // Drawn as it moves, saved where it stops.
    input.addEventListener("input", () => {
      const value = Number(input.value);
      show(value);
      const item = box.children[index] as HTMLElement | undefined;
      if (item && format)
        item.setAttribute("style", format.layerStyle({ ...layer, opacity: value / 100 }, layers.length - index));
    });
    input.addEventListener("change", () => changeLayer(index, { opacity: Number(input.value) / 100 }));
    slider.append(input, output);
    return field("Opacity", slider);
  }

  function drawSettings(): void {
    const layer = selected === undefined ? undefined : layers[selected];
    if (!parsed) {
      settings.hidden = true;
      return;
    }
    settings.hidden = false;
    settingsHeading.textContent = showingCanvas ? "Canvas" : "Layer";
    if (showingCanvas) {
      if (settingsBody.firstChild !== canvasFields) settingsBody.replaceChildren(canvasFields);
      drawCanvasFields();
      return;
    }
    if (selected === undefined || !layer) {
      settingsBody.replaceChildren(
        el("p", "canvas-caption", layers.length ? "Select a layer." : "Add an image to start the canvas."),
      );
      return;
    }
    const index = selected;
    const image = imageOf(layer);
    if (!image) {
      const warning = el("div", "inline-warning", `${layer.src} isn't in the space. The canvas draws without it.`);
      const button = el("button", "btn", "Relink…");
      button.type = "button";
      button.disabled = !canEdit();
      button.addEventListener("click", () => {
        if (!path) return;
        deps.pickImage(button, "Choose the image to link", dirnameOf(path), (target) => void relink(index, target));
      });
      settingsBody.replaceChildren(warning, button);
      return;
    }
    const position = el("div", "canvas-pair");
    const xLabel = el("label", "", "X ");
    xLabel.append(numberInput("X", layer.x, (x) => changeLayer(index, { x })));
    const yLabel = el("label", "", "Y ");
    yLabel.append(numberInput("Y", layer.y, (y) => changeLayer(index, { y })));
    position.append(xLabel, yLabel);
    const size = sizeOf(layer);
    const linked = el("button", "canvas-linked");
    linked.type = "button";
    linked.append(createPathLabel(image.path, pathNames, { type: "file" }));
    linked.addEventListener("click", () => deps.openPath(image.path));
    settingsBody.replaceChildren(
      opacityField(index, layer),
      field("Position", position),
      field("Size", el("span", "", size ? formatDimensions(size.width, size.height) : "…")),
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
    const index = Number(match.value);
    const layer = match.value ? layers[index] : undefined;
    const size = layer && sizeOf(layer);
    match.value = "";
    if (layer && size) resize(size.width, size.height, { x: -layer.x, y: -layer.y });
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
    commit(
      layers.map((layer) => ({ ...layer, x: layer.x + dx, y: layer.y + dy })),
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
    const sized = layers.flatMap((layer, index) => {
      const size = sizeOf(layer);
      return size ? [{ layer, index, size }] : [];
    });
    const placeholder = el("option", "", "A layer's size…");
    placeholder.value = "";
    match.replaceChildren(
      placeholder,
      ...sized.map(({ layer, index, size }) => {
        const option = el("option", "", `${layer.name}, ${size.width} × ${size.height}`);
        option.value = String(index);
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
    const drawn = `${layers.length} ${layers.length === 1 ? "image" : "images"}`;
    appendMetaRow(info.body, "Layers", undrawn ? `${drawn}, ${undrawn} Pragma can't draw` : drawn);
    const files = new Set(layers.map((layer) => layer.src));
    const missing = [...files].filter((src) => !images[src]).length;
    const linked = `${files.size} ${files.size === 1 ? "file" : "files"}${missing ? `, ${missing} missing` : ""}`;
    appendMetaRow(info.body, "Linked", linked);
  }

  // ---- Drawing it all ----

  function draw(): void {
    if (selected !== undefined && selected >= layers.length) selected = layers.length ? layers.length - 1 : undefined;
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
    if (!parsed) group.reportReadout("");
    else
      group.reportReadout(`${layers.length} ${layers.length === 1 ? "layer" : "layers"} · ${width} × ${height}`, {
        label: "Canvas size",
        run: () => showCanvasSettings(),
      });
  }

  // Each layer's image where it lands now: one replaced since, or put back,
  // draws again.
  async function refreshImages(): Promise<void> {
    if (!path || !parsed) return;
    const at = path;
    const srcs = [...new Set(layers.map((layer) => layer.src))];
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
      ...layers
        .filter((layer) => !layer.hidden && !imageOf(layer))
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
    layers = read ? [...read.layers] : [];
    renaming = undefined;
    if (opened) {
      selected = layers.length ? 0 : undefined;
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
      const layer = selected === undefined ? undefined : layers[selected];
      const image = layer && imageOf(layer);
      return image ? { path: image.path, previewing: false } : undefined;
    },
    isOpen: () => parsed !== undefined,
    canEdit,
    addImage,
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
