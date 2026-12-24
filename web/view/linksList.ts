// The Links tab's list: each file the open document links to, then each file
// a Class holding it links it to, under that Class, then each note linking to
// it, under Backlinks.
//
// A row names its file with the folder it is in beneath, and its tooltip has
// the whole path and the file's description. It acts like a tree row, a click
// opening it in place and a right-click opening its menu. A linking note's
// chevron shows the lines that mention the open document.
import { entryNameKey } from "../../src/protocol/entryName.ts";
import { noteProse } from "../../src/protocol/markdownTitle.ts";
import { basenameOf, dirnameOf, isLibraryPath, isWithin } from "../../src/protocol/rootedPath.ts";
import { hasKnownKind } from "../../src/protocol/types.ts";
import { wikilinkName } from "../../src/protocol/wikilink.ts";
import {
  type Backlink,
  type BacklinkMention,
  type ClassLinks,
  fetchRelatedPassages,
  type Passage,
} from "../core/apiClient.ts";
import { libraryName, onLibraryNames } from "../core/libraries.ts";
import { entryIconAt, type ListedLinks, projectFolderOf, scopeOfEntry } from "../core/spaceTree.ts";
import { type Disposable, DisposableStore, listen } from "../lib/disposable.ts";
import { createInspectorSection, el, iconButton, setEntryIcon } from "../lib/dom.ts";
import { flash } from "../lib/flash.ts";
import { createInlineError } from "../lib/inlineError.ts";
import { listenForOpens, type OpenPlace } from "../lib/openPlace.ts";
import { createPathLabel, isRootPath } from "../lib/pathLabel.ts";
import { createSegmented } from "../lib/segmented.ts";
import type { DocumentModel } from "../services/documents.ts";
import type { OpenSource } from "../services/tabs.ts";

export interface LinksListDeps {
  open: (path: string, from?: OpenSource, place?: OpenPlace) => void;
  showMenu: (path: string, at: { x: number; y: number }) => void;
  // A linking note's menu, which acts on the note and its mentions.
  showLinkingMenu: (path: string, at: { x: number; y: number }) => void;
  // Opens a linking note at one of its mentions.
  openMention: (path: string, mention: BacklinkMention) => void;
  // The open document's rooted path: rows write their folders from its context.
  document: () => string | undefined;
  note: () => Pick<DocumentModel, "path" | "title" | "body"> | undefined;
  openPassage: (hit: Passage, place?: OpenPlace) => void;
  // A file's description, or undefined when it has none.
  describe: (path: string) => Promise<string | undefined>;
  // `paths` in the order the file tree draws them.
  treeOrder: (paths: readonly string[]) => string[];
}

export interface LinksList extends Disposable {
  element: HTMLElement;
  render(links: ListedLinks, classLinks?: readonly ClassLinks[], linkedFrom?: readonly Backlink[]): void;
  // Scrolls `path`'s row into view and flashes it: the action that reveals a
  // row is always taken in the text.
  reveal(path: string): void;
}

function span(className: string, text = ""): HTMLSpanElement {
  const element = document.createElement("span");
  element.className = className;
  element.textContent = text;
  return element;
}

// Each folder by its name; folders sharing a name by as many trailing
// segments as tell them apart, or two unrelated `notes` folders would merge
// into one group.
function folderLabels(folders: readonly string[]): Map<string, string> {
  const segments = new Map(folders.map((folder) => [folder, folder === "" ? [] : folder.split("/")]));
  const label = (folder: string, depth: number) => segments.get(folder)?.slice(-depth).join("/") || "Space";
  const labels = new Map<string, string>();
  for (const folder of folders) {
    const length = segments.get(folder)?.length ?? 0;
    let depth = 1;
    while (
      depth < length &&
      folders.some((other) => other !== folder && label(other, depth) === label(folder, depth))
    ) {
      depth++;
    }
    labels.set(folder, label(folder, depth));
  }
  return labels;
}

function distinguishingFolders(paths: readonly string[]) {
  const foldersNamed = new Map<string, Set<string>>();
  for (const path of paths) {
    const key = entryNameKey(wikilinkName(path));
    const folders = foldersNamed.get(key) ?? new Set<string>();
    folders.add(dirnameOf(path));
    foldersNamed.set(key, folders);
  }
  return (path: string) => {
    const folders = foldersNamed.get(entryNameKey(wikilinkName(path)));
    return folders && folders.size > 1 ? folderLabels([...folders]).get(dirnameOf(path)) : undefined;
  };
}

function appendFileName(row: HTMLElement, path: string, folder?: string) {
  const icon = span("inspector-link-icon");
  setEntryIcon(icon, entryIconAt(path, "file"));
  row.append(icon, span("inspector-link-name", wikilinkName(path)));
  if (folder !== undefined) row.append(span("caption inspector-link-folder", folder));
}

