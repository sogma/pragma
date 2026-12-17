// The Threads view: every Copilot thread the space keeps, under its context,
// newest first, as the assistant's Threads list has them but open to scroll.
// What it draws is the chat panel's (services/chatList.ts); a row shows its
// thread in the assistant, and its right-click opens the Threads list's row
// menu. The interface says thread; the code and the host keep "chat".
//
// Which contexts are folded and which show all their threads is this
// session's alone.
import type { ChatSummary } from "../../../src/protocol/api.ts";
import { dirnameOf } from "../../../src/protocol/rootedPath.ts";
import { isAgentsFile } from "../../../src/protocol/scopes.ts";
import type { SpaceTreeNode } from "../../core/apiClient.ts";
import { pathTitle } from "../../core/paths.ts";
import { scopeOfEntry } from "../../core/spaceTree.ts";
import { shortWhen } from "../../lib/dateText.ts";
import { buildSpinner, countText, createEntryIcon, el, iconButton } from "../../lib/dom.ts";
import { Emitter } from "../../lib/emitter.ts";
import { flash } from "../../lib/flash.ts";
import { createSectionAction } from "../../lib/sectionStack.ts";
import {
  CHAT_ROW_MENU,
  type ChatList,
  type ChatListState,
  cameFrom,
  chatList,
  contextNames,
  scopeIconAt,
} from "../../services/chatList.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import type { ContextMenuService } from "../../services/menus.ts";
import type { RailStatus, SidebarView } from "../../services/sidebarViews.ts";
import type { Chat } from "../chat.ts";

export const THREADS_VIEW_ID = "threads";

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <path d="M14 9a2 2 0 0 1-2 2H6l-4 4V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2z" />
  <path d="M18 9h2a2 2 0 0 1 2 2v11l-4-4h-6a2 2 0 0 1-2-2v-1" />
