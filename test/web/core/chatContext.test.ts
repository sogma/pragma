import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { ChatViewContext, Tab } from "../../../web/core/apiClient.ts";
import {
  agentEditorHint,
  chatScreen,
  chatViewContext,
  outsideThreadFolders,
  threadScopeFor,
} from "../../../web/core/chatContext.ts";
import * as spaceTree from "../../../web/core/spaceTree.ts";
import type { EditorGroup } from "../../../web/core/workspace.ts";

// A media tab is named from the tab, never from the active path: falling
// through to the document branch would offer the assistant's edit tool a
// file's binary bytes.
describe("chatViewContext", () => {
  it("names a PDF tab as a PDF view, whatever path was active before", () => {
    expect(chatViewContext({ kind: "pdf", path: "refs/paper.pdf" }, "notes/a.md", undefined)).toEqual({
      view: "pdf",
      path: "refs/paper.pdf",
    });
  });

  it("names a canvas tab as its canvas, never a document", () => {
    expect(chatViewContext({ kind: "canvas", path: "art/poster.canvas.html" }, undefined, undefined)).toEqual({
      view: "canvas",
      path: "art/poster.canvas.html",
    });
  });

  it("names a Flow or Table tab from the tab", () => {
    expect(chatViewContext({ kind: "flow", path: "a.flow.html" }, undefined, undefined)).toEqual({
      view: "flow",
      path: "a.flow.html",
    });
    expect(chatViewContext({ kind: "table", path: "b.table.html" }, undefined, undefined)).toEqual({
      view: "table",
      path: "b.table.html",
    });
  });

  // Undefined would leave the thread swallowing the message without a word.
  // Whether the assistant may see a library's folder is the server's to say.
  it("names a gallery as its folder, in the space or a library", () => {
    expect(chatViewContext({ kind: "gallery", path: "photos" }, undefined, undefined)).toEqual({
      view: "folder",
      path: "photos",
    });
    expect(chatViewContext({ kind: "gallery", path: "" }, undefined, undefined)).toEqual({ view: "folder", path: "" });
    expect(chatViewContext({ kind: "gallery", path: "lib:footage/day 1" }, undefined, undefined)).toEqual({
      view: "folder",
      path: "lib:footage/day 1",
    });
  });

  // The focused pane reports one selection; a view carries only its own kind.
  it("carries a Flow's selected node and a document's range, each to its own view only", () => {
    const range = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
    expect(chatViewContext({ kind: "flow", path: "a.flow.html" }, undefined, { node: "prompt-1" })).toEqual({
      view: "flow",
      path: "a.flow.html",
      node: "prompt-1",
    });
    expect(chatViewContext(note("n.md"), "n.md", { range, node: "prompt-1" })).toEqual({
      view: "document",
      path: "n.md",
      selection: range,
    });
    expect(chatViewContext({ kind: "table", path: "b.table.html" }, undefined, { range, node: "prompt-1" })).toEqual({
      view: "table",
      path: "b.table.html",
    });
  });

  it("names an audio file or a LUT by its own view", () => {
    for (const tab of [
      { kind: "audio", path: "Song.mp3" },
      { kind: "lut", path: "Film.cube" },
    ] as const) {
      expect(chatViewContext(tab, undefined, undefined)).toEqual({ view: tab.kind, path: tab.path });
    }
  });

  it("carries the file the pane points at with any view, a library's gallery and a Class's included", () => {
    const file = { path: "stills/a.png", previewing: true };
    expect(chatViewContext({ kind: "gallery", path: "stills" }, undefined, { file })).toEqual({
      view: "folder",
      path: "stills",
      file,
    });
    const shot = { path: "lib:footage/day 1/a.png", previewing: false };
    expect(chatViewContext({ kind: "gallery", path: "lib:footage/day 1" }, undefined, { file: shot })).toEqual({
      view: "folder",
      path: "lib:footage/day 1",
      file: shot,
    });
    expect(chatViewContext({ kind: "class", path: "cast.class.html" }, undefined, { file })).toEqual({
      view: "class",
      path: "cast.class.html",
      file,
    });
    expect(chatViewContext({ kind: "flow", path: "a.flow.html" }, undefined, { node: "gen-1", file })).toEqual({
      view: "flow",
      path: "a.flow.html",
      node: "gen-1",
      file,
    });
  });

  it("names a tab with no file of its own as no file open", () => {
    expect(chatViewContext({ kind: "empty" }, undefined, undefined)).toEqual({ view: "none" });
  });

  // The server drops one the assistant may not read, as in a space nobody
  // trusted.
  it("names a space skill's tab as a document by its address, with its range, and a user skill's as none", () => {
    const range = { startLine: 3, startColumn: 1, endLine: 3, endColumn: 5 };
    const address = ".agents/skills/review/SKILL.md";
    expect(chatViewContext({ kind: "skill", address }, "notes/old.md", { range })).toEqual({
      view: "document",
      path: address,
      selection: range,
    });
    const user = { kind: "skill" as const, address: "user:.agents/skills/outline/SKILL.md" };
    expect(chatViewContext(user, "notes/old.md", undefined)).toEqual({ view: "none" });
  });

  // The server drops one from a library the assistant may not see.
  it("names a library's file in its own view, by its address", () => {
    const tabs: [Tab, ChatViewContext][] = [
      [
        { kind: "image", path: "lib:footage/still.png" },
        { view: "image", path: "lib:footage/still.png" },
      ],
      [
        { kind: "video", path: "lib:footage/clip.mp4" },
        { view: "video", path: "lib:footage/clip.mp4" },
      ],
      [
        { kind: "pdf", path: "lib:footage/script.pdf" },
        { view: "pdf", path: "lib:footage/script.pdf" },
      ],
      [
        { kind: "table", path: "lib:footage/shots.table.html" },
        { view: "table", path: "lib:footage/shots.table.html" },
      ],
      [note("lib:footage/notes.md"), { view: "document", path: "lib:footage/notes.md" }],
    ];
    for (const [tab, view] of tabs) {
      const activePath = tab.kind === "document" ? tab.path : undefined;
      expect(chatViewContext(tab, activePath, undefined)).toEqual(view);
    }
  });
});

