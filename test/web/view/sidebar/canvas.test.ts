// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentCanvas } from "../../../../src/protocol/api.ts";
import type { Tab } from "../../../../web/core/apiClient.ts";
import * as workspace from "../../../../web/core/workspace.ts";
import type {
  CanvasArea,
  CanvasColor,
  CanvasLayersPart,
  CanvasReader,
  CanvasSample,
  OpenCanvas,
} from "../../../../web/lib/canvasReader.ts";
import { drawColorScope } from "../../../../web/lib/colorScopes.ts";
import { Emitter } from "../../../../web/lib/emitter.ts";
import * as settings from "../../../../web/services/settings.ts";
import type { SidebarState } from "../../../../web/services/sidebarViews.ts";
import { CANVAS_VIEW_ID, type CanvasViewDeps, createCanvasView } from "../../../../web/view/sidebar/canvas.ts";

// jsdom paints no canvas: what each scope is asked to draw is what a test sees.
vi.mock("../../../../web/lib/colorScopes.ts", () => ({ drawColorScope: vi.fn() }));

let undo: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("ImageData", class {});
  const getContext = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(260);
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(190);
  undo = [() => getContext.mockRestore(), () => width.mockRestore(), () => height.mockRestore()];
  settings.canvasScope.set("histogram");
  settings.canvasScopesAll.set(false);
  settings.canvasHistoryOpen.set(false);
  for (const open of [
    settings.canvasLayersOpen,
    settings.canvasScopesOpen,
    settings.canvasNavigatorOpen,
    settings.canvasColorOpen,
    settings.canvasRecentOpen,
    settings.canvasRecentUnderOpen,
    settings.canvasOnRail,
  ])
    open.set(true);
  vi.mocked(drawColorScope).mockClear();
});

