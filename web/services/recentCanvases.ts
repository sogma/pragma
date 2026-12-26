// The space's canvases edited last, as rows that open them: each its picture,
// name, folder and the time since its last edit, with the one on screen
// marked. It reads the list when asked to and never by itself.
import type { RecentCanvas, RecentCanvasesResponse } from "../../src/protocol/api.ts";
import { basenameOf, dirnameOf } from "../../src/protocol/rootedPath.ts";
import { canvasCopyUrl, heldCanvasTileUrl } from "../core/apiClient.ts";
import { displayName } from "../core/paths.ts";
import { dateTimeLabel } from "../lib/dateText.ts";
import { createEntryIcon, el } from "../lib/dom.ts";
import { takeDrops } from "../lib/folderCrumbs.ts";
import { oneAtATime } from "../lib/oneAtATime.ts";
import { listenForOpens, type OpenPlace, openPlaceOf } from "../lib/openPlace.ts";
import { createSinceClock } from "../lib/sinceClock.ts";
import { showCanvasTile } from "./canvasTiles.ts";
import * as settings from "./settings.ts";

/** What there is to show: undefined before the first read ends. */
export type RecentState = "listed" | "empty" | "failed" | undefined;

export interface RecentCanvasesDeps {
  fetch(): Promise<RecentCanvasesResponse>;
  open(path: string, place: OpenPlace | undefined): void;
  /** Whether a canvas shows in either group, where its picture is live. */
  isOnScreen(path: string): boolean;
  /** Whether the rows can be seen, which keeps their times counting. */
  isShowing(): boolean;
  onState(state: RecentState): void;
  /** A drag over a row, accepted by preventing its default; then `drop` takes
   * it into the row's canvas. */
  dragOver(event: DragEvent): void;
  drop(event: DragEvent, path: string): void;
}

export interface RecentCanvases {
  readonly element: HTMLElement;
  /** Reads the list again. One that fails keeps the rows of the last. */
  refresh(): void;
  /** Marks the row of the canvas on screen, and draws again the picture of
   * one that has left it. */
  follow(current: string | undefined): void;
  /** Writes the times again, once the rows can be seen. */
  writeTimes(): void;
}

interface Row {
  element: HTMLButtonElement;
  name: HTMLElement;
  time: HTMLElement;
  icon: HTMLElement;
  img: HTMLImageElement;
  canvas: RecentCanvas;
  // The version its picture was asked for at, and what stops the asking.
  asked?: string;
  stop?: () => void;
}

export function createRecentCanvases(deps: RecentCanvasesDeps): RecentCanvases {
  const element = el("div", "canvas-recent-list");
  // Its rows' hints wait their delay, as the tree's do.
  element.dataset.tooltipWait = "";
  const rows = new Map<string, Row>();
  const clock = createSinceClock(deps.isShowing);
  let state: RecentState;
  let current: string | undefined;

  const nameOf = (path: string) => displayName({ name: basenameOf(path), type: "file" }, settings.showExtensions.get());

  function createRow(canvas: RecentCanvas): Row {
    const { path } = canvas;
    const button = el("button", "canvas-recent");
    button.type = "button";
    button.dataset.path = path;
    const picture = el("span", "canvas-recent-picture");
    const icon = createEntryIcon({ glyph: "canvas" });
    const img = el("img");
    img.alt = "";
    img.draggable = false;
    img.hidden = true;
    // A folded section's, or one scrolled out of view, is never asked for,
    // so the host draws no picture nobody sees.
    img.loading = "lazy";
    img.addEventListener("load", () => {
      icon.hidden = true;
    });
    picture.append(icon, img);
    const text = el("span", "canvas-recent-text");
    const top = el("span", "canvas-recent-top");
    const name = el("span", "ellipsis canvas-recent-name", nameOf(path));
    const time = el("span", "canvas-recent-time");
    top.append(name, time);
    text.append(top);
    const folder = dirnameOf(path);
    if (folder) text.append(el("span", "ellipsis canvas-recent-folder", folder));
    button.append(picture, text);
    takeDrops(button, deps.dragOver, (event) => deps.drop(event, path));
    return { element: button, name, time, icon, img, canvas };
  }

  // A canvas on screen keeps the picture its row has: every save would
  // otherwise have the host draw it again, which can take seconds.
  function showPicture(row: Row): void {
    const { canvas, img, icon } = row;
    const { path, canvasPicture, width = 0, height = 0 } = canvas;
    if (canvasPicture === row.asked || (row.asked !== undefined && deps.isOnScreen(path))) return;
    row.asked = canvasPicture;
    row.stop?.();
    row.stop = undefined;
    const undrawn = () => {
      icon.hidden = false;
      img.hidden = true;
    };
    if (canvasPicture === undefined || width <= 0 || height <= 0) {
      img.removeAttribute("src");
      undrawn();
      return;
    }
    img.hidden = false;
    img.style.setProperty("--canvas-ratio", String(width / height));
    const shown = showCanvasTile(img, { ...canvas }, { canvasCopyUrl, heldCanvasTileUrl }, undrawn);
    row.stop = shown.dispose;
  }

  function mark(row: Row): void {
    if (row.canvas.path === current) row.element.setAttribute("aria-current", "true");
    else row.element.removeAttribute("aria-current");
  }

  // A canvas keeps its row, and so its picture, wherever it moves in the list.
  function draw(canvases: readonly RecentCanvas[]): void {
    const listed = new Set(canvases.map(({ path }) => path));
    for (const [path, row] of rows) {
      if (listed.has(path)) continue;
      row.stop?.();
      rows.delete(path);
    }
    const next = canvases.map((canvas) => {
      const row = rows.get(canvas.path) ?? createRow(canvas);
      rows.set(canvas.path, row);
      row.canvas = canvas;
      row.element.dataset.tooltip = `${canvas.path}\nEdited ${dateTimeLabel(canvas.modified)}`;
      mark(row);
      showPicture(row);
      return row;
    });
    const elements = next.map((row) => row.element);
    if (elements.length !== element.children.length || elements.some((each, at) => each !== element.children[at])) {
      const focused = elements.find((each) => each === document.activeElement);
      element.replaceChildren(...elements);
      focused?.focus({ preventScroll: true });
    }
    clock.show(next.map(({ time, canvas }) => ({ span: time, at: Date.parse(canvas.modified) })));
  }

  function setState(next: RecentState): void {
    state = next;
    deps.onState(next);
  }

  const pathAt = (target: Element) => target.closest<HTMLElement>(".canvas-recent")?.dataset.path;
  listenForOpens(element, pathAt, (path, place) => deps.open(path, place));
  // A button hears a plain Enter as a click, and none with a modifier.
  element.addEventListener("keydown", (event) => {
    const place = event.key === "Enter" ? openPlaceOf(event) : undefined;
    const path = event.target instanceof Element ? pathAt(event.target) : undefined;
    if (!place || path === undefined) return;
    event.preventDefault();
    deps.open(path, place);
  });
  settings.showExtensions.subscribe(() => {
    for (const [path, { name }] of rows) name.textContent = nameOf(path);
  });

  return {
    element,
    refresh: oneAtATime(async () => {
      try {
        const { canvases } = await deps.fetch();
        draw(canvases);
        setState(canvases.length ? "listed" : "empty");
      } catch {
        if (state === undefined) setState("failed");
      }
    }),
    follow(path) {
      current = path;
      for (const row of rows.values()) {
        mark(row);
        showPicture(row);
      }
    },
    writeTimes: () => clock.write(),
  };
}
