// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentCanvas } from "../../../../src/protocol/api.ts";
import type { Tab } from "../../../../web/core/apiClient.ts";
import * as workspace from "../../../../web/core/workspace.ts";
import type {
  CanvasArea,
  CanvasColor,
  CanvasReader,
  CanvasSample,
  OpenCanvas,
} from "../../../../web/lib/canvasReader.ts";
import { drawColorScope } from "../../../../web/lib/colorScopes.ts";
import { Emitter } from "../../../../web/lib/emitter.ts";
import * as settings from "../../../../web/services/settings.ts";
import type { SidebarState } from "../../../../web/services/sidebarViews.ts";
import { CANVAS_VIEW_ID, createCanvasView } from "../../../../web/view/sidebar/canvas.ts";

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
  for (const open of [
    settings.canvasScopesOpen,
    settings.canvasNavigatorOpen,
    settings.canvasColorOpen,
    settings.canvasRecentOpen,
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

const SAMPLE: CanvasSample = {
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
  const canvas = new Emitter<OpenCanvas | undefined>(
    open ? { path: "art/poster.canvas.html", reader: read.reader } : undefined,
  );
  const state = (activeId: string, hidden = false): SidebarState => ({ views: [], activeId, hidden });
  const sidebar = new Emitter<SidebarState>(state(showing ? CANVAS_VIEW_ID : "space"));
  const heardTabs = new Emitter<void>(undefined);
  const onTabs = (listener: unknown) => heardTabs.subscribe(listener as () => void);
  const tabs = { onActivate: onTabs, onGroupClosed: onTabs };
  const asked = { open: vi.fn(), newCanvas: vi.fn() };
  const fetchRecent = vi.fn(async () => ({ canvases: recent }));
  const view = createCanvasView({ tabs, canvas, sidebar, ...asked, fetchRecent });
  view.panel.hidden = false;
  document.body.append(view.panel);
  const $ = <E extends HTMLElement>(selector: string) => view.panel.querySelector<E>(selector) as E;
  const button = (name: string) =>
    [...view.panel.querySelectorAll("button")].find(
      (each) => each.textContent === name || each.getAttribute("aria-label") === name,
    ) as HTMLButtonElement;
  const sections = () =>
    [...view.panel.querySelectorAll<HTMLElement>(".fold-section")].flatMap((section) =>
      section.hidden || section.closest("[hidden]")
        ? []
        : (section.querySelector(".stack-section-title")?.textContent ?? []),
    );
  const rows = () =>
    [...view.panel.querySelectorAll<HTMLElement>(".canvas-recent")].map((row) => ({
      name: row.querySelector(".canvas-recent-name")?.textContent,
      current: row.getAttribute("aria-current"),
    }));
  const switchedTab = () => heardTabs.set();
  return { view, canvas, sidebar, state, $, button, sections, rows, fetchRecent, switchedTab, ...asked, ...read };
}

// On the page now: the settings are the app's own, so an earlier test's view
// still hears them.
const drawn = () =>
  vi
    .mocked(drawColorScope)
    .mock.calls.filter(([canvas]) => canvas.isConnected)
    .map(([, scope, picture]) => [scope, picture !== undefined]);

describe("the Canvas view", () => {
  it("counts as on screen while a tab showing in either group is a canvas's", () => {
    const { view } = setup({ open: false });
    const group = workspace.focusedGroup();
    const was = group.tabs;
    const show = (...tabs: Tab[]) => {
      group.tabs = tabs;
      group.activeTabIndex = 0;
    };
    const poster: Tab = { kind: "canvas", path: "poster.canvas.html" };
    show({ kind: "empty" }, poster);
    expect(view.app.onScreen.get()).toBe(false);
    show(poster, { kind: "empty" });
    expect(view.app.onScreen.get()).toBe(true);
    group.tabs = was;
  });

  it("names the canvas it reads, over Navigator, Scopes, Color and Recent", async () => {
    const { $, canvas, sections } = setup();
    await vi.waitFor(() => expect(sections()).toEqual(["Navigator", "Scopes", "Color", "Recent"]));
    expect($(".canvas-view-file-name").textContent).toBe("poster");
    canvas.set({ path: "art/cover.canvas.html", reader: fakeReader().reader });
    expect($(".canvas-view-file-name").textContent).toBe("cover");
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
    canvas.set({ path: "art/next.canvas.html", reader: next.reader });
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

  it("frames the part on screen, cut to the canvas", () => {
    const { tell, $ } = setup();
    const frame = $(".canvas-navigator-frame");
    expect(frame.hidden).toBe(true);
    tell.sample(SAMPLE);
    tell.view({ x: 100, y: -50, width: 200, height: 150 });
    expect(frame.hidden).toBe(false);
    expect(frame.style.inset).toBe("0% 25% 50%");
    expect($(".canvas-navigator").style.getPropertyValue("--canvas-ratio")).toBe("2");
  });

  it("drags the frame from where it was taken, and brings it to a press beside it", () => {
    const { tell, $, centerOn } = setup();
    tell.sample(SAMPLE);
    tell.view({ x: 100, y: 50, width: 200, height: 100 });
    const map = $(".canvas-navigator");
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
    const map = $(".canvas-navigator");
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

  it("says why there is nothing to read, over the list, and nothing with no canvas open", async () => {
    const { canvas, $, sections } = setup({ open: false });
    const reason = $(".canvas-view-reason");
    await vi.waitFor(() => expect(sections()).toEqual(["Recent"]));
    expect(reason.hidden).toBe(true);
    canvas.set({ path: "a.canvas.html", reader: undefined });
    expect([reason.hidden, reason.textContent]).toEqual([false, "This file isn't a canvas Pragma can read."]);
    canvas.set({ path: "a.canvas.html", reader: fakeReader(false).reader });
    expect(reason.textContent).toBe("This browser can't read a canvas's colors. The desktop app can.");
    expect(sections()).toEqual(["Recent"]);
    canvas.set({ path: "a.canvas.html", reader: fakeReader().reader });
    expect([reason.hidden, sections()]).toEqual([true, ["Navigator", "Scopes", "Color", "Recent"]]);
  });

  it("lists the recent canvases, the one on screen marked, and opens the one clicked", async () => {
    const { canvas, rows, open, view } = setup();
    await vi.waitFor(() =>
      expect(rows()).toEqual([
        { name: "poster", current: "true" },
        { name: "cover", current: null },
      ]),
    );
    view.panel.querySelectorAll<HTMLElement>(".canvas-recent")[1].click();
    expect(open).toHaveBeenCalledWith("cover.canvas.html", undefined);
    canvas.set({ path: "cover.canvas.html", reader: undefined });
    expect(rows().map((row) => row.current)).toEqual([null, "true"]);
    canvas.set(undefined);
    expect(rows().map((row) => row.current)).toEqual([null, null]);
  });

  it("reads the list as it shows and at each change in the space, never while hidden", async () => {
    const { sidebar, state, fetchRecent, view } = setup({ showing: false });
    view.noteSpaceChanged();
    expect(fetchRecent).not.toHaveBeenCalled();
    sidebar.set(state(CANVAS_VIEW_ID));
    await vi.waitFor(() => expect(view.panel.querySelector(".canvas-recent")).not.toBeNull());
    expect(fetchRecent).toHaveBeenCalledTimes(1);
    view.noteSpaceChanged();
    expect(fetchRecent).toHaveBeenCalledTimes(2);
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
    const src = () => view.panel.querySelector(".canvas-recent img")?.getAttribute("src");
    await vi.waitFor(() => expect(src()).toContain("v=v1"));
    fetchRecent.mockResolvedValue({ canvases: drawnAt("v2", 2025) });
    view.noteSpaceChanged();
    await vi.waitFor(() => expect($(".canvas-recent").dataset.tooltip).toContain("2025"));
    expect(src()).toContain("v=v1");
    group.tabs = [{ kind: "empty" }];
    switchedTab();
    expect(src()).toContain("v=v2");
    group.tabs = was;
  });

  it("offers a first canvas in a space with none, and lists nothing under one open from elsewhere", async () => {
    const { $, button, canvas, newCanvas, sections } = setup({ open: false, recent: [] });
    const empty = $(".sidebar-panel-empty");
    expect(empty.hidden).toBe(true);
    await vi.waitFor(() => expect(empty.hidden).toBe(false));
    expect(empty.firstElementChild?.textContent).toBe("No canvases in this space yet.");
    expect(sections()).toEqual([]);
    empty.querySelector("button")?.click();
    button("New Canvas").click();
    expect(newCanvas).toHaveBeenCalledTimes(2);
    canvas.set({ path: "lib:art/poster.canvas.html", reader: fakeReader().reader });
    expect([empty.hidden, sections()]).toEqual([true, ["Navigator", "Scopes", "Color"]]);
  });
});
