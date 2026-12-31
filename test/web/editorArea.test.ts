// @vitest-environment jsdom
// The editor area over the real tab session and real document panes: what
// moves between groups, and what follows which one has focus.
import { foldEffect, foldedRanges } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { NAME_ORDER, type SortChoice } from "../../src/protocol/folderSort.ts";
import { type FileResponse, type Tab, type TextFileResponse, tabPath } from "../../web/core/apiClient.ts";
import { PREVIEW_PAGE_MENU } from "../../web/filePreview.ts";
import { COPY_PATH, COPY_PRAGMA_URL, COPY_SYSTEM_PATH, installCopyPath } from "../../web/lib/copyPath.ts";
import { ROW_MENU } from "../../web/lib/dataGrid.ts";
import { CLEAR_CHIP, FILE_CHIP_MENU, REMOVE_CHIP } from "../../web/lib/fileChip.ts";
import type { NamingSurface } from "../../web/lib/inlineEdit.ts";
import { LINKED_FILE_MENU } from "../../web/lib/linkMenus.ts";
import { LINKS_POPOVER_MENU } from "../../web/lib/linksPopover.ts";
import { PREVIEW_OPEN_MENU } from "../../web/notePreview.ts";
import { ROW_CARD_MENU } from "../../web/rowCard.ts";
import type { CommandContext, CommandRegistry } from "../../web/services/commands.ts";
import type { DialogService } from "../../web/services/dialog.ts";
import type { EditorPane, PaneGroup } from "../../web/services/editorPanes.ts";
import { COMMAND_PALETTE, type ResolvedMenuItem } from "../../web/services/menus.ts";
import type { SaveQueue } from "../../web/services/saveQueue.ts";
import type { Setting } from "../../web/services/settings.ts";
import { createThreadReviews } from "../../web/services/threadReviews.ts";
import { MEDIA_MENU } from "../../web/services/videoMenu.ts";
import { CHAT_LINK_MENU } from "../../web/view/chat.ts";
import type { ContextMenu } from "../../web/view/contextMenu.ts";
import type { DocumentPane } from "../../web/view/panes/documentPane.ts";
import { PATH_FOLDER_MENU } from "../../web/view/statusbar.ts";
import { TOOLKIT_FILE_MENU } from "../../web/view/toolkitPanel.ts";
import { polyfillRangeRects } from "./support/codemirrorJsdom.ts";
import { testLayout } from "./support/editorLayout.ts";
import { testFormats } from "./support/formats.ts";

polyfillRangeRects();
// jsdom lays nothing out, so there is no resize to observe.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

// jsdom lays nothing out, so the header's row is laid out here while a tab
// is dragged: every pill and gap 100px wide in DOM order, each strip 300px,
// side by side, the drag layer 6px down a 40px header.
function layOutStrips(stripHost: HTMLElement): () => void {
  const original = Element.prototype.getBoundingClientRect;
  const box = (left: number, top: number, width: number, height: number) =>
    ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
  const strips = () => [...stripHost.querySelectorAll(":scope > .editor-group-tabs")];
  Element.prototype.getBoundingClientRect = function (this: Element) {
    if (this.classList.contains("editor-tab-drag-layer")) return box(0, 6, 600, 34);
    if (this.classList.contains("editor-group-tabs")) return box(strips().indexOf(this) * 300, 0, 300, 40);
    const strip = this.parentElement;
    if (strip?.classList.contains("editor-group-tabs") && this.matches(".editor-tab, .editor-tab-gap")) {
      const items = [...strip.children].filter((child) => child.matches(".editor-tab, .editor-tab-gap"));
      return box(strips().indexOf(strip) * 300 + items.indexOf(this) * 100, 6, 100, 34);
    }
    return box(0, 0, 0, 0);
  };
  return () => {
    Element.prototype.getBoundingClientRect = original;
  };
}

// A press on the pill, a move to `x` along the header, and a release there.
async function carryTab(pill: Element, x: number): Promise<void> {
  const from = pill.getBoundingClientRect();
  const at = (type: string, clientX: number) =>
    new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 1, clientX, clientY: 20 });
  pill.dispatchEvent(at("pointerdown", from.left + 50));
  window.dispatchEvent(at("pointermove", x));
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  window.dispatchEvent(at("pointerup", x));
}

const paths = (tabs: readonly { kind: string; path?: string }[]) => tabs.map((tab) => tab.path ?? tab.kind);
const bareRows = (items: ResolvedMenuItem[]) => items.filter((item) => !item.icon).map((item) => item.label);

function noteFile(path: string, body: string): TextFileResponse {
  return {
    kind: "text",
    path,
    revision: "rev-1",
    documentType: "note",
    content: `# Title\n\n${body}\n`,
    toolkits: [],
    classLinks: [],
    fields: [],
  };
}

// A library no listing has named is read-only.
const files: Record<string, TextFileResponse> = {
  "a.md": noteFile("a.md", "alpha"),
  "b.md": noteFile("b.md", "beta"),
  "lib:pool/c.md": noteFile("lib:pool/c.md", "gamma"),
};

const applets: Record<string, FileResponse> = {
  "tools/hello.applet.html": {
    kind: "applet",
    path: "tools/hello.applet.html",
    revision: "rev-1",
    html: "<html><body>hi</body></html>",
  } as FileResponse,
  "flows/a.flow.html": { kind: "flow", path: "flows/a.flow.html", revision: "rev-1" } as FileResponse,
  "art/a.canvas.html": { kind: "canvas", path: "art/a.canvas.html", revision: "rev-1" } as FileResponse,
  "shots/shots.class.html": { kind: "class", path: "shots/shots.class.html", revision: "rev-1" } as FileResponse,
};

// Fresh modules each time: the workspace is a module-level singleton, and
// the area and the session must bind to the same one.
// The divider's remembered share, as the settings service would hold it.
function splitSetting(initial?: number): Setting<number | undefined> {
  let value = initial;
  return {
    get: () => value,
    set: (next) => {
      value = next;
    },
    subscribe: () => () => {},
  };
}

async function setup(split = splitSetting(), dialog = {} as DialogService) {
  vi.resetModules();
  const workspace = await import("../../web/core/workspace.ts");
  const { createTabs } = await import("../../web/services/tabs.ts");
  const { createEditorArea } = await import("../../web/editorArea.ts");
  const { createDocuments } = await import("../../web/services/documents.ts");
  const { createEditorPanes } = await import("../../web/services/editorPanes.ts");
  const { createCommands } = await import("../../web/services/commands.ts");
  const { createMenus } = await import("../../web/services/menus.ts");
  const { createKeybindings } = await import("../../web/services/keybindings.ts");
  const { appletSourcePane, documentPane, skillPane } = await import("../../web/view/panes/documentPane.ts");
  const { emptyPane } = await import("../../web/view/panes/emptyPane.ts");
  const { createPropertyEditor } = await import("../../web/view/propertyEditor.ts");
  const { createLinksList } = await import("../../web/view/linksList.ts");
  const { createAppIndicators } = await import("../../web/view/statusbar.ts");
  const { createFileNotices } = await import("../../web/services/fileNotices.ts");
  const { createFileWork } = await import("../../web/services/fileWork.ts");

  const queue = {
    schedule: vi.fn(),
    flush: vi.fn(async () => true),
    expedite: vi.fn(async () => undefined),
    expect: vi.fn(),
    pendingContent: () => undefined,
    state: () => ({ failedPaths: [], conflictPaths: [] }),
    subscribe: () => () => {},
    noteRevision: vi.fn(),
    settledRevision: () => undefined,
    resolveConflict: vi.fn(),
    withMove: vi.fn(),
    pause: () => () => {},
    rebase: vi.fn(async () => {}),
    saveNow: vi.fn(async () => true),
    writeImport: vi.fn(async () => {}),
    hasPending: () => false,
  } satisfies SaveQueue;
  const loadFile = vi.fn(async (path: string): Promise<FileResponse> => files[path] ?? applets[path]);
  const documents = createDocuments({ queue, fetchFile: loadFile });
  const contextMenu = { open: vi.fn(), close: vi.fn(), isOpen: () => false } as unknown as ContextMenu;
  const panes = createEditorPanes();
  const documentPaneDeps = {
    documents,
    saveQueue: queue,
    reviews: createThreadReviews(vi.fn()),
    loadFile,
    formats: testFormats(),
    treeOrder: (paths: readonly string[]) => [...paths],
    describe: async () => undefined,
    openPath: vi.fn(),
    focusedDocumentPane: vi.fn(),
    openBeside: vi.fn(),
    contextMenu,
    dialog,
    createPropertyEditor,
    tags: { known: () => [], read: async () => [] },
    createLinksList,
    runToolkit: vi.fn(),
    revealProperties: vi.fn(),
    onSpaceChanged: vi.fn(),
    notify: vi.fn(),
    reportProblems: vi.fn(),
    runCommand: vi.fn(),
    shortcutFor: (_id: string): string | undefined => undefined,
  };
  panes.register(documentPane({ ...documentPaneDeps, layout: testLayout() }));
  panes.register(appletSourcePane({ ...documentPaneDeps, layout: testLayout() }));
  panes.register(skillPane({ ...documentPaneDeps, layout: testLayout() }));
  const commands = createCommands();
  const menus = createMenus(commands);
  panes.register(emptyPane({ menus, commands }));
  const root = document.createElement("div");
  const stripHost = document.createElement("div");
  document.body.replaceChildren(stripHost, root);

  const tabs = createTabs({
    documents,
    loadFile,
    loadSkillFile: vi.fn(async () => undefined),
    layout: { groups: [], focusedGroup: 0, recent: [] },
    saveGroups: vi.fn(async () => undefined),
    flush: vi.fn(async () => undefined),
    mount: (group, tab, prefetched) => area.mount(group, tab, prefetched),
    showReadFailure: (group, failure) => area.showReadFailure(group, failure),
    renderStrip: (group) => area.renderStrip(group),
    revealInTree: () => true,
    notify: vi.fn(),
    openElsewhere: vi.fn(),
    scrollPartner: (group) => area.scrollPartner(group),
  });
  const inspector = { setPane: vi.fn(), show: vi.fn() };
  const indicators = createAppIndicators({ retrySaves: vi.fn(), reviewConflicts: vi.fn() });
  const notices = createFileNotices({ log: () => ({ reveal: () => true, kept: () => true }), showConsole: vi.fn() });
  const fileWork = createFileWork({ modelLabel: (model) => model });
  const area = createEditorArea({
    root,
    saveQueue: queue,
    stripHost,
    panes,
    formats: documentPaneDeps.formats,
    loadFile,
    commands,
    menus,
    keybindings: createKeybindings(commands),
    contextMenu,
    dialog: () => dialog,
    indicators,
    notices,
    fileWork,
    reviews: documentPaneDeps.reviews,
    inspector,
    tabs,
    split,
    showExtensions: { get: () => false },
    moveToTrash: { get: () => true },
  });
  onTestFinished(async () => {
    // A group's hidden editors keep their timers until the group closes.
    // Leave a spare empty group so even the last original one can close.
    for (const group of workspace.groups().toReversed()) {
      if (workspace.groups().length === 1) workspace.addGroup();
      await tabs.closeAll(group.id);
    }
  });
  const columns = () => [...root.querySelectorAll<HTMLElement>(".editor-group")];
  const strips = () => [...stripHost.querySelectorAll<HTMLElement>(".editor-group-tabs")];
  // Each column's status bar, and a part of it by its class's suffix.
  const bars = () => columns().map((column) => column.querySelector<HTMLElement>(".editor-statusbar"));
  const barPart = <E extends HTMLElement = HTMLElement>(column: number, part: string) =>
    columns()[column].querySelector<E>(`.editor-statusbar-${part}`);
  return {
    workspace,
    queue,
    tabs,
    panes,
    area,
    root,
    stripHost,
    contextMenu,
    commands,
    menus,
    columns,
    strips,
    inspector,
    indicators,
    notices,
    fileWork,
    bars,
    barPart,
  };
}

