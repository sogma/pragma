// The Search view: every file and folder the space tree shows, searched by
// name and by text as you type, results grouped by file. A line match opens
// its file and selects the match, an Applet's in Source mode, since the
// running applet shows none of its source. A PDF's match finds it on its page.
//
// Private documents are included: this is the user searching their own
// space, and nothing reaches a model.
//
// Showing the view again re-runs the query, since an edit made since would
// leave a line pointing at the wrong text.
import { basenameOf, dirnameOf } from "../../../src/protocol/rootedPath.ts";
import { readSearchQuery } from "../../../src/protocol/searchQuery.ts";
import type { SpaceSearchFile, SpaceSearchHit, SpaceSearchResponse, SpaceTreeNode } from "../../core/apiClient.ts";
import { displayName } from "../../core/paths.ts";
import { entryIconAt } from "../../core/spaceTree.ts";
import { countText, el, setEntryIcon } from "../../lib/dom.ts";
import { listenForOpens, type OpenPlace } from "../../lib/openPlace.ts";
import type { CommandRegistry } from "../../services/commands.ts";
import type { EditorPane } from "../../services/editorPanes.ts";
import type { KeybindingRegistry } from "../../services/keybindings.ts";
import { COMMAND_PALETTE, type MenuRegistry } from "../../services/menus.ts";
import * as settings from "../../services/settings.ts";
import type { SidebarView } from "../../services/sidebarViews.ts";
import type { Tabs } from "../../services/tabs.ts";

const ICON = `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="10.5" cy="10.5" r="6.5" />
  <line x1="15.2" y1="15.2" x2="21" y2="21" />
</svg>`;

export const SEARCH_VIEW_ID = "search";
const DEBOUNCE_MS = 250;
// Characters of a line kept before its first match: enough context to read
// the match in, few enough that a match deep in a long paragraph still lands
// inside the snippet's few wrapped lines.
const LEAD_CHARS = 60;

export interface SearchViewDeps {
  commands: CommandRegistry;
  menus: MenuRegistry;
  keybindings: KeybindingRegistry;
  search: (query: string, dir: string | undefined, signal: AbortSignal) => Promise<SpaceSearchResponse>;
  // Makes this the active sidebar view.
  show: () => void;
  tabs: () => Pick<Tabs, "openSpacePath" | "openFolder" | "activePath">;
  activePane: () => EditorPane | undefined;
  // The app's setting for names, unless a test hands in another.
  showExtensions?(): boolean;
}

/** `text` with every case-insensitive occurrence of `needle` in a <mark>,
 * starting a little before the first one. */
export function highlightedSnippet(text: string, needle: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  const first = lower.indexOf(target);
  let at = first > LEAD_CHARS ? first - LEAD_CHARS : 0;
  if (at > 0) fragment.append("…");
  while (target) {
    const found = lower.indexOf(target, at);
    if (found === -1) break;
    fragment.append(text.slice(at, found));
    const mark = document.createElement("mark");
    mark.className = "match-mark";
    mark.textContent = text.slice(found, found + target.length);
    fragment.append(mark);
    at = found + target.length;
  }
  fragment.append(text.slice(at));
  return fragment;
}

