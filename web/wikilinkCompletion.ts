// The `[[` link suggester for Markdown: offers the files and folders in the
// document's own root, its scope's first, and for a space document every
// library's files too. A pick is written the way a host writes any path: as a
// wikilink, or a Markdown link while Use [[Wikilinks]] is off.
//
// The display title is read only once a file is picked, so the pipe or a
// Markdown link's text lands a moment after the link, as its own edit. It goes
// in at the link's position mapped through whatever was typed meanwhile, and
// is dropped if the link itself was edited first.
import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  pickedCompletion,
} from "@codemirror/autocomplete";
import { markdownLanguage } from "@codemirror/lang-markdown";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, StateEffect, StateField } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import type { SyntaxNode } from "@lezer/common";
import { holdsProse } from "../src/protocol/inlineTags.ts";
import { markdownLinkText } from "../src/protocol/markdownLinks.ts";
import { MAX_PRAGMA_URL_LENGTH, type PragmaLink } from "../src/protocol/pragmaUrl.ts";
import { dirnameOf, isLibraryPath, parseRootedPath } from "../src/protocol/rootedPath.ts";
import { isAppletFile, isClassFile, isFlowFile, isMarkdownFile, isTableFile } from "../src/protocol/types.ts";
import {
  escapePipes,
  formatWikilink,
  formatWikilinkLabel,
  unescapePipes,
  wikilinkName,
} from "../src/protocol/wikilink.ts";
import type { FileResponse } from "./core/apiClient.ts";
import { displayTitleOf } from "./core/documentContent.ts";
import { type LinkOffer, linkOffers } from "./core/linkOffers.ts";
import { type LinkScope, writePathFrom } from "./core/spaceTree.ts";
import { asPragmaUrl } from "./lib/externalLinks.ts";

export interface WikilinkCompletionDeps {
  // The open document's path, rooted as its tab holds it.
  docPath: () => string | undefined;
  scope: (docPath: string) => LinkScope | undefined;
  /** Every library's files, rooted, offered to a space document. */
  libraryFiles: () => Promise<readonly string[]>;
  loadFile: (address: string) => Promise<FileResponse>;
  /** False writes a pick as a Markdown link. */
  writesWikilinks: () => boolean;
}

const MAX_OPTIONS = 50;
const CODE_NODES = new Set(["InlineCode", "FencedCode", "CodeBlock"]);
// A link's target half being typed: `[[`, then no bracket, pipe or line break.
const OPEN_LINK = /\[\[[^[\]|\n]*$/;
// What follows the cursor in that link: the rest of the target, then its close
// or its pipe. In a table a bare pipe ends the cell, so it is the link's only
// where the link closes after it.
const LINK_TAIL = /^(?:([^[\]|\n]*?)(\]\]|\\?\|))?/;
const LINK_TAIL_IN_TABLE = /^(?:([^[\]|\n]*?)(\]\]|\\\||\|(?=[^[\]\n]*\]\])))?/;

// `at` is the end of a just-written target, mapped through later edits.
interface PendingPipe {
  id: number;
  at: number;
}
const addPending = StateEffect.define<PendingPipe & { paste?: { path: string; target: string; name?: string } }>();
const settlePending = StateEffect.define<number>();
let nextPendingId = 0;

const pendingPipes = StateField.define<readonly PendingPipe[]>({
  create: () => [],
  update(value, tr) {
    let next = tr.docChanged ? value.map(({ id, at }) => ({ id, at: tr.changes.mapPos(at, -1) })) : value;
    for (const effect of tr.effects) {
      if (effect.is(addPending)) next = [...next, effect.value];
      else if (effect.is(settlePending)) next = next.filter(({ id }) => id !== effect.value);
    }
    return next;
  },
});

function insideCode(context: CompletionContext): boolean {
  for (
    let node: SyntaxNode | null = syntaxTree(context.state).resolveInner(context.pos, -1);
    node;
    node = node.parent
  ) {
    if (CODE_NODES.has(node.name)) return true;
  }
  return false;
}

