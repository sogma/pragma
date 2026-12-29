// The space's files of one kind edited last, as rows that open them: each its
// picture, name, folder and the time since its last edit, with the one on
// screen marked. It reads the list when asked to and never by itself.
import { basenameOf, dirnameOf } from "../../src/protocol/rootedPath.ts";
import { libraryName } from "../core/libraries.ts";
import { displayName, type EntryGlyph } from "../core/paths.ts";
import { dateTimeLabel } from "../lib/dateText.ts";
import { createEntryIcon, el } from "../lib/dom.ts";
import { takeDrops } from "../lib/folderCrumbs.ts";
import { oneAtATime } from "../lib/oneAtATime.ts";
import { listenForOpens, type OpenPlace, openPlaceOf } from "../lib/openPlace.ts";
import { createPathLabel } from "../lib/pathLabel.ts";
import { createSinceClock } from "../lib/sinceClock.ts";
import * as settings from "./settings.ts";

/** A file as the host lists it: its rooted path, and when it was last edited. */
export interface RecentFile {
  path: string;
  modified: string;
}

/** What there is to show: undefined before the first read ends. */
export type RecentState = "listed" | "empty" | "failed" | undefined;

/** A row's picture, over the file's icon in the row's box. */
export interface RecentPicture<T> {
  readonly element: HTMLElement;
  /** Draws the file as last listed. Asked again at each read of the list, and
   * as another file comes on screen. */
  show(file: T): void;
  dispose(): void;
}

export interface RecentFilesDeps<T extends RecentFile> {
  fetch(): Promise<readonly T[]>;
  open(path: string, place: OpenPlace | undefined): void;
  /** Whether the rows can be seen, which keeps their times counting. */
  isShowing(): boolean;
  onState(state: RecentState): void;
  /** The icon that holds a row's box while `drawn` has not said its picture
   * is there to see. */
  glyph: EntryGlyph;
  picture(drawn: (there: boolean) => void): RecentPicture<T>;
  /** A drag over a row, accepted by preventing its default; then the drop
   * into the row's file. */
  drops?: { over(event: DragEvent): void; land(event: DragEvent, path: string): void };
}

export interface RecentFiles {
  readonly element: HTMLElement;
  /** Reads the list again. One that fails keeps the rows of the last. */
  refresh(): void;
  /** Marks the row of the file on screen, and lets each picture draw again. */
  follow(current: string | undefined): void;
  /** Writes the times again, once the rows can be seen. */
  writeTimes(): void;
}

interface Row<T> {
  element: HTMLButtonElement;
  name: HTMLElement;
  time: HTMLElement;
  picture: RecentPicture<T>;
  file: T;
}

export function createRecentFiles<T extends RecentFile>(deps: RecentFilesDeps<T>): RecentFiles {
  const element = el("div", "recent-files");
  // Its rows' hints wait their delay, as the tree's do.
  element.dataset.tooltipWait = "";
  const rows = new Map<string, Row<T>>();
  const clock = createSinceClock(deps.isShowing);
  let state: RecentState;
  let current: string | undefined;

  const nameOf = (path: string) => displayName({ name: basenameOf(path), type: "file" }, settings.showExtensions.get());

  function createRow(file: T): Row<T> {
    const { path } = file;
    const button = el("button", "recent-file");
    button.type = "button";
    button.dataset.path = path;
    const box = el("span", "recent-file-picture");
    const icon = createEntryIcon({ glyph: deps.glyph });
    const picture = deps.picture((there) => {
      icon.hidden = there;
    });
    box.append(icon, picture.element);
    const text = el("span", "recent-file-text");
    const top = el("span", "recent-file-top");
    const name = el("span", "ellipsis recent-file-name", nameOf(path));
    const time = el("span", "recent-file-time");
    top.append(name, time);
    text.append(top);
    const folder = dirnameOf(path);
    if (folder) {
      const line = el("span", "recent-file-folder");
      line.append(
        createPathLabel(folder, libraryName, { type: "directory", folds: "start", standalone: true, quiet: true }),
      );
      text.append(line);
    }
    button.append(box, text);
    const { drops } = deps;
    if (drops) takeDrops(button, drops.over, (event) => drops.land(event, path));
    return { element: button, name, time, picture, file };
  }

  function mark(row: Row<T>): void {
    if (row.file.path === current) row.element.setAttribute("aria-current", "true");
    else row.element.removeAttribute("aria-current");
  }

  // A file keeps its row, and so its picture, wherever it moves in the list.
  function draw(files: readonly T[]): void {
    const listed = new Set(files.map(({ path }) => path));
    for (const [path, row] of rows) {
      if (listed.has(path)) continue;
      row.picture.dispose();
      rows.delete(path);
    }
    const next = files.map((file) => {
      const row = rows.get(file.path) ?? createRow(file);
      rows.set(file.path, row);
      row.file = file;
      row.element.dataset.tooltip = `${file.path}\nEdited ${dateTimeLabel(file.modified)}`;
      mark(row);
      row.picture.show(file);
      return row;
    });
    const elements = next.map((row) => row.element);
    if (elements.length !== element.children.length || elements.some((each, at) => each !== element.children[at])) {
      const focused = elements.find((each) => each === document.activeElement);
      element.replaceChildren(...elements);
      focused?.focus({ preventScroll: true });
    }
    clock.show(next.map(({ time, file }) => ({ span: time, at: Date.parse(file.modified) })));
  }

  function setState(next: RecentState): void {
    state = next;
    deps.onState(next);
  }

  const pathAt = (target: Element) => target.closest<HTMLElement>(".recent-file")?.dataset.path;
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
        const files = await deps.fetch();
        draw(files);
        setState(files.length ? "listed" : "empty");
      } catch {
        if (state === undefined) setState("failed");
      }
    }),
    follow(path) {
      current = path;
      for (const row of rows.values()) {
        mark(row);
        row.picture.show(row.file);
      }
    },
    writeTimes: () => clock.write(),
  };
}
