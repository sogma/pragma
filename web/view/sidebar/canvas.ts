// The Canvas app: the layers of the canvas on screen over what it measures,
// the whole of it small, its color scopes and the color under the pointer,
// then the space's canvases edited last, which are all it shows with none on
// screen. It reads the focused group's canvas, or the other group's while the
// focused one shows something else, and nothing at all while it is hidden.
import { fetchRecentCanvases } from "../../core/apiClient.ts";
import { linkDropEffect } from "../../core/paths.ts";
import * as workspace from "../../core/workspace.ts";
import type { CanvasArea, CanvasColor, CanvasReader, CanvasSample, OpenCanvas } from "../../lib/canvasReader.ts";
import { hexToHsb, hsbToHsl, rgbToHex } from "../../lib/color.ts";
import { type ColorScope, drawColorScope } from "../../lib/colorScopes.ts";
import { el } from "../../lib/dom.ts";
import type { ImageDrag } from "../../lib/entryDrag.ts";
import { takeDrops } from "../../lib/folderCrumbs.ts";
import { createSection, createSectionAction } from "../../lib/section.ts";
import { createSegmented } from "../../lib/segmented.ts";
import { createRecentCanvases, type RecentState } from "../../services/recentCanvases.ts";
import * as settings from "../../services/settings.ts";
import type { RegisteredApp, SidebarApp, SidebarView, SidebarViewsService } from "../../services/sidebarViews.ts";
import type { Tabs } from "../../services/tabs.ts";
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

const NO_CANVASES = "No canvases in this space yet.";

export interface CanvasViewDeps {
  tabs: Pick<Tabs, "onActivate" | "onGroupClosed" | "openSpacePath">;
  canvas: { subscribe(listener: (canvas: OpenCanvas | undefined) => void): () => void };
  // Says when the view shows and hides, the whole sidebar included.
  sidebar: Pick<SidebarViewsService, "subscribe" | "activate">;
  // Asks for a name and a size, and makes it beside the document in front,
  // or for images.
  newCanvas(holding?: NewCanvasImages): void;
  // Reads the images a drag inside the app brings.
  drags: ImageDrag;
  // The app's own, unless a test hands in another.
  fetchRecent?: typeof fetchRecentCanvases;
}

export interface CanvasView extends RegisteredApp {
  /** A file of the space came, went or was saved. */
  noteSpaceChanged(): void;
}

// The canvases of the tabs showing in either group, read from the tabs so the
// rail is right before any pane has opened.
const canvasesShowing = () =>
  workspace.groups().flatMap((group) => {
    const tab = workspace.activeTabOf(group);
    return tab?.kind === "canvas" ? [tab.path] : [];
  });