afterEach(() => {
  for (const each of undo) each();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function fakeReader(readsPixels = true) {
  const heard = {
    sample: new Set<(sample: CanvasSample) => void>(),
    view: new Set<(shown: CanvasArea) => void>(),
    color: new Set<(color: CanvasColor | undefined) => void>(),
  };
  const on =
    <T>(listeners: Set<(value: T) => void>) =>
    (listener: (value: T) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
  const centerOn = vi.fn();
  const wheelAt = vi.fn();
  const reader: CanvasReader = {
    readsPixels,
    onSample: on(heard.sample) as CanvasReader["onSample"],
    onView: on(heard.view) as CanvasReader["onView"],
    onColor: on(heard.color) as CanvasReader["onColor"],
    centerOn,
    wheelAt,
  };
  const listening = () => [heard.sample.size, heard.view.size, heard.color.size];
  const tell = {
    sample: (sample: CanvasSample) => {
      for (const listener of heard.sample) listener(sample);
    },
    view: (shown: CanvasArea) => {
      for (const listener of heard.view) listener(shown);
    },
    color: (color: CanvasColor | undefined) => {
      for (const listener of heard.color) listener(color);
    },
  };
  return { reader, listening, tell, centerOn, wheelAt };
}

function fakeLayers(name = "Sky") {
  const wanted = new Set<() => void>();
  const element = document.createElement("div");
  element.className = "canvas-layers";
  element.append(Object.assign(document.createElement("button"), { textContent: name }));
  const actions = document.createElement("span");
  actions.append(Object.assign(document.createElement("button"), { textContent: `Add to ${name}` }));
  const setInSight = vi.fn();
  const takesImages = vi.fn(() => true);
  const addImages = vi.fn<CanvasLayersPart["addImages"]>(async () => true);
  const layers: CanvasLayersPart = {
    element,
    actions,
    setInSight,
    onReveal(listener) {
      wanted.add(listener);
      return () => wanted.delete(listener);
    },
    takesImages,
    addImages,
  };
  return { layers, setInSight, wanted, takesImages, addImages };
}

// A file that can't be read has neither a reader nor lists.
const openCanvas = (path: string, reader?: CanvasReader, layers = reader && fakeLayers().layers) => ({
  path,
  reader,
  layers,
  history: reader && { element: document.createElement("div"), setInSight: vi.fn() },
  focus: vi.fn(),
});

const SECTIONS = ["Layers", "History", "Navigator", "Scopes", "Color", "Recent"];

const SAMPLE: CanvasSample = {
  bitmap: document.createElement("canvas"),
  pixels: new Uint8ClampedArray([1, 2, 3, 255]),
  width: 1,
  height: 1,
  area: { x: 0, y: 0, width: 400, height: 200 },
};

const RECENT: RecentCanvas[] = [
  { path: "art/poster.canvas.html", modified: "2026-12-24T10:00:00.000Z" },
  { path: "cover.canvas.html", modified: "2026-12-20T10:00:00.000Z" },
];

function setup({ open = true, showing = true, reads = true, recent = RECENT } = {}) {
  const read = fakeReader(reads);
  const list = fakeLayers();
  const shown = open ? openCanvas("art/poster.canvas.html", read.reader, list.layers) : undefined;
  const canvas = new Emitter<OpenCanvas | undefined>(shown);
  const state = (activeId: string, hidden = false): SidebarState => ({ views: [], activeId, hidden });
  const activate = vi.fn();
  const sidebar = Object.assign(new Emitter<SidebarState>(state(showing ? CANVAS_VIEW_ID : "space")), { activate });
  const heardTabs = new Emitter<void>(undefined);
  const onTabs = (listener: unknown) => heardTabs.subscribe(listener as () => void);
  const openSpacePath = vi.fn(async () => undefined);
  const tabs = { onActivate: onTabs, onGroupClosed: onTabs, openSpacePath };
  const asked = { newCanvas: vi.fn<CanvasViewDeps["newCanvas"]>() };
  const dragged: { images: string[] } = { images: [] };
  const drags = { carriesImages: () => dragged.images.length > 0, droppedImages: () => dragged.images };
  const fetchRecent = vi.fn(async () => ({ canvases: recent }));
  const view = createCanvasView({ tabs, canvas, sidebar, ...asked, drags, fetchRecent });
  view.panel.hidden = false;
  document.body.append(view.panel);
  const $ = <E extends HTMLElement>(selector: string) => view.panel.querySelector<E>(selector) as E;
  const button = (name: string) =>
    [...view.panel.querySelectorAll("button")].find(
      (each) => each.textContent === name || each.getAttribute("aria-label") === name,
    ) as HTMLButtonElement;
  const sections = () =>
    [...view.panel.querySelectorAll<HTMLElement>(".sidebar-section.fold")].flatMap((section) =>
      section.hidden || section.closest("[hidden]") ? [] : (section.querySelector(".section-title")?.textContent ?? []),
    );
  const rows = () => [...view.panel.querySelectorAll<HTMLElement>(".recent-file-name")].map((name) => name.textContent);
  const current = () => view.panel.querySelector<HTMLElement>(".recent-file[aria-current]")?.dataset.path;
  const switchedTab = () => heardTabs.set();
  return {
    ...{ view, canvas, shown, sidebar, state, $, button, sections, rows, current, switchedTab, fetchRecent },
    ...{ ...asked, dragged, openSpacePath, ...read, ...list },
  };
}

// On the page now: the settings are the app's own, so an earlier test's view
// still hears them.
const drawn = () =>
  vi
    .mocked(drawColorScope)
    .mock.calls.filter(([canvas]) => canvas.isConnected)
    .map(([, scope, picture]) => [scope, picture !== undefined]);

describe("the Canvas view", () => {
  describe("with a canvas's tab in front", () => {
    const group = workspace.focusedGroup();
    const was = group.tabs;
    const poster: Tab = { kind: "canvas", path: "art/poster.canvas.html" };
    const show = (...tabs: Tab[]) => {
      group.tabs = tabs;
      group.activeTabIndex = 0;
    };
    afterEach(() => {
      group.tabs = was;
    });

    it("counts as on screen once the canvas has opened, until its tab gives way", () => {
      show({ kind: "empty" }, poster);
      const { view, canvas, switchedTab, layers } = setup({ open: false });
      const heard = vi.fn();
      view.app.onScreen.onChange(heard);
      switchedTab();
      expect(view.app.onScreen.get()).toBe(false);
      show(poster, { kind: "empty" });
      switchedTab();
      expect(view.app.onScreen.get()).toBe(false);
      heard.mockClear();
      canvas.set(openCanvas(poster.path, fakeReader().reader, layers));
      expect(heard).toHaveBeenCalled();
      expect(view.app.onScreen.get()).toBe(true);
      show({ kind: "empty" }, poster);
      expect(view.app.onScreen.get()).toBe(false);
    });

    it("counts from the start at a launch, and shows nothing before the layers", async () => {
      show(poster);
      const { view, canvas, sections, layers, fetchRecent, button } = setup({ open: false });
      expect(view.app.onScreen.get()).toBe(true);
      await vi.waitFor(() => expect(fetchRecent).toHaveBeenCalled());
      await fetchRecent.mock.results[0].value;
      expect(sections()).toEqual([]);
      expect(button("New Canvas").closest("[hidden]")).not.toBeNull();
      canvas.set(openCanvas(poster.path, fakeReader().reader, layers));
      expect(sections()[0]).toBe("Layers");
    });

    it("lists the recent ones where the canvas of a launch gave way before it opened", async () => {
      show(poster);
      const { view, sections, switchedTab } = setup({ open: false });
      show({ kind: "empty" });
      switchedTab();
      expect(view.app.onScreen.get()).toBe(false);
      await vi.waitFor(() => expect(sections()).toEqual(["Recent"]));
    });

    it("counts no more once the launch is over without it, until it opens", async () => {
      show(poster);
      const { view, canvas, sections, layers } = setup({ open: false });
      const heard = vi.fn();
      view.app.onScreen.onChange(() => heard(view.app.onScreen.get()));
      heard.mockClear();
      view.noteLaunched();
      expect(heard.mock.calls).toEqual([[false]]);
      await vi.waitFor(() => expect(sections()).toEqual(["Recent"]));
      canvas.set(openCanvas(poster.path, fakeReader().reader, layers));
      expect(heard).toHaveBeenLastCalledWith(true);
      expect(sections()[0]).toBe("Layers");
    });

    it("stays on screen as the launch ends where it has opened", () => {
      show(poster);
      const { view } = setup();
      view.noteLaunched();
      expect(view.app.onScreen.get()).toBe(true);
    });
  });

  it("puts History just below Layers and shows only Recent with no canvas open", async () => {
    const { $, canvas, sections, button } = setup();
    expect($(".sidebar-title").textContent).toBe("Canvas");
    expect(sections()).toEqual(SECTIONS);
    expect(button("New Canvas").closest("[hidden]")).not.toBeNull();
    canvas.set(undefined);
    await vi.waitFor(() => expect(sections()).toEqual(["Recent"]));
    expect(button("New Canvas").closest("[hidden]")).toBeNull();
  });

  it("shows the layers of the canvas on screen and their heading's buttons, another's in their place", () => {
    const { $, canvas, layers, setInSight, wanted } = setup();
    expect($(".canvas-view-layers").firstElementChild).toBe(layers.element);
    expect(layers.actions.closest(".section-header")).not.toBeNull();
    const next = fakeLayers("Sea");
    canvas.set(openCanvas("cover.canvas.html", fakeReader().reader, next.layers));
    expect([...$(".canvas-view-layers").children]).toEqual([next.layers.element]);
    expect([layers.actions.isConnected, next.layers.actions.isConnected]).toEqual([false, true]);
    expect([setInSight.mock.lastCall, next.setInSight.mock.lastCall]).toEqual([[false], [true]]);
    expect([wanted.size, next.wanted.size]).toEqual([0, 1]);
    canvas.set(undefined);
    expect([$(".canvas-view-layers").childElementCount, next.wanted.size]).toEqual([0, 0]);
  });

  it("says whether the list can be seen as the section folds and the view hides", () => {
    const { sidebar, state, button, setInSight } = setup();
    expect(setInSight).toHaveBeenLastCalledWith(true);
    button("Layers").click();
    expect(setInSight).toHaveBeenLastCalledWith(false);
    button("Layers").click();
    expect(setInSight).toHaveBeenLastCalledWith(true);
    sidebar.set(state(CANVAS_VIEW_ID, true));
    expect(setInSight).toHaveBeenLastCalledWith(false);
    sidebar.set(state("space"));
    expect(setInSight).toHaveBeenLastCalledWith(false);
  });

  it("follows the visible canvas's History only while the section and sidebar are open", () => {
    const { canvas, shown, sidebar, state, button, $ } = setup();
    const list = $(".canvas-view-history");
    expect(list.firstElementChild).toBe(shown?.history?.element);
    expect(button("History").getAttribute("aria-expanded")).toBe("false");
    expect(shown?.history?.setInSight).toHaveBeenLastCalledWith(false);
    button("History").click();
    expect(settings.canvasHistoryOpen.get()).toBe(true);
    expect(shown?.history?.setInSight).toHaveBeenLastCalledWith(true);
    sidebar.set(state("space"));
    expect(shown?.history?.setInSight).toHaveBeenLastCalledWith(false);
    sidebar.set(state(CANVAS_VIEW_ID));
    expect(shown?.history?.setInSight).toHaveBeenLastCalledWith(true);
    const next = openCanvas("b.canvas.html", fakeReader().reader);
    canvas.set(next);
    expect(shown?.history?.setInSight).toHaveBeenLastCalledWith(false);
    expect(list.firstElementChild).toBe(next.history?.element);
    expect(next.history?.setInSight).toHaveBeenLastCalledWith(true);
    canvas.set(undefined);
    expect(next.history?.setInSight).toHaveBeenLastCalledWith(false);
    expect(list.childElementCount).toBe(0);
  });

  it("comes up with the section open when the canvas asks for its list", () => {
    settings.canvasLayersOpen.set(false);
    const { wanted, sidebar, button } = setup({ showing: false });
    expect(sidebar.activate).not.toHaveBeenCalled();
    for (const ask of wanted) ask();
    expect(sidebar.activate).toHaveBeenCalledExactlyOnceWith(CANVAS_VIEW_ID);
    expect(button("Layers").getAttribute("aria-expanded")).toBe("true");
  });

  it("focuses the canvas's group from a press or the keyboard in Layers or History", () => {
    const { button, shown } = setup();
    const press = (name: string) => button(name).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    press("Navigator");
    expect(shown?.focus).not.toHaveBeenCalled();
    press("Sky");
    expect(shown?.focus).toHaveBeenCalledTimes(1);
    press("Add to Sky");
    expect(shown?.focus).toHaveBeenCalledTimes(2);
    button("Sky").focus();
    expect(shown?.focus).toHaveBeenCalledTimes(3);
    button("History").click();
    const step = document.createElement("button");
    step.textContent = "Move layer";
    shown?.history?.element.append(step);
    press("Move layer");
    expect(shown?.focus).toHaveBeenCalledTimes(4);
    step.focus();
    expect(shown?.focus).toHaveBeenCalledTimes(5);
  });

  it("listens to the canvas only while it shows, and only for its open sections", () => {
    const { sidebar, state, listening, button } = setup({ showing: false });
    expect(listening()).toEqual([0, 0, 0]);
    sidebar.set(state(CANVAS_VIEW_ID));
    expect(listening()).toEqual([1, 1, 1]);
    button("Scopes").click();
    expect(listening()).toEqual([1, 1, 1]);
    button("Navigator").click();
    expect(listening()).toEqual([0, 0, 1]);
    button("Color").click();
    expect(listening()).toEqual([0, 0, 0]);
    button("Scopes").click();
    expect(listening()).toEqual([1, 0, 0]);
    sidebar.set(state(CANVAS_VIEW_ID, true));
    expect(listening()).toEqual([0, 0, 0]);
  });

  it("lets go of one canvas as another takes its place", () => {
    const { canvas, listening } = setup();
    const next = fakeReader();
    canvas.set(openCanvas("art/next.canvas.html", next.reader));
    expect(listening()).toEqual([0, 0, 0]);
    expect(next.listening()).toEqual([1, 1, 1]);
  });

  it("shows one scope at a time, and all four from the heading, each opening alone", () => {
    const { button, tell, $ } = setup();
    vi.mocked(drawColorScope).mockClear();
    tell.sample(SAMPLE);
    expect(drawn()).toEqual([["histogram", true]]);
    button("Parade").click();
    expect(drawn().at(-1)).toEqual(["parade", true]);
    expect(button("Parade").getAttribute("aria-pressed")).toBe("true");

    vi.mocked(drawColorScope).mockClear();
    const all = button("Show all four scopes");
    all.click();
    expect(all.getAttribute("aria-pressed")).toBe("true");
    expect(drawn().map(([scope]) => scope)).toEqual(["histogram", "waveform", "parade", "vectorscope"]);
    expect($(".canvas-scope-choice").hidden).toBe(true);

    button("Show Vectorscope alone").click();
    expect([settings.canvasScope.get(), settings.canvasScopesAll.get()]).toEqual(["vectorscope", false]);
    expect(drawn().at(-1)).toEqual(["vectorscope", true]);
  });

  it("draws an empty scope where the browser refused the read", () => {
    const { tell } = setup();
    tell.sample({ ...SAMPLE, pixels: new Uint8ClampedArray() });
    expect(drawn().at(-1)).toEqual(["histogram", false]);
  });

  it("draws Navigator without reading the pixels until Scopes opens", () => {
    const { button, tell } = setup();
    button("Scopes").click();
    const read = vi.fn(() => SAMPLE.pixels);
    tell.sample({
      ...SAMPLE,
      get pixels() {
        return read();
      },
    });
    expect(read).not.toHaveBeenCalled();
    button("Scopes").click();
    expect(read).toHaveBeenCalled();
  });

  it("frames the part on screen, cut to the canvas", () => {
    const { tell, $ } = setup();
    const frame = $(".navigator-frame");
    expect(frame.hidden).toBe(true);
    tell.sample(SAMPLE);
    tell.view({ x: 100, y: -50, width: 200, height: 150 });
    expect(frame.hidden).toBe(false);
    expect(frame.style.inset).toBe("0% 25% 50%");
    expect($(".navigator").style.getPropertyValue("--navigator-ratio")).toBe("2");
  });

  it("drags the frame from where it was taken, and brings it to a press beside it", () => {
    const { tell, $, centerOn } = setup();
    tell.sample(SAMPLE);
    tell.view({ x: 100, y: 50, width: 200, height: 100 });
    const map = $(".navigator");
    map.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    map.setPointerCapture = vi.fn();
    const send = (type: string, clientX: number, clientY: number) =>
      map.dispatchEvent(new PointerEvent(type, { button: 0, clientX, clientY, cancelable: true }));

    // Taken 10 right of its middle, which the canvas spans at half size.
    send("pointerdown", 110, 50);
    expect(centerOn).not.toHaveBeenCalled();
    send("pointermove", 120, 55);
    expect(centerOn).toHaveBeenLastCalledWith({ x: expect.closeTo(220), y: expect.closeTo(110) });
    send("lostpointercapture", 120, 55);
    send("pointermove", 150, 55);
    expect(centerOn).toHaveBeenCalledTimes(1);

    send("pointerdown", 20, 10);
    expect(centerOn).toHaveBeenLastCalledWith({ x: expect.closeTo(40), y: expect.closeTo(20) });
    send("pointermove", -30, 10);
    expect(centerOn).toHaveBeenLastCalledWith({ x: 0, y: expect.closeTo(20) });
  });

  it("turns the wheel over the map at the point of the canvas under it, the panel left where it is", () => {
    const { tell, $, wheelAt, centerOn } = setup();
    const map = $(".navigator");
    map.getBoundingClientRect = () => new DOMRect(0, 0, 200, 100);
    const turn = () => new WheelEvent("wheel", { deltaY: -120, clientX: 50, clientY: 25, cancelable: true });
    tell.view({ x: 0, y: 0, width: 100, height: 100 });
    map.dispatchEvent(turn());
    expect(wheelAt).not.toHaveBeenCalled();

    tell.sample({ ...SAMPLE, area: { x: -40, y: 0, width: 400, height: 200 } });
    const event = turn();
    map.dispatchEvent(event);
    expect(wheelAt).toHaveBeenCalledExactlyOnceWith({ x: 60, y: 50 }, event);
    expect(event.defaultPrevented).toBe(true);
    expect(centerOn).not.toHaveBeenCalled();

    // Beside the frame, the point comes to its middle before the zoom.
    tell.view({ x: 200, y: 100, width: 100, height: 100 });
    map.dispatchEvent(turn());
    expect(centerOn).toHaveBeenCalledExactlyOnceWith({ x: 60, y: 50 });
    expect(centerOn.mock.invocationCallOrder[0]).toBeLessThan(wheelAt.mock.invocationCallOrder[1]);
  });

  it("reads a color in RGB, HSL and hex with its place, and a clear pixel as Transparent", () => {
    const { tell, $ } = setup();
    expect([$(".canvas-color-hint").hidden, $(".canvas-color").hidden]).toEqual([false, true]);
    tell.color({ x: 12, y: 7, rgba: [255, 128, 0, 255] });
    expect([$(".canvas-color-hint").hidden, $(".canvas-color").hidden]).toEqual([true, false]);
    const values = () =>
      [...$(".canvas-color").querySelectorAll(".canvas-color-values")].map((each) => each.textContent);
    expect(values()).toEqual(["R255G128B0", "H30°S100%L50%"]);
    expect([$(".canvas-color-hex").textContent, $(".canvas-color-place").textContent]).toEqual(["#FF8000", "12, 7"]);
    tell.color({ x: 12, y: 7, rgba: [255, 128, 0, 51] });
    expect($(".canvas-color-hex").textContent).toBe("#FF8000 · 20%");
    tell.color({ x: 1, y: 1, rgba: [0, 0, 0, 0] });
    expect($(".canvas-color-hex").textContent).toBe("Transparent");
    expect(values()).toEqual(["R–G–B–", "H–S–L–"]);
  });

  it("says why there is nothing to read, and nothing with no canvas open", async () => {
    const { canvas, $, sections } = setup({ open: false });
    const reason = $(".document-app-reason");
    await vi.waitFor(() => expect(sections()).toEqual(["Recent"]));
    expect(reason.hidden).toBe(true);
    canvas.set(openCanvas("a.canvas.html"));
    expect([reason.hidden, reason.textContent]).toEqual([false, "This file isn't a canvas Pragma can read."]);
    expect(sections()).toEqual(["Recent"]);
    // Its layers can still be worked on.
    canvas.set(openCanvas("a.canvas.html", fakeReader(false).reader));
    expect(reason.textContent).toBe("This browser can't read a canvas's colors. The desktop app can.");
    expect(sections()).toEqual(["Layers", "History", "Recent"]);
    canvas.set(openCanvas("a.canvas.html", fakeReader().reader));
    expect([reason.hidden, sections()]).toEqual([true, SECTIONS]);
  });

  it("lists the recent canvases, the one on screen marked, and opens the one clicked", async () => {
    const { rows, current, canvas, openSpacePath, view } = setup();
    await vi.waitFor(() => expect(rows()).toEqual(["poster", "cover"]));
    expect(current()).toBe("art/poster.canvas.html");
    canvas.set(undefined);
    expect(current()).toBeUndefined();
    view.panel.querySelectorAll<HTMLElement>(".recent-file")[1].click();
    expect(openSpacePath).toHaveBeenCalledWith("cover.canvas.html", { place: undefined });
  });

  it("reads the list as it shows and at each change in the space, never while hidden or folded under a canvas", async () => {
    settings.canvasRecentUnderOpen.set(false);
    const { sidebar, state, canvas, shown, fetchRecent, view, button } = setup({ showing: false });
    view.noteSpaceChanged();
    sidebar.set(state(CANVAS_VIEW_ID));
    view.noteSpaceChanged();
    expect(fetchRecent).not.toHaveBeenCalled();
    canvas.set(undefined);
    await vi.waitFor(() => expect(view.panel.querySelector(".recent-file")).not.toBeNull());
    expect(fetchRecent).toHaveBeenCalledTimes(1);
    view.noteSpaceChanged();
    expect(fetchRecent).toHaveBeenCalledTimes(2);
    canvas.set(shown);
    view.noteSpaceChanged();
    expect(fetchRecent).toHaveBeenCalledTimes(2);
    button("Recent").click();
    await vi.waitFor(() => expect(fetchRecent).toHaveBeenCalledTimes(3));
    view.noteSpaceChanged();
    await vi.waitFor(() => expect(fetchRecent).toHaveBeenCalledTimes(4));
  });

  it("folds the list under an open canvas apart from the one shown with none open", () => {
    settings.canvasRecentUnderOpen.set(false);
    const { canvas, shown, button } = setup();
    const expanded = () => button("Recent").getAttribute("aria-expanded");
    expect(expanded()).toBe("false");
    canvas.set(undefined);
    expect(expanded()).toBe("true");
    canvas.set(shown);
    button("Recent").click();
    expect([settings.canvasRecentUnderOpen.get(), settings.canvasRecentOpen.get()]).toEqual([true, true]);
    canvas.set(undefined);
    button("Recent").click();
    expect([settings.canvasRecentUnderOpen.get(), settings.canvasRecentOpen.get()]).toEqual([true, false]);
    canvas.set(shown);
    expect(expanded()).toBe("true");
  });

  it("draws a canvas's picture again once its tab in the group beside leaves", async () => {
    const group = workspace.focusedGroup();
    const was = group.tabs;
    group.tabs = [{ kind: "canvas", path: "cover.canvas.html" }];
    group.activeTabIndex = 0;
    const drawnAt = (canvasPicture: string, year: number): RecentCanvas[] => [
      { path: "cover.canvas.html", modified: `${year}-06-01T10:00:00.000Z`, canvasPicture, width: 3, height: 2 },
    ];
    const { view, fetchRecent, switchedTab, $ } = setup({ recent: drawnAt("v1", 2024) });
    const src = () => view.panel.querySelector(".recent-file img")?.getAttribute("src");
    await vi.waitFor(() => expect(src()).toContain("v=v1"));
    fetchRecent.mockResolvedValue({ canvases: drawnAt("v2", 2025) });
    view.noteSpaceChanged();
    await vi.waitFor(() => expect($(".recent-file").dataset.tooltip).toContain("2025"));
    expect(src()).toContain("v=v1");
    group.tabs = [{ kind: "empty" }];
    switchedTab();
    expect(src()).toContain("v=v2");
    group.tabs = was;
  });

  it("offers a first canvas in a space with none, and says so in the list with one open from elsewhere", async () => {
    const { $, button, canvas, newCanvas, sections } = setup({ open: false, recent: [] });
    const empty = $(".sidebar-panel-empty");
    expect(empty.hidden).toBe(true);
    await vi.waitFor(() => expect(empty.hidden).toBe(false));
    expect(empty.firstElementChild?.textContent).toBe("No canvases in this space yet.");
    expect(sections()).toEqual([]);
    empty.querySelector("button")?.click();
    button("New Canvas").click();
    expect(newCanvas).toHaveBeenCalledTimes(2);
    canvas.set(openCanvas("lib:art/poster.canvas.html", fakeReader().reader));
    expect([empty.hidden, sections()]).toEqual([true, SECTIONS]);
    expect(button("New Canvas").closest("[hidden]")).not.toBeNull();
    const message = $(".document-app-recent > .section-message");
    expect([message.hidden, message.textContent]).toEqual([false, "No canvases in this space yet."]);
  });

  describe("with images dragged in", () => {
    const over = () => new Event("dragover") as DragEvent;
    const dropAt = (target: HTMLElement) => {
      const event = new Event("drop", { bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };

    it("adds what is dropped on its rail button to the canvas on screen, while that takes any", async () => {
      const { view, shown, dragged, takesImages, addImages, newCanvas } = setup();
      const { drop } = view;
      expect(drop?.takes(over())).toBe(false);
      dragged.images = ["art/a.png", "art/b.png"];
      expect(drop?.takes(over())).toBe(true);
      expect(await drop?.run(over(), document.body)).toBe(true);
      expect(shown?.focus).toHaveBeenCalled();
      expect(addImages).toHaveBeenCalledWith(["art/a.png", "art/b.png"]);
      expect(newCanvas).not.toHaveBeenCalled();
      takesImages.mockReturnValue(false);
      expect(drop?.takes(over())).toBe(false);
    });

    it("comes up on its layers under a drag, and counts a drop in it or on a canvas as its own", () => {
      const { view, sidebar } = setup({ showing: false });
      settings.canvasLayersOpen.set(false);
      view.drop?.rest?.open();
      expect(settings.canvasLayersOpen.get()).toBe(true);
      expect(sidebar.activate).toHaveBeenCalledWith(CANVAS_VIEW_ID);

      const stage = document.createElement("div");
      stage.className = "canvas-stage";
      const inside = stage.appendChild(document.createElement("img"));
      const landed = (target: Element) => view.drop?.rest?.landed({ target } as unknown as DragEvent);
      expect([view.panel, inside, document.body].map(landed)).toEqual([true, true, false]);
    });

    it("makes a canvas for them with none open, from the rail button or New Canvas, and puts them in once it opens", async () => {
      const { view, dragged, newCanvas, button, canvas } = setup({ open: false });
      await vi.waitFor(() => expect(button("New Canvas").closest("[hidden]")).toBeNull());
      expect(dropAt(button("New Canvas"))).toBe(false);
      dragged.images = ["art/a.png"];
      expect(view.drop?.takes(over())).toBe(true);
      expect(await view.drop?.run(over(), document.body)).toBe(false);
      expect(dropAt(button("New Canvas"))).toBe(true);
      expect(newCanvas.mock.calls.map(([holding]) => holding?.images)).toEqual([["art/a.png"], ["art/a.png"]]);

      const { layers, addImages } = fakeLayers();
      canvas.set(openCanvas("art/a.canvas.html", fakeReader().reader, layers));
      const opened = newCanvas.mock.calls[0][0]?.opened;
      opened?.("art/other.canvas.html");
      expect(addImages).not.toHaveBeenCalled();
      opened?.("art/a.canvas.html");
      expect(addImages).toHaveBeenCalledWith(["art/a.png"], "top");
    });

    it("opens a recent canvas they are dropped on, and puts them on top", async () => {
      const { rows, dragged, openSpacePath, canvas, $ } = setup({ open: false });
      await vi.waitFor(() => expect(rows().length).toBeGreaterThan(0));
      const { layers, addImages } = fakeLayers();
      const path = "cover.canvas.html";
      openSpacePath.mockImplementation(async () => {
        canvas.set(openCanvas(path, fakeReader().reader, layers));
        return undefined;
      });
      dragged.images = ["art/a.png"];
      expect(dropAt($(`.recent-file[data-path="${path}"]`))).toBe(true);
      expect(openSpacePath).toHaveBeenCalledWith(path);
      await vi.waitFor(() => expect(addImages).toHaveBeenCalledWith(["art/a.png"], "top"));
    });
  });
});