// The folder `path` sits in, as read from `context`, the open document's
// scope folder. "…/" leads a path that starts below the space's root, "/" one
// that starts at it, as a link writes it, and a library's name its own.
function placeLabel(path: string, context: string): HTMLElement {
  const folder = dirnameOf(path);
  const from = shownFrom(path, context);
  const root = isRootPath(folder);
  const label = createPathLabel(folder, libraryName, {
    type: "directory",
    from,
    standalone: true,
    after: root ? "" : "/",
  });
  // The row's own tooltip says the whole path.
  delete label.dataset.tooltip;
  const place = el("span", "caption inspector-link-place");
  if (from) place.append("…/");
  else if (!root && !isLibraryPath(folder)) place.append("/");
  place.append(label);
  return place;
}

// The folder a row's path starts below. In another context that is the one
// holding the context, so the context's own name leads and says the file is
// not in the open document's. A library's path starts at its name.
function shownFrom(path: string, context: string): string {
  if (isInContext(path, context)) return context;
  return isLibraryPath(path) ? "" : dirnameOf(scopeOfEntry(path));
}

// A root is no context to write a path from: a path from there is whole.
const isInContext = (path: string, context: string) => !isRootPath(context) && isWithin(context, path);

function group(title: string, rows: HTMLElement[]): HTMLElement {
  const { section, body } = createInspectorSection(title);
  section.hidden = false;
  body.className = "inspector-links-rows";
  body.append(...rows);
  return section;
}

function line(toggle: HTMLElement, row: HTMLElement): HTMLElement {
  const element = el("div", "inspector-link-line");
  element.append(toggle, row);
  return element;
}

function item(...children: HTMLElement[]): HTMLElement {
  const element = document.createElement("div");
  element.className = "inspector-link-item";
  element.append(...children);
  return element;
}

// Characters of a line kept before its first mention: enough to read the
// mention in, few enough that one deep in a paragraph still shows in the
// panel's narrow column.
const LEAD_CHARS = 40;

// A line as written, from a little before its first mention, each marked.
function mentionSnippet(text: string, mentions: readonly BacklinkMention[]): DocumentFragment {
  const fragment = document.createDocumentFragment();
  let at = Math.max(0, mentions[0].at - LEAD_CHARS);
  if (at > 0) fragment.append("…");
  for (const mention of mentions) {
    if (mention.at < at) continue;
    fragment.append(text.slice(at, mention.at));
    const mark = document.createElement("mark");
    mark.className = "match-mark";
    mark.textContent = text.slice(mention.at, mention.at + mention.length);
    fragment.append(mark);
    at = mention.at + mention.length;
  }
  fragment.append(text.slice(at));
  return fragment;
}