export function createCanvasView(deps: CanvasViewDeps): CanvasView {
  const panel = el("section", "sidebar-panel canvas-view");
  panel.hidden = true;
  let canvas: OpenCanvas | undefined;
  let showing = false;
  // Until the first canvas has opened or a tab shows something else: a launch
  // on a canvas starts on this view, with nothing in it before the layers.
  let launching = true;

  // ---- Layers ----

  // The canvas's own list and heading buttons, moved in while it is the one
  // on screen. Its keys and its settings are the focused group's, so a press
  // or the keyboard here takes the focus to its group.
  const layersBody = el("div", "canvas-view-layers");
  const layersActions = el("span");
  for (const part of [layersBody, layersActions]) {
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
  layers.element.classList.add("canvas-view-layers-section");

  function tellInSight(): void {
    canvas?.layers?.setInSight(showing && settings.canvasLayersOpen.get());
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
        target instanceof Element && (panel.contains(target) || target.closest(".canvas-stage") !== null),
    },
  };

  // ---- Navigator ----

  const navigatorBody = el("div");
  const map = el("div", "canvas-navigator");
  const picture = el("canvas", "canvas-navigator-picture");
  picture.setAttribute("role", "img");
  picture.setAttribute("aria-label", "The whole canvas, small");
  const frame = el("div", "canvas-navigator-frame");
  map.append(picture, frame);
  navigatorBody.append(map);
  let shown: CanvasArea | undefined;

  function drawNavigator(): void {
    if (!sample) return;
    const { bitmap, width, height, area } = sample;
    map.style.setProperty("--canvas-ratio", String(area.width / area.height));
    picture.width = width;
    picture.height = height;
    if (bitmap) picture.getContext("2d")?.drawImage(bitmap, 0, 0);
    placeFrame();
  }

  // Cut to the canvas, which is all the map shows: panned right off it, the
  // frame lies along the edge it went over.
  function framed() {
    if (!shown || !sample) return;
    const { area } = sample;
    const within = (at: number) => Math.min(1, Math.max(0, at));
    return {
      left: within((shown.x - area.x) / area.width),
      top: within((shown.y - area.y) / area.height),
      right: within((shown.x + shown.width - area.x) / area.width),
      bottom: within((shown.y + shown.height - area.y) / area.height),
    };
  }

  function placeFrame(): void {
    const part = framed();
    frame.hidden = !part;
    if (!part) return;
    frame.style.inset = [part.top, 1 - part.right, 1 - part.bottom, part.left].map((at) => `${at * 100}%`).join(" ");
  }

  // A place on the map, as shares of it.
  function onMap({ clientX, clientY }: MouseEvent) {
    const box = map.getBoundingClientRect();
    return { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height };
  }

  const inFrame = ({ x, y }: { x: number; y: number }, part: NonNullable<ReturnType<typeof framed>>) =>
    x >= part.left && x <= part.right && y >= part.top && y <= part.bottom;

  // Zooms about the point under the pointer, as over the canvas itself. One
  // beside the frame comes to its middle first: zoomed out about a point off
  // the stage, the canvas would shrink away out of sight.
  map.addEventListener(
    "wheel",
    (event) => {
      const reader = canvas?.reader;
      const part = framed();
      if (!reader || !part || !sample) return;
      event.preventDefault();
      const { area } = sample;
      const at = onMap(event);
      const point = { x: area.x + at.x * area.width, y: area.y + at.y * area.height };
      if (!inFrame(at, part)) reader.centerOn(point);
      reader.wheelAt(point, event);
    },
    { passive: false },
  );

  // A press on the frame drags it from where it was taken; one beside it
  // brings its middle there first.
  map.addEventListener("pointerdown", (event) => {
    const reader = canvas?.reader;
    const part = framed();
    if (event.button !== 0 || !reader || !part || !shown || !sample) return;
    event.preventDefault();
    const { area } = sample;
    const press = onMap(event);
    const inside = inFrame(press, part);
    const held = {
      x: inside ? (shown.x + shown.width / 2 - area.x) / area.width - press.x : 0,
      y: inside ? (shown.y + shown.height / 2 - area.y) / area.height - press.y : 0,
    };
    const go = (to: PointerEvent) => {
      const { x, y } = onMap(to);
      const within = (share: number) => Math.min(1, Math.max(0, share));
      reader.centerOn({
        x: area.x + within(x + held.x) * area.width,
        y: area.y + within(y + held.y) * area.height,
      });
    };
    const stop = () => {
      map.removeEventListener("pointermove", go);
      map.removeEventListener("lostpointercapture", stop);
    };
    map.setPointerCapture(event.pointerId);
    map.addEventListener("pointermove", go);
    map.addEventListener("lostpointercapture", stop);
    if (!inside) go(event);
  });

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

  // ---- Recent ----

  const recentBody = el("div", "canvas-recent-body");
  const recentMessage = el("p", "section-message");
  let recentState: RecentState;
  const recentSetting = () => (canvas ? settings.canvasRecentUnderOpen : settings.canvasRecentOpen);
  const recent = createRecentCanvases({
    fetch: deps.fetchRecent ?? fetchRecentCanvases,
    open: (path, place) => void deps.tabs.openSpacePath(path, { place }),
    isOnScreen: (path) => canvasesShowing().includes(path),
    isShowing: () => showing && recentSetting().get(),
    onState(state) {
      recentState = state;
      arrange();
    },
    dragOver: offer,
    drop: (event, path) =>
      dropped(event, (images) => void deps.tabs.openSpacePath(path).then(() => addOnTop(path, images))),
  });
  recentBody.append(recentMessage, recent.element);

  // ---- The panel ----

  const sections = el("div", "canvas-view-sections scroll-end-fade");
  const reason = el("p", "canvas-view-reason");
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
  const recentSection = createSection({
    title: "Recent",
    glyph: "clock",
    body: recentBody,
    open: { get: () => recentSetting().get(), set: (open) => recentSetting().set(open) },
    onToggle: readRecent,
  });
  const newCanvas = newCanvasButton();
  newCanvas.classList.add("canvas-view-new");
  sections.append(layers.element, reason, ...measures.map(({ element }) => element), newCanvas, recentSection.element);
  const empty = el("div", "sidebar-panel-empty");
  empty.append(el("p", undefined, NO_CANVASES), newCanvasButton());
  panel.append(el("h2", "sidebar-title", "Canvas"), sections, empty);

  function newCanvasButton(): HTMLButtonElement {
    const button = el("button", "btn", "New Canvas");
    button.type = "button";
    button.addEventListener("click", () => deps.newCanvas());
    takeDrops(button, offer, (event) => dropped(event, newCanvasFor));
    return button;
  }

  // With no canvas open, neither the list nor its empty state shows before the
  // first read ends.
  function arrange(): void {
    const unread = canvas && unreadable(canvas.reader);
    reason.hidden = !unread;
    reason.textContent = unread ?? "";
    layers.element.hidden = !canvas?.layers;
    for (const { element } of measures) element.hidden = !canvas || unread !== undefined;
    const lists = recentState === "listed" || recentState === "failed";
    newCanvas.hidden = canvas !== undefined || !lists;
    recentSection.element.hidden = !canvas && !lists;
    recentMessage.hidden = recentState !== "failed" && recentState !== "empty";
    recentMessage.textContent = recentState === "empty" ? NO_CANVASES : "The recent canvases couldn't be read.";
    empty.hidden = canvas !== undefined || recentState !== "empty";
    sections.hidden = !empty.hidden;
    if (launching && !canvas && canvasesShowing().length > 0) sections.hidden = empty.hidden = true;
  }

  let followed: (() => void)[] = [];

  // Listens for what the open sections draw, and for nothing while hidden.
  function follow(): void {
    for (const stop of followed) stop();
    followed = [];
    const reader = canvas?.reader;
    if (!showing || !reader?.readsPixels) return;
    if (settings.canvasScopesOpen.get() || settings.canvasNavigatorOpen.get()) followed.push(reader.onSample(sampled));
    if (settings.canvasNavigatorOpen.get()) followed.push(reader.onView(viewed));
    if (settings.canvasColorOpen.get()) followed.push(reader.onColor(drawColor));
    drawScopes();
  }

  function sampled(next: CanvasSample): void {
    sample = next;
    drawScopes();
    if (settings.canvasNavigatorOpen.get()) drawNavigator();
  }

  function viewed(area: CanvasArea): void {
    shown = area;
    placeFrame();
  }

  function setCanvas(next: OpenCanvas | undefined): void {
    const was = canvas;
    canvas = next;
    if (next) launching = false;
    sample = shown = undefined;
    if (next?.layers !== was?.layers) {
      was?.layers?.setInSight(false);
      mountLayers();
    }
    recentSection.refresh();
    arrange();
    recent.follow(next?.path);
    if (was && !next) readRecent();
    drawColor(undefined);
    placeFrame();
    follow();
  }

  // Folded under an open canvas, the list is not read: each read walks the
  // whole space, and every save of the canvas would ask for one.
  const listsRecent = () => showing && (!canvas || recentSetting().get());

  function readRecent(): void {
    if (!listsRecent()) return;
    recent.writeTimes();
    recent.refresh();
  }

  function unreadable(reader: CanvasReader | undefined): string | undefined {
    if (!reader) return "This file isn't a canvas Pragma can read.";
    if (!reader.readsPixels) return "This browser can't read a canvas's colors. The desktop app can.";
  }

  settings.canvasScope.subscribe(arrangeScopes);
  settings.canvasScopesAll.subscribe(arrangeScopes);
  deps.canvas.subscribe(setCanvas);
  deps.sidebar.subscribe(({ activeId, hidden }) => {
    const now = activeId === CANVAS_VIEW_ID && !hidden;
    if (now === showing) return;
    showing = now;
    tellInSight();
    follow();
    readRecent();
  });
  new ResizeObserver(drawScopes).observe(scopesBody);

  deps.tabs.onActivate(() => {
    if (!launching || canvasesShowing().length > 0) return;
    launching = false;
    arrange();
  });
  // A canvas counts once it has opened, not as its tab is picked: the rail
  // would come here first, and show the recent ones until the layers arrive.
  const onScreen: SidebarApp["onScreen"] = {
    get: () => canvasesShowing().length > 0 && (canvas !== undefined || launching),
    onChange(listener) {
      const offs = [
        deps.tabs.onActivate(listener),
        deps.tabs.onGroupClosed(listener),
        deps.canvas.subscribe(() => listener()),
      ];
      return () => {
        for (const off of offs) off();
      };
    },
  };
  // One leaving the group beside is no change of the canvas read here.
  onScreen.onChange(() => recent.follow(canvas?.path));

  return {
    id: CANVAS_VIEW_ID,
    label: "Canvas",
    icon: ICON,
    panel,
    drop: railDrop,
    app: {
      onScreen,
      always: settings.canvasOnRail,
      description: "Show even when no canvas is open.",
    },
    noteSpaceChanged() {
      if (listsRecent()) recent.refresh();
    },
  };
}
