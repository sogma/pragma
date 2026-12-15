// A canvas's tab (docs/protocol.md's "Canvases"): the canvas on a plain
// stage, panned and zoomed as a Flow's graph is, its layers listed in the
// inspector's Layers tab and its facts in Info.
//
// The stage draws the parsed canvas with the file's own stylesheet and each
// layer's derived style, built here, never by mounting the file's bytes, so a
// hostile file runs nothing. Each image comes through the still route, under
// its version, so a replaced image draws anew and the edits stay.
//
// A save patches the file's text, as the format's writer does everywhere. The
// writer reads with an HTML parser, loaded with the first canvas opened.
import type { CanvasFileResponse, CanvasLayerImage } from "../../../src/protocol/api.ts";
import type { CanvasLayer, ParsedCanvas } from "../../../src/protocol/canvasFile.ts";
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
}

export interface CanvasPane extends EditorPane {
  /** Whether a canvas is open and read, read-only or not. */
  isOpen(): boolean;
  /** Whether the open canvas can be changed: open, read, and not read-only. */
  canEdit(): boolean;
  addImage(anchor?: HTMLElement): void;
  exportPng(): Promise<void>;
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
    id: "canvas.addImage",
    label: "Add image…",
    when: (context) => canvasOf(context.pane)?.canEdit() ?? false,
    run: (context) => canvasOf(context.pane)?.addImage(),
  });
  menus.register("editor.toolbar", (context) =>
    context.tab.kind === "canvas"
      ? [
          { command: "canvas.exportPng", group: "canvas-export", glyph: "var(--icon-image)" },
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
  group: Pick<PaneGroup, "element" | "reportReadout" | "announce" | "rendered">,
  deps: CanvasPaneDeps,
): CanvasPane {
  let format: CanvasFormat | undefined;
  let path: string | undefined;
  let parsed: ParsedCanvas | undefined;
  let layers: CanvasLayer[] = [];
  let images: Record<string, CanvasLayerImage> = {};
  let selected: number | undefined;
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
  // stage resizes.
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
        const item = el("li");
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

  function drawSelection(): void {
    const layer = selected === undefined ? undefined : layers[selected];
    const size = layer && sizeOf(layer);
    outline.hidden = !layer || !size;
    if (!layer || !size) return;
    Object.assign(outline.style, {
      left: `${layer.x}px`,
      top: `${layer.y}px`,
      width: `${size.width}px`,
      height: `${size.height}px`,
    });
  }

  // The top layer drawn under the pointer.
  function layerAt(event: MouseEvent): number | undefined {
    const rect = box.getBoundingClientRect();
    const x = (event.clientX - rect.left) / view.zoom;
    const y = (event.clientY - rect.top) / view.zoom;
    const index = layers.findIndex((layer) => {
      const size = sizeOf(layer);
      return (
        size !== undefined && x >= layer.x && y >= layer.y && x < layer.x + size.width && y < layer.y + size.height
      );
    });
    return index === -1 ? undefined : index;
  }
  stage.addEventListener("click", (event) => {
    const index = layerAt(event);
    if (index !== undefined) select(index);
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

  // Writes the layers and size into the file's text, reads that back, so the
  // next edit patches what was written, and saves it.
  function commit(next: readonly CanvasLayer[], size: Size = canvasSize()): void {
    if (!format || !parsed || !path || !canEdit()) return;
    const content = format.writeCanvas(parsed, { ...size, layers: next }, path);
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

  function changeLayer(index: number, change: Partial<Pick<CanvasLayer, "src" | "x" | "y" | "opacity">>): void {
    const layer = layers[index];
    if (!layer) return;
    const next = [...layers];
    next[index] = { ...layer, ...change };
    commit(next);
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

  // The first image sizes an empty canvas; each later one comes in at its
  // own size, centered, above the selected layer.
  async function addImageFrom(target: string): Promise<void> {
    const at = path;
    const linked = await linkTo(target);
    if (!linked || at !== path) return;
    const size = await measure(linked.image);
    if (!size || at !== path || !canEdit()) return;
    const empty = layers.length === 0;
    const canvas = empty ? size : canvasSize();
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

  function drawList(): void {
    list.replaceChildren(
      ...layers.map((layer, index) => {
        const image = imageOf(layer);
        const row = el("div", "canvas-layer-row");
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(index === selected));
        row.dataset.index = String(index);
        row.classList.toggle("missing", !image);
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
          el("span", "canvas-layer-name", layer.name),
          el("span", "canvas-layer-detail", detailOf(layer)),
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
    if (!row || event.button !== 0) return;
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

  list.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    if (layers.length === 0) return;
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    const at = selected === undefined ? (step > 0 ? 0 : layers.length - 1) : selected + step;
    select(Math.max(0, Math.min(layers.length - 1, at)));
  });

  // ---- The selected layer's settings ----

  function field(label: string, control: HTMLElement): HTMLElement {
    const row = el("div", "canvas-field");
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

  // ---- Info ----

  const info = createInspectorSection("Canvas");
  info.body.className = "meta-rows";

  function drawInfo(): void {
    info.section.hidden = !parsed;
    info.body.replaceChildren();
    if (!parsed) return;
    const { width, height } = canvasSize();
    appendMetaRow(info.body, "Dimensions", formatDimensions(width, height));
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
    group.reportReadout(
      parsed ? `${layers.length} ${layers.length === 1 ? "layer" : "layers"} · ${width} × ${height}` : "",
    );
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
      ...layers.filter((layer) => !imageOf(layer)).map((layer) => ({ name: layer.name, why: "missing" as const })),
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
    layers = read ? [...read.layers] : [];
    if (opened) {
      selected = layers.length ? 0 : undefined;
      fitted = true;
    }
    draw();
    if (fitted) fitCanvas();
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
    dispose() {
      resizes.disconnect();
      panZoom.destroy();
      zoom.dispose();
    },
  };
  return pane;
}