// Searches are snapshots. A redraw from typing or a late backlink response
// must neither repeat a space-wide scan nor replace the focused control.
function relatedPassages(deps: LinksListDeps, store: DisposableStore, host: HTMLElement) {
  const { section, body } = createInspectorSection();
  const toggle = el("button", "inspector-related-toggle");
  toggle.type = "button";
  toggle.append(span("disclosure"), span("section-label", "Related passages"));
  const refresh = iconButton("inspector-related-refresh", "Refresh related passages");
  const header = el("div", "inspector-link-line");
  header.append(toggle, refresh);
  section.prepend(header);
  body.className = "inspector-related-body";
  const status = el("div", "caption");
  status.setAttribute("role", "status");
  const results = el("div", "inspector-related-results");
  const hits = new WeakMap<Element, Passage>();
  const hitAt = (target: Element) => hits.get(target.closest(".inspector-related-hit") ?? target);
  store.add(listenForOpens(results, hitAt, deps.openPassage));
  store.add(
    listen(results, "contextmenu", (event) => {
      if (!(event instanceof MouseEvent) || !(event.target instanceof Element)) return;
      const hit = hitAt(event.target);
      if (!hit) return;
      event.preventDefault();
      deps.showMenu(hit.path, { x: event.clientX, y: event.clientY });
    }),
  );
  let path: string | undefined;
  let request: AbortController | undefined;
  let scope: "project" | "space" = "project";
  const scopes = createSegmented<"project" | "space">(
    "Search in",
    [
      { value: "project", label: "This project", className: "related-project" },
      { value: "space", label: "Whole space", className: "related-space" },
    ],
    (choice) => {
      if (scope === choice) return;
      scope = choice;
      void search();
    },
  );
  body.append(scopes.element, status, results);

  function row(hit: Passage, folder?: string): HTMLButtonElement {
    const button = el("button", "inspector-related-hit");
    button.type = "button";
    button.dataset.spacePath = hit.path;
    button.dataset.tooltip = `${hit.path} · Line ${hit.line}`;
    const name = wikilinkName(hit.path);
    const file = span("inspector-related-file");
    appendFileName(file, hit.path, folder);
    button.append(file);
    if (hit.heading && hit.heading !== name) button.append(span("inspector-related-heading", hit.heading));
    if (hit.passage) button.append(span("caption inspector-related-excerpt", noteProse(hit.passage) || hit.passage));
    if (hit.linksTo) button.append(span("caption", `May link to ${wikilinkName(hit.linksTo)}`));
    hits.set(button, hit);
    return button;
  }

  async function search() {
    const note = deps.note();
    if (!note) return;
    request?.abort();
    refresh.disabled = false;
    results.replaceChildren();
    const project = projectFolderOf(note.path);
    scopes.element.hidden = !project;
    scopes.select(scope);
    const folder = scope === "project" ? project : "";
    const query = `${note.title()?.text ?? ""}\n${note.body()}`.trim();
    if (!query) {
      status.textContent = "Add text to this note to find related passages.";
      return;
    }
    request = new AbortController();
    const { signal } = request;
    refresh.disabled = true;
    status.textContent = folder ? "Searching this project…" : "Searching the whole space…";
    try {
      const { matches, references } = await fetchRelatedPassages({ path: note.path, folder, query }, signal);
      if (signal.aborted) return;
      const where = folder ? basenameOf(folder) : "the whole space";
      status.textContent = matches.length
        ? `${matches.length} matching ${matches.length === 1 ? "note" : "notes"} in ${where}`
        : `No related passages found in ${where}.`;
      const folderOf = distinguishingFolders([...matches, ...references].map((hit) => hit.path));
      const show = (hit: Passage) => row(hit, folderOf(hit.path));
      results.append(...matches.map(show));
      if (references.length) results.append(span("section-label", "Possible references"), ...references.map(show));
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = "";
      results.append(createInlineError({ message: error instanceof Error ? error.message : "Search failed." }));
    } finally {
      if (!signal.aborted) refresh.disabled = false;
    }
  }

  function expand(open: boolean) {
    toggle.setAttribute("aria-expanded", String(open));
    body.hidden = !open;
    refresh.hidden = !open;
    if (open) void search();
    else {
      request?.abort();
      results.replaceChildren();
    }
  }
  store.add(listen(toggle, "click", () => expand(!!body.hidden)));
  store.add(listen(refresh, "click", () => void search()));
  store.add(() => request?.abort());

  return {
    section,
    update() {
      const next = deps.note()?.path;
      if (next === path) return;
      path = next;
      scope = "project";
      expand(false);
      section.hidden = !path;
      if (path) host.prepend(section);
      else section.remove();
    },
  };
}

