// The Canvas app (documentApp.ts): the layers of the canvas on screen over
// what it measures, the whole of it small, its color scopes and the color
// under the pointer. It reads nothing of the canvas while it is hidden.
import { fetchRecentCanvases } from "../../core/apiClient.ts";
import { linkDropEffect } from "../../core/paths.ts";
import type { CanvasColor, CanvasReader, CanvasSample, OpenCanvas } from "../../lib/canvasReader.ts";
import { hexToHsb, hsbToHsl, rgbToHex } from "../../lib/color.ts";
import { type ColorScope, drawColorScope } from "../../lib/colorScopes.ts";
import { el } from "../../lib/dom.ts";
import type { ImageDrag } from "../../lib/entryDrag.ts";
import { createNavigator } from "../../lib/navigator.ts";
import { createSection, createSectionAction } from "../../lib/section.ts";
import { createSegmented } from "../../lib/segmented.ts";
import { createDocumentApp, type DocumentApp, type DocumentAppDeps } from "../../services/documentApp.ts";
import { createRecentCanvases } from "../../services/recentCanvases.ts";
import * as settings from "../../services/settings.ts";
import type { SidebarView, SidebarViewsService } from "../../services/sidebarViews.ts";
import type { NewCanvasImages } from "../../services/treeActions.ts";

export const CANVAS_VIEW_ID = "canvas";

// --icon-canvas at the rail's size, inline as every rail glyph is.
const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="currentColor">
  <path fill-rule="evenodd" d="M2.02 4.48A2.36 2.36 0 0 1 4.39 2.11L19.61 2.11A2.36 2.36 0 0 1 21.98 4.48L21.98 19.52A2.36 2.36 0 0 1 19.61 21.89L4.39 21.89A2.36 2.36 0 0 1 2.02 19.52ZM12.11 3.02L19.57 3.02A1.46 1.46 0 0 1 21.02 4.48L21.02 19.48A1.46 1.46 0 0 1 19.57 20.93L12.11 20.93ZM15.23 7.84A2.11 2.11 0 1 1 19.45 7.84A2.11 2.11 0 1 1 15.23 7.84ZM12.11 16.43L15.33 12.76A0.41 0.41 0 0 1 15.96 12.78L20.39 18.55A0.55 0.55 0 0 1 19.96 19.43L12.11 19.43ZM4.77 8.48A2.04 2.04 0 1 1 8.86 8.48A2.04 2.04 0 1 1 4.77 8.48ZM12.11 16.52L8.94 13.22A0.41 0.41 0 0 0 8.32 13.25L3.96 18.73A0.55 0.55 0 0 0 4.38 19.61L12.11 19.61Z" />