/** Whether what is written at `pos` lands in a table, where a bare `|` ends
 * the cell. A line opening with a pipe counts, since a heading row is prose
 * until the row under it is typed, and so does a blank line under a table,
 * which becomes its next row. */
export function inTable(state: EditorState, pos: number): boolean {
  const line = state.doc.lineAt(pos);
  if (/^\s*\|/.test(line.text)) return true;
  const at = line.text.trim() || line.from === 0 ? pos : line.from - 1;
  const tree = syntaxTree(state);
  return ([-1, 1] as const).some((side) => {
    for (let node: SyntaxNode | null = tree.resolveInner(at, side); node; node = node.parent) {
      if (node.name === "Table") return true;
    }
    return false;
  });
}

function linkTail(state: EditorState, from: number, to: number): { rest: string; close: string } {
  const tail = inTable(state, from) ? LINK_TAIL_IN_TABLE : LINK_TAIL;
  const [, rest = "", close = ""] = tail.exec(state.sliceDoc(to, state.doc.lineAt(to).to)) ?? [];
  return { rest, close };
}

function hasTitle(path: string): boolean {
  return isMarkdownFile(path) || isTableFile(path) || isClassFile(path) || isFlowFile(path) || isAppletFile(path);
}

async function loadTitle(deps: WikilinkCompletionDeps, path: string): Promise<string | undefined> {
  if (!hasTitle(path)) return undefined;
  try {
    return displayTitleOf(await deps.loadFile(path));
  } catch {
    return undefined;
  }
}

// A link written at `pos` also escapes pipes inside a table.
function linkTextAt(state: EditorState, pos: number, text: string): string {
  const escaped = markdownLinkText(text);
  return inTable(state, pos) ? escapePipes(escaped) : escaped;
}

function linkNameAt(state: EditorState, pos: number, offer: LinkOffer): string {
  return linkTextAt(state, pos, wikilinkName(offer.folder ? `${offer.path}/` : offer.path));
}

function addPipe(view: EditorView, id: number, target: string, title: string | undefined): void {
  const pending = view.state.field(pendingPipes, false)?.find((entry) => entry.id === id);
  if (!pending) return;
  const { at } = pending;
  const label = formatWikilinkLabel(target, title, inTable(view.state, at));
  const intact = view.state.sliceDoc(at - target.length, at) === target && view.state.sliceDoc(at, at + 2) === "]]";
  view.dispatch({
    changes: label !== target && intact ? { from: at, insert: label.slice(target.length) } : undefined,
    effects: settlePending.of(id),
  });
}

// `at` is where the link's text starts: it is swapped for the display title
// only while it still reads as the name first written there.
function addTitle(view: EditorView, id: number, name: string, title: string | undefined): void {
  const pending = view.state.field(pendingPipes, false)?.find((entry) => entry.id === id);
  if (!pending) return;
  const { at } = pending;
  const text = title === undefined ? name : linkTextAt(view.state, at, title.replace(/\s+/g, " ").trim());
  const intact = view.state.sliceDoc(at - 1, at + name.length + 2) === `[${name}](`;
  view.dispatch({
    changes: text && text !== name && intact ? { from: at, to: at + name.length, insert: text } : undefined,
    effects: settlePending.of(id),
  });
}

// What the pick is written as from this document, by the writing rule.
function written(scope: LinkScope, offer: LinkOffer, form: "markdown" | "wikilink"): string | undefined {
  const target = parseRootedPath(offer.path);
  return writePathFrom(dirnameOf(scope.docPath), target, { form, scopes: scope.scopes, folder: offer.folder });
}