const note = (path: string): Tab => ({ kind: "document", path, documentType: "note" });

// The screen as the workspace holds it, the first group focused, and each
// group's open text document as the tab session reports it.
function screenOf(...tabs: Tab[]) {
  const groups: EditorGroup[] = tabs.map((tab, index) => ({
    id: `group-${index}`,
    tabs: [tab],
    activeTabIndex: 0,
    readingView: false,
    sourceMode: false,
  }));
  const activePath = (groupId: string) => {
    const tab = groups.find((group) => group.id === groupId)?.tabs[0];
    return tab?.kind === "document" ? tab.path : undefined;
  };
  return [{ groups: () => groups, focusedGroup: () => groups[0] }, activePath] as const;
}

describe("chatScreen", () => {
  beforeAll(async () => {
    const listing = {
      files: ["projects/a/x.md", "projects/b/z.md", "root.md"],
      folders: ["projects", "projects/a", "projects/b"],
      scopes: ["projects/a"],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => Response.json(String(url).startsWith("/api/space/paths") ? listing : [])),
    );
    await spaceTree.refresh();
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("names the other group's file beside the focused one, without a selection of its own", () => {
    const selection = { startLine: 1, startColumn: 1, endLine: 1, endColumn: 2 };
    const [screen, activePath] = screenOf(note("projects/a/x.md"), { kind: "flow", path: "projects/b/p.flow.html" });
    expect(chatScreen(screen, activePath, { range: selection })).toMatchObject({
      focused: { view: "document", path: "projects/a/x.md", selection },
      beside: { view: "flow", path: "projects/b/p.flow.html" },
    });
  });

  it("keeps the focused Flow's selected node off the Flow beside", () => {
    const [screen, activePath] = screenOf(
      { kind: "flow", path: "projects/a/p.flow.html" },
      { kind: "flow", path: "projects/b/q.flow.html" },
    );
    const { focused, beside } = chatScreen(screen, activePath, { node: "prompt-1" });
    expect(focused).toEqual({ view: "flow", path: "projects/a/p.flow.html", node: "prompt-1" });
    expect(beside).toEqual({ view: "flow", path: "projects/b/q.flow.html" });
  });

  it("keeps the file the focused pane points at off the tab beside", () => {
    const [screen, activePath] = screenOf({ kind: "gallery", path: "projects/a" }, note("projects/b/z.md"));
    const file = { path: "projects/a/x.png", previewing: false };
    const { focused, beside } = chatScreen(screen, activePath, { file });
    expect(focused).toEqual({ view: "folder", path: "projects/a", file });
    expect(beside).toEqual({ view: "document", path: "projects/b/z.md" });
  });

  // One file is named once.
  it("names nothing beside for one group, a blank tab, or the focused file again", () => {
    const others: Tab[][] = [[], [{ kind: "empty" }], [note("projects/a/x.md")]];
    for (const other of others) {
      const [screen, activePath] = screenOf(note("projects/a/x.md"), ...other);
      expect(chatScreen(screen, activePath, undefined).beside).toBeUndefined();
    }
  });

  // Every tab the user has open is named once, wherever it is told of.
  it("lists the tabs open behind those on screen in both groups, each once", () => {
    const [screen, activePath] = screenOf(note("projects/a/x.md"), { kind: "canvas", path: "art/poster.canvas.html" });
    const [first, second] = screen.groups();
    const version = { kind: "version", path: "projects/b/z.md", version: {} } as unknown as Tab;
    const user: Tab = { kind: "skill", address: "user:.agents/skills/outline/SKILL.md" };
    first.tabs.push({ kind: "image", path: "a.png" }, { kind: "empty" }, version, user);
    second.tabs.push(note("projects/a/x.md"), { kind: "image", path: "a.png" }, { kind: "gallery", path: "" });
    expect(chatScreen(screen, activePath, undefined).tabs).toEqual(["a.png", ""]);
  });

  it("tells of a file beside that the assistant can't read as on screen, never among the others", () => {
    const [screen, activePath] = screenOf(note("projects/a/x.md"), { kind: "audio", path: "Song.mp3" });
    const shown = chatScreen(screen, activePath, undefined);
    expect(shown.beside).toEqual({ view: "audio", path: "Song.mp3" });
    expect(shown.tabs).toEqual([]);
    expect(agentEditorHint(shown)).toEqual({ focused: "projects/a/x.md", beside: "Song.mp3" });
  });

  it("names a library's file beside, by its address", () => {
    const [screen, activePath] = screenOf(note("projects/a/x.md"), { kind: "image", path: "lib:footage/still.png" });
    expect(chatScreen(screen, activePath, undefined).beside).toEqual({ view: "image", path: "lib:footage/still.png" });
    const [withNote, notePath] = screenOf(note("projects/a/x.md"), note("lib:footage/notes.md"));
    expect(chatScreen(withNote, notePath, undefined).beside).toEqual({
      view: "document",
      path: "lib:footage/notes.md",
    });
  });

  it("reads each tab's closest scope, and none for a tab with no space file", () => {
    const scopesOf = (...tabs: Tab[]) => chatScreen(...screenOf(...tabs), undefined).scopes;
    expect(scopesOf(note("projects/a/x.md"), note("projects/b/z.md"))).toEqual({
      focused: "projects/a",
      shown: ["projects/a", ""],
    });
    expect(scopesOf({ kind: "empty" }, { kind: "gallery", path: "projects/a" })).toEqual({
      focused: undefined,
      shown: ["projects/a"],
    });
    expect(scopesOf(note("lib:footage/notes.md"))).toEqual({ focused: undefined, shown: [] });
  });
});

describe("outsideThreadFolders", () => {
  const flow = { view: "flow", path: "space:Shows/Pilot/Intro.flow.html" } as const;
  it("checks the full path against parent scopes and active allowances", () => {
    expect(outsideThreadFolders(flow, "", [])).toBe(false);
    expect(outsideThreadFolders(flow, "Shows", [])).toBe(false);
    expect(outsideThreadFolders(flow, "Show", [])).toBe(true);
    expect(outsideThreadFolders(flow, "Other", [{ folder: "Shows/Pilot" }])).toBe(false);
    expect(outsideThreadFolders(flow, "Other", [{ folder: "", gone: true }])).toBe(true);
    expect(outsideThreadFolders({ view: "folder", path: "" }, "Shows", [])).toBe(true);
    expect(outsideThreadFolders({ view: "canvas", path: "Shows/Poster.canvas.html" }, "Other", [])).toBe(true);
  });

  it("doesn't suggest changing threads for entries no thread can change", () => {
    for (const tab of [
      { view: "document", path: "AGENTS.md" },
      { view: "document", path: "Demo.applet.html" },
      { view: "image", path: "Poster.png" },
      { view: "table", path: "lib:assets/Cast.table.html" },
      { view: "none" },
    ] as const) {
      expect(outsideThreadFolders(tab, "Other", [])).toBe(false);
    }
  });
});

describe("threadScopeFor", () => {
  it("follows the focused group with an empty thread while the previous scope is still beside it", () => {
    const empty = { held: false, bound: false };
    expect(threadScopeFor("a", { focused: "b", shown: ["a", "b"] }, empty)).toBe("b");
    expect(threadScopeFor("a", { focused: "", shown: ["", "a"] }, empty)).toBe("");
  });

  it("keeps an automatically reopened thread until its scope leaves the screen", () => {
    const restored = { held: false, bound: true };
    expect(threadScopeFor("a", { focused: "b", shown: ["a", "b"] }, restored)).toBe("a");
    expect(threadScopeFor("a", { focused: "b", shown: ["b"] }, restored)).toBe("b");
  });

  it.each([false, true])("keeps a held chat wherever the tabs go (bound %s)", (bound) => {
    expect(threadScopeFor("a", { focused: "b", shown: ["b"] }, { held: true, bound })).toBe("a");
  });

  it.each([false, true])("stays in the current scope when the focused tab has none (bound %s)", (bound) => {
    expect(threadScopeFor("a", { focused: undefined, shown: ["b"] }, { held: false, bound })).toBe("a");
  });
});
