// The pages opened before the one a status bar names, as a list standing on
// the bar: their paths in one column with the bar's own, the last one opened
// next to it and older ones above. Each row opens its page.
import { isSkillAddress } from "../../src/protocol/agentsAddress.ts";
import type { RecentEntry } from "../../src/protocol/api.ts";
import { libraryName } from "../core/libraries.ts";
import { type EntryIcon, skillFileIcon } from "../core/paths.ts";
import { entryIconAt, rootIconAt } from "../core/spaceTree.ts";
import { dateTimeLabel } from "../lib/dateText.ts";
import { createEntryIcon, el } from "../lib/dom.ts";
import { type Flyout, openFlyout } from "../lib/flyout.ts";
import { listenForOpens, type OpenPlace, openPlaceOf } from "../lib/openPlace.ts";
import { createSinceClock } from "../lib/sinceClock.ts";
import { barLibraryIcon, barPathMore, barPathName, barPathStep, foldBarPath, readBarPath } from "./barPath.ts";

export interface RecentListSpec {
  /** The bar it stands on, and the path there its rows' line up with. */
  bar: HTMLElement;
  path: HTMLElement;
  /** Newest first; at least one. */
  entries: readonly RecentEntry[];
  open(entry: RecentEntry, place: OpenPlace | undefined): void;
  onClose(): void;
}

function iconOf({ path, type }: RecentEntry): EntryIcon {
  const icon = isSkillAddress(path)
    ? { glyph: skillFileIcon(path).glyph }
    : (rootIconAt(path) ?? entryIconAt(path, type));
  return icon.glyph ? icon : { glyph: "file" };
}

function createRow(entry: RecentEntry) {
  const element = el("button", "recent-row");
  element.type = "button";
  element.dataset.tooltip = `${entry.path || "Space"}\nOpened ${dateTimeLabel(entry.openedAt)}`;
  const { library, folders, name } = readBarPath(entry.path);
  const steps = folders.map((folder) => barPathStep(folder.name));
  const root = library === undefined ? "Space" : (libraryName(library) ?? library);
  if (library !== undefined && name !== undefined) steps.unshift(barPathStep(barLibraryIcon(), root));
  const path = el("span", "editor-statusbar-path recent-row-path");
  path.append(...steps, barPathName(name ?? root));
  const time = el("span", "recent-row-time");
  element.append(createEntryIcon(iconOf(entry)), path, time);
  return { element, path, steps, time: { span: time, at: entry.openedAt } };
}

/** Opens the list from `anchor`, the bar's button for it. */
export function openRecentList(anchor: HTMLElement, spec: RecentListSpec): Flyout {
  const list = el("div", "recent-list");
  list.setAttribute("role", "group");
  list.setAttribute("aria-label", "Recently opened");
  // A row's hint opens over the row under it, so it waits, as a tree's does.
  list.dataset.tooltipWait = "";
  const scroller = el("div", "recent-list-rows scroll-end-fade");
  const rows = spec.entries.map(createRow);
  scroller.append(...rows.map((row) => row.element));
  list.append(scroller);

  const open = (row: Element, place: OpenPlace | undefined) => {
    const entry = spec.entries[rows.findIndex(({ element }) => element === row)];
    flyout.close();
    spec.open(entry, place);
  };
  const rowAt = (target: EventTarget | null) =>
    (target instanceof Element && target.closest<HTMLElement>(".recent-row")) || undefined;
  listenForOpens(list, rowAt, open);
  // The pointer takes the keys' row with it, so one row at a time is lit. Only
  // a real move counts, never the list scrolling under a still pointer, which
  // would take the row from the keys.
  list.addEventListener("mousemove", (event) => {
    const row = event.movementX || event.movementY ? rowAt(event.target) : undefined;
    if (row !== document.activeElement) row?.focus({ preventScroll: true });
  });
  list.addEventListener("keydown", (event) => {
    const row = rowAt(event.target);
    if (!row) return;
    // A button hears a plain Enter as a click, and none with a modifier.
    const place = event.key === "Enter" ? openPlaceOf(event) : undefined;
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown" && !place) return;
    event.preventDefault();
    if (place) return open(row, place);
    const next = event.key === "ArrowUp" ? row.nextElementSibling : row.previousElementSibling;
    if (next instanceof HTMLElement) next.focus();
  });

  // Written before the list is placed, which measures its rows.
  let closed = false;
  createSinceClock(() => !closed).show(rows.map((row) => row.time));
  const onClose = () => {
    closed = true;
    spec.onClose();
  };
  const flyout = openFlyout(anchor, list, onClose, {
    standsOn: { bar: spec.bar, inner: rows[0].path, outer: spec.path },
  });
  // Any resize closes it, so its paths are fitted once, to the room it has.
  for (const { path, steps } of rows) foldBarPath(path, steps, barPathMore());
  rows[0].element.focus({ preventScroll: true });
  return flyout;
}