// Replaces the `[[` and what follows it in an open wikilink: its target, and
// in a closed one the close, or the display text a pipe kept, which becomes
// the link's text.
function insertMarkdownLink(
  view: EditorView,
  completion: Completion,
  deps: WikilinkCompletionDeps,
  scope: LinkScope,
  offer: LinkOffer,
  from: number,
  to: number,
): void {
  const destination = written(scope, offer, "markdown");
  if (destination === undefined) return;
  const { rest, close } = linkTail(view.state, from, to);
  const closed = to + rest.length + close.length;
  let end = close === "]]" ? closed : to;
  let kept = "";
  if (close.endsWith("|")) {
    const tail = view.state.sliceDoc(closed, view.state.doc.lineAt(to).to);
    const closeAt = tail.indexOf("]]");
    if (closeAt !== -1) {
      kept = linkTextAt(view.state, from, unescapePipes(tail.slice(0, closeAt)).trim());
      end = closed + closeAt + 2;
    }
  }
  const name = kept || linkNameAt(view.state, from, offer);
  const link = `[${name}](${destination})`;
  const start = from - 2;
  const id = nextPendingId++;
  const titled = !kept && !offer.folder;
  view.dispatch({
    changes: { from: start, to: end, insert: link },
    selection: { anchor: start + link.length },
    effects: titled ? addPending.of({ id, at: start + 1 }) : [],
    annotations: pickedCompletion.of(completion),
    userEvent: "input.complete",
  });
  if (titled) void loadTitle(deps, offer.path).then((title) => addTitle(view, id, name, title));
}

function insertLink(
  view: EditorView,
  completion: Completion,
  deps: WikilinkCompletionDeps,
  scope: LinkScope,
  offer: LinkOffer,
  from: number,
  to: number,
): void {
  if (!deps.writesWikilinks()) {
    insertMarkdownLink(view, completion, deps, scope, offer, from, to);
    return;
  }
  const target = written(scope, offer, "wikilink");
  if (target === undefined) return;
  const { rest, close } = linkTail(view.state, from, to);
  // The rest of an old target is replaced only inside a closed link; in an
  // unclosed one it is the prose that follows.
  const end = close ? to + rest.length : to;
  // A link that already has display text keeps it, and needs no title.
  const piped = close.endsWith("|");
  // An unfinished caption can run into the next cell. Only a closing
  // bracket pair tells us which pipes belong to this link.
  const kept =
    piped && inTable(view.state, from)
      ? (/^[^[\]\n]*(?=\]\])/.exec(view.state.sliceDoc(end, view.state.doc.lineAt(to).to))?.[0] ?? "")
      : "";
  const at = from + target.length;
  const id = nextPendingId++;
  view.dispatch({
    changes: {
      from,
      to: end + kept.length,
      insert: close ? target + escapePipes(unescapePipes(kept)) : `${target}]]`,
    },
    selection: { anchor: piped ? at : at + 2 },
    effects: piped ? [] : addPending.of({ id, at }),
    annotations: pickedCompletion.of(completion),
    userEvent: "input.complete",
  });
  if (piped) return;
  if (offer.folder) addPipe(view, id, target, undefined);
  else void loadTitle(deps, offer.path).then((title) => addPipe(view, id, target, title));
}

export function wikilinkSource(deps: WikilinkCompletionDeps) {
  return async (context: CompletionContext): Promise<CompletionResult | null> => {
    const open = context.matchBefore(OPEN_LINK);
    if (!open || insideCode(context)) return null;
    const docPath = deps.docPath();
    const scope = docPath === undefined ? undefined : deps.scope(docPath);
    if (!scope) return null;
    // A library document names only its own library's files.
    const libraryFiles = isLibraryPath(scope.docPath) ? [] : await deps.libraryFiles();
    if (context.aborted) return null;

    const docDir = dirnameOf(scope.docPath);
    // The suggester ranks by name, so a typed `./`, `../` or `/` matches nothing by itself.
    const query = open.text.slice(2).replace(/^(\.{1,2}\/|\/)+/, "");
    // A wikilink can't hold a bracket, so an entry named with one can't be linked.
    const offers = linkOffers(scope, libraryFiles, query, (path) => !/[[\]]/.test(path));

    return {
      from: open.from + 2,
      filter: false,
      options: offers.slice(0, MAX_OPTIONS).map((offer) => {
        const { path } = offer;
        const folder = dirnameOf(path);
        return {
          label: offer.folder ? `${wikilinkName(`${path}/`)}/` : wikilinkName(path),
          // Beside the note, a name says enough. Elsewhere the folder is shown,
          // and the root's is spelled as a root link spells it.
          detail: folder === docDir ? undefined : folder || "/",
          apply: (view: EditorView, completion: Completion, from: number, to: number) =>
            insertLink(view, completion, deps, scope, offer, from, to),
        };
      }),
    };
  };
}

