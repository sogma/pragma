// The Threads view: every assistant thread the space keeps, under its context,
// newest first.
// What it draws is the chat panel's (services/threadList.ts); a row shows its
// thread in the right sidebar, and its right-click opens the Threads list's row
// menu.
//
// A pinned thread leaves its context for the Pinned group at the top, newest
// first. A closed one, pinned or not, goes to the Closed section at the foot,
// most recently closed first, until it is reopened: by its row's button or
// menu, or carried from one list to the other.
//
// Which groups are folded and which contexts show all their threads is this
// session's alone.
import type { ThreadSummary } from "../../../src/protocol/api.ts";
import { dirnameOf } from "../../../src/protocol/rootedPath.ts";
import { isAgentsFile } from "../../../src/protocol/scopes.ts";
import type { SpaceTreeNode } from "../../core/apiClient.ts";
import { pathTitle } from "../../core/paths.ts";
import { scopeOfEntry } from "../../core/spaceTree.ts";
import { buildSpinner, countText, createEntryIcon, el, iconButton } from "../../lib/dom.ts";
import { Emitter } from "../../lib/emitter.ts";
import { flash } from "../../lib/flash.ts";
import { createSectionAction, createSectionStack } from "../../lib/sectionStack.ts";
import { createSinceClock, type SinceTime } from "../../lib/sinceClock.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import type { ContextMenuService } from "../../services/menus.ts";
import { closedThreadsHeight, closedThreadsOpen } from "../../services/settings.ts";
import type { RailStatus, SidebarView } from "../../services/sidebarViews.ts";
import { spaceChanges } from "../../services/spaceChanges.ts";
import {
  cameFrom,
  contextNames,
  scopeIconAt,
  THREAD_ROW_MENU,
  type ThreadList,
  type ThreadListState,
  threadList,
} from "../../services/threadList.ts";
import type { Chat } from "../chat.ts";

export const THREADS_VIEW_ID = "threads";

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z" />
  <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