type Harness = Awaited<ReturnType<typeof setup>>;

// A pill's right-click, and the items its menu shows, resolved as the
// context menu resolves them.
function pillMenu(harness: Harness, index: number, strip = 0): ResolvedMenuItem[] {
  harness
    .strips()
    [strip].querySelectorAll(".editor-tab")
    [index]?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
  const options = vi.mocked(harness.contextMenu.open).mock.calls.at(-1)?.[0];
  if (!options) return [];
  const context = { tab: harness.workspace.activeTab(), pane: harness.area.focusedPane() };
  return [
    ...harness.menus.resolveItems(options.items ?? [], context, options.arg),
    ...(options.menu ? harness.menus.resolve(options.menu, context, options.arg) : []),
  ];
}

describe("editor area", () => {
  it("draws a proposal in whichever group shows its document, not only the focused one", async () => {
    const { tabs, area, columns } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");

    const shown = area.propose(
      { path: "a.md", before: files["a.md"].content, newContent: "# Title\n\nalpha two\n", revision: "r" },
      vi.fn(),
    );
    expect(shown).toBe(1);
    // Every editor view carries the controls; only the one drawing the proposal shows them.
    expect(columns()[0].querySelector(".edit-proposal-controls:not([hidden])")).not.toBeNull();
    expect(columns()[1].querySelector(".edit-proposal-controls:not([hidden])")).toBeNull();
    expect(area.propose({ path: "elsewhere.md", before: "", newContent: "x", revision: "r" }, vi.fn())).toBeUndefined();
  });

  it.each([
    ["flow", "flows/a.flow.html", "flows/b.flow.html"],
    ["canvas", "art/a.canvas.html", "art/b.canvas.html"],
  ] as const)("hands a %s's proposal, its decision and its lines to the pane showing it", async (kind, path, other) => {
    const harness = await setup();
    const propose = vi.fn(() => 2);
    const decideProposal = vi.fn((asked: string) => asked === path);
    const showProposalLine = vi.fn((asked: string) => asked === path);
    harness.panes.register({
      kind,
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () =>
        ({
          kind,
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "a",
          dispose: () => undefined,
          propose,
          decideProposal,
          showProposalLine,
        }) as unknown as EditorPane,
    });
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openToSide(path);
    const change = { path, before: "", newContent: "x", revision: "r" };
    const onLines = vi.fn();
    expect(harness.area.propose(change, vi.fn(), false, onLines)).toBe(2);
    expect(propose).toHaveBeenCalledWith(change, expect.any(Function), false, onLines);
    expect(harness.area.showProposalLine(path, 1, "n")).toBe(true);
    expect(showProposalLine).toHaveBeenCalledWith(path, 1, "n");
    expect(harness.area.showProposalLine("a.md", 0)).toBe(false);
    expect(harness.area.decideProposal(path, true)).toBe(true);
    expect(decideProposal).toHaveBeenCalledWith(path, true);
    expect(harness.area.decideProposal(other, false)).toBe(false);
  });

  it("tells each showing pane that the space changed, whatever its kind", async () => {
    const harness = await setup();
    const spaceChanged = vi.fn();
    harness.panes.register({
      kind: "class",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () =>
        ({
          kind: "class" as const,
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "Shots",
          dispose: () => undefined,
          spaceChanged,
        }) as unknown as EditorPane,
    });
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openToSide("shots/shots.class.html");
    harness.area.noteSpaceChanged();
    expect(spaceChanged).toHaveBeenCalledTimes(1);
  });

  it("takes the group showing a proposal out of reading view, and only that group", async () => {
    const { tabs, workspace, area, commands, columns } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    for (const group of workspace.groups()) {
      tabs.focusGroup(group.id);
      await commands.run("editor.toggleReadingView", { tab: workspace.activeTab(), pane: area.focusedPane() });
    }
    const pressed = () =>
      columns().map((column) => column.querySelector(".editor-toolbar-reading-toggle")?.getAttribute("aria-pressed"));
    expect(pressed()).toEqual(["false", "false"]);

    area.propose(
      { path: "a.md", before: files["a.md"].content, newContent: "# Title\n\nalpha two\n", revision: "r" },
      vi.fn(),
    );

    expect(pressed()).toEqual(["true", "false"]);
    expect(columns()[0].querySelector(".edit-proposal-controls:not([hidden])")).not.toBeNull();
  });

  // Leaving it would turn the group's reading view off for the next file,
  // without showing the read-only one any differently.
  it("keeps a group in reading view for a proposal on a read-only tab", async () => {
    const { tabs, workspace, area, commands } = await setup();
    await tabs.openEntry("a.md");
    await commands.run("editor.toggleReadingView", { tab: workspace.activeTab(), pane: area.focusedPane() });
    await tabs.openEntry("lib:pool/c.md");

    area.propose(
      {
        path: "lib:pool/c.md",
        before: files["lib:pool/c.md"].content,
        newContent: "# Title\n\ngamma two\n",
        revision: "r",
      },
      vi.fn(),
    );
    await tabs.openEntry("b.md");

    expect(document.querySelector(".editor-toolbar-reading-toggle")?.getAttribute("aria-pressed")).toBe("false");
    expect(area.focusedDocumentPane()?.view.state.readOnly).toBe(true);
  });

  it("updates the tab lock in every group when only the file's lock changes", async () => {
    const { tabs, strips, notices } = await setup();
    const { noteDocumentLock } = await import("../../web/core/documentLocks.ts");
    await tabs.openEntry("a.md");
    await tabs.split();
    const pills = strips().map((strip) => strip.querySelector<HTMLElement>(".editor-tab.active"));
    const reasons = () => pills.map((pill) => pill?.querySelector<HTMLElement>(".editor-tab-lock")?.dataset.tooltip);
    notices.reportProblems("a.md", ["A warning that doesn't block saving"]);
    expect(reasons()).toEqual([undefined, undefined]);
    noteDocumentLock("a.md", "unsupported-content");
    const reason = "Read only: this version of Pragma can't read all its content";
    expect(reasons()).toEqual([reason, reason]);
    noteDocumentLock("a.md", "newer-format");
    expect(pills.map((pill) => pill?.getAttribute("aria-description"))).toEqual([
      "Read only: saved in a newer format",
      "Read only: saved in a newer format",
    ]);
    noteDocumentLock("a.md", undefined);
    expect(reasons()).toEqual([undefined, undefined]);
    expect(pills.every((pill) => !pill?.hasAttribute("aria-description"))).toBe(true);
  });

  it("follows library access on a tab even when the library keeps its name", async () => {
    const { tabs, stripHost } = await setup();
    const { setLibraryPermissions } = await import("../../web/core/libraries.ts");
    const library = { id: "pool", label: "Pool", missing: false, assistant: "none" } as const;
    setLibraryPermissions([{ ...library, access: "read-only" }]);
    await tabs.openEntry("lib:pool/c.md");
    const lock = () => stripHost.querySelector<HTMLElement>(".editor-tab-lock")?.dataset.tooltip;
    expect(lock()).toBe("Read only: in a read-only library");
    setLibraryPermissions([{ ...library, access: "read-write" }]);
    expect(lock()).toBeUndefined();
  });

  it("focuses the group a press lands in, and marks the other strip", async () => {
    const { tabs, workspace, columns, strips } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    expect(strips().map((strip) => strip.classList.contains("unfocused"))).toEqual([true, false]);

    columns()[0].dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(workspace.focusedGroup()).toBe(workspace.groups()[0]);
    expect(strips().map((strip) => strip.classList.contains("unfocused"))).toEqual([false, true]);
  });

  it("shows a side panel's files over every group, never in one", async () => {
    const { tabs, area, root, columns } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    area.stagePreview.showFiles(["renders/dawn.png"], 0);
    expect(root.querySelector(":scope > .stage-preview .file-preview")?.hasAttribute("hidden")).toBe(false);
    expect(columns().some((column) => column.querySelector(".stage-preview"))).toBe(false);
  });

  it("names the canvas on screen: the focused group's of two, its reader once it is open, none with no canvas", async () => {
    const harness = await setup();
    const { tabs, workspace, area } = harness;
    const readers: Record<string, object> = { "art/a.canvas.html": {}, "art/b.canvas.html": {} };
    const layers = {};
    const history = {};
    applets["art/b.canvas.html"] = { ...applets["art/a.canvas.html"], path: "art/b.canvas.html" } as FileResponse;
    for (const name of ["broken", "gone"]) {
      const path = `art/${name}.canvas.html`;
      applets[path] = { ...applets["art/a.canvas.html"], path } as FileResponse;
    }
    onTestFinished(() => {
      for (const name of ["b", "broken", "gone"]) delete applets[`art/${name}.canvas.html`];
    });
    harness.panes.register({
      kind: "canvas",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () => {
        let path: string | undefined;
        return {
          kind: "canvas",
          element: document.createElement("div"),
          setInput: async (tab: Tab) => {
            path = tabPath(tab);
            if (path === "art/gone.canvas.html") path = undefined;
          },
          clearInput: () => {
            path = undefined;
          },
          title: () => "a",
          dispose: () => undefined,
          path: () => path,
          isOpen: () => path !== undefined && path in readers,
          get reader() {
            return readers[path ?? ""];
          },
          layers,
          history,
        } as unknown as EditorPane;
      },
    });
    const heard = vi.fn();
    area.canvasOnScreen.subscribe(heard);
    const shown = () => area.canvasOnScreen.get();

    await tabs.openEntry("a.md");
    expect(shown()).toBeUndefined();
    await tabs.openEntry("art/a.canvas.html");
    expect(shown()?.path).toBe("art/a.canvas.html");
    expect(shown()?.reader).toBe(readers["art/a.canvas.html"]);
    expect(shown()?.layers).toBe(layers);
    expect(shown()?.history).toBe(history);

    await tabs.openToSide("b.md");
    expect(shown()?.path).toBe("art/a.canvas.html");
    // What works on it from outside gives its group the focus first.
    const beside = workspace.focusedGroup().id;
    shown()?.focus();
    expect(workspace.focusedGroup().id).toBe(workspace.groups()[0].id);
    tabs.focusGroup(beside);
    await tabs.openEntry("art/b.canvas.html");
    expect(shown()?.path).toBe("art/b.canvas.html");
    tabs.focusGroup(workspace.groups()[0].id);
    expect(shown()?.path).toBe("art/a.canvas.html");

    await tabs.openEntry("art/broken.canvas.html");
    expect(shown()).toMatchObject({
      path: "art/broken.canvas.html",
      reader: undefined,
      layers: undefined,
      history: undefined,
    });
    await tabs.openEntry("art/gone.canvas.html");
    expect(shown()?.path).toBe("art/b.canvas.html");
    await tabs.openEntry("a.md");
    expect(shown()?.path).toBe("art/b.canvas.html");
    heard.mockClear();
    await tabs.openEntry("b.md");
    expect(heard).not.toHaveBeenCalled();
  });

  it("names the Flow on screen: the focused group's of two, none with no Flow", async () => {
    const harness = await setup();
    const { tabs, workspace, area } = harness;
    applets["flows/b.flow.html"] = { ...applets["flows/a.flow.html"], path: "flows/b.flow.html" } as FileResponse;
    onTestFinished(() => {
      delete applets["flows/b.flow.html"];
    });
    harness.panes.register({
      kind: "flow",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () => {
        let path: string | undefined;
        return {
          kind: "flow",
          element: document.createElement("div"),
          setInput: async (tab: Tab) => {
            path = tabPath(tab);
          },
          clearInput: () => {
            path = undefined;
          },
          title: () => "a",
          dispose: () => undefined,
          path: () => path,
          flowView: { reader: {}, isAppModeActive: () => false },
        } as unknown as EditorPane;
      },
    });
    const heard = vi.fn();
    area.flowOnScreen.subscribe(heard);
    const shown = () => area.flowOnScreen.get();

    await tabs.openEntry("a.md");
    expect(shown()).toBeUndefined();
    await tabs.openEntry("flows/a.flow.html");
    expect(shown()?.path).toBe("flows/a.flow.html");
    const { reader } = shown() ?? {};

    await tabs.openToSide("b.md");
    expect(shown()?.path).toBe("flows/a.flow.html");
    const beside = workspace.focusedGroup().id;
    shown()?.focus();
    expect(workspace.focusedGroup().id).toBe(workspace.groups()[0].id);
    tabs.focusGroup(beside);
    await tabs.openEntry("flows/b.flow.html");
    expect(shown()?.path).toBe("flows/b.flow.html");
    expect(shown()?.reader).not.toBe(reader);
    tabs.focusGroup(workspace.groups()[0].id);
    expect(shown()).toMatchObject({ path: "flows/a.flow.html" });
    expect(shown()?.reader).toBe(reader);

    await tabs.openEntry("a.md");
    expect(shown()?.path).toBe("flows/b.flow.html");
    heard.mockClear();
    await tabs.openEntry("b.md");
    expect(heard).not.toHaveBeenCalled();
    await tabs.closeAll(beside);
    expect(shown()).toBeUndefined();
  });

  it("offers a file's layer from a canvas's Links row, and the text naming it from a note's", async () => {
    const harness = await setup();
    const { tabs, area, commands, menus, workspace } = harness;
    const revealFile = vi.fn();
    harness.panes.register({
      kind: "canvas",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () =>
        ({
          kind: "canvas",
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "a",
          dispose: () => undefined,
          path: () => "art/a.canvas.html",
          isOpen: () => true,
          revealFile,
        }) as unknown as EditorPane,
    });
    const arg = { file: "art/sky.png" };
    const context = () => ({ tab: workspace.activeTab(), pane: area.focusedPane() });
    const reveals = () =>
      menus
        .resolve(LINKED_FILE_MENU, context(), arg)
        .map(({ label }) => label)
        .filter((label) => label.startsWith("Reveal"));

    await tabs.openEntry("a.md");
    expect(reveals()).toEqual(["Reveal in editor"]);
    await tabs.openEntry("art/a.canvas.html");
    expect(reveals()).toEqual(["Reveal in canvas"]);
    commands.run("canvas.revealFile", context(), arg);
    expect(revealFile).toHaveBeenCalledWith("art/sky.png");
  });

  it("flashes the tab a run opens beside, and leaves the user's strip focused", async () => {
    const { tabs, workspace, strips } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openBeside("b.md", workspace.focusedGroup().id);

    const [left, right] = strips();
    expect(right.querySelector(".editor-tab.active")?.classList.contains("flash")).toBe(true);
    expect(left.querySelector(".editor-tab.flash")).toBeNull();
    expect(strips().map((strip) => strip.classList.contains("unfocused"))).toEqual([false, true]);
  });

  it("opens a pill's own menu, whose items act on that tab", async () => {
    const harness = await setup();
    const { tabs, workspace, area, commands } = harness;
    await tabs.openEntry("a.md");
    await tabs.openNew("group-1");
    await tabs.openEntry("b.md");

    // b.md shows, so a.md's pill gets only what acts on its own tab.
    expect(pillMenu(harness, 0).map((item) => item.label)).toEqual([
      "Close",
      "Close others",
      "Close all",
      "Split",
      "Move to the side",
    ]);
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    await commands.run("tab.moveToOtherGroup", context, { groupId: "group-1", index: 0 });
    const [left, right] = workspace.groups();
    expect(left.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.md"]);
    expect(right.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["a.md"]);
  });

  // The ⋮ acts on the focused group's showing tab, so only that tab's menu
  // holds it whole.
  it("gives the showing tab's menu the ⋮'s items after its Close items, and a tab behind none of the document's", async () => {
    const harness = await setup();
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openNew("group-1");
    await harness.tabs.openEntry("b.md");

    const showing = pillMenu(harness, 1).map((item) => item.label);
    expect(showing.slice(0, 3)).toEqual(["Close", "Close others", "Close all"]);
    expect(showing).toEqual(expect.arrayContaining(["Split", "Move to the side", "Read on the side", "Find…"]));
    const behind = pillMenu(harness, 0).map((item) => item.label);
    expect(behind).not.toContain("Read on the side");
    expect(behind).not.toContain("Find…");
  });

  // Copy path comes with the context menu itself, so it is installed here.
  // Clear or Remove shows only when the chip hands over how it is taken off,
  // which a locked Flow's chip doesn't.
  it("ends a chip's menu with Copy path, then Clear or Remove where the chip is taken off", async () => {
    const { workspace, area, commands, menus } = await setup();
    const installed = installCopyPath({
      commands,
      systemPath: async (path) => `/home/you/space/${path}`,
      spaceName: () => "Notes",
    });
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const labels = (arg: unknown) => menus.resolve(FILE_CHIP_MENU, context, arg).map((item) => item.label);
    expect(labels({ file: "a.md" }).at(-1)).toBe("Copy path");
    const copy = menus.resolve(FILE_CHIP_MENU, context, { file: "a.md" }).at(-1);
    expect(copy?.submenu?.map((row) => [row.command, row.arg])).toEqual([
      [COPY_PRAGMA_URL, { file: "a.md" }],
      [COPY_PATH, { file: "a.md" }],
      [COPY_SYSTEM_PATH, { file: "a.md" }],
    ]);
    expect(labels({ folder: "notes" }).at(-1)).toBe("Copy path");
    const clear = vi.fn();
    expect(labels({ file: "a.md", clear }).slice(-2)).toEqual(["Copy path", "Clear"]);
    expect(bareRows(menus.resolve(FILE_CHIP_MENU, context, { file: "a.md", clear }))).toEqual([]);
    await commands.run(CLEAR_CHIP, context, { file: "a.md", clear });
    expect(clear).toHaveBeenCalledOnce();
    const remove = vi.fn();
    expect(labels({ file: "a.md", remove }).slice(-2)).toEqual(["Copy path", "Remove"]);
    await commands.run(REMOVE_CHIP, context, { file: "a.md", remove });
    expect(remove).toHaveBeenCalledOnce();
    installed.dispose();
  });

  // The Reveal commands as their views register them: each takes its own root.
  it("opens a node chip's file or folder three ways, then reveals it where it sits", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    const { galleryPane } = await import("../../web/view/panes/galleryPane.ts");
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: testFormats(),
    });
    const inLibrary = (arg: unknown) => JSON.stringify(arg).includes('"lib:');
    commands.register({
      id: "space.reveal",
      label: "Reveal in space",
      when: (_, arg) => !inLibrary(arg),
      run: vi.fn(),
    });
    commands.register({
      id: "library.reveal",
      label: "Reveal in library",
      when: (_, arg) => inLibrary(arg),
      run: vi.fn(),
    });
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const rows = (arg: unknown) =>
      menus.resolve(FILE_CHIP_MENU, context, arg).map((item) => [item.label, item.command]);
    expect(rows({ file: "b.md" })).toEqual([
      ["Open", "editor.open"],
      ["Open in new tab", "editor.openInNewTab"],
      ["Open to the side", "editor.openToSide"],
      ["Reveal in space", "space.reveal"],
    ]);
    expect(rows({ file: "tools/make.applet.html" }).slice(3, 5)).toEqual([
      ["Edit on the side", "editor.editToSide"],
      ["Reveal in space", "space.reveal"],
    ]);
    expect(rows({ folder: "lib:refs/shots" })).toEqual([
      ["Open", "gallery.openFolder"],
      ["Open in new tab", "gallery.openFolderInNewTab"],
      ["Open to the side", "gallery.openFolderToSide"],
      ["Reveal in library", "library.reveal"],
    ]);
  });

  it("offers a tab's Rename as its tree row's, the name typed in a dialog", async () => {
    const prompt = vi.fn(async () => "c");
    const harness = await setup(splitSetting(), { prompt } as unknown as DialogService);
    const { tabs, workspace, area, commands, strips } = harness;
    // The tree's Rename, as the Space view registers it: the name typed on the surface its target names.
    const named: string[] = [];
    commands.register({
      id: "tree.rename",
      label: "Rename…",
      when: (_, arg) => (arg as { node: unknown }).node !== null,
      run: (_, arg) => {
        const { node, naming } = arg as { node: { path: string }; naming: NamingSurface };
        naming.rename(node.path, (name) => named.push(name));
      },
    });
    await tabs.openEntry("a.md");
    await tabs.openNew("group-1");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };

    const items = pillMenu(harness, 0);
    expect(items.map((item) => item.label)).toEqual([
      "Close",
      "Close others",
      "Close all",
      "Split",
      "Move to the side",
      "Rename…",
    ]);
    expect(pillMenu(harness, 1).map((item) => item.label)).not.toContain("Rename…");

    const rename = items.find((item) => item.label === "Rename…");
    const group = harness.root.querySelector(".editor-group");
    expect(rename?.arg).toMatchObject({ node: { name: "a.md", path: "a.md", type: "file" }, dialogHost: group });
    // A right-click focuses the pill; the dialog would hand focus back to it.
    const pill = strips()[0].querySelector<HTMLElement>(".editor-tab");
    pill?.focus();
    expect(document.activeElement).toBe(pill);
    await commands.run("tree.rename", context, rename?.arg);
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ title: "Rename file", value: "a", host: group }));
    expect(document.activeElement).not.toBe(pill);
    await vi.waitFor(() => expect(named).toEqual(["c.md"]));
  });

  // The commands the file group names, as their own views register them.
  function registerFileCommands({ commands }: Harness): void {
    const isRow = (_: CommandContext, arg: unknown) => (arg as { node?: unknown } | undefined)?.node != null;
    commands.register({ id: "tree.rename", label: "Rename…", when: isRow, run: vi.fn() });
    commands.register({ id: "tree.delete", label: "Delete", when: isRow, run: vi.fn() });
    commands.register({ id: "space.reveal", label: "Reveal in space", run: vi.fn() });
    commands.register({ id: "library.reveal", label: "Reveal in library", when: () => false, run: vi.fn() });
    commands.register({
      id: "history.reveal",
      label: "Open history",
      when: (_, arg) => typeof arg === "object" && arg !== null && "file" in arg,
      run: vi.fn(),
    });
    commands.register({ id: "file.revealInFolder", label: "Reveal in File Explorer", run: vi.fn() });
    installCopyPath({
      commands,
      systemPath: async (path) => `/home/you/space/${path}`,
      spaceName: () => "Notes",
    });
  }

  it("lists what the tab menu shares in the ⋮'s order: split, find, the file's own, then its trash", async () => {
    const harness = await setup();
    registerFileCommands(harness);
    await harness.tabs.openEntry("a.md");
    const context = { tab: harness.workspace.activeTab(), pane: harness.area.focusedPane() };

    const shared = harness.menus.resolve("editor.toolbar", context).filter((item) => item.group !== undefined);
    expect(shared.map((item) => [item.label, item.group])).toEqual([
      ["Split", "split"],
      ["Read on the side", "split"],
      ["Find…", "find"],
      ["Replace…", "find"],
      ["Rename…", "file"],
      ["Reveal in space", "file"],
      ["Open history", "file"],
      ["Reveal in File Explorer", "file"],
      ["Copy path", "file"],
      ["Move to trash", "trash"],
    ]);
    expect(shared.at(-1)?.danger).toBe(true);
    // Every row wears an icon, the Close rows too, so labels share an edge.
    expect(bareRows(harness.menus.resolve("editor.toolbar", context))).toEqual([]);
    expect(bareRows(pillMenu(harness, 0))).toEqual([]);
    // A tab alone in its group has no others to close.
    expect(pillMenu(harness, 0).map((item) => item.label)).not.toContain("Close all");
  });

  it("lists a Class row's note Open, then its tree row's menu, on the row's right-click and its card's ⋮", async () => {
    const prompt = vi.fn(async () => "copy");
    const harness = await setup(splitSetting(), { prompt } as unknown as DialogService);
    registerFileCommands(harness);
    // The tree's menu, as the Space view registers it: hints for its own surface.
    harness.menus.register("tree", [
      { command: "editor.openInNewTab", group: "open", clicks: ["Mod+Click"], keys: ["Mod+Enter"] },
      { command: "tree.rename", group: "bookmark" },
      { command: "tree.delete", group: "delete", danger: true },
    ]);
    await harness.tabs.openEntry("a.md");
    const context = { tab: harness.workspace.activeTab(), pane: harness.area.focusedPane() };
    const rows = (menu: string, arg?: unknown) =>
      harness.menus
        .resolve(menu, context, arg)
        .filter((item) => item.command !== undefined)
        .map((item) => [item.label, item.command, item.arg, item.keys]);
    const row = expect.objectContaining({
      node: expect.objectContaining({ path: "shots/one.md", type: "file" }),
      dialogHost: harness.root.querySelector(".editor-group"),
    });
    const note = { file: "shots/one.md" };

    expect(rows(ROW_MENU, note)).toEqual([
      ["Open", "editor.open", note, undefined],
      ["Open in new tab", "editor.openInNewTab", row, ["Mod+Enter"]],
      ["Rename…", "tree.rename", row, undefined],
      ["Delete", "tree.delete", row, undefined],
    ]);
    // A button's menu, where no click or key does what a row does.
    expect(rows(ROW_CARD_MENU, note)).toEqual([
      ["Open", "editor.open", note, undefined],
      ["Open in new tab", "editor.openInNewTab", row, undefined],
      ["Rename…", "tree.rename", row, undefined],
      ["Delete", "tree.delete", row, undefined],
    ]);
    // A Table's row is no file.
    expect(rows(ROW_CARD_MENU)).toEqual([]);
    expect(rows(ROW_MENU)).toEqual([]);

    // A Duplicate names its copy in the dialog, not the file it copied.
    const target = harness.menus.resolve(ROW_MENU, context, note).at(-1)?.arg as { naming: NamingSurface };
    const named: string[] = [];
    target.naming.rename("shots/one 2.md", (name) => named.push(name));
    expect(prompt).toHaveBeenCalledWith(expect.objectContaining({ title: "Rename file", value: "one 2" }));
    await vi.waitFor(() => expect(named).toEqual(["copy.md"]));
  });

  it("gives a pane a file's trash for its own button, run as the row's right-click runs it", async () => {
    const harness = await setup();
    registerFileCommands(harness);
    let group: PaneGroup | undefined;
    harness.panes.register({
      kind: "gallery",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: (created) => {
        group = created;
        return {
          kind: "gallery" as const,
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "shots",
          dispose: () => undefined,
        };
      },
    });
    await harness.tabs.openFolder("shots");
    const removal = (group as PaneGroup).fileRemoval("shots/one.md");
    expect(removal.label).toBe("Move to trash");
    removal.run();
    const row = expect.objectContaining({
      node: expect.objectContaining({ path: "shots/one.md", type: "file" }),
      dialogHost: (group as PaneGroup).element,
    });
    await vi.waitFor(() =>
      expect(harness.commands.get("tree.delete")?.run).toHaveBeenCalledWith(expect.anything(), row),
    );
  });

  it("gives a group the document the other group shows, says when that changes, and opens beside it", async () => {
    const harness = await setup();
    let group: PaneGroup | undefined;
    harness.panes.register({
      kind: "flow",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: (created) => {
        group = created;
        return {
          kind: "flow" as const,
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "a",
          path: () => undefined,
          dispose: () => undefined,
        } as unknown as EditorPane;
      },
    });
    await harness.tabs.openEntry("flows/a.flow.html");
    const flow = group as PaneGroup;
    expect(flow.besideDocument()).toBeUndefined();
    // What a hearer reads as each change lands: the file the other group's
    // pane has opened, once it has.
    const seen: (string | undefined)[] = [];
    flow.onBesideChange(() => seen.push(flow.besideDocument()?.path));

    await harness.tabs.openToSide("a.md");
    expect(seen.at(-1)).toBe("a.md");
    const side = harness.workspace.groups()[1].id;
    expect(flow.besideDocument()).toMatchObject({ path: "a.md", group: side, source: { kind: "text" } });
    await harness.tabs.openEntry("b.md");
    expect(seen.at(-1)).toBe("b.md");

    // A run bound to it opens beside it, in the Flow's group, leaving it bound.
    await flow.besideDocument()?.openToSide("a.md");
    expect(harness.workspace.activeTabOf(harness.workspace.groups()[0])).toMatchObject({ path: "a.md" });
    expect(flow.besideDocument()?.path).toBe("b.md");

    seen.length = 0;
    await harness.tabs.closeAll(side);
    expect(seen).toContain(undefined);
    expect(flow.besideDocument()).toBeUndefined();
  });

  it("says why a group's file can't be read in its pane's place, and tells what follows the pane", async () => {
    const { tabs, workspace, area, panes, columns } = await setup();
    let beside: PaneGroup | undefined;
    panes.register({
      kind: "flow",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: (group) => {
        beside = group;
        return {
          kind: "flow",
          element: document.createElement("div"),
          setInput: async () => undefined,
          clearInput: () => undefined,
          title: () => "a",
          dispose: () => undefined,
          path: () => "flows/a.flow.html",
          flowView: { reader: {}, isAppModeActive: () => false },
        } as unknown as EditorPane;
      },
    });
    await tabs.openEntry("flows/a.flow.html");
    await tabs.openToSide("b.md");
    const [left, right] = workspace.groups();
    const flow = beside as unknown as PaneGroup;
    const heard: (string | undefined)[] = [];
    flow.onBesideChange(() => heard.push(flow.besideDocument()?.path));
    const failure = { title: "Couldn't open “b”. Trying again…", message: "The server is starting." };

    area.showReadFailure(right, failure);
    expect(columns()[1].querySelector(".inline-error")?.textContent).toBe(`${failure.title}${failure.message}`);
    expect(columns()[1].querySelector(".cm-editor")).toBeNull();
    expect(area.focusedPane()).toBeUndefined();
    expect(heard).toEqual([undefined]);

    await area.mount(right, workspace.activeTabOf(right));
    expect(columns()[1].querySelector(".inline-error")).toBeNull();
    expect(area.focusedDocumentPane()?.path()).toBe("b.md");
    expect(heard.at(-1)).toBe("b.md");

    expect(area.flowOnScreen.get()?.path).toBe("flows/a.flow.html");
    area.showReadFailure(left, failure);
    expect(area.flowOnScreen.get()).toBeUndefined();

    // A side can close while its file is being asked for.
    await tabs.closeAll(right.id);
    expect(() => area.showReadFailure(right, failure)).not.toThrow();
    expect(columns()).toHaveLength(1);
  });

  // The flyout's rows read the menu's own argument, which names the tab, so
  // each carries the tab's entry itself.
  it("holds Copy path as a flyout, each row naming the tab's entry", async () => {
    const harness = await setup();
    registerFileCommands(harness);
    await harness.tabs.openEntry("a.md");

    const file = pillMenu(harness, 0).filter((item) => item.group === "file");
    expect(file.map((item) => item.label)).toEqual([
      "Rename…",
      "Reveal in space",
      "Open history",
      "Reveal in File Explorer",
      "Copy path",
    ]);
    const flyout = file.at(-1);
    expect(flyout?.command).toBeUndefined();
    expect(flyout?.submenu?.map((row) => [row.label, row.command, row.arg])).toEqual([
      ["as Pragma URL", COPY_PRAGMA_URL, { file: "a.md" }],
      ["from space folder", COPY_PATH, { file: "a.md" }],
      ["from system root", COPY_SYSTEM_PATH, { file: "a.md" }],
    ]);
  });

  it("offers a space skill's tab Close, Open history and Copy path, and its ⋮ Find beside those two", async () => {
    const content = "---\nname: review\ndescription: Reviews.\n---\n";
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ address: ".agents/skills/review/SKILL.md", content, revision: "r" })),
    );
    const harness = await setup();
    registerFileCommands(harness);
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openNew("group-1");
    await harness.tabs.openSkill(".agents/skills/review/SKILL.md");

    expect(pillMenu(harness, 1).map((item) => item.label)).toEqual(["Close", "Open history", "Copy path"]);
    const context = { tab: harness.workspace.activeTab(), pane: harness.area.focusedPane() };
    const toolbar = harness.menus.resolve("editor.toolbar", context).filter((item) => item.group !== undefined);
    expect(toolbar.map((item) => item.label)).toEqual(["Find…", "Replace…", "Open history", "Copy path"]);
    vi.unstubAllGlobals();
  });

  // A trashed file has no path any operation takes, so nothing but Close.
  it("offers a trashed file's tab only Close", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          kind: "text",
          path: "gone.md",
          revision: "r",
          content: "Gone.\n",
          documentType: "note",
          toolkits: [],
          classLinks: [],
          fields: [],
        }),
      ),
    );
    const harness = await setup();
    registerFileCommands(harness);
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openNew("group-1");
    await harness.tabs.openTrashed("gone.md");
    expect(harness.root.querySelector(".editor-trash .note-page")?.textContent).toContain("Gone.");
    expect(pillMenu(harness, 1).map((item) => item.label)).toEqual(["Close"]);
    vi.unstubAllGlobals();
  });

  // A gallery's tab names its folder, and never offers the folder's trash.
  it("names a tab's file, or a gallery's folder, to the file group, and trashes only a file", async () => {
    const harness = await setup();
    registerFileCommands(harness);
    harness.panes.register({
      kind: "gallery",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () => ({
        kind: "gallery" as const,
        element: document.createElement("div"),
        setInput: async () => undefined,
        clearInput: () => undefined,
        title: () => "shots",
        dispose: () => undefined,
      }),
    });
    await harness.tabs.openEntry("a.md");
    await harness.tabs.openNew("group-1");
    await harness.tabs.openFolder("shots");
    const fileGroup = (index: number) =>
      pillMenu(harness, index)
        .filter((item) => item.group === "file" || item.group === "trash")
        .map((item) => [item.command ?? item.label, item.arg]);
    const row = (path: string, type: string) =>
      expect.objectContaining({ node: expect.objectContaining({ path, type }) });

    expect(fileGroup(0)).toEqual([
      ["tree.rename", row("a.md", "file")],
      ["space.reveal", { file: "a.md" }],
      ["history.reveal", { file: "a.md" }],
      ["file.revealInFolder", { file: "a.md" }],
      ["Copy path", { file: "a.md" }],
      ["tree.delete", row("a.md", "file")],
    ]);
    const gallery = harness.workspace.focusedGroup().tabs.findIndex((tab) => tab.kind === "gallery");
    expect(fileGroup(gallery)).toEqual([
      ["tree.rename", row("shots", "directory")],
      ["space.reveal", { folder: "shots" }],
      ["file.revealInFolder", { folder: "shots" }],
      ["Copy path", { folder: "shots" }],
    ]);
  });

  it("offers New Note, Table, Flow and Class on an empty tab, made at the space's top, the name typed in a dialog", async () => {
    const prompt = vi.fn(async () => "Plans");
    const { tabs, root, commands } = await setup(splitSetting(), { prompt } as unknown as DialogService);
    // The tree's creates, as the Space view registers them: the name typed on the surface their target names.
    const made: unknown[] = [];
    for (const [id, label, kind] of [
      ["tree.newNote", "New Note", "note"],
      ["tree.newTable", "New Table", "table"],
      ["tree.newFlow", "New Flow", "flow"],
      ["tree.newClass", "New Class", "class"],
    ] as const) {
      commands.register({
        id,
        label,
        run: (_, arg) => {
          const { node, naming } = arg as { node: unknown; naming: NamingSurface };
          const pending = { parentPath: "", type: "file" as const, kind };
          naming.create(pending, (name) => made.push({ node, kind, name }));
        },
      });
    }
    await tabs.openNew("group-1");

    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".editor-empty .btn.create")];
    expect(buttons.map((button) => button.textContent)).toEqual(["New Note", "New Table", "New Flow", "New Class"]);
    expect(buttons.map((button) => button.querySelector("[data-entry-icon]")?.getAttribute("data-entry-icon"))).toEqual(
      ["markdown", "table", "flow", "class"],
    );
    // A caret elsewhere, which a press on the button needn't take: the dialog would hand focus back to it.
    const caret = document.body.appendChild(document.createElement("textarea"));
    caret.focus();
    buttons[1].click();
    expect(document.activeElement).toBe(document.body);
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ title: "New Table", icon: { glyph: "table" }, placeholder: "Table name" }),
    );
    await vi.waitFor(() => expect(made).toEqual([{ node: null, kind: "table", name: "Plans" }]));
  });

  it("offers a linked file Open, Open in new tab and Open to the side, acting on the linked file", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const target = { file: "b.md" };
    expect(menus.resolve("editor.linkedFile", context, target).map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Reveal in editor",
    ]);

    // Both commands start the open without awaiting it, as from the tree.
    await commands.run("editor.openToSide", context, target);
    await vi.waitFor(() => expect(workspace.groups().map((group) => paths(group.tabs))).toEqual([["a.md"], ["b.md"]]));

    tabs.focusGroup(workspace.groups()[0].id);
    await commands.run("editor.open", context, { file: "b.md" });
    await vi.waitFor(() => expect(paths(workspace.groups()[0].tabs)).toEqual(["b.md"]));
  });

  it.each([
    ["a preview's file", PREVIEW_OPEN_MENU],
    ["a reply's link", CHAT_LINK_MENU],
    ["a Links popover's file", LINKS_POPOVER_MENU],
    ["a toolkit's file", TOOLKIT_FILE_MENU],
  ])(
    "offers %s Open, Open in new tab and Open to the side, and nothing of the open document's",
    async (_name, menu) => {
      const { tabs, workspace, area, menus } = await setup();
      await tabs.openEntry("a.md");
      const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
      const items = menus.resolve(menu, context, { file: "b.md" });
      expect(items.map((item) => [item.label, item.command])).toEqual([
        ["Open", "editor.open"],
        ["Open in new tab", "editor.openInNewTab"],
        ["Open to the side", "editor.openToSide"],
      ]);
    },
  );

  it("opens a named file in a new tab", async () => {
    const { tabs, workspace, area, commands } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    await commands.run("editor.openInNewTab", context, { file: "b.md" });
    await vi.waitFor(() => expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md", "b.md"]));
  });

  // The Bookmarks, Space and Libraries views register the bookmark and
  // reveal commands; stand-ins here, a space file's.
  const fileCommands = (commands: CommandRegistry) => {
    commands.register({
      id: "bookmarks.add",
      label: "Bookmark",
      when: (_, arg) => typeof arg === "object" && arg !== null && "bookmark" in arg,
      run: vi.fn(),
    });
    const reveal = vi.fn();
    commands.register({ id: "space.reveal", label: "Reveal in space", run: reveal });
    commands.register({ id: "library.reveal", label: "Reveal in library", when: () => false, run: vi.fn() });
    installCopyPath({
      commands,
      systemPath: async (path) => `/home/you/space/${path}`,
      spaceName: () => "Notes",
    });
    return reveal;
  };

  it("offers a clip's or still's Open, Open in new tab and Open to the side, its Guides and Looks, then its Bookmark, Reveal and Copy path", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    const reveal = fileCommands(commands);
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const items = menus.resolve(MEDIA_MENU, context, { file: "b.mp4", bookmark: "b.mp4" });
    expect(items.map((item) => [item.label, item.group])).toEqual([
      ["Open", "open"],
      ["Open in new tab", "open"],
      ["Open to the side", "open"],
      ["Guides", "guides"],
      ["Looks", "guides"],
      ["Bookmark", "file"],
      ["Reveal in space", "file"],
      ["Copy path", "file"],
    ]);
    await commands.run("space.reveal", context, items.at(-2)?.arg);
    expect(reveal).toHaveBeenCalledWith(context, expect.objectContaining({ file: "b.mp4" }));
    expect(items.at(-1)?.submenu?.map((row) => [row.label, row.command, row.arg])).toEqual([
      ["as Pragma URL", COPY_PRAGMA_URL, expect.objectContaining({ file: "b.mp4" })],
      ["from space folder", COPY_PATH, expect.objectContaining({ file: "b.mp4" })],
      ["from system root", COPY_SYSTEM_PATH, expect.objectContaining({ file: "b.mp4" })],
    ]);
    // A vector image has no pixels to grade.
    const vector = menus.resolve(MEDIA_MENU, context, { file: "logo.svg", bookmark: "logo.svg" });
    expect(vector.map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Guides",
      "Bookmark",
      "Reveal in space",
      "Copy path",
    ]);
    // Nor does a Flow's clip, which shows no look.
    const flowClip = menus.resolve(MEDIA_MENU, context, { file: "b.mp4", bookmark: "b.mp4", looks: false });
    expect(flowClip.map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Guides",
      "Bookmark",
      "Reveal in space",
      "Copy path",
    ]);
    // A player with a frame on screen offers to save it, under Looks with no line between.
    const playing = menus.resolve(MEDIA_MENU, context, { file: "b.mp4", bookmark: "b.mp4", frame: vi.fn() });
    expect(playing.map((item) => [item.label, item.group]).slice(-5)).toEqual([
      ["Looks", "guides"],
      ["Save frame…", "guides"],
      ["Bookmark", "file"],
      ["Reveal in space", "file"],
      ["Copy path", "file"],
    ]);
  });

  // A group holds one tab per file, so Open and Open in new tab would stay put.
  it("leaves out Open and Open in new tab in the clip's or still's own tab", async () => {
    const { menus } = await setup();
    const resolved = (tab: Tab, file: string) =>
      menus.resolve(MEDIA_MENU, { tab, pane: undefined }, { file, bookmark: file }).map((item) => item.label);
    expect(resolved({ kind: "video", path: "b.mp4" }, "b.mp4")).toEqual(["Open to the side", "Guides", "Looks"]);
    expect(resolved({ kind: "image", path: "art/a.png" }, "art/a.png")).toEqual([
      "Open to the side",
      "Guides",
      "Looks",
    ]);
    // Another file's tab, or none, opens it as anywhere else.
    expect(resolved({ kind: "video", path: "a.mp4" }, "b.mp4").slice(0, 3)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
    ]);
    expect(resolved({ kind: "empty" }, "b.mp4").slice(0, 2)).toEqual(["Open", "Open in new tab"]);
  });

  it("offers a previewed page's Open, Open in new tab and Open to the side, then its Bookmark, Reveal and Copy path", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    fileCommands(commands);
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const target = { file: "b.md", bookmark: "b.md" };
    expect(menus.resolve(PREVIEW_PAGE_MENU, context, target).map((item) => [item.label, item.group])).toEqual([
      ["Open", "open"],
      ["Open in new tab", "open"],
      ["Open to the side", "open"],
      ["Bookmark", "file"],
      ["Reveal in space", "file"],
      ["Copy path", "file"],
    ]);

    await commands.run("editor.openInNewTab", context, target);
    await vi.waitFor(() => expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md", "b.md"]));
  });

  // Menus reserve no icon slot, so one bare row would start its label at
  // another edge than the rest.
  it("gives every row of a link's, a picture's, a page preview's and a path folder's menu an icon", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    const { galleryPane } = await import("../../web/view/panes/galleryPane.ts");
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: testFormats(),
    });
    await tabs.openEntry("a.md");
    fileCommands(commands);
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const resolved: [string, unknown][] = [
      ["editor.linkedFile", { file: "b.md" }],
      [CHAT_LINK_MENU, { folder: "notes" }],
      [MEDIA_MENU, { file: "b.mp4", bookmark: "b.mp4", frame: vi.fn() }],
      [PREVIEW_PAGE_MENU, { file: "b.md", bookmark: "b.md" }],
      [PATH_FOLDER_MENU, { folder: "notes" }],
    ];
    for (const [menu, arg] of resolved) {
      const items = menus.resolve(menu, context, arg);
      expect(items.length, menu).toBeGreaterThan(1);
      expect(bareRows(items), menu).toEqual([]);
    }
  });

  it("offers a graph node's Open, Open in new tab and Open to the side, a folder's as a gallery", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    const { galleryPane } = await import("../../web/view/panes/galleryPane.ts");
    const { GRAPH_NODE_MENU, graphNodeTarget } = await import("../../web/graph/graphView.ts");
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: testFormats(),
    });
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const items = (id: string) => menus.resolve(GRAPH_NODE_MENU, context, graphNodeTarget(id));
    const opens = ["Open", "Open in new tab", "Open to the side"];

    expect(items("b.md").map((item) => item.label)).toEqual(opens);
    expect(items("b.md").map((item) => item.command)).toEqual([
      "editor.open",
      "editor.openInNewTab",
      "editor.openToSide",
    ]);
    expect(items("notes/").map((item) => item.label)).toEqual(opens);
    expect(items("notes/").map((item) => item.arg)).toEqual(Array(3).fill({ folder: "notes" }));
    expect(items("notes/").map((item) => item.command)).toEqual([
      "gallery.openFolder",
      "gallery.openFolderInNewTab",
      "gallery.openFolderToSide",
    ]);
  });

  // A folder link isn't listed in Links, so it has no row to show.
  it("offers a link to a folder, in the text or a reply, the folder's three ways to open", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    const { galleryPane } = await import("../../web/view/panes/galleryPane.ts");
    galleryPane({
      commands,
      menus,
      contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
      treeActions: { draggedPaths: vi.fn(), dropInto: vi.fn(), createItems: vi.fn(() => []) },
      tabs: () => tabs,
      dialog: vi.fn(),
      formats: testFormats(),
    });
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const folderOpens = ["gallery.openFolder", "gallery.openFolderInNewTab", "gallery.openFolderToSide"];
    for (const menu of ["editor.linkedName", CHAT_LINK_MENU]) {
      const items = menus.resolve(menu, context, { folder: "notes" });
      expect(items.map((item) => item.label)).toEqual(["Open", "Open in new tab", "Open to the side"]);
      expect(items.map((item) => item.command)).toEqual(folderOpens);
      expect(items.map((item) => item.arg)).toEqual(Array(3).fill({ folder: "notes" }));
    }
  });

  it("offers a linked Applet Edit on the side, and only an Applet, opening its code in the other group", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const applet = { file: "tools/hello.applet.html" };
    expect(menus.resolve("editor.linkedFile", context, applet).map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Edit on the side",
      "Reveal in editor",
    ]);
    // The toolbar's menu names no file: it takes the focused tab, while that runs an Applet.
    const toolbar = (tab: Tab) => menus.resolve("editor.toolbar", { tab, pane: undefined }).map((item) => item.label);
    expect(toolbar(context.tab)).not.toContain("Edit on the side");
    expect(toolbar({ kind: "applet", path: "tools/hello.applet.html" })).toContain("Edit on the side");

    await commands.run("editor.editToSide", context, applet);
    await vi.waitFor(() =>
      expect(workspace.groups().map((group) => group.tabs.map((tab) => tab.kind))).toEqual([
        ["document"],
        ["applet-source"],
      ]),
    );
  });

  it("reads a document it edits on the side, the keyboard staying in the editor", async () => {
    const { tabs, workspace, area, commands, menus, columns } = await setup();
    await tabs.openEntry("a.md");
    const context = () => ({ tab: workspace.activeTab(), pane: area.focusedPane() });
    const labels = (menu: string) => menus.resolve(menu, context()).map((item) => item.label);
    expect(labels("editor.toolbar")).toEqual(expect.arrayContaining(["Read on the side", "Split"]));
    expect(labels("editor.toolbar")).not.toContain("Split Editor");
    expect(labels(COMMAND_PALETTE)).toContain("Split Editor");
    expect(labels("editor.toolbar")).not.toContain("Edit on the side");
    expect(labels(COMMAND_PALETTE)).toContain("Read on the side");

    await commands.run("editor.readToSide", context());

    expect(
      workspace.groups().map((group) => [group.tabs.map((tab) => tabPath(tab) ?? false), group.readingView]),
    ).toEqual([
      [["a.md"], false],
      [["a.md"], true],
    ]);
    expect(workspace.focusedGroup()).toBe(workspace.groups()[0]);
    expect(columns()[1].querySelector<HTMLElement>(".editor-reading")?.hidden).toBe(false);
  });

  it("edits a document it reads on the side, the keyboard going to the editor", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    const context = () => ({ tab: workspace.activeTab(), pane: area.focusedPane() });
    await commands.run("editor.toggleReadingView", context());
    const labels = (menu: string) => menus.resolve(menu, context()).map((item) => item.label);
    expect(labels("editor.toolbar")).toContain("Edit on the side");
    expect(labels("editor.toolbar")).not.toContain("Read on the side");
    expect(labels(COMMAND_PALETTE)).toContain("Edit on the side");
    expect(labels(COMMAND_PALETTE)).not.toContain("Applet: Edit on the side");

    await commands.run("editor.editToSide", context());

    expect(
      workspace.groups().map((group) => [group.tabs.map((tab) => tabPath(tab) ?? false), group.readingView]),
    ).toEqual([
      [["a.md"], true],
      [["a.md"], false],
    ]);
    expect(workspace.focusedGroup()).toBe(workspace.groups()[1]);
    expect(area.focusedDocumentPane()?.view.state.readOnly).toBe(false);
  });

  it("marks both tabs of a document edited on one side and read on the other, and lights one side from the other's mark", async () => {
    const { tabs, workspace, area, commands, strips, columns } = await setup();
    await tabs.openEntry("a.md");
    const context = () => ({ tab: workspace.activeTab(), pane: area.focusedPane() });
    const frames = async () => {
      for (let i = 0; i < 2; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    };
    const marks = () => strips().map((strip) => strip.querySelectorAll(".editor-tab.active > .editor-tab-sync").length);
    const lit = (side: number) => [
      strips()[side].querySelector(".editor-tab.active")?.classList.contains("sync-partner"),
      columns()[side].querySelector(".editor-pane-host")?.classList.contains("sync-partner"),
    ];

    await commands.run("editor.readToSide", context());
    await frames();
    expect(marks()).toEqual([1, 1]);

    const mark = strips()[0].querySelector(".editor-tab-sync");
    mark?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    expect([lit(0), lit(1)]).toEqual([
      [false, false],
      [true, true],
    ]);
    mark?.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    expect(lit(1)).toEqual([false, false]);

    // Both sides editing: nothing scrolls as one.
    tabs.focusGroup(workspace.groups()[1].id);
    await commands.run("editor.toggleReadingView", context());
    await frames();
    expect(marks()).toEqual([0, 0]);
  });

  it("opens a note opened in place on either side of a pair on the other side too, each keeping its mode", async () => {
    const { tabs, workspace, area, commands, strips } = await setup();
    await tabs.openEntry("a.md");
    const context = () => ({ tab: workspace.activeTab(), pane: area.focusedPane() });
    const frames = async () => {
      for (let i = 0; i < 2; i++) await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    };
    const shown = () =>
      workspace.groups().map((group) => {
        const tab = workspace.activeTabOf(group);
        return [tabPath(tab) ?? tab.kind, group.readingView];
      });
    await commands.run("editor.readToSide", context());
    await frames();

    // From the tree, on the editing side.
    await tabs.openEntry("b.md");
    expect(shown()).toEqual([
      ["b.md", false],
      ["b.md", true],
    ]);
    await frames();
    expect(strips().map((strip) => strip.querySelectorAll(".editor-tab.active > .editor-tab-sync").length)).toEqual([
      1, 1,
    ]);

    // A link followed on the reading side moves the editor too.
    tabs.focusGroup(workspace.groups()[1].id);
    await tabs.openSpacePath("a.md");
    expect(shown()).toEqual([
      ["a.md", false],
      ["a.md", true],
    ]);
    expect(workspace.focusedGroup()).toBe(workspace.groups()[1]);
  });

  it("offers neither way to the side for a read-only file, which is only ever read", async () => {
    const { tabs, workspace, area, menus } = await setup();
    await tabs.openEntry("lib:pool/c.md");
    const labels = menus
      .resolve("editor.toolbar", { tab: workspace.activeTab(), pane: area.focusedPane() })
      .map((item) => item.label);
    expect(labels).not.toContain("Read on the side");
    expect(labels).not.toContain("Edit on the side");
  });

  it("shows a Links row's file in the editor, leaving reading view for the text", async () => {
    const { tabs, workspace, area, commands } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const toggle = document.querySelector(".editor-toolbar-reading-toggle");
    await commands.run("editor.toggleReadingView", context);
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");

    const reveal = vi.spyOn(area.focusedDocumentPane() as DocumentPane, "revealMention");
    await commands.run("editor.revealInEditor", context, { file: "b.md" });
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(reveal).toHaveBeenCalledWith("b.md");
  });

  it("shows a note from Backlinks in the document's place, out of reading view, at its mention of the document", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const linking = { file: "b.md", target: "a.md" };
    expect(menus.resolve("editor.linkingNote", context, linking).map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Reveal in editor",
    ]);
    const toggle = document.querySelector(".editor-toolbar-reading-toggle");
    await commands.run("editor.toggleReadingView", context);
    expect(toggle?.getAttribute("aria-pressed")).toBe("false");

    const reveal = vi.spyOn(area.focusedDocumentPane() as DocumentPane, "revealMention");
    await commands.run("editor.revealLinkingMention", context, linking);
    expect(workspace.activeTab()).toMatchObject({ path: "b.md" });
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");
    expect(reveal).toHaveBeenCalledWith("a.md");
  });

  it("offers a linked name in the text Reveal in links too, which opens the Links tab on the focused pane's row", async () => {
    const { tabs, workspace, area, commands, menus, inspector } = await setup();
    await tabs.openEntry("a.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    const target = { file: "b.md" };
    expect(menus.resolve("editor.linkedName", context, target).map((item) => item.label)).toEqual([
      "Open",
      "Open in new tab",
      "Open to the side",
      "Reveal in links",
    ]);

    const reveal = vi.spyOn(area.focusedDocumentPane() as DocumentPane, "revealLink");
    await commands.run("editor.revealInLinks", context, target);
    expect(inspector.show).toHaveBeenCalledWith("links");
    expect(reveal).toHaveBeenCalledWith("b.md");
    expect(document.activeElement?.closest(".cm-editor")).not.toBeNull();
  });

  it("closes the focused group's active tab when Close comes with no pill, from a key or the palette", async () => {
    const { tabs, workspace, area, commands, menus } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openNew("group-1");
    await tabs.openEntry("b.md");
    const context = { tab: workspace.activeTab(), pane: area.focusedPane() };
    expect(menus.commandsIn("commandPalette", context)).toContainEqual({ command: "tab.close", label: "Close Tab" });
    expect(await commands.run("tab.close", context)).toBe(true);
    expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md"]);
  });

  it("moves a tab carried onto the other strip there, its pill going with it", async () => {
    const { tabs, workspace, stripHost, strips } = await setup();
    const restore = layOutStrips(stripHost);
    try {
      await tabs.openEntry("a.md");
      await tabs.openToSide("b.md");
      const pill = strips()[0].querySelector(".editor-tab") as HTMLElement;

      // Past b.md's middle on the second strip: the tab lands after it.
      await carryTab(pill, 480);
      await vi.waitFor(() => expect(workspace.groups()).toHaveLength(1));
      expect(paths(workspace.groups()[0].tabs)).toEqual(["b.md", "a.md"]);
      expect(workspace.activeTab()).toMatchObject({ path: "a.md" });
      const pills = [...strips()[0].querySelectorAll(".editor-tab")];
      expect(pills[1]).toBe(pill);
      expect(pills.map((each) => each.classList.contains("active"))).toEqual([false, true]);
      expect(stripHost.querySelector(".editor-tab-gap, .leaving")).toBeNull();
      expect(stripHost.classList.contains("tab-dragging")).toBe(false);
    } finally {
      restore();
    }
  });

  it("carries a New tab onto the other strip as it does any tab", async () => {
    const { tabs, workspace, stripHost, strips } = await setup();
    const restore = layOutStrips(stripHost);
    try {
      await tabs.openEntry("a.md");
      await tabs.openToSide("b.md");
      await tabs.openNew("group-1");
      const pill = strips()[0].querySelectorAll(".editor-tab")[1];

      await carryTab(pill, 480);
      await vi.waitFor(() => expect(paths(workspace.groups()[1].tabs)).toEqual(["b.md", "empty"]));
      expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md"]);
      expect(workspace.activeTab()).toMatchObject({ kind: "empty" });
      expect([...strips()[1].querySelectorAll(".editor-tab")][1]).toBe(pill);
    } finally {
      restore();
    }
  });

  // The press selects the carried tab, so the group shows it when it lands.
  it("reorders a tab carried along its own strip, which the press made the shown one", async () => {
    const { tabs, workspace, stripHost, strips } = await setup();
    const restore = layOutStrips(stripHost);
    try {
      await tabs.openEntry("a.md");
      await tabs.openNew("group-1");
      await tabs.openEntry("b.md");
      const pill = strips()[0].querySelector(".editor-tab") as HTMLElement;

      await carryTab(pill, 260);
      expect(paths(workspace.focusedGroup().tabs)).toEqual(["b.md", "a.md"]);
      expect(workspace.activeTab()).toMatchObject({ path: "a.md" });
      expect([...strips()[0].querySelectorAll(".editor-tab")][1]).toBe(pill);
    } finally {
      restore();
    }
  });

  // The press selects the tab, as a browser's does, before any drag.
  it("selects a tab on press", async () => {
    const { tabs, workspace, strips } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openNew("group-1");
    await tabs.openEntry("b.md");
    const first = strips()[0].querySelector(".editor-tab") as HTMLElement;
    first.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerId: 1 }));
    await vi.waitFor(() => expect(workspace.activeTab()).toMatchObject({ path: "a.md" }));
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }));
  });

  // The pill under the pointer has to stay the same element through a focus
  // move, or the drag starting from it never begins.
  it("keeps a strip's pills when a press only moves focus", async () => {
    const { tabs, workspace, strips } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const pill = strips()[0].querySelector(".editor-tab");

    pill?.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(workspace.focusedGroup()).toBe(workspace.groups()[0]);
    expect(strips()[0].querySelector(".editor-tab")).toBe(pill);
  });

  it("takes a closed group's column and strip away, and the divider with them", async () => {
    const { tabs, workspace, root, stripHost, columns, strips } = await setup();
    await tabs.openEntry("a.md");
    await tabs.split();
    expect(columns()).toHaveLength(2);
    expect(columns()[1].previousElementSibling?.classList.contains("editor-group-divider")).toBe(true);
    expect(strips()[1].previousElementSibling?.classList.contains("editor-group-header-divider")).toBe(true);

    await tabs.close(workspace.groups()[1].id, 0);
    expect(columns()).toHaveLength(1);
    expect(strips()).toHaveLength(1);
    expect(root.querySelector(".editor-group-divider")).toBeNull();
    expect(stripHost.querySelector(".editor-group-header-divider")).toBeNull();
  });

  it("splits the row by the remembered share", async () => {
    const { tabs, columns } = await setup(splitSetting(0.3));
    await tabs.openEntry("a.md");
    await tabs.split();

    expect(columns().map((column) => Number(column.style.flexGrow))).toEqual([0.3, 0.7]);
  });

  // On macOS the traffic lights and the sidebar toggle can take more of the
  // header than a collapsed sidebar leaves, so the tab area starts later.
  it("ends the first strip where its group ends, wherever the tab area starts", async () => {
    const { tabs, stripHost, columns, strips } = await setup();
    await tabs.openEntry("a.md");
    vi.spyOn(stripHost, "getBoundingClientRect").mockReturnValue(new DOMRect(132, 0, 900, 40));
    vi.spyOn(columns()[0], "getBoundingClientRect").mockReturnValue(new DOMRect(54, 40, 500, 600));
    await tabs.split();

    expect(strips()[0].style.flexBasis).toBe("422px");
  });

  it("remembers the divider as the left group's share when its drag ends", async () => {
    const split = splitSetting();
    const { tabs, root, stripHost, columns } = await setup(split);
    await tabs.openEntry("a.md");
    await tabs.split();
    // jsdom lays nothing out: the row the drag measures is given a width.
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 1000, 600));

    root.querySelector(".editor-group-divider")?.dispatchEvent(new MouseEvent("mousedown"));
    document.dispatchEvent(new MouseEvent("mousemove", { clientX: 400 }));
    expect(stripHost.querySelector(".editor-group-header-divider")?.classList.contains("dragging")).toBe(true);
    expect(split.get()).toBeUndefined();
    document.dispatchEvent(new MouseEvent("mouseup"));

    expect(split.get()).toBe(0.4);
    expect(Number(columns()[0].style.flexGrow)).toBe(0.4);
  });
  it("gives each group a status bar of its own, naming its own file and counting its own words and notices", async () => {
    const { tabs, notices, bars, barPart } = await setup();
    await tabs.openEntry("a.md");
    const count = barPart(0, "wordcount")?.textContent;
    expect(count).not.toBe("");
    await tabs.openToSide("b.md");

    expect(bars().map((bar) => bar?.hidden)).toEqual([false, false]);
    expect([barPart(0, "path")?.textContent, barPart(1, "path")?.textContent]).toEqual(["a.md", "b.md"]);
    expect(barPart(0, "wordcount")?.textContent).toBe(count);
    expect(barPart(1, "wordcount")?.textContent).not.toBe(count);

    notices.reportProblems("b.md", ["An unknown node type"]);
    expect([barPart(0, "problems")?.hidden, barPart(1, "problems")?.hidden]).toEqual([true, false]);
    notices.add("a.md", "publish", { level: "info", kind: "publish", label: "a.md", content: "Published", count: 1 });
    expect([barPart(0, "notices")?.hidden, barPart(1, "notices")?.hidden]).toEqual([false, true]);
  });

  it("hides only the bar of a group showing an empty tab, whichever group has focus", async () => {
    const { tabs, workspace, bars } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    await tabs.openNew(workspace.groups()[1].id);
    expect(bars().map((bar) => bar?.hidden)).toEqual([false, true]);

    tabs.focusGroup(workspace.groups()[0].id);
    expect(bars().map((bar) => bar?.hidden)).toEqual([false, true]);
  });

  it("goes back in the bar's own group, focusing it, while the other keeps its place", async () => {
    const { tabs, workspace, barPart } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openToSide("a.md");
    const back = barPart<HTMLButtonElement>(0, "back");
    expect([back?.disabled, barPart<HTMLButtonElement>(1, "back")?.disabled]).toEqual([false, true]);

    back?.click();
    await vi.waitFor(() => expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md"]));
    expect(workspace.focusedGroup()).toBe(workspace.groups()[0]);
    expect(paths(workspace.groups()[1].tabs)).toEqual(["a.md"]);
  });

  it("lists the pages opened in either group on each bar but the one it names, and opens one in its own", async () => {
    const { tabs, workspace, barPart } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openToSide("c.md");
    const listed = (column: number) => {
      barPart<HTMLButtonElement>(column, "recent")?.click();
      return [...document.querySelectorAll<HTMLButtonElement>(".recent-row")];
    };
    const names = (rows: HTMLElement[]) => rows.map((row) => row.querySelector(".recent-row-path")?.textContent);
    expect(names(listed(1))).toEqual(["b.md", "a.md"]);
    const rows = listed(0);
    expect(names(rows)).toEqual(["c.md", "a.md"]);

    rows[1].click();
    await vi.waitFor(() => expect(paths(workspace.groups()[0].tabs)).toEqual(["a.md"]));
    expect(workspace.focusedGroup()).toBe(workspace.groups()[0]);
    expect(paths(workspace.groups()[1].tabs)).toEqual(["c.md"]);
    expect(names(listed(0))).toEqual(["b.md", "c.md"]);
  });

  it("keeps the save warning in the rightmost bar that shows", async () => {
    const { tabs, workspace, columns, indicators } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const holder = () => columns().findIndex((column) => column.contains(indicators.save));
    expect(holder()).toBe(1);

    await tabs.openNew(workspace.groups()[1].id);
    expect(holder()).toBe(0);
    await tabs.switchTo(workspace.groups()[1].id, 0);
    expect(holder()).toBe(1);

    await tabs.close(workspace.groups()[1].id, 1);
    await tabs.close(workspace.groups()[1].id, 0);
    expect(columns()).toHaveLength(1);
    expect(holder()).toBe(0);
  });

  it("spins in every group a working file is open in, behind another tab too, and in no other", async () => {
    const { tabs, workspace, barPart, fileWork } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const spins = () => [0, 1].map((column) => barPart(column, "work")?.hidden === false);
    const run = fileWork.start("Running", "tools/kite.flow.html", "b.md");
    onTestFinished(() => run.end());
    await vi.waitFor(() => expect(spins()).toEqual([false, true]));
    expect(barPart(1, "work")?.dataset.tooltip).toBe("Running kite");

    tabs.focusGroup(workspace.groups()[1].id);
    await tabs.openNew(workspace.groups()[1].id);
    await tabs.openEntry("lib:pool/c.md");
    expect(paths(workspace.groups()[1].tabs)).toEqual(["b.md", "lib:pool/c.md"]);
    expect(spins()).toEqual([false, true]);
    await tabs.close(workspace.groups()[1].id, 0);
    expect(spins()).toEqual([false, false]);
  });

  it("shows the bar holding the save warning while a save fails, even over an empty tab", async () => {
    const { tabs, indicators, bars } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openNew("group-1");
    expect(bars()[0]?.hidden).toBe(true);

    indicators.renderSave({ failedPaths: ["a.md"], conflictPaths: [] });
    expect(bars()[0]?.hidden).toBe(false);
    indicators.renderSave({ failedPaths: [], conflictPaths: [] });
    expect(bars()[0]?.hidden).toBe(true);
  });

  it("saves an Applet edited in Source mode under its new name after a move", async () => {
    const { tabs, area, queue } = await setup();
    await tabs.openAppletCode("tools/hello.applet.html");
    const editor = area.focusedDocumentPane()?.view;
    if (!editor) throw new Error("no Source mode editor");
    tabs.repath("tools", "apps");
    await tabs.followMove("apps");
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: "!" } });
    expect(queue.schedule).toHaveBeenCalledExactlyOnceWith("apps/hello.applet.html", "<html><body>hi</body></html>!");
  });

  it("unfolds only the kind of tab named, so turning off one page's markers leaves the other's folds", async () => {
    const { tabs, area, root } = await setup();
    await tabs.openAppletCode("tools/hello.applet.html");
    const content = root.querySelector<HTMLElement>(".editor-applet-source .cm-editor");
    if (!content) throw new Error("no Source mode view");
    const view = EditorView.findFromDOM(content);
    if (!view) throw new Error("no editor on the Source mode view");
    view.dispatch({ effects: foldEffect.of({ from: 6, to: 20 }) });

    area.unfoldAll("document");
    expect(foldedRanges(view.state).size).toBe(1);
    area.unfoldAll("applet-source");
    expect(foldedRanges(view.state).size).toBe(0);
  });

  // The tree lists a folder in its own order, so a sort picked here is the
  // gallery's to keep current: a save can move a note by its value, and a
  // folder by its index.md's.
  it("lists a gallery sorted here by a property again after a save in its folder", async () => {
    const { tabs, panes, area } = await setup();
    const refresh = vi.fn();
    let local: SortChoice | undefined = { by: "property", property: "date", order: "desc" };
    const gallery = {
      kind: "gallery" as const,
      element: document.createElement("div"),
      setInput: async () => undefined,
      clearInput: () => undefined,
      title: () => "shots",
      dispose: () => undefined,
      refresh,
      sortTarget: () => ({
        path: "shots",
        name: "shots",
        order: { default: NAME_ORDER, ...(local ? { local } : {}) },
        shown: () => [],
        keepsOrder: true,
      }),
    };
    panes.register({
      kind: "gallery",
      chrome: { toolbar: false, readingView: false, statusbar: false, actions: [] },
      create: () => gallery,
    });
    await tabs.openFolder("shots");

    area.noteSaved("shots/take.md");
    area.noteSaved("shots/act/index.md");
    expect(refresh).toHaveBeenCalledTimes(2);
    area.noteSaved("elsewhere/take.md");
    area.noteSaved("shots/still.png");
    local = undefined;
    area.noteSaved("shots/take.md");
    expect(refresh).toHaveBeenCalledTimes(2);

    // A saved Flow changes its thumbnail under any sort.
    area.noteSaved("elsewhere/edit.flow.html");
    area.noteSaved("shots/edit.flow.html");
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