export function wikilinkCompletion(deps: WikilinkCompletionDeps): Extension {
  return [pendingPipes, markdownLanguage.data.of({ autocomplete: wikilinkSource(deps) })];
}

// Check the paste in place. Empty code spans and angle-bracketed URLs
// only become their Markdown nodes when the pasted text fills them.
function pastedInProse(state: EditorState, from: number): boolean {
  const tree = ensureSyntaxTree(state, from + 1);
  if (!tree) return false;
  for (let node: SyntaxNode | null = tree.resolveInner(from + 1); node; node = node.parent) {
    // A bare browser link may itself form a URL node. Its enclosing
    // Markdown still decides whether the paste is in prose.
    if (node.name === "URL" && node.from === from) continue;
    if (!holdsProse(node.name)) return false;
  }
  const before = state.sliceDoc(state.doc.lineAt(from).from, from);
  return !OPEN_LINK.test(before) && !/(?:\]\([^)]*|[<!\\])$/.test(before);
}

/** Keyboard and menu paste both arrive as one edit. Leave a literal paste
 * alone, as well as text that merely contains a URL. */
export function pragmaLinkPaste(
  deps: WikilinkCompletionDeps,
  currentPragmaLink: (url: string) => PragmaLink | undefined,
): Extension {
  let literal = false;
  return [
    EditorView.domEventObservers({
      keydown(event) {
        literal = event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "v";
      },
      keyup() {
        literal = false;
      },
      blur() {
        literal = false;
      },
    }),
    EditorState.transactionFilter.of((tr) => {
      const state = tr.startState;
      if (literal || !tr.isUserEvent("input.paste") || state.readOnly || state.selection.ranges.length !== 1) return tr;
      const { from } = state.selection.main;
      const end = tr.newSelection.main.head;
      if (end <= from || end - from > MAX_PRAGMA_URL_LENGTH + window.location.origin.length) return tr;
      const url = asPragmaUrl(tr.newDoc.sliceString(from, end));
      if (!url || /[\s<>`[\]"]/.test(url)) return tr;
      const entry = currentPragmaLink(url);
      if (!entry?.path || !pastedInProse(tr.state, from)) return tr;
      const path = deps.docPath();
      const scope = path === undefined ? undefined : deps.scope(path);
      if (!scope) return tr;
      const wiki = deps.writesWikilinks() && !/[[\]|]/.test(entry.path);
      const target = written(scope, entry, wiki ? "wikilink" : "markdown");
      if (target === undefined) return tr;
      const title = !entry.folder && hasTitle(entry.path);
      const name = wiki ? undefined : linkNameAt(state, from, entry);
      let insert = `[[${target}]]`;
      if (name !== undefined) insert = `[${name}](${target})`;
      else if (!title) insert = formatWikilink(target, undefined, inTable(state, from));
      const effects = title
        ? addPending.of({
            id: nextPendingId++,
            at: from + (wiki ? target.length + 2 : 1),
            paste: { path: entry.path, target, name },
          })
        : [];
      return [
        tr,
        { sequential: true, changes: { from, to: end, insert }, selection: { anchor: from + insert.length }, effects },
      ];
    }),
    EditorView.updateListener.of(({ transactions, view }) => {
      for (const tr of transactions) {
        for (const effect of tr.effects) {
          if (!effect.is(addPending) || !effect.value.paste) continue;
          const {
            id,
            paste: { path, target, name },
          } = effect.value;
          void loadTitle(deps, path).then((title) => {
            if (name === undefined) addPipe(view, id, target, title);
            else addTitle(view, id, name, title);
          });
        }
      }
    }),
  ];
}
