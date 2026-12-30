// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://studio.lan:8443/"}
import { history, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteLinks } from "../../../../src/protocol/markdownLinks.ts";
import type { FileResponse } from "../../../../web/core/apiClient.ts";
import { setLinkSpaces } from "../../../../web/core/pragmaLinks.ts";
import { useWikilinks } from "../../../../web/services/settings.ts";
import { polyfillRangeRects } from "../../support/codemirrorJsdom.ts";
import { testFormats } from "../../support/formats.ts";

polyfillRangeRects();

const current = { id: "spc_notes", name: "Notes", label: "My Notes", path: "/home/Notes" };
setLinkSpaces({ current, spaces: [current], recent: [] });

const url = "pragma://My%20Notes/notes/bob.md";
const views: EditorView[] = [];
afterEach(() => {
  for (const view of views.splice(0)) view.destroy();
  useWikilinks.set(true);
});

// The caret is ^, or two of them surround a selection.
function editor(text: string, { path = "notes/a.md", title = "", source = false } = {}) {
  const loadFile = vi.fn(
    async (path: string): Promise<FileResponse> => ({
      kind: "text",
      path,
      revision: "",
      content: title && `# ${title}\n`,
      documentType: "note",
      toolkits: [],
      classLinks: [],
      fields: [],
    }),
  );
  const format = testFormats({
    linkScope: (docPath) => ({ docPath, scopes: new Set(["notes"]), files: [], folders: [] }),
    loadFile,
  }).get("note");
  const context = { path: () => path, openPath: vi.fn(), searchTag: vi.fn() };
  const anchor = text.indexOf("^");
  const head = Math.max(anchor, text.lastIndexOf("^") - 1);
  const view = new EditorView({
    state: EditorState.create({
      doc: text.replaceAll("^", ""),
      selection: { anchor, head },
      extensions: [history(), format.extensions(context), (source ? [] : format.formatting?.(context)) ?? []],
    }),
    parent: document.body,
  });
  views.push(view);
  const paste = (value = url) => {
    view.dispatch(view.state.replaceSelection(value), { userEvent: "input.paste", scrollIntoView: true });
    return view.state.doc.toString();
  };
  return { view, loadFile, paste };
}

describe("a Pragma URL pasted into a note", () => {
  it("turns only this host's browser link in prose into an internal link", () => {
    const share = "https://studio.lan:8443/#/My%20Notes/notes/bob.md";
    expect(editor("See ^.").paste(share)).toBe("See [[bob]].");
    expect(editor("[note](^)").paste(share)).toBe(`[note](${share})`);
    expect(editor("<^>").paste(share)).toBe(`<${share}>`);
    for (const other of [share.replace(":8443", ""), share.replace("My%20Notes", "Other")]) {
      expect(editor("^").paste(other)).toBe(other);
    }
  });

  it("turns a keyboard paste into a relative link, replacing the selection in one edit", () => {
    const { view } = editor("See ^this^.");
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: { getData: () => url } });
    view.contentDOM.dispatchEvent(event);
    const text = view.state.doc.toString();
    expect(text).toBe("See [[bob]].");
    expect(view.state.selection.main.head).toBe(text.length - 1);
    expect(noteLinks(text)).toMatchObject([{ form: "wikilink", raw: "bob" }]);
    undo(view);
    expect(view.state.doc.toString()).toBe("See this.");
  });

  it("writes a scoped target and escapes the title's pipes in a table", async () => {
    const { view, loadFile, paste } = editor("| ^ |", { title: "Bob | Jones" });
    paste("pragma://Notes/projects/bob.md");
    expect(loadFile).toHaveBeenCalledWith("projects/bob.md");
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe("| [[/projects/bob\\|Bob \\| Jones]] |"));
  });

  it("writes a folder and a library file without trying to read a title", () => {
    const { paste, loadFile } = editor("^");
    expect(paste("pragma://Notes/notes/Scenes/")).toBe("[[Scenes/]]");
    expect(paste("pragma://Notes/lib:refs/hero.png")).toBe("[[Scenes/]][[lib:refs/hero.png|hero]]");
    expect(loadFile).not.toHaveBeenCalled();
  });

  it("honors the Markdown preference and preserves edits made while waiting for a title", async () => {
    useWikilinks.set(false);
    const { paste, view } = editor("^", { title: "Bob [Jr]" });
    expect(paste("pragma://spc_notes/notes/Bob%20Smith.md")).toBe("[Bob Smith](Bob%20Smith.md)");
    view.dispatch({ changes: { from: 0, insert: "See " } });
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe("See [Bob \\[Jr\\]](Bob%20Smith.md)"));
  });

  it("falls back to an escaped Markdown link for a name a wikilink cannot hold", () => {
    expect(editor("^").paste("pragma://Notes/notes/a%5Bb%5D.png")).toBe("[a\\[b\\]](a%5Bb%5D.png)");
  });

  it.each([
    "`^`",
    "```\n^\n```",
    "    ^",
    "<^>",
    "$^$",
    "[note](^)",
    "[note](^",
    "[^](https://example.com)",
    "[[^]]",
    "[ref]: ^",
    '<a href="^">',
  ])("keeps the URL literal outside prose in %s", (text) => {
    const { paste, loadFile } = editor(text);
    expect(paste()).toBe(text.replace("^", url));
    expect(loadFile).not.toHaveBeenCalled();
  });

  it.each([
    "pragma://Other/notes/bob.md",
    "pragma://Notes/%2E%2E/bob.md",
    "pragma://Notes",
    `${url} and more`,
    `${url}[more](example.md)`,
    `See ${url}`,
    `[${url}](${url})`,
    `<${url}>`,
  ])("leaves %s alone", (text) => {
    const { paste, loadFile } = editor("^");
    expect(paste(text)).toBe(text);
    expect(loadFile).not.toHaveBeenCalled();
  });

  it("keeps a link literal when it would reach outside a library", () => {
    expect(editor("^", { path: "lib:refs/notes/a.md" }).paste()).toBe(url);
  });

  it("keeps Source mode and Shift-Mod-V literal", () => {
    expect(editor("^", { source: true }).paste()).toBe(url);
    const { view, paste } = editor("^");
    view.contentDOM.dispatchEvent(
      new KeyboardEvent("keydown", { key: "V", shiftKey: true, ctrlKey: true, bubbles: true }),
    );
    expect(paste()).toBe(url);
    view.contentDOM.dispatchEvent(new KeyboardEvent("keyup", { key: "V", bubbles: true }));
    expect(paste()).toBe(`${url}[[bob]]`);
  });
});