export function createLinksList(deps: LinksListDeps): LinksList {
  const store = new DisposableStore();
  const element = document.createElement("div");
  element.className = "inspector-links";
  const related = relatedPassages(deps, store, element);
  const grouped = el("div", "inspector-link-groups");
  element.append(grouped);
  // The linking notes opened to their mentions, kept across redraws and
  // documents, so a row stays open while typing.
  const expandedLinking = new Set<string>();

  // A file's row: its icon, its name over its folder, and how often it is
  // linked where that is worth saying.
  function fileRow(path: string, context: string, count?: number): HTMLButtonElement {
    const row = el("button", "inspector-link");
    row.type = "button";
    const icon = span("inspector-link-icon");
    setEntryIcon(icon, entryIconAt(path, "file"));
    const text = span("inspector-link-text");
    text.append(span("inspector-link-name", wikilinkName(path)), placeLabel(path, context));
    row.append(icon, text);
    if (count !== undefined) row.append(span("caption inspector-link-count", String(count)));
    row.dataset.tooltip = path;
    // Read as the pointer arrives, never as the list draws: a long list would
    // read every file it names. The tooltip shows what lands while it is open.
    row.addEventListener("pointerenter", () => {
      deps.describe(path).then(
        (description) => {
          row.dataset.tooltip = description ? `${path}\n${description}` : path;
        },
        () => undefined,
      );
    });
    listenForOpens(
      row,
      () => row,
      (_, place) => deps.open(path, { anchor: row }, place),
    );
    return row;
  }

  function foundRow(path: string, context: string, count?: number): HTMLElement {
    const row = fileRow(path, context, count);
    row.classList.toggle("cant-open", !hasKnownKind(path));
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      deps.showMenu(path, { x: event.clientX, y: event.clientY });
    });
    const found = item(line(span("inspector-link-toggle-space"), row));
    found.dataset.path = path;
    return found;
  }

  function linkingRow({ path, mentions }: Backlink, context: string): HTMLElement {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "icon-button inspector-link-toggle";
    toggle.setAttribute("aria-label", "Mentions");
    toggle.append(span("disclosure"));
    const row = fileRow(path, context);
    row.addEventListener("contextmenu", (event) => {
      event.preventDefault();
      deps.showLinkingMenu(path, { x: event.clientX, y: event.clientY });
    });
    // One per line, opening at the line's first mention.
    const lines = document.createElement("div");
    lines.className = "inspector-link-mentions";
    const byLine = new Map<number, BacklinkMention[]>();
    for (const mention of mentions) byLine.set(mention.line, [...(byLine.get(mention.line) ?? []), mention]);
    for (const [number, onLine] of byLine) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "inspector-link-mention";
      button.dataset.tooltip = `Line ${number}`;
      button.append(mentionSnippet(onLine[0].text, onLine));
      button.addEventListener("click", () => deps.openMention(path, onLine[0]));
      lines.append(button);
    }
    function apply(): void {
      const open = expandedLinking.has(path);
      toggle.setAttribute("aria-expanded", String(open));
      lines.hidden = !open;
    }
    toggle.addEventListener("click", () => {
      if (expandedLinking.has(path)) expandedLinking.delete(path);
      else expandedLinking.add(path);
      apply();
    });
    apply();
    return item(line(toggle, row), lines);
  }

  function missingRow(target: string): HTMLElement {
    const row = document.createElement("div");
    row.className = "inspector-link missing";
    row.dataset.tooltip = "No file by this name";
    row.append(span("inspector-link-name", target));
    return item(line(span("inspector-link-toggle-space"), row));
  }

  let shown: ListedLinks = { found: [], missing: [] };
  let shownClassLinks: readonly ClassLinks[] = [];
  let shownLinkedFrom: readonly Backlink[] = [];

  const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base" });

  // The context's own files, then the space's, then the libraries', folder by
  // folder by name, so a screenplay's characters list together. A folder's
  // files keep the tree's order, which may be set by hand.
  function inFolderOrder(paths: readonly string[], context: string): string[] {
    const rank = (path: string) => (isInContext(path, context) ? 0 : isLibraryPath(path) ? 2 : 1);
    return deps
      .treeOrder(paths)
      .map((path) => ({ path, rank: rank(path), folder: dirnameOf(path) }))
      .sort(
        (a, b) => a.rank - b.rank || byName(a.folder, b.folder) || (a.folder < b.folder ? -1 : +(a.folder > b.folder)),
      )
      .map(({ path }) => path);
  }

  function render(
    links: ListedLinks,
    classLinks: readonly ClassLinks[] = [],
    linkedFrom: readonly Backlink[] = [],
  ): void {
    shown = links;
    shownClassLinks = classLinks;
    shownLinkedFrom = linkedFrom;
    const open = deps.document();
    const context = open === undefined ? "" : scopeOfEntry(open);
    // A link whose root's listing is still to land is listed nowhere until it
    // lands, but still counts as a link: under "Not found" it would be called
    // missing, and uncounted the tab would say the file links to nothing.
    const { found, missing, pending = [] } = links;
    const linksNothing = found.length + missing.length + pending.length + classLinks.length === 0;
    // The tab dims only when it has nothing to list either way.
    related.update();
    element.toggleAttribute("data-empty", linksNothing && linkedFrom.length === 0 && !!related.section.hidden);
    const groups: HTMLElement[] = [];
    if (linksNothing) {
      const empty = document.createElement("p");
      empty.className = "inspector-empty";
      empty.textContent = "No links in this file.";
      groups.push(empty);
    }
    const counts = new Map(found.map((link) => [link.path, link.count]));
    if (found.length) {
      const rows = inFolderOrder([...counts.keys()], context).map((path) => foundRow(path, context, counts.get(path)));
      groups.push(group("Links to", rows));
    }
    if (missing.length) groups.push(group("Not found", [...missing].sort(byName).map(missingRow)));
    for (const { name, paths } of classLinks) {
      groups.push(
        group(
          `From the ${name} Class`,
          paths.map((path) => foundRow(path, context)),
        ),
      );
    }
    const linking = new Map(linkedFrom.map((backlink) => [backlink.path, backlink]));
    if (linkedFrom.length) {
      const rows = inFolderOrder([...linking.keys()], context).map((path) =>
        linkingRow(linking.get(path) ?? { path, mentions: [] }, context),
      );
      groups.push(group("Backlinks", rows));
    }
    grouped.replaceChildren(...groups);
  }

  // A library's row reads by its id until the libraries' names have landed.
  store.add(onLibraryNames(() => render(shown, shownClassLinks, shownLinkedFrom)));

  return {
    element,
    render,
    dispose() {
      store.dispose();
    },
    reveal(path) {
      const row = [...element.querySelectorAll<HTMLElement>(".inspector-link-item")].find(
        (item) => item.dataset.path === path,
      );
      row?.scrollIntoView({ block: "nearest" });
      const link = row?.querySelector<HTMLElement>(".inspector-link");
      if (link) flash(link);
    },
  };
}