</svg>`;

// `label` is what fits its segment, `name` the whole of it.
const SCOPES: readonly { scope: ColorScope; label: string; name: string }[] = [
  { scope: "histogram", label: "Histogram", name: "Histogram" },
  { scope: "waveform", label: "Waveform", name: "Waveform" },
  { scope: "parade", label: "Parade", name: "RGB parade" },
  { scope: "vectorscope", label: "Vector", name: "Vectorscope" },
];

export interface CanvasViewDeps extends DocumentAppDeps {
  canvas: { subscribe(listener: (canvas: OpenCanvas | undefined) => void): () => void };
  sidebar: Pick<SidebarViewsService, "subscribe" | "activate">;
  // Asks for a name and a size, and makes it beside the document in front,
  // or for images.
  newCanvas(holding?: NewCanvasImages): void;
  // Reads the images a drag inside the app brings.
  drags: ImageDrag;
  // The app's own, unless a test hands in another.
  fetchRecent?: typeof fetchRecentCanvases;
}

export function createCanvasView(deps: CanvasViewDeps): DocumentApp {
  let canvas: OpenCanvas | undefined;
  let showing = false;

  // ---- Layers and History ----

  // The canvas's keys and settings belong to the focused group, so a press
  // or the keyboard in either list takes the focus to its group.
  const layersBody = el("div", "canvas-view-layers");
  const layersActions = el("span");
  const historyBody = el("div", "canvas-view-history");
  for (const part of [layersBody, layersActions, historyBody]) {
    part.addEventListener("pointerdown", () => canvas?.focus(), { capture: true });
    part.addEventListener("focusin", () => canvas?.focus());
  }
  const layers = createSection({
    title: "Layers",
    glyph: "list-tree",
    body: layersBody,
    action: layersActions,
    open: settings.canvasLayersOpen,
    onToggle: tellInSight,
  });
  layers.element.classList.add("document-app-main");

  const history = createSection({
    title: "History",
    glyph: "history",
    body: historyBody,
    open: settings.canvasHistoryOpen,
    onToggle: tellHistoryInSight,
  });

  function tellInSight(): void {
    canvas?.layers?.setInSight(showing && settings.canvasLayersOpen.get());
  }

  function tellHistoryInSight(): void {
    canvas?.history?.setInSight(showing && settings.canvasHistoryOpen.get());
  }

  let unwatch: (() => void) | undefined;
  function mountLayers(): void {
    unwatch?.();
    const part = canvas?.layers;
    layersBody.replaceChildren(...(part ? [part.element] : []));
    layersActions.replaceChildren(...(part ? [part.actions] : []));
    unwatch = part?.onReveal(showLayers);
    tellInSight();
  }

  function showLayers(): void {
    layers.setOpen(true);
    deps.sidebar.activate(CANVAS_VIEW_ID);
  }

  // ---- Images dragged in ----

  // The canvas on screen takes them itself. With none, New Canvas and the
  // recent ones do, the canvas opening first.
  const offer = (event: DragEvent) => {
    if (!deps.drags.carriesImages(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = linkDropEffect(event);
  };

  function dropped(event: DragEvent, take: (images: readonly string[]) => void): void {
    const images = deps.drags.droppedImages(event);
    if (!images.length) return;
    event.preventDefault();
    take(images);
  }

  function addOnTop(path: string, images: readonly string[]): void {
    if (canvas?.path === path) void canvas.layers?.addImages(images, "top");
  }

  const newCanvasFor = (images: readonly string[]) =>
    deps.newCanvas({ images, opened: (path) => addOnTop(path, images) });

  const railDrop: SidebarView["drop"] = {
    takes: (event) => deps.drags.carriesImages(event) && (!canvas || canvas.layers?.takesImages() === true),
    async run(event) {
      const images = deps.drags.droppedImages(event);
      if (!images.length) return false;
      if (canvas) {
        canvas.focus();
        return (await canvas.layers?.addImages(images)) ?? false;
      }
      newCanvasFor(images);
      return false;
    },
    rest: {
      open: showLayers,
      landed: ({ target }) =>
        target instanceof Element && (app.panel.contains(target) || target.closest(".canvas-stage") !== null),
    },
  };

  // ---- Navigator ----

  const picture = el("canvas");
  picture.setAttribute("role", "img");
  picture.setAttribute("aria-label", "The whole canvas, small");
  const navigator = createNavigator(picture, () => canvas?.reader);
  const navigatorBody = el("div");
  navigatorBody.append(navigator.element);

  function drawNavigator({ bitmap, width, height, area }: CanvasSample): void {
    picture.width = width;
    picture.height = height;
    if (bitmap) picture.getContext("2d")?.drawImage(bitmap, 0, 0);
    navigator.cover(area);
  }

  // ---- Scopes ----

  const scopesBody = el("div");
  const choice = createSegmented(
    "Scope",
    SCOPES.map(({ scope, label }) => ({ value: scope, label, className: "" })),
    (scope) => settings.canvasScope.set(scope),
  );
  choice.element.classList.add("canvas-scope-choice");
  for (const { scope, label, name } of SCOPES) if (label !== name) choice.setTooltip(scope, name);
  const one = scopeCanvas();
  const four = el("div", "canvas-scopes-all");
  const small = SCOPES.map(({ scope, name }) => {
    const canvas = scopeCanvas();
    const button = el("button", "canvas-scope-small");
    button.type = "button";
    button.setAttribute("aria-label", `Show ${name} alone`);
    button.append(canvas, el("span", undefined, name));
    button.addEventListener("click", () => {
      settings.canvasScope.set(scope);
      settings.canvasScopesAll.set(false);
    });
    four.append(button);
    return { scope, canvas };
  });
  scopesBody.append(choice.element, one, four);
  const allToggle = createSectionAction("Show all four scopes", "layout-grid", () =>
    settings.canvasScopesAll.set(!settings.canvasScopesAll.get()),
  );
  allToggle.classList.add("icon-toggle");

  function scopeCanvas(): HTMLCanvasElement {
    const canvas = el("canvas", "canvas-scope");
    canvas.setAttribute("role", "img");
    return canvas;
  }

  let sample: CanvasSample | undefined;
  function drawScopes(): void {
    if (!showing || !settings.canvasScopesOpen.get()) return;
    const picture = sample?.pixels.length ? sample : undefined;
    const draw = (canvas: HTMLCanvasElement, scope: ColorScope, isSmall: boolean) => {
      const { clientWidth: width, clientHeight: height } = canvas;
      if (width && height) drawColorScope(canvas, scope, picture, { width, height, small: isSmall });
    };
    if (settings.canvasScopesAll.get()) for (const { scope, canvas } of small) draw(canvas, scope, true);
    else draw(one, settings.canvasScope.get(), false);
  }

  function arrangeScopes(): void {
    const all = settings.canvasScopesAll.get();
    const scope = settings.canvasScope.get();
    allToggle.setAttribute("aria-pressed", String(all));
    choice.element.hidden = one.hidden = all;
    four.hidden = !all;
    choice.select(scope);
    one.setAttribute("aria-label", `${SCOPES.find((each) => each.scope === scope)?.name} of the whole canvas`);
    drawScopes();
  }

  // ---- Color ----

  const colorBody = el("div");
  const hint = el("p", "canvas-color-hint", "Point at the canvas to read a color.");
  const reading = el("div", "canvas-color");
  const swatch = el("span", "canvas-color-swatch");
  swatch.setAttribute("role", "img");
  const values = {} as Record<"R" | "G" | "B" | "H" | "S" | "L", HTMLElement>;
  const numbers = [["R", "G", "B"] as const, ["H", "S", "L"] as const].map((keys) => {
    const column = el("div", "canvas-color-values");
    for (const key of keys) {
      values[key] = el("span");
      column.append(el("span", "canvas-color-key", key), values[key]);
    }
    return column;
  });
  const hex = el("span", "canvas-color-hex");
  const place = el("span", "canvas-color-place");
  const foot = el("div", "canvas-color-foot");
  foot.append(hex, place);
  reading.append(swatch, ...numbers, foot);
  colorBody.append(hint, reading);

  function drawColor(color: CanvasColor | undefined): void {
    hint.hidden = color !== undefined;
    reading.hidden = !color;
    if (!color) return;
    const [r, g, b, alpha] = color.rgba;
    const name = rgbToHex([r, g, b]).toUpperCase();
    const opacity = Math.round((alpha / 255) * 100);
    const { h, s, b: brightness } = hexToHsb(name);
    const [saturation, lightness] = hsbToHsl(s, brightness);
    const texts = {
      R: String(r),
      G: String(g),
      B: String(b),
      H: `${Math.round(h) % 360}°`,
      S: `${Math.round(saturation * 100)}%`,
      L: `${Math.round(lightness * 100)}%`,
    };
    // A clear pixel has no color to give, whatever bytes it holds.
    for (const [key, text] of Object.entries(texts)) values[key as keyof typeof texts].textContent = alpha ? text : "–";
    hex.textContent = !alpha ? "Transparent" : opacity < 100 ? `${name} · ${opacity}%` : name;
    place.textContent = `${color.x}, ${color.y}`;
    swatch.style.setProperty("--canvas-color", `rgb(${r} ${g} ${b} / ${alpha / 255})`);
    swatch.setAttribute("aria-label", hex.textContent);
  }

  // ---- The panel ----

  const reason = el("p", "document-app-reason");
  const measures = [
    createSection({
      title: "Navigator",
      glyph: "compass",
      body: navigatorBody,
      open: settings.canvasNavigatorOpen,
      onToggle: follow,
    }),
    createSection({
      title: "Scopes",
      glyph: "levels",
      body: scopesBody,
      action: allToggle,
      open: settings.canvasScopesOpen,
      onToggle: follow,
    }),
    createSection({
      title: "Color",
      glyph: "eyedropper",
      body: colorBody,
      open: settings.canvasColorOpen,
      onToggle: follow,
    }),
  ];

  let followed: (() => void)[] = [];

  // Listens for what the open sections draw, and for nothing while hidden.
  function follow(): void {
    for (const stop of followed) stop();
    followed = [];
    const reader = canvas?.reader;
    if (!showing || !reader?.readsPixels) return;
    if (settings.canvasScopesOpen.get() || settings.canvasNavigatorOpen.get()) followed.push(reader.onSample(sampled));
    if (settings.canvasNavigatorOpen.get()) followed.push(reader.onView(navigator.frame));
    if (settings.canvasColorOpen.get()) followed.push(reader.onColor(drawColor));
    drawScopes();
  }

  function sampled(next: CanvasSample): void {
    sample = next;
    drawScopes();
    if (settings.canvasNavigatorOpen.get()) drawNavigator(next);
  }

  function setCanvas(next: OpenCanvas | undefined): void {
    const was = canvas;
    canvas = next;
    sample = undefined;
    if (next?.layers !== was?.layers) {
      was?.layers?.setInSight(false);
      mountLayers();
    }
    if (next?.history !== was?.history) {
      was?.history?.setInSight(false);
      historyBody.replaceChildren(...(next?.history ? [next.history.element] : []));
      tellHistoryInSight();
    }
    const unread = next && unreadable(next.reader);
    reason.hidden = !unread;
    reason.textContent = unread ?? "";
    layers.element.hidden = !next?.layers;
    history.element.hidden = !next?.history;
    for (const { element } of measures) element.hidden = !next || unread !== undefined;
    drawColor(undefined);
    navigator.cover(undefined);
    navigator.frame(undefined);
    follow();
  }

  function unreadable(reader: CanvasReader | undefined): string | undefined {
    if (!reader) return "This file isn't a canvas Pragma can read.";
    if (!reader.readsPixels) return "This browser can't read a canvas's colors. The desktop app can.";
  }

  settings.canvasScope.subscribe(arrangeScopes);
  settings.canvasScopesAll.subscribe(arrangeScopes);
  new ResizeObserver(drawScopes).observe(scopesBody);

  const app = createDocumentApp(
    {
      id: CANVAS_VIEW_ID,
      label: "Canvas",
      icon: ICON,
      className: "canvas-view",
      kind: "canvas",
      document: deps.canvas,
      rail: { always: settings.canvasOnRail, description: "Show even when no canvas is open." },
      sections: [layers.element, history.element, reason, ...measures.map(({ element }) => element)],
      onDocument: setCanvas,
      onShowing(now) {
        showing = now;
        tellInSight();
        tellHistoryInSight();
        follow();
      },
      create: {
        label: "New Canvas",
        glyph: "canvas",
        run: () => deps.newCanvas(),
        drops: { over: offer, land: (event) => dropped(event, newCanvasFor) },
      },
      recent: {
        title: "Recent",
        open: settings.canvasRecentOpen,
        underOpen: settings.canvasRecentUnderOpen,
        none: "No canvases in this space yet.",
        failed: "The recent canvases couldn't be read.",
        list: (host) =>
          createRecentCanvases({
            ...host,
            fetch: deps.fetchRecent ?? fetchRecentCanvases,
            dragOver: offer,
            drop: (event, path) =>
              dropped(event, (images) => void deps.tabs.openSpacePath(path).then(() => addOnTop(path, images))),
          }),
      },
    },
    deps,
  );
  return { ...app, drop: railDrop };
}