</svg>`;

// How many of a context's threads show before Show more.
const SHOWN = 5;

export interface ThreadsViewDeps {
  // A getter: the chat panel is wired after the sidebar's views register.
  chat(): Pick<Chat, "open" | "start" | "refresh">;
  contextMenu: Pick<ContextMenuService, "open">;
  commands: Pick<CommandRegistry, "register">;
  // Brings the view up, the sidebar with it.
  show(): void;
  // The app's own, unless a test hands in another.
  list?: Pick<ChatList, "get" | "subscribe">;
}

// A thread as a row lists it: a kept one with its summary, or one a turn was
// just sent from, which the host hasn't listed yet.
interface Row {
  id: string;
  scope: string;
  title: string;
  updated: number;
  summary?: ChatSummary;
}

function rowsOf({ started, chats }: ChatListState): Row[] {
  return [
    ...started.map(({ chat, scope, at }) => ({ id: chat, scope, title: "New thread", updated: at })),
    ...chats.map((summary) => ({ ...summary, summary })),
  ];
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
  const list = el("div", "threads-list");
  // Its rows' hints wait their delay, as the tree's do.
  list.dataset.tooltipWait = "";
  const empty = el("p", "sidebar-panel-empty");
  panel.append(titleRow, search, list, empty);

  const known = deps.list ?? chatList;
  const folded = new Set<string>();
  const showingAll = new Set<string>();
  const status = new Emitter<RailStatus>({});
  let scopes: string[] = [];
  // Each drawn context, by scope: Collapse All folds them, Show Threads
  // brings one into view.
  const drawn = new Map<string, { group: HTMLElement; header: HTMLElement; fold: (open: boolean) => void }>();

  function render(): void {
    const state = known.get();
    const focusKey = keyOf(document.activeElement);
    const rows = rowsOf(state);
    scopes = [...new Set(rows.map((row) => row.scope))];
    const names = contextNames(scopes);
    const typed = search.value.trim().toLowerCase();
    drawn.clear();
    const groups = scopes.flatMap((scope) => {
      const name = names.get(scope) ?? "";
      const named = name.toLowerCase().includes(typed);
      const listed = rows.filter((row) => row.scope === scope && (named || row.title.toLowerCase().includes(typed)));
      return listed.length > 0 ? [groupElement(scope, name, listed, state, typed !== "")] : [];
    });
    list.replaceChildren(...groups);
    list.hidden = groups.length === 0;
    empty.hidden = groups.length > 0;
    empty.textContent = rows.length === 0 ? "No threads yet" : "No threads match";
    collapse.disabled = typed !== "" || allFolded();
    if (focusKey) {
      [...list.querySelectorAll<HTMLElement>("[data-focus-key]")]
        .find((each) => each.dataset.focusKey === focusKey)
        ?.focus();
    }

    const unread = rows.filter((row) => state.unread.has(row.id)).length;
    status.set(
      unread > 0 ? { badge: { text: String(unread), tone: "count" }, detail: countText(unread, "unread thread") } : {},
    );
  }

  const allFolded = () => scopes.every((scope) => folded.has(scope));

  // A search opens every context it lists, and lists all their matches.
  function groupElement(
    scope: string,
    name: string,
    rows: readonly Row[],
    state: ChatListState,
    searching: boolean,
  ): HTMLElement {
    const open = searching || !folded.has(scope);
    const group = el("div", open ? "threads-group open" : "threads-group");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", name);
    const header = el("div", "threads-group-header");
    const toggle = el("button", "threads-group-toggle");
    toggle.type = "button";
    toggle.dataset.focusKey = `context:${scope}`;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", `${name}, ${countText(rows.length, "thread")}`);
    const path = pathTitle(scope);
    if (path !== name) toggle.dataset.tooltip = path;
    const icon = createEntryIcon(scopeIconAt(scope));
    icon.classList.add("threads-group-icon");
    toggle.append(
      el("span", "disclosure threads-group-chevron"),
      icon,
      el("span", "section-label threads-group-name", name),
    );
    const groupActions = el("span", "threads-group-actions");
    groupActions.append(createSectionAction(`New thread in ${name}`, "plus", () => deps.chat().start(scope)));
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
      if (opening) folded.delete(scope);
      else folded.add(scope);
      group.classList.toggle("open", opening);
      toggle.setAttribute("aria-expanded", String(opening));
      body.inert = !opening;
      collapse.disabled = allFolded();
    };
    drawn.set(scope, { group, header, fold });
    // Anywhere on the header but its actions folds or unfolds the context.
    header.addEventListener("click", (event) => {
      if (searching || groupActions.contains(event.target as Node)) return;
      fold(folded.has(scope));
    });
    group.append(header, body);

    const shown = searching || showingAll.has(scope) ? rows : rows.slice(0, SHOWN);
    bodyRows.append(...shown.map((row) => rowElement(row, state)));
    if (!searching && rows.length > SHOWN) {
      const all = showingAll.has(scope);
      const more = el("button", "threads-more", all ? "Show less" : `Show ${rows.length - SHOWN} more`);
      more.type = "button";
      more.dataset.focusKey = `more:${scope}`;
      more.addEventListener("click", () => {
        if (all) showingAll.delete(scope);
        else showingAll.add(scope);
        render();
      });
      bodyRows.append(more);
    }
    return group;
  }

  // The thread the assistant shows wears the tree's open-file grey. Working, a
  // spinner stands where its time would.
  function rowElement(row: Row, state: ChatListState): HTMLElement {
    const button = el("button", "threads-row");
    button.type = "button";
    button.dataset.focusKey = `thread:${row.id}`;
    button.dataset.tooltip = row.title;
    if (row.id === state.showing) {
      button.classList.add("is-showing");
      button.setAttribute("aria-current", "true");
    }
    button.append(el("span", "threads-row-title", row.title));
    if (row.summary?.formerScope !== undefined) {
      button.append(el("span", "threads-row-from", cameFrom(row.summary.formerScope)));
    }
    if (state.unread.has(row.id)) {
      button.classList.add("is-unread");
      const dot = el("span", "threads-row-unread");
      dot.setAttribute("role", "img");
      dot.setAttribute("aria-label", "Unread reply");
      button.append(dot);
    }
    if (state.working?.chat === row.id) {
      const spinner = buildSpinner();
      spinner.classList.add("threads-row-working");
      spinner.removeAttribute("aria-hidden");
      spinner.setAttribute("role", "img");
      spinner.setAttribute("aria-label", "Working");
      button.append(spinner);
    } else {
      button.append(el("span", "threads-row-time", shortWhen(row.updated)));
    }
    button.addEventListener("click", () => void deps.chat().open({ id: row.id, scope: row.scope }));
    const { summary } = row;
    if (summary) {
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        deps.contextMenu.open({
          menu: CHAT_ROW_MENU,
          arg: summary,
          at: { x: event.clientX, y: event.clientY },
          ariaLabel: summary.title,
        });
      });
    }
    return button;
  }

  newThread.addEventListener("click", () => deps.chat().start());
  collapse.addEventListener("click", () => {
    for (const scope of scopes) folded.add(scope);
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

  // The view brought up on a context: its group unfolded, scrolled into view
  // whole, since its header sticks, and the header flashed; the search is
  // cleared if it hid the context. The read that showing the view starts
  // redraws every group, so the flash waits for it, or would go with the
  // header.
  let shown: Promise<void> = Promise.resolve();
  async function showContext(scope: string): Promise<void> {
    deps.show();
    await shown;
    folded.delete(scope);
    render();
    if (!drawn.has(scope) && search.value !== "") {
      search.value = "";
      render();
    }
    const context = drawn.get(scope);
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
    label: "Show Threads",
    when: (_, arg) => contextOf(arg) !== undefined,
    run: async (_, arg) => {
      const scope = contextOf(arg);
      if (scope !== undefined) await showContext(scope);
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
    },
  };
}

// What a redraw puts the keys back on: the row, context or Show more button
// that had them, by what it stands for.
function keyOf(element: Element | null): string | undefined {
  return element instanceof HTMLElement && element.closest(".threads-list") ? element.dataset.focusKey : undefined;
}
