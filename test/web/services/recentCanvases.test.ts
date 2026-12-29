// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RecentCanvas } from "../../../src/protocol/api.ts";
import { createRecentCanvases } from "../../../web/services/recentCanvases.ts";
import type { RecentState } from "../../../web/services/recentFiles.ts";
import { showExtensions } from "../../../web/services/settings.ts";

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-12-24T12:00:00.000Z");

const canvas = (path: string, hoursAgo: number, picture?: Partial<RecentCanvas>): RecentCanvas => ({
  path,
  modified: new Date(NOW - hoursAgo * HOUR).toISOString(),
  canvasPicture: "v1",
  width: 1600,
  height: 900,
  ...picture,
});

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});

afterEach(() => {
  vi.useRealTimers();
  showExtensions.set(false);
  document.body.replaceChildren();
});

function setup(first: RecentCanvas[] | Error) {
  let answer = first;
  const onScreen = new Set<string>();
  const states: RecentState[] = [];
  const open = vi.fn();
  const drop = vi.fn();
  const images = { carried: false };
  const recent = createRecentCanvases({
    fetch: async () => {
      if (answer instanceof Error) throw answer;
      return { canvases: answer };
    },
    open,
    isOnScreen: (path) => onScreen.has(path),
    isShowing: () => true,
    onState: (state) => states.push(state),
    dragOver: (event) => {
      if (images.carried) event.preventDefault();
    },
    drop,
  });
  document.body.append(recent.element);
  const rows = () => [...recent.element.querySelectorAll<HTMLElement>(".recent-file")];
  const read = async (next?: RecentCanvas[] | Error) => {
    if (next) answer = next;
    recent.refresh();
    await vi.advanceTimersByTimeAsync(0);
  };
  const img = (path: string) =>
    rows()
      .find((row) => row.dataset.path === path)
      ?.querySelector("img") as HTMLImageElement;
  const src = (path: string) => img(path).getAttribute("src");
  return { recent, rows, read, img, src, onScreen, states, open, drop, images };
}

const parts = (row: HTMLElement) =>
  ["name", "time", "folder"].map((part) => row.querySelector(`.recent-file-${part}`)?.textContent);