export function createSearchView(deps: SearchViewDeps): SidebarView & { noteSpaceChanged(): void } {
  const panel = el("section", "sidebar-panel search-panel");
  panel.hidden = true;
  const input = el("input", "form-input search-input");
  input.type = "search";
  input.placeholder = "Search";
  input.setAttribute("aria-label", "Search the space");
  const scope = el("div", "caption search-scope");
  scope.hidden = true;
  const scopeLabel = el("span", "ellipsis search-scope-label");
  const scopeClear = el("button", "icon-button search-scope-clear", "×");
  scopeClear.type = "button";
  scopeClear.setAttribute("aria-label", "Search the whole space");
  scope.append(scopeLabel, scopeClear);
  const summary = el("p", "caption search-summary");
  const results = el("div", "search-results");
  const empty = el("p", "sidebar-panel-empty", "Search the names and text of every file in the space.");
  panel.append(el("h2", "sidebar-title", "Search"), input, scope, summary, results, empty);

  let dir: string | undefined;
  let query = "";
  // What a result marks: the query's text, or for a query of tags alone, the
  // first tag as a note writes it.
  let marked = "";
  let request: AbortController | undefined;
  let debounce: number | undefined;
  // Files whose matches are folded, kept across re-runs of one query.
  const folded = new Set<string>();

  async function openMatch(path: string, hit: SpaceSearchHit, place?: OpenPlace): Promise<void> {
    const tabs = deps.tabs();
    if ("page" in hit) {
      await tabs.openSpacePath(path, { place });
      deps.activePane()?.revealPage?.(path, hit.page, marked);
      return;
    }
    if (!("line" in hit)) return tabs.openSpacePath(path, { place });
    await tabs.openSpacePath(path, { view: "code", place });
    if (tabs.activePath() === path) deps.activePane()?.revealLine?.(hit.line, marked);
  }

  // A folder opens as its Open button in the tree opens it: a plain click
  // shows the folder in place of the current tab.
  function openEntry(file: SpaceSearchFile, place?: OpenPlace): void {
    const tabs = deps.tabs();
    if (file.type === "file") void tabs.openSpacePath(file.path, { place });
    else void tabs.openFolder(file.path, place);
  }

  // `ambiguous`: another file in these results shares this one's name, so
  // the header names its folder too — otherwise the name alone says enough.
  //
  // An entry found by its name alone has nothing to fold, so its header
  // opens it instead, as a tree row does.
  function renderFile(file: SpaceSearchFile, name: string, ambiguous: boolean): HTMLElement {
    const group = el("div", "search-file");
    const foldable = file.matches.length > 0;
    group.classList.toggle("folded", folded.has(file.path));
    const header = el("button", "search-file-header");
    header.type = "button";
    header.dataset.tooltip = file.path;
    if (foldable) header.setAttribute("aria-expanded", String(!folded.has(file.path)));
    const icon = el("span", "search-file-icon");
    setEntryIcon(icon, entryIconAt(file.path, file.type));
    header.append(el("span", "disclosure"), icon);
    // The name matched with its extension hidden, so a shown one is never marked.
    const shownName = el("span", "search-file-name");
    if (file.named) {
      const matched = displayName({ name: basenameOf(file.path), type: file.type }, false);
      shownName.append(highlightedSnippet(matched, marked), name.slice(matched.length));
    } else shownName.textContent = name;
    header.append(shownName);
    if (ambiguous) header.append(el("span", "caption search-file-folder", dirnameOf(file.path)));
    if (foldable) {
      header.append(el("span", "caption search-file-count", String(file.matches.length)));
      header.addEventListener("click", () => {
        const nowFolded = !folded.has(file.path);
        if (nowFolded) folded.add(file.path);
        else folded.delete(file.path);
        group.classList.toggle("folded", nowFolded);
        header.setAttribute("aria-expanded", String(!nowFolded));
      });
    } else {
      listenForOpens(
        header,
        () => header,
        (_, place) => openEntry(file, place),
      );
    }
    group.append(header);
    if (!foldable) return group;
    const list = el("div", "card search-file-matches");
    for (const match of file.matches) {
      const row = el("button", "search-match");
      row.type = "button";
      if ("line" in match) row.dataset.tooltip = `Line ${match.line}`;
      else row.append(el("span", "caption search-match-label", "page" in match ? `Page ${match.page}` : match.label));
      const text = el("span", "search-match-text");
      text.append(highlightedSnippet(match.text, marked));
      row.append(text);
      listenForOpens(
        row,
        () => row,
        (_, place) => void openMatch(file.path, match, place),
      );
      list.append(row);
    }
    group.append(list);
    return group;
  }

  function render(response: SpaceSearchResponse): void {
    const count = response.files.reduce((total, file) => total + file.matches.length + (file.named ? 1 : 0), 0);
    const tally = countText(count, "result");
    if (count === 0) summary.textContent = "No results.";
    else if (response.truncated) summary.textContent = `The first ${tally}. Narrow the search for the rest.`;
    else summary.textContent = tally;
    const show = (deps.showExtensions ?? (() => settings.showExtensions.get()))();
    const names = response.files.map((file) => displayName({ name: basenameOf(file.path), type: file.type }, show));
    const sharing = new Map<string, number>();
    for (const name of names) sharing.set(name.toLowerCase(), (sharing.get(name.toLowerCase()) ?? 0) + 1);
    results.replaceChildren(
      ...response.files.map((file, at) => renderFile(file, names[at], (sharing.get(names[at].toLowerCase()) ?? 0) > 1)),
    );
  }

  async function run(): Promise<void> {
    window.clearTimeout(debounce);
    request?.abort();
    const trimmed = input.value.trim();
    const idle = trimmed === "";
    empty.hidden = !idle;
    summary.hidden = idle;
    results.hidden = idle;
    if (idle) {
      results.replaceChildren();
      return;
    }
    if (trimmed !== query) folded.clear();
    query = trimmed;
    const { tags, text } = readSearchQuery(trimmed);
    marked = text || (tags.length > 0 ? `#${tags[0]}` : "");
    request = new AbortController();
    const { signal } = request;
    try {
      const response = await deps.search(trimmed, dir, signal);
      if (!signal.aborted) render(response);
    } catch {
      if (signal.aborted) return;
      summary.textContent = "Search failed.";
      results.replaceChildren();
    } finally {
      if (!signal.aborted) request = undefined;
    }
  }

  function setScope(next: string | undefined): void {
    dir = next || undefined;
    scope.hidden = dir === undefined;
    scopeLabel.textContent = dir === undefined ? "" : `In ${dir}`;
    scopeLabel.dataset.tooltip = dir ?? "";
  }

  input.addEventListener("input", () => {
    request?.abort();
    window.clearTimeout(debounce);
    debounce = window.setTimeout(() => void run(), DEBOUNCE_MS);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") void run();
  });
  scopeClear.addEventListener("click", () => {
    setScope(undefined);
    void run();
    input.focus();
  });
  void run();

  function focus(): void {
    deps.show();
    input.focus();
    input.select();
  }

  deps.commands.register({ id: "search.focus", label: "Search This Space", run: focus });
  deps.commands.register({
    id: "search.inFolder",
    label: "Search in folder…",
    when: (_, arg) => (arg as { node?: SpaceTreeNode | null } | undefined)?.node?.type === "directory",
    run: (_, arg) => {
      setScope((arg as { node: SpaceTreeNode }).node.path);
      focus();
    },
  });
  // A tag opened from a note, searched for across the whole space.
  deps.commands.register({
    id: "search.forTag",
    label: "Search for Tag",
    when: (_, arg) => typeof (arg as { tag?: unknown } | undefined)?.tag === "string",
    run: (_, arg) => {
      setScope(undefined);
      input.value = `tag:${(arg as { tag: string }).tag}`;
      // Showing the view runs the search in the box: a run here too would
      // send the same search twice.
      deps.show();
    },
  });
  deps.keybindings.register({ key: "Mod+Shift+F", command: "search.focus" });
  deps.menus.register(COMMAND_PALETTE, [{ command: "search.focus" }]);

  return {
    id: SEARCH_VIEW_ID,
    label: "Search",
    icon: ICON,
    panel,
    noteSpaceChanged() {
      if (!panel.hidden && input.value.trim()) void run();
    },
    onShow: () => {
      input.focus();
      if (input.value.trim()) void run();
    },
  };
}