</svg>`;

// How many of a context's threads show before Show more.
const SHOWN = 5;

// The Pinned group's key among the contexts' own, which are their folders'
// paths: none starts with a slash.
const PINNED = "/pinned";

// What a carried row holds, so a drag can start; the row itself is kept
// aside, since a drag's data can't be read until it drops.
const THREAD_DRAG_TYPE = "application/x-pragma-thread";

export interface ThreadsViewDeps {
  // A getter: the chat panel is wired after the sidebar's views register.
  chat(): Pick<Chat, "open" | "start" | "refresh" | "close">;
  contextMenu: Pick<ContextMenuService, "open">;
  commands: Pick<CommandRegistry, "register">;
  // Brings the view up, the sidebar with it.
  show(): void;
  // The app's own, unless a test hands in another.
  list?: Pick<ThreadList, "get" | "subscribe">;
}

// A thread as a row lists it: a kept one with its summary, or one a turn was
// just sent from, which the host hasn't listed yet. `at` is the moment its
// time counts from: its latest turn's, or a closed one's closing.
interface Row {
  id: string;
  scope: string;
  title: string;
  at: number;
  summary?: ThreadSummary;
}

// A context's threads or, with `names`, the pinned ones of several, each row
// then leading with its context.
interface Group {
  key: string;
  name: string;
  rows: readonly Row[];
  names?: ReadonlyMap<string, string>;
}

function rowsOf({ started, threads }: ThreadListState): Row[] {
  return [
    ...started.map(({ thread, scope, at }) => ({ id: thread, scope, title: "New thread", at })),
    ...threads.flatMap((summary) =>
      summary.closed === undefined ? [{ ...summary, at: summary.updated, summary }] : [],
    ),
  ];
}

function closedOf({ threads }: ThreadListState): Row[] {
  return threads
    .flatMap((summary) => (summary.closed === undefined ? [] : [{ ...summary, at: summary.closed, summary }]))
    .sort((a, b) => b.at - a.at);
}

export function createThreadsView(deps: ThreadsViewDeps): SidebarView {
  const panel = el("section", "sidebar-panel threads-view");
  panel.hidden = true;
  const newThread = iconButton("sidebar-title-action", "New thread");
  newThread.append(el("span", "sidebar-title-action-icon"));
  const collapse = iconButton("sidebar-title-action", "Collapse All");
  collapse.append(el("span", "sidebar-title-action-icon threads-collapse-icon"));
  const actions = el("div", "threads-title-actions");
  actions.append(newThread, collapse);
  const titleRow = el("div", "sidebar-title-row");
  titleRow.append(el("h2", "sidebar-title", "Threads"), actions);
  const search = el("input", "form-input threads-search");
  search.type = "search";
  search.placeholder = "Search threads";
  search.setAttribute("aria-label", "Search threads");
  const list = el("div", "threads-list scroll-end-fade");
  // Its rows' hints wait their delay, as the tree's do.
  list.dataset.tooltipWait = "";
  const empty = el("p", "sidebar-panel-empty");
  const closedBody = el("div", "threads-closed");
  // One section, so no order to keep.
  const stack = createSectionStack(
    list,
    [
      {
        id: "closed",
        title: "Closed",
        glyph: "archive",
        body: closedBody,
        open: closedThreadsOpen,
        height: closedThreadsHeight,
      },
    ],
    { get: () => [], set: () => {} },
  );
  const [closedSection] = stack.sections;
  panel.append(titleRow, search, list, stack.element);

  const known = deps.list ?? threadList;
  const folded = new Set<string>();
  const showingAll = new Set<string>();
  const status = new Emitter<RailStatus>({});
  let keys: string[] = [];
  // Each drawn group, by key: Collapse All folds them, Show threads brings a
  // context's into view.
  const drawn = new Map<string, { group: HTMLElement; header: HTMLElement; fold: (open: boolean) => void }>();
  // A row's time counts up while the view shows; showing it again catches up.
  let times: SinceTime[] = [];
  const clock = createSinceClock(() => !panel.hidden);

  function render(): void {
    const state = known.get();
    const focusKey = keyOf(document.activeElement);
    times = [];
    const rows = rowsOf(state);
    const pinned = rows.filter((row) => row.summary?.pinned);
    const unpinned = rows.filter((row) => !row.summary?.pinned);
    const closed = closedOf(state);
    const scopes = [...new Set(unpinned.map((row) => row.scope))];
    keys = pinned.length > 0 ? [PINNED, ...scopes] : scopes;
    const names = contextNames([...new Set([...rows, ...closed].map((row) => row.scope))]);
    const typed = search.value.trim().toLowerCase();
    const matches = (row: Row) =>
      (names.get(row.scope) ?? "").toLowerCase().includes(typed) || row.title.toLowerCase().includes(typed);
    drawn.clear();
    const groups = [
      { key: PINNED, name: "Pinned", rows: pinned.filter(matches), names },
      ...scopes.map((scope) => ({
        key: scope,
        name: names.get(scope) ?? "",
        rows: unpinned.filter((row) => row.scope === scope && matches(row)),
      })),
    ].flatMap((group) => (group.rows.length > 0 ? [groupElement(group, state, typed !== "")] : []));
    const closedListed = closed.filter(matches);
    // The list stays the scroller the Closed section trades height with, its
    // empty words inside it.
    if (groups.length > 0) list.replaceChildren(...groups);
    else {
      empty.textContent =
        typed !== ""
          ? closedListed.length > 0
            ? "No open threads match"
            : "No threads match"
          : closed.length > 0
            ? "No open threads"
            : "No threads yet";
      list.replaceChildren(empty);
    }
    closedBody.replaceChildren(
      ...(closedListed.length > 0
        ? closedListed.map((row) => rowElement(row, state, names.get(row.scope) ?? ""))
        : [el("p", "threads-closed-empty", typed !== "" ? "No closed threads match" : "No closed threads")]),
    );
    closedSection.setCount(closedListed.length > 0 ? closedListed.length.toLocaleString() : "");
    collapse.disabled = typed !== "" || allFolded();
    if (focusKey) {
      // A thread's row takes focus back where it lies: opening one redraws the
      // list, and the scroll to clear the fade at its foot would move the row
      // from under the pointer. A button a redraw moves is still followed.
      [...panel.querySelectorAll<HTMLElement>("[data-focus-key]")]
        .find((each) => each.dataset.focusKey === focusKey)
        ?.focus({ preventScroll: focusKey.startsWith("thread:") });
    }

    clock.show(times);
    const unread = [...rows, ...closed].filter((row) => state.unread.has(row.id)).length;
    status.set(
      unread > 0 ? { badge: { text: String(unread), tone: "count" }, detail: countText(unread, "unread thread") } : {},
    );
  }

  const allFolded = () => keys.every((key) => folded.has(key));

  // A search opens every group it lists, and lists all their matches.
  function groupElement({ key, name, rows, names }: Group, state: ThreadListState, searching: boolean): HTMLElement {
    const open = searching || !folded.has(key);
    const group = el("div", open ? "threads-group open" : "threads-group");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", name);
    const header = el("div", "threads-group-header");
    const toggle = el("button", "threads-group-toggle");
    toggle.type = "button";
    toggle.dataset.focusKey = `context:${key}`;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", `${name}, ${countText(rows.length, "thread")}`);
    if (!names && pathTitle(key) !== name) toggle.dataset.tooltip = pathTitle(key);
    const icon = names ? el("span", "stack-section-glyph") : createEntryIcon(scopeIconAt(key));
    if (names) icon.dataset.glyph = "pin";
    icon.classList.add("threads-group-icon");
    toggle.append(
      el("span", "disclosure threads-group-chevron"),
      icon,
      el("span", "section-label threads-group-name", name),
    );
    const groupActions = el("span", "threads-group-actions");
    if (!names) groupActions.append(createSectionAction(`New thread in ${name}`, "plus", () => deps.chat().start(key)));
    // Past the actions, so outside the toggle, which can't hold buttons; the
    // toggle's name carries the count instead, so it is read out once.
    const count = el("span", "threads-group-count", String(rows.length));
    count.setAttribute("aria-hidden", "true");
    header.append(toggle, groupActions, count);
    // A folded context keeps its rows, inert, for its body to slide shut over.
    // A fold changes this element in place: a redraw would build the group
    // already open or shut, with nothing left to slide.
    const body = el("div", "threads-group-body");
    const bodyRows = el("div", "threads-group-rows");
    body.append(bodyRows);
    body.inert = !open;
    const fold = (opening: boolean) => {
      if (opening) folded.delete(key);
      else folded.add(key);
      group.classList.toggle("open", opening);
      toggle.setAttribute("aria-expanded", String(opening));
      body.inert = !opening;
      collapse.disabled = allFolded();
    };
    drawn.set(key, { group, header, fold });
    // Anywhere on the header but its actions folds or unfolds the group.
    header.addEventListener("click", (event) => {
      if (searching || groupActions.contains(event.target as Node)) return;
      fold(folded.has(key));
    });
    group.append(header, body);

    const whole = searching || names !== undefined;
    const shown = whole || showingAll.has(key) ? rows : rows.slice(0, SHOWN);
    bodyRows.append(...shown.map((row) => rowElement(row, state, names?.get(row.scope))));
    if (!whole && rows.length > SHOWN) {
      const all = showingAll.has(key);
      const more = el("button", "threads-more", all ? "Show less" : `Show ${rows.length - SHOWN} more`);
      more.type = "button";
      more.dataset.focusKey = `more:${key}`;
      more.addEventListener("click", () => {
        if (all) showingAll.delete(key);
        else showingAll.add(key);
        render();
      });
      bodyRows.append(more);
    }
    return group;
  }

  // The thread the right sidebar shows wears the tree's open-file grey.
  // Working, a spinner stands where its time would. A pinned or closed one,
  // listed out of its context, leads with that context's icon. A kept one's
  // close or reopen button sits beside the row's own, a button holding none.
  function rowElement(row: Row, state: ThreadListState, context?: string): HTMLElement {
    const element = el("div", "threads-row");
    const button = el("button", "threads-row-open");
    button.type = "button";
    button.dataset.focusKey = `thread:${row.id}`;
    button.dataset.tooltip = row.title;
    if (row.id === state.showing) {
      element.classList.add("is-showing");
      button.setAttribute("aria-current", "true");
    }
    if (context !== undefined) {
      const icon = createEntryIcon(scopeIconAt(row.scope));
      icon.classList.add("threads-row-context");
      icon.dataset.tooltip = context;
      button.append(icon);
    }
    button.append(el("span", "threads-row-title", row.title));
    const review = spaceChanges.reviews.thread(row.id);
    if (review) {
      const mark = el("span", "thread-review-mark");
      mark.setAttribute("role", "img");
      mark.setAttribute("aria-label", review.setId ? "Pending changes" : "Recovered edits");
      mark.dataset.tooltip = review.setId ? "Pending changes" : "Recovered edits";
      button.append(mark);
    }
    if (row.summary?.formerScope !== undefined) {
      button.append(el("span", "threads-row-from", cameFrom(row.summary.formerScope)));
    }
    if (state.unread.has(row.id)) {
      element.classList.add("is-unread");
      const dot = el("span", "unread-dot");
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", "Unread reply");
      button.append(dot);
    }
    if (state.working?.thread === row.id) {
      const spinner = buildSpinner();
      spinner.classList.add("threads-row-working");
      spinner.removeAttribute("aria-hidden");
      spinner.setAttribute("role", "img");
      spinner.setAttribute("aria-label", "Working");
      button.append(spinner);
    } else {
      const span = el("span", "threads-row-time");
      times.push({ span, at: row.at });
      button.append(span);
    }
    element.append(button);
    button.addEventListener("click", () => void deps.chat().open({ id: row.id, scope: row.scope }));
    const { summary } = row;
    if (summary) {
      const closing = summary.closed === undefined;
      const action = createSectionAction(
        closing ? "Close thread" : "Reopen thread",
        closing ? "archive" : "archive-restore",
        () => void deps.chat().close(summary, closing),
      );
      action.classList.add("threads-row-action");
      action.dataset.focusKey = `action:${row.id}`;
      element.append(action);
      element.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        deps.contextMenu.open({
          menu: THREAD_ROW_MENU,
          arg: summary,
          at: { x: event.clientX, y: event.clientY },
          ariaLabel: summary.title,
        });
      });
      button.draggable = true;
      button.addEventListener("dragstart", (event) => {
        carried = summary;
        event.dataTransfer?.setData(THREAD_DRAG_TYPE, summary.id);
        if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
      });
      button.addEventListener("dragend", () => {
        carried = undefined;
        for (const target of [list, closedSection.element]) target.classList.remove("drag-over");
      });
    }
    return element;
  }

  // An open thread carried onto the Closed section closes; a closed one
  // carried onto the list above reopens. Neither takes the other's.
  let carried: ThreadSummary | undefined;
  function takeDrops(target: HTMLElement, closing: boolean): void {
    const takes = () => carried !== undefined && (carried.closed === undefined) === closing;
    target.addEventListener("dragover", (event) => {
      if (!takes()) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      target.classList.add("drag-over");
    });
    target.addEventListener("dragleave", (event) => {
      if (!target.contains(event.relatedTarget as Node | null)) target.classList.remove("drag-over");
    });
    target.addEventListener("drop", (event) => {
      target.classList.remove("drag-over");
      const thread = carried;
      if (!thread || !takes()) return;
      event.preventDefault();
      void deps.chat().close(thread, closing);
    });
  }
  takeDrops(closedSection.element, true);
  takeDrops(list, false);

  newThread.addEventListener("click", () => deps.chat().start());
  collapse.addEventListener("click", () => {
    for (const key of keys) folded.add(key);
    for (const { fold } of drawn.values()) fold(false);
  });
  search.addEventListener("input", render);
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || search.value === "") return;
    event.preventDefault();
    search.value = "";
    render();
  });
  known.subscribe(render);
  spaceChanges.reviews.subscribe(render);

  // The view brought up on a context: its group unfolded, scrolled into view
  // whole, since its header sticks, and the header flashed; the search is
  // cleared if it hid the context. The read that showing the view starts
  // redraws every group, so the flash waits for it, or would go with the
  // header.
  let shown: Promise<void> = Promise.resolve();
  async function showContext(scope: string): Promise<void> {
    deps.show();
    await shown;
    // A context whose open threads are all pinned has no group of its own.
    const key = keys.includes(scope) ? scope : PINNED;
    folded.delete(key);
    render();
    if (!drawn.has(key) && search.value !== "") {
      search.value = "";
      render();
    }
    const context = drawn.get(key);
    if (!context) return;
    context.group.scrollIntoView?.({ block: "nearest" });
    flash(context.header);
  }

  // A tree row stands for a context when it is a folder that opens one, or
  // that folder's AGENTS.md: the space's own, at the top, stands for the
  // space's. Only a context with threads offers them.
  const contextOf = (arg: unknown): string | undefined => {
    const node = (arg as { node?: SpaceTreeNode | null } | undefined)?.node;
    if (!node) return undefined;
    const folder = node.type === "directory" ? node.path : isAgentsFile(node.path) ? dirnameOf(node.path) : undefined;
    if (folder === undefined || scopeOfEntry(folder) !== folder) return undefined;
    return rowsOf(known.get()).some((row) => row.scope === folder) ? folder : undefined;
  };
  deps.commands.register({
    id: "threads.showContext",
    label: "Show threads",
    when: (_, arg) => contextOf(arg) !== undefined,
    run: async (_, arg) => {
      const scope = contextOf(arg);
      if (scope !== undefined) await showContext(scope);
    },
  });

  // With `{ scope }`, the right sidebar's way here: the view on that context,
  // or as it was left when the context has no open thread, so a search that
  // never hid it stays.
  deps.commands.register({
    id: "threads.show",
    label: "All threads",
    run: async (_, arg) => {
      const scope = (arg as { scope?: string } | undefined)?.scope;
      if (scope !== undefined && rowsOf(known.get()).some((row) => row.scope === scope)) await showContext(scope);
      else deps.show();
    },
  });

  return {
    id: THREADS_VIEW_ID,
    label: "Threads",
    icon: ICON,
    panel,
    status,
    onShow: () => {
      shown = deps.chat().refresh();
      clock.write();
    },
  };
}

// What a redraw puts the keys back on: the row, its button, the context or
// Show more button that had them, by what it stands for.
function keyOf(element: Element | null): string | undefined {
  return element instanceof HTMLElement && element.closest(".threads-list, .threads-closed")
    ? element.dataset.focusKey
    : undefined;
}