describe("the recent canvases", () => {
  it("leaves the whole path to the row's tooltip, its folder saying only where it ends", async () => {
    const { rows, read } = setup([canvas("art/night/poster.canvas.html", 2)]);
    await read();
    const folder = rows()[0].querySelector<HTMLElement>(".recent-file-folder [data-path]");
    expect([folder?.dataset.path, folder?.dataset.tooltip]).toEqual(["art/night", undefined]);
    expect(rows()[0].dataset.tooltip).toContain("art/night/poster.canvas.html");
  });

  it("names each with its folder and the time since its last edit, which counts on", async () => {
    const { rows, read, states } = setup([canvas("art/night/poster.canvas.html", 2), canvas("cover.canvas.html", 30)]);
    await read();
    expect(rows().map(parts)).toEqual([
      ["poster", "2h", "art/night"],
      ["cover", "1d", undefined],
    ]);
    expect(rows()[0].dataset.tooltip).toMatch(/^art\/night\/poster\.canvas\.html\nEdited /);
    expect(states).toEqual(["listed"]);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(parts(rows()[0])[1]).toBe("3h");
    showExtensions.set(true);
    expect(parts(rows()[0])[0]).toBe("poster.canvas.html");
  });

  it("opens a row where the click asks", async () => {
    const { rows, read, open } = setup([canvas("a.canvas.html", 1)]);
    await read();
    rows()[0].click();
    rows()[0].dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    rows()[0].dispatchEvent(new MouseEvent("auxclick", { bubbles: true, button: 1 }));
    const enter = (keys: KeyboardEventInit = {}) =>
      rows()[0].dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...keys }));
    enter({ ctrlKey: true });
    enter({ ctrlKey: true, altKey: true });
    // The browser's click opens a plain one.
    expect(enter()).toBe(true);
    expect(open.mock.calls).toEqual([
      ["a.canvas.html", undefined],
      ["a.canvas.html", "tab"],
      ["a.canvas.html", "tab"],
      ["a.canvas.html", "tab"],
      ["a.canvas.html", "side"],
    ]);
  });

  it("shows the canvas's picture at its shape, and its icon until it loads or where it has none", async () => {
    const { rows, read, img, src } = setup([
      canvas("a.canvas.html", 1),
      canvas("b.canvas.html", 2, { canvasPicture: undefined, width: undefined, height: undefined }),
    ]);
    await read();
    const icon = (at: number) => rows()[at].querySelector<HTMLElement>("[data-entry-icon]") as HTMLElement;
    expect(src("a.canvas.html")).toBe("/api/canvas/picture?path=a.canvas.html&v=v1&copy=tile");
    expect(img("a.canvas.html").loading).toBe("lazy");
    expect(img("a.canvas.html").style.getPropertyValue("--canvas-ratio")).toBe(String(1600 / 900));
    expect(icon(0).hidden).toBe(false);
    img("a.canvas.html").dispatchEvent(new Event("load"));
    expect(icon(0).hidden).toBe(true);
    expect([src("b.canvas.html"), img("b.canvas.html").hidden, icon(1).hidden]).toEqual([null, true, false]);

    await read([canvas("a.canvas.html", 0, { canvasPicture: "v2" })]);
    img("a.canvas.html").dispatchEvent(new Event("error"));
    expect([img("a.canvas.html").hidden, icon(0).hidden]).toEqual([true, false]);
  });

  it("keeps the picture of a canvas on screen through its saves, and draws it again once it leaves", async () => {
    const { recent, read, src, onScreen } = setup([canvas("a.canvas.html", 1)]);
    onScreen.add("a.canvas.html");
    recent.follow("a.canvas.html");
    await read();
    expect(src("a.canvas.html")).toContain("v=v1");
    await read([canvas("a.canvas.html", 0, { canvasPicture: "v2" })]);
    await read([canvas("a.canvas.html", 0, { canvasPicture: "v3" })]);
    expect(src("a.canvas.html")).toContain("v=v1");
    onScreen.clear();
    recent.follow(undefined);
    expect(src("a.canvas.html")).toContain("v=v3");
  });

  it("moves a canvas's row with it, its picture and the focus kept, and drops one that is gone", async () => {
    const { rows, read, states } = setup([canvas("a.canvas.html", 1), canvas("b.canvas.html", 2)]);
    await read();
    const [a, b] = rows();
    b.focus();
    await read([canvas("b.canvas.html", 0), canvas("a.canvas.html", 1)]);
    expect(rows()).toEqual([b, a]);
    expect(document.activeElement).toBe(b);
    await read([canvas("a.canvas.html", 1)]);
    expect(rows()).toEqual([a]);
    await read([]);
    expect([rows(), states.at(-1)]).toEqual([[], "empty"]);
  });

  it("says a first read failed, and keeps its rows when a later one does", async () => {
    const { rows, read, states } = setup(new Error("offline"));
    await read();
    expect(states).toEqual(["failed"]);
    await read([canvas("a.canvas.html", 1)]);
    await read(new Error("offline"));
    expect([rows().length, states]).toEqual([1, ["failed", "listed"]]);
  });

  it("marks the row under a drag it takes, and hands the drop over with the row's canvas", async () => {
    const { rows, read, drop, images } = setup([canvas("art/poster.canvas.html", 2), canvas("cover.canvas.html", 3)]);
    await read();
    const drag = (type: string) => rows()[1].dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    drag("dragover");
    expect(rows()[1].classList.contains("drag-over")).toBe(false);
    images.carried = true;
    drag("dragover");
    expect(rows().map((row) => row.classList.contains("drag-over"))).toEqual([false, true]);
    drag("drop");
    expect(rows()[1].classList.contains("drag-over")).toBe(false);
    expect(drop).toHaveBeenCalledWith(expect.any(Event), "cover.canvas.html");
  });
});
