import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { RecentEntry } from "../../../src/protocol/api.ts";
import {
  type FileResponse,
  type HistoryVersion,
  type LayoutTab,
  type Tab,
  type TextFileResponse,
  tabCopyKey,
  tabPath,
} from "../../../web/core/apiClient.ts";
import type { ChangeView } from "../../../web/core/changeView.ts";
import type { InlineError } from "../../../web/lib/inlineError.ts";
import type { Tabs, TabsDeps } from "../../../web/services/tabs.ts";

// The one group a fresh workspace module seeds.
const GROUP = "group-1";
// What the server's "Not found" is told as.
const GONE = "This file isn't there any more. It may have been moved or deleted.";

function noteFile(path: string): TextFileResponse {
  return {
    kind: "text",
    path,
    revision: "rev-1",
    documentType: "note",
    content: "# Song\n",
    toolkits: [],
    classLinks: [],
    fields: [],
  };
}

// What the layout keeps of the tabs: the groups, left to right.
const persisted = (
  groups: { tabs: LayoutTab[]; activeTabIndex: number; readingView?: boolean; sourceMode?: boolean }[],
  focusedGroup = 0,
  recent: RecentEntry[] = [],
) => ({ groups, focusedGroup, recent });

// The launch main.ts runs: the saved tabs, then, with the tree drawn, what
// each group shows.
async function launch(tabs: Tabs): Promise<void> {
  tabs.restore();
  await tabs.showRestored();
}

const recentPaths = (tabs: Tabs) => tabs.recentEntries().map(({ path }) => path);

// Files served at once but for `slow`, which answers only once `arrive` is
// called: a read still under way when the user clicks.
function heldBack(slow: string) {
  let arrive: () => void = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  const loadFile = vi.fn(async (path: string): Promise<FileResponse> => {
    if (path === slow) await arrived;
    return noteFile(path);
  });
  return { arrive, loadFile };
}

// A refusal by the server, of the class the test's own module graph holds.
async function refusal(message: string, status: number): Promise<Error> {
  const { ApiError } = await import("../../../web/core/apiClient.ts");
  return new ApiError(message, status);
}

// workspace is a module-level singleton, so each test gets a fresh module
// graph — the service binds to the same fresh instance the test inspects.
async function setup(overrides: Partial<TabsDeps> = {}) {
  vi.resetModules();
  const workspace = await import("../../../web/core/workspace.ts");
  const { createTabs } = await import("../../../web/services/tabs.ts");

  // Every call the service makes outward, in order, so a test can assert
  // sequencing rather than only counts.
  const log: string[] = [];
  const deps: TabsDeps = {
    documents: {
      adopt: vi.fn((file: TextFileResponse) => {
        log.push(`adopt ${file.path}`);
        return {} as never;
      }),
      release: vi.fn(async (path: string) => void log.push(`release ${path}`)),
      get: vi.fn(() => undefined),
    },
    loadFile: vi.fn(async (path: string): Promise<FileResponse> => noteFile(path)),
    loadSkillFile: vi.fn(async () => undefined),
    layout: persisted([]),
    saveGroups: vi.fn(async () => undefined),
    flush: vi.fn(async () => void log.push("flush")),
    mount: vi.fn(
      async (_group: unknown, tab: Tab) => void log.push(`mount ${tab.kind}${"path" in tab ? ` ${tab.path}` : ""}`),
    ),
    showReadFailure: vi.fn((_group: unknown, { title }: InlineError) => void log.push(`failed: ${title}`)),
    renderStrip: vi.fn(() => void log.push("strip")),
    revealInTree: vi.fn(() => true),
    notify: vi.fn(),
    openElsewhere: vi.fn(),
    ...overrides,
  };
  const tabs = createTabs(deps);
  tabs.onActivate((_group, tab) => log.push(`activate ${tab.kind}`));
  const closed = vi.fn(() => void log.push("group closed"));
  tabs.onGroupClosed(closed);
  return { tabs, deps, workspace, log, closed };
}

describe("restore", () => {
  it("falls back to one empty tab, announced but not mounted, when nothing is persisted", async () => {
    const { tabs, workspace, log } = await setup();
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }]);
    expect(log).toEqual(["activate empty", "strip"]);
  });

  it("restores every tab reading no file, then reads only the one each group shows", async () => {
    const { tabs, workspace, log, deps } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "b.md" },
            { kind: "document", path: "data.zip" },
            { kind: "pdf", path: "c.pdf" },
            { kind: "lut", path: "looks/print.cube" },
            { kind: "document", path: "a.fountain" },
          ],
          activeTabIndex: 4,
        },
      ]),
    });
    tabs.restore();
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "document", path: "b.md", documentType: "note", deferred: true },
      { kind: "pdf", path: "c.pdf" },
      { kind: "lut", path: "looks/print.cube" },
      { kind: "document", path: "a.fountain", documentType: "screenplay", deferred: true },
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(3);
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(log).toEqual([]);

    await tabs.showRestored();
    expect(deps.loadFile).toHaveBeenCalledExactlyOnceWith("a.fountain");
    expect(deps.documents.adopt).toHaveBeenCalledTimes(1);
    expect(workspace.activeTab()).toEqual({ kind: "document", path: "a.fountain", documentType: "screenplay" });
    expect(log.slice(-3)).toEqual(["activate document", "strip", "mount document a.fountain"]);
  });

  it("brings back a document's saved place, dropping one that doesn't read as a place", async () => {
    const place = { line: 40.25, caret: { line: 42, column: 7 } };
    const { tabs, workspace } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md", place },
            { kind: "document", path: "b.md", place: { line: "top" } } as unknown as LayoutTab,
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    tabs.restore();
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "document", path: "a.md", documentType: "note", deferred: true, place },
      { kind: "document", path: "b.md", documentType: "note", deferred: true },
    ]);
  });

  it("saves a document tab's place with the layout a while after a pane writes one", async () => {
    const { tabs, workspace, deps } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    vi.mocked(deps.saveGroups).mockClear();
    const tab = workspace.activeTab();
    if (tab.kind !== "document") throw new Error("a.md isn't open");
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    tab.place = { line: 3, caret: { line: 4, column: 0 } };
    tabs.placeChanged();
    expect(deps.saveGroups).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(deps.saveGroups).toHaveBeenCalledExactlyOnceWith(
      [
        {
          tabs: [{ kind: "document", path: "a.md", place: { line: 3, caret: { line: 4, column: 0 } } }],
          activeTabIndex: 0,
          readingView: false,
          sourceMode: false,
        },
      ],
      0,
      expect.any(Array),
    );
  });

  // Each save writes the list whole, so one made before the kept tabs are
  // back would replace them with whatever had been opened by then.
  it("saves nothing until the kept tabs are back, then every one of them", async () => {
    const kept: LayoutTab[] = [
      { kind: "document", path: "a.md" },
      { kind: "table", path: "shots.table.html" },
    ];
    const recent: RecentEntry[] = [{ path: "a.md", type: "file", openedAt: 1 }];
    const { tabs, deps } = await setup({ layout: persisted([{ tabs: kept, activeTabIndex: 1 }], 0, recent) });
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    tabs.listChanged();
    tabs.placeChanged();
    tabs.setReadingView(GROUP, true);
    await tabs.openNew(GROUP);
    await vi.runAllTimersAsync();
    expect(deps.saveGroups).not.toHaveBeenCalled();

    tabs.restore();
    tabs.listChanged();
    expect(deps.saveGroups).toHaveBeenLastCalledWith(
      [{ tabs: kept, activeTabIndex: 1, readingView: false, sourceMode: false }],
      0,
      recent,
    );
  });

  // Typing settles the caret at every pause, and each save rewrites the
  // whole layout on disk.
  it("saves the places a pane writes in a row once, or with the next save of the tabs", async () => {
    const { tabs, workspace, deps } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    vi.mocked(deps.saveGroups).mockClear();
    const tab = workspace.activeTab();
    if (tab.kind !== "document") throw new Error("a.md isn't open");
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    for (const line of [1, 2, 3]) {
      tab.place = { line, caret: { line, column: 0 } };
      tabs.placeChanged();
      vi.advanceTimersByTime(1000);
    }
    expect(deps.saveGroups).not.toHaveBeenCalled();
    vi.runOnlyPendingTimers();
    expect(deps.saveGroups).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deps.saveGroups).mock.lastCall?.[0][0].tabs).toEqual([
      { kind: "document", path: "a.md", place: { line: 3, caret: { line: 3, column: 0 } } },
    ]);

    tab.place = { line: 7, caret: { line: 7, column: 0 } };
    tabs.placeChanged();
    tabs.setReadingView(GROUP, true);
    await vi.waitFor(() => expect(deps.saveGroups).toHaveBeenCalledTimes(2));
    expect(vi.mocked(deps.saveGroups).mock.lastCall?.[0][0].tabs).toEqual([
      { kind: "document", path: "a.md", place: { line: 7, caret: { line: 7, column: 0 } } },
    ]);
    vi.runOnlyPendingTimers();
    expect(deps.saveGroups).toHaveBeenCalledTimes(2);
  });

  it("brings back a Flow's saved view, dropping one that doesn't read as a view", async () => {
    const viewport = { x: -120, y: 40.5, zoom: 0.75 };
    const { tabs, workspace } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "flow", path: "a.flow.html", viewport },
            { kind: "flow", path: "b.flow.html", viewport: { x: 0, y: 0, zoom: 0 } },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    tabs.restore();
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "flow", path: "a.flow.html", viewport },
      { kind: "flow", path: "b.flow.html" },
    ]);
  });

  it("saves a Flow tab's view with the layout once its pane writes one", async () => {
    const { tabs, workspace, deps } = await setup({
      layout: persisted([{ tabs: [{ kind: "flow", path: "a.flow.html" }], activeTabIndex: 0 }]),
    });
    tabs.restore();
    vi.mocked(deps.saveGroups).mockClear();
    const tab = workspace.activeTab();
    if (tab.kind !== "flow") throw new Error("a.flow.html isn't open");
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    tab.viewport = { x: 40, y: -20, zoom: 2 };
    tabs.placeChanged();
    vi.runOnlyPendingTimers();
    expect(deps.saveGroups).toHaveBeenCalledExactlyOnceWith(
      [
        {
          tabs: [{ kind: "flow", path: "a.flow.html", viewport: { x: 40, y: -20, zoom: 2 } }],
          activeTabIndex: 0,
          readingView: false,
          sourceMode: false,
        },
      ],
      0,
      expect.any(Array),
    );
  });

  it("reads a restored tab's file when it is switched to, announcing it once the model is in", async () => {
    const { tabs, workspace, log, deps } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md" },
            { kind: "document", path: "b.md" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(tabs);
    log.length = 0;
    await tabs.switchTo(GROUP, 1);

    expect(deps.loadFile).toHaveBeenLastCalledWith("b.md");
    expect(deps.documents.adopt).toHaveBeenCalledTimes(2);
    expect(deps.documents.release).not.toHaveBeenCalled();
    expect(workspace.focusedGroup().tabs[1]).toEqual({ kind: "document", path: "b.md", documentType: "note" });
    expect(log).toEqual(["flush", "strip", "adopt b.md", "activate document", "strip", "mount document b.md"]);
  });

  it("empties a tab whose file is gone as it shows, saying why only when the user switched to it", async () => {
    const gone = vi.fn(async (path: string): Promise<FileResponse> => {
      if (path.startsWith("gone")) throw await refusal(`File not found: ${path}`, 404);
      return noteFile(path);
    });
    const { tabs, workspace, deps } = await setup({
      loadFile: gone,
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "gone-1.md" },
            { kind: "document", path: "gone-2.md" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs[0]).toEqual({ kind: "empty" });
    expect(deps.notify).not.toHaveBeenCalled();

    await tabs.switchTo(GROUP, 1);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }, { kind: "empty" }]);
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith("File not found: gone-2.md");
    expect(deps.documents.adopt).not.toHaveBeenCalled();
  });

  it("empties a tab whose path now names a file of another kind", async () => {
    const { tabs, workspace, deps } = await setup({
      loadFile: vi.fn(async (path: string) => ({ kind: "canvas", path }) as FileResponse),
      layout: persisted([{ tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 }]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }]);
    expect(deps.showReadFailure).not.toHaveBeenCalled();
  });

  it("leaves a group a tree click reached before the restored tabs showed as the click made it", async () => {
    const { tabs, workspace, deps, log } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md" },
            { kind: "image", path: "b.png" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    tabs.restore();
    await tabs.openEntry("clicked.md");
    await tabs.showRestored();

    expect(workspace.focusedGroup().tabs.map((tab) => tabPath(tab) ?? tab.kind)).toEqual(["clicked.md", "b.png"]);
    expect(deps.loadFile).toHaveBeenCalledExactlyOnceWith("clicked.md");
    expect(deps.documents.release).not.toHaveBeenCalled(); // the restored tab it replaced held nothing
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount document clicked.md"]);
    expect(tabs.canGo("back")).toBe(true); // to the restored tab, as after any click in place
  });

  it("lets an open win over a restored tab still reading its file", async () => {
    const read = heldBack("a.md");
    const { tabs, workspace, deps, log } = await setup({
      loadFile: read.loadFile,
      layout: persisted([{ tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 }]),
    });
    tabs.restore();
    const showing = tabs.showRestored();
    await vi.waitFor(() => expect(read.loadFile).toHaveBeenCalledWith("a.md"));
    await tabs.openEntry("clicked.md");
    read.arrive();
    await showing;

    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "clicked.md" });
    expect(deps.documents.adopt).toHaveBeenCalledTimes(1);
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount document clicked.md"]);
  });

  it("shows a restored tab still reading its file when a click opens that same file", async () => {
    const read = heldBack("a.md");
    const { tabs, workspace, deps, log } = await setup({
      loadFile: read.loadFile,
      layout: persisted([{ tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 }]),
    });
    tabs.restore();
    const showing = tabs.showRestored();
    await vi.waitFor(() => expect(read.loadFile).toHaveBeenCalledWith("a.md"));
    const clicked = tabs.openEntry("a.md");
    read.arrive();
    await Promise.all([showing, clicked]);

    expect(workspace.activeTab()).toEqual({ kind: "document", path: "a.md", documentType: "note" });
    expect(deps.documents.adopt).toHaveBeenCalledTimes(1);
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount document a.md"]);
  });

  it("mounts a restored tab once when a click on its own file shows it before the launch does", async () => {
    const { tabs, workspace, log } = await setup({
      layout: persisted([{ tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 }]),
    });
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.showRestored();

    expect(workspace.activeTab()).toEqual({ kind: "document", path: "a.md", documentType: "note" });
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount document a.md"]);
  });

  it("releases nothing for a restored tab never shown, closed or replaced", async () => {
    const { tabs, deps } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md" },
            { kind: "document", path: "b.md" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(tabs);
    await tabs.close(GROUP, 1);
    await tabs.close(GROUP, 0);
    expect(deps.documents.release).toHaveBeenCalledExactlyOnceWith("a.md");
  });

  it("reads a restored tab's file before moving it to the other group", async () => {
    const { tabs, workspace, deps, log } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md" },
            { kind: "document", path: "b.md" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(tabs);
    await tabs.moveToOtherGroup(GROUP, 1);

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(right.tabs).toEqual([{ kind: "document", path: "b.md", documentType: "note" }]);
    expect(deps.documents.adopt).toHaveBeenCalledTimes(2);
    expect(log.at(-1)).toBe("mount document b.md");
  });
});

describe("a file Pragma can't open", () => {
  it("never becomes a tab: what else it can do shows beside the element it came from", async () => {
    const { tabs, workspace, deps } = await setup();
    await launch(tabs);
    const from = { anchor: {} as HTMLElement, marked: true };
    await tabs.openEntry("data/budget.zip", { from });
    expect(deps.openElsewhere).toHaveBeenCalledWith("data/budget.zip", from);
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }]);
  });

  it("is reached from a link like any path the tree reveals", async () => {
    const { tabs, deps } = await setup();
    await launch(tabs);
    await tabs.openSpacePath("budget.csv");
    expect(deps.revealInTree).toHaveBeenCalledWith("budget.csv");
    expect(deps.openElsewhere).toHaveBeenCalledWith("budget.csv", undefined);
  });

  it("opens no side group to show nothing in", async () => {
    const { tabs, workspace, deps } = await setup();
    await launch(tabs);
    await tabs.openToSide("budget.zip");
    expect(deps.openElsewhere).toHaveBeenCalledWith("budget.zip", undefined);
    expect(workspace.groups()).toHaveLength(1);
  });

  it("never comes back from a saved session", async () => {
    const { tabs, workspace, deps } = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "document", path: "a.md" },
            { kind: "document", path: "renamed.zip" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(deps.loadFile).not.toHaveBeenCalledWith("renamed.zip");
  });
});

describe("a Class", () => {
  it("opens in a tab of its own kind, and comes back from the layout as one", async () => {
    const classFile = { kind: "class", path: "shots/shots.class.html", revision: "rev-1" };
    const { tabs, workspace, log } = await setup({
      loadFile: vi.fn(async (path: string) =>
        path.endsWith(".class.html") ? (classFile as unknown as FileResponse) : noteFile(path),
      ),
    });
    await tabs.openEntry("shots/shots.class.html");
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "class", path: "shots/shots.class.html" }]);
    expect(log.at(-1)).toBe("mount class shots/shots.class.html");

    const restored = await setup({
      layout: persisted([{ tabs: [{ kind: "class", path: "shots/shots.class.html" }], activeTabIndex: 0 }]),
    });
    await launch(restored.tabs);
    expect(restored.workspace.focusedGroup().tabs).toEqual([{ kind: "class", path: "shots/shots.class.html" }]);
  });
});

describe("a skill's file", () => {
  const SKILL = ".agents/skills/review/SKILL.md";

  it("opens in place in a tab of its own kind, never by the file route, and comes back from the layout", async () => {
    const { tabs, workspace, deps, log } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.openSkill(SKILL);
    expect(workspace.focusedGroup().tabs).toMatchObject([{ kind: "skill", address: SKILL }]);
    expect(deps.loadFile).toHaveBeenCalledTimes(1);
    expect(log.at(-1)).toBe("mount skill");
    // Listed by its address, as no rooted path names it.
    expect(recentPaths(tabs)).toEqual([SKILL, "a.md"]);
    await vi.waitFor(() =>
      expect(vi.mocked(deps.saveGroups).mock.calls.at(-1)?.[0][0].tabs).toEqual([{ kind: "skill", path: SKILL }]),
    );

    const restored = await setup({
      layout: persisted([
        {
          tabs: [
            { kind: "skill", path: SKILL },
            { kind: "skill", path: ".agents/skills/review" },
            { kind: "skill", path: "notes/a.md" },
          ],
          activeTabIndex: 0,
        },
      ]),
    });
    await launch(restored.tabs);
    expect(restored.workspace.focusedGroup().tabs).toEqual([{ kind: "skill", address: SKILL }]);
  });

  it("focuses its tab already open rather than opening it twice, and goes Back to it", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openSkill(SKILL);
    await tabs.openEntry("a.md");
    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({ kind: "skill", address: SKILL });
    await tabs.openNew(GROUP);
    await tabs.openSkill(SKILL);
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["skill", "empty"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
  });

  // A version's Restore opens the file beside the version, which stays.
  it("opens in a new tab after the current one when asked, and in a blank tab's place", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openSkill(SKILL, "tab");
    expect(workspace.focusedGroup().tabs).toMatchObject([{ kind: "document", path: "a.md" }, { kind: "skill" }]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);

    await tabs.openNew(GROUP);
    await tabs.openSkill(".agents/skills/review/notes.md", "tab");
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["document", "skill", "skill"]);
  });

  // The change card opens an assistant's change to a skill by its path.
  it("opens in its own kind of tab when asked for by path, never by the file route", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntryBeside(SKILL);
    expect(workspace.focusedGroup().tabs).toMatchObject([
      { kind: "document", path: "a.md" },
      { kind: "skill", address: SKILL },
    ]);
    expect(deps.loadFile).toHaveBeenCalledTimes(1);
  });

  it("shows in one group at a time: a split leaves it, and an open from the other group focuses it", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openSkill(SKILL);
    await tabs.split();
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([{ kind: "empty" }]);
    await tabs.openSkill(SKILL);
    expect(workspace.focusedGroup()).toBe(left);
    expect(right.tabs).toEqual([{ kind: "empty" }]);
  });

  it("opens in the group beside when asked, and from there focuses its tab rather than opening it twice", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openSkill(SKILL, "side");
    const [left, right] = workspace.groups();
    expect(left.tabs).toMatchObject([{ kind: "document", path: "a.md" }]);
    expect(right.tabs).toMatchObject([{ kind: "skill", address: SKILL }]);
    expect(workspace.focusedGroup()).toBe(right);

    tabs.focusGroup(left.id);
    await tabs.openSkill(SKILL, "side");
    expect(workspace.groups()).toHaveLength(2);
    expect(right.tabs).toHaveLength(1);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("is a copy the change ask follows, read again when chosen over, and emptied when gone", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openSkill(SKILL);
    expect(tabs.openCopies()).toEqual([SKILL]);

    const tab = workspace.activeTab();
    if (tab.kind === "skill") tab.state = {} as never;
    log.length = 0;
    await tabs.reloadPath(SKILL);
    expect(workspace.activeTab()).toMatchObject({ kind: "skill", state: undefined });
    expect(log).toEqual(["mount skill"]);

    tabs.dropGone([SKILL]);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty", history: undefined }]);
  });

  it("follows its skill's rename by address, reading the file again, and its place in Back too", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openSkill(SKILL);
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openSkill(".agents/skills/review/notes.md");
    const tab = workspace.activeTab();
    if (tab.kind === "skill") tab.state = {} as never;

    // A space path never names a skill tab.
    expect(tabs.repath("agents", "elsewhere")).toBe(false);
    expect(tabs.repath(".agents/skills/review", ".agents/skills/critique")).toBe(true);
    expect(workspace.activeTab()).toEqual({
      kind: "skill",
      address: ".agents/skills/critique/notes.md",
      state: undefined,
    });
    log.length = 0;
    await tabs.followMove(".agents/skills/critique");
    expect(log.at(-1)).toBe("mount skill");

    await tabs.switchTo(GROUP, 0);
    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({ kind: "skill", address: ".agents/skills/critique/SKILL.md" });
  });

  it("empties when its skill is deleted, landing on no folder", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openSkill(SKILL);
    tabs.dropDeleted(".agents/skills/review");
    expect(workspace.focusedGroup().tabs.map((each) => each.kind)).toEqual(["document", "empty"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
  });
});

describe("a file in the trash", () => {
  it("opens in place in a tab of its own kind, reading nothing, and is never kept with the layout", async () => {
    const { tabs, workspace, deps, log } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.openTrashed("gone.md");
    expect(workspace.focusedGroup().tabs).toMatchObject([{ kind: "trash", name: "gone.md" }]);
    expect(deps.loadFile).toHaveBeenCalledTimes(1);
    expect(log.at(-1)).toBe("mount trash");
    expect(recentPaths(tabs)).toEqual(["a.md"]);
    expect(tabs.openCopies()).toEqual([]);
    await vi.waitFor(() =>
      expect(vi.mocked(deps.saveGroups).mock.calls.at(-1)?.[0][0].tabs).toEqual([{ kind: "empty" }]),
    );

    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "a.md" });
    await tabs.go("forward");
    expect(workspace.activeTab()).toMatchObject({ kind: "trash", name: "gone.md" });
    await tabs.openNew(GROUP);
    await tabs.openTrashed("gone.md");
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["trash", "empty"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
  });

  it("stays behind on a split, and opens in the other group too, having nothing to save", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openTrashed("gone.md");
    await tabs.split();
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([{ kind: "empty" }]);
    await tabs.openTrashed("gone.md");
    expect(workspace.focusedGroup()).toBe(right);
    expect(left.tabs).toMatchObject([{ kind: "trash", name: "gone.md" }]);
    expect(right.tabs).toMatchObject([{ kind: "trash", name: "gone.md" }]);
  });

  it("goes blank once the trash no longer lists it, and Back passes it by", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openTrashed("gone.md");
    await tabs.openEntry("b.md");
    await tabs.openNew(GROUP);
    await tabs.openTrashed("gone.md");

    tabs.trashListed(new Set(["gone.md", "other.md"]));
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["document", "trash"]);
    tabs.trashListed(new Set(["other.md"]));
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["document", "empty"]);

    await tabs.switchTo(GROUP, 0);
    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "a.md" });
  });

  it("follows its file out of the trash in place, as a note or a Table, keeping Back", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openTrashed("gone.md");
    await tabs.openNew(GROUP);
    await tabs.openTrashed("shots.table.html");

    tabs.movedOutOfTrash("gone.md", "restored/gone.md");
    expect(workspace.focusedGroup().tabs[0]).toMatchObject({ kind: "document", path: "restored/gone.md" });
    log.length = 0;
    tabs.movedOutOfTrash("shots.table.html", "shots.table.html");
    expect(workspace.activeTab()).toMatchObject({ kind: "table", path: "shots.table.html" });
    await vi.waitFor(() => expect(log).toContain("mount table shots.table.html"));

    await tabs.switchTo(GROUP, 0);
    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "restored/gone.md" });
    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "a.md" });
  });
});

describe("recentEntries", () => {
  const opened = (path: string, openedAt: number, type: RecentEntry["type"] = "file") => ({ path, type, openedAt });

  it("starts from the saved list, a page of a tab not shown keeping the time it was opened", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: 5_000 });
    onTestFinished(() => void vi.useRealTimers());
    const { tabs, deps } = await setup({
      layout: persisted(
        [
          {
            tabs: [{ kind: "document", path: "a.md" }, { kind: "empty" }, { kind: "image", path: "b.png" }],
            activeTabIndex: 2,
          },
        ],
        0,
        [opened("closed.md", 3_000), opened("b.png", 2_000), opened("a.md", 1_000)],
      ),
    });
    await launch(tabs);
    expect(tabs.recentEntries()).toEqual([opened("b.png", 5_000), opened("closed.md", 3_000), opened("a.md", 1_000)]);

    vi.setSystemTime(6_000);
    await tabs.openFolder("notes");
    await tabs.openEntry("a.md");
    const now = [
      opened("a.md", 6_000),
      opened("notes", 6_000, "directory"),
      opened("b.png", 5_000),
      opened("closed.md", 3_000),
    ];
    expect(tabs.recentEntries()).toEqual(now);
    await vi.waitFor(() => expect(vi.mocked(deps.saveGroups).mock.lastCall?.[2]).toEqual(now));
  });

  it("follows a move and drops a delete, saving either with no tab open there", async () => {
    const { tabs, deps } = await setup({
      layout: persisted([], 0, [
        opened("notes/a.md", 4),
        opened("notes", 3, "directory"),
        opened("ideas/a.md", 2),
        opened("b.md", 1),
      ]),
    });
    await launch(tabs);
    // Onto a page already listed: the two are one page now, opened when the
    // later of them was.
    tabs.repath("notes", "ideas");
    const moved = [opened("ideas/a.md", 4), opened("ideas", 3, "directory"), opened("b.md", 1)];
    expect(tabs.recentEntries()).toEqual(moved);
    await vi.waitFor(() => expect(vi.mocked(deps.saveGroups).mock.lastCall?.[2]).toEqual(moved));

    tabs.dropDeleted("ideas");
    expect(tabs.recentEntries()).toEqual([opened("b.md", 1)]);
    await vi.waitFor(() => expect(vi.mocked(deps.saveGroups).mock.lastCall?.[2]).toEqual([opened("b.md", 1)]));

    tabs.dropGone(["b.md"]);
    expect(tabs.recentEntries()).toEqual([]);
    await vi.waitFor(() => expect(vi.mocked(deps.saveGroups).mock.lastCall?.[2]).toEqual([]));
  });

  it("keeps the fifty opened last", async () => {
    const { tabs } = await setup({
      layout: persisted(
        [],
        0,
        Array.from({ length: 50 }, (_, index) => opened(`${index}.md`, 100 - index)),
      ),
    });
    await launch(tabs);
    await tabs.openEntry("new.md");
    expect(recentPaths(tabs)).toHaveLength(50);
    expect(recentPaths(tabs)[0]).toBe("new.md");
    expect(recentPaths(tabs).at(-1)).toBe("48.md");
  });
});

describe("openAppletCode", () => {
  it("converts the tab already showing the applet instead of opening it a second time", async () => {
    const applet = { kind: "applet", path: "tools/a.applet.html", source: "<html></html>" } as unknown as FileResponse;
    const { tabs, workspace } = await setup({ loadFile: vi.fn(async () => applet) });
    await tabs.openEntry("tools/a.applet.html");
    await tabs.openNew(GROUP);
    await tabs.openAppletCode("tools/a.applet.html");
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "applet-source", path: "tools/a.applet.html" },
      { kind: "empty" },
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
  });

  it("leaving Source mode writes the code's queued edit before the running view reads the file", async () => {
    const applet = { kind: "applet", path: "tool.applet.html", revision: "rev-1" } as unknown as FileResponse;
    const { tabs, workspace, log } = await setup({
      loadFile: vi.fn(async () => {
        log.push("load");
        return applet;
      }),
    });
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    log.length = 0;

    await tabs.runApplet("tool.applet.html");
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(log.indexOf("flush")).toBeLessThan(log.indexOf("load"));
    expect(log.at(-1)).toBe("mount applet tool.applet.html");
  });
});

describe("an open's view", () => {
  it("opens an Applet asked for as code straight into Source mode, fetched once", async () => {
    const applet = { kind: "applet", path: "tool.applet.html", revision: "rev-1" } as unknown as FileResponse;
    const { tabs, workspace, deps } = await setup({ loadFile: vi.fn(async () => applet) });
    await tabs.openEntry("tool.applet.html", { view: "code" });
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(deps.loadFile).toHaveBeenCalledTimes(1);
    expect(deps.mount).toHaveBeenCalledTimes(1);
  });

  it("opens a file whose kind has no such view as it would have", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md", { view: "code" });
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
  });
});

describe("openEntry", () => {
  it("starts the canvas pane's format import while the file is still on its way", async () => {
    const { tabs, deps } = await setup();
    const format = await import("../../../web/core/canvasFormat.ts");
    const load = vi.spyOn(format, "loadCanvasFormat");
    onTestFinished(() => load.mockRestore());
    await tabs.openEntry("notes/a.md");
    expect(load).not.toHaveBeenCalled();

    const path = "poster.canvas.html";
    const file: FileResponse = {
      kind: "canvas",
      path,
      revision: "rev-1",
      content: "",
      images: {},
      fonts: {},
      luts: {},
      models: {},
    };
    const read = Promise.withResolvers<FileResponse>();
    vi.mocked(deps.loadFile).mockReturnValueOnce(read.promise);
    const opening = tabs.openEntry(path);
    await vi.waitFor(() => expect(deps.loadFile).toHaveBeenCalledWith(path));
    expect(load).toHaveBeenCalledOnce();
    const shared = format.loadCanvasFormat();
    expect(load.mock.results[0].value).toBe(shared);
    read.resolve(file);
    await Promise.all([opening, shared]);
    expect(deps.mount).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ kind: "canvas", path }),
      file,
    );
  });

  it("opens a Flow that waits for review on its pane's own notice, and says why any other file won't open", async () => {
    const { tabs, deps, workspace } = await setup();
    const { ApiError } = await import("../../../web/core/apiClient.ts");
    vi.mocked(deps.loadFile).mockRejectedValue(new ApiError("Review this file", 409));
    await tabs.openEntry("Log.flow.html");
    expect(workspace.activeTab()).toMatchObject({ kind: "flow", path: "Log.flow.html" });
    expect(deps.mount).toHaveBeenLastCalledWith(expect.anything(), workspace.activeTab(), undefined);
    expect(deps.notify).not.toHaveBeenCalled();

    await tabs.openEntry("Shots.table.html");
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith("Review this file");
    vi.mocked(deps.loadFile).mockRejectedValue(new ApiError("Not found", 404));
    await tabs.openEntry("Gone.flow.html");
    expect(deps.notify).toHaveBeenLastCalledWith(GONE);
    expect(workspace.activeTab()).toMatchObject({ path: "Log.flow.html" });
  });

  it("adopts the model, announces before mounting, and hands the pane the fetched file", async () => {
    const { tabs, deps, workspace, log } = await setup();
    await tabs.openEntry("notes/a.md");
    expect(workspace.activeTab()).toEqual({ kind: "document", path: "notes/a.md", documentType: "note" });
    expect(log).toEqual(["flush", "adopt notes/a.md", "activate document", "strip", "mount document notes/a.md"]);
    expect(deps.mount).toHaveBeenCalledWith(workspace.focusedGroup(), workspace.activeTab(), noteFile("notes/a.md"));
  });

  it("routes an image path to the image pane with no file fetch", async () => {
    const { tabs, deps, log } = await setup();
    await tabs.openEntry("pic.png");
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(log).toEqual(["flush", "activate image", "strip", "mount image pic.png"]);
  });

  it("routes a PDF path to the PDF pane with no file fetch", async () => {
    const { tabs, deps, log } = await setup();
    await tabs.openEntry("refs/paper.PDF");
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(log).toEqual(["flush", "activate pdf", "strip", "mount pdf refs/paper.PDF"]);
  });

  it("discards an open whose fetch resolves after a newer one started", async () => {
    let resolveSlow: (file: FileResponse) => void = () => {};
    const { tabs, deps, workspace } = await setup({
      loadFile: vi.fn(
        (path: string): Promise<FileResponse> =>
          path === "slow.md" ? new Promise((resolve) => (resolveSlow = resolve)) : Promise.resolve(noteFile(path)),
      ),
    });
    const slow = tabs.openEntry("slow.md");
    await tabs.openEntry("fast.md");
    resolveSlow(noteFile("slow.md"));
    await slow;
    expect(workspace.activeTab()).toEqual({ kind: "document", path: "fast.md", documentType: "note" });
    expect(deps.mount).toHaveBeenCalledTimes(1);
    expect(deps.documents.adopt).toHaveBeenCalledTimes(1);
  });

  it("reports a failed open instead of letting the rejection escape", async () => {
    const { tabs, deps } = await setup({
      mount: vi.fn(async () => {
        throw new Error("disk on fire");
      }),
    });
    await expect(tabs.openEntry("a.md")).resolves.toBeUndefined();
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith("disk on fire");
  });

  it("says so when the server's word for a file is another kind than its name's", async () => {
    const { tabs, deps, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("Shots.table.html"); // served as a note
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith("Couldn't open “Shots”.");
    expect(workspace.activeTab()).toMatchObject({ kind: "document", path: "a.md" });
  });
});

describe("one tab per file", () => {
  // Two tabs: `a.md` in the first, and a blank one active beside it.
  async function withOpenFile() {
    const context = await setup();
    await context.tabs.openEntry("a.md");
    await context.tabs.openNew(GROUP);
    context.log.length = 0;
    vi.mocked(context.deps.loadFile).mockClear();
    return context;
  }

  it("focuses the tab already holding the file, even from a blank tab, and leaves the blank tab", async () => {
    const { tabs, deps, workspace, log } = await withOpenFile();
    await tabs.openEntry("a.md");
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "document", path: "a.md", documentType: "note" },
      { kind: "empty" },
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(log).toEqual(["flush", "activate document", "strip", "mount document a.md"]);
  });

  it("counts a different view of the same file as the same file", async () => {
    const { tabs, deps, workspace } = await setup({
      loadFile: vi.fn(
        async (path: string): Promise<FileResponse> =>
          ({ kind: "applet", path, revision: "rev-1", source: "", html: "" }) as unknown as FileResponse,
      ),
    });
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    await tabs.openNew(GROUP);
    vi.mocked(deps.loadFile).mockClear();

    await tabs.openEntry("tool.applet.html");
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
    expect(workspace.activeTab().kind).toBe("applet-source");
    expect(deps.loadFile).not.toHaveBeenCalled();
  });

  it("re-opening the active tab's own file does nothing", async () => {
    const { tabs, deps, log } = await setup();
    await tabs.openEntry("a.md");
    log.length = 0;
    vi.mocked(deps.loadFile).mockClear();
    await tabs.openEntry("a.md");
    expect(log).toEqual([]);
    expect(deps.loadFile).not.toHaveBeenCalled();
  });
});

// A version History kept of a file: read against the file, so beside it.
describe("a version", () => {
  const kept = (id: string): HistoryVersion => ({ id, time: 1, source: "edit" });
  const shown = (tabs: readonly Tab[]) =>
    tabs.map((tab) => (tab.kind === "version" ? `${tab.path}@${tab.version.id}` : tab.kind));

  it("opens beside the current tab, one tab per version, reading no file", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openEntry("a.md");
    vi.mocked(deps.loadFile).mockClear();

    await tabs.openEntry("a.md", { version: kept("v1") });
    await tabs.switchTo(GROUP, 0);
    await tabs.openEntry("a.md", { version: kept("v1") });
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["document", "a.md@v1"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);

    await tabs.openEntry("a.md", { version: kept("v2") });
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["document", "a.md@v1", "a.md@v2"]);
    expect(deps.loadFile).not.toHaveBeenCalled();
  });

  it("is never its file's tab: the file opens beside it, as Restore opens it", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md", { version: kept("v1") });
    await tabs.openEntryBeside("a.md");
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["a.md@v1", "document"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
  });

  it("is left out of the saved layout", async () => {
    const { tabs, deps } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.openEntry("a.md", { version: kept("v1") });
    expect(deps.saveGroups).toHaveBeenLastCalledWith(
      [
        {
          tabs: [{ kind: "document", path: "a.md" }, { kind: "empty" }],
          activeTabIndex: 1,
          readingView: false,
          sourceMode: false,
        },
      ],
      0,
      expect.any(Array),
    );
  });

  it("stays open when its file is deleted, and follows it when it moves", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("a.md", { version: kept("v1") });
    tabs.repath("a.md", "b.md");
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["document", "b.md@v1"]);

    tabs.dropDeleted("b.md");
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["empty", "b.md@v1"]);
  });
});

// An assistant's change, carried on its tab as a version is.
describe("an assistant's change", () => {
  const change = (path: string): ChangeView => ({
    path,
    before: "",
    after: "",
    creates: true,
    proposed: true,
    look: () => ({ who: "", when: "", actions: [] }),
    watch: () => () => undefined,
  });
  const shown = (tabs: readonly Tab[]) => tabs.map((tab) => (tab.kind === "proposal" ? `${tab.path}*` : tab.kind));

  it("opens beside the current tab, one tab per change, its file opening beside it", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openEntry("a.md");
    vi.mocked(deps.loadFile).mockClear();
    const mara = change("cast/Mara.md");

    await tabs.openProposal(mara);
    await tabs.switchTo(GROUP, 0);
    await tabs.openProposal(mara);
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["document", "cast/Mara.md*"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
    expect(deps.loadFile).not.toHaveBeenCalled();

    await tabs.openEntryBeside("cast/Mara.md");
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["document", "cast/Mara.md*", "document"]);
  });

  it("is left out of the saved layout, and stays open when its file is deleted", async () => {
    const { tabs, workspace, deps } = await setup();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.openProposal(change("a.md"));
    expect(vi.mocked(deps.saveGroups).mock.lastCall?.[0][0].tabs).toEqual([
      { kind: "document", path: "a.md" },
      { kind: "empty" },
    ]);
    tabs.dropDeleted("a.md");
    expect(shown(workspace.focusedGroup().tabs)).toEqual(["empty", "a.md*"]);
  });
});

// A gallery keeps its tab: what it opens goes in a new one right after it.
describe("openEntryBeside", () => {
  it("opens the file in a new tab after the current one, leaving it as it was", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openFolder("stills");
    await tabs.openNew(GROUP);
    await tabs.switchTo(GROUP, 0);
    await tabs.openEntryBeside("stills/a.png");
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "gallery", path: "stills" },
      { kind: "image", path: "stills/a.png" },
      { kind: "empty" },
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);

    await tabs.switchTo(GROUP, 0);
    await tabs.openEntryBeside("notes.md");
    expect(workspace.focusedGroup().tabs.map((tab) => tab.kind)).toEqual(["gallery", "document", "image", "empty"]);
    expect(deps.documents.release).not.toHaveBeenCalled();
  });

  it("focuses a file already open rather than opening it twice", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openFolder("stills");
    await tabs.openEntryBeside("stills/a.png");
    await tabs.switchTo(GROUP, 0);
    await tabs.openEntryBeside("stills/a.png");
    expect(workspace.focusedGroup().tabs).toHaveLength(2);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
  });

  it("replaces a blank current tab rather than keeping it beside the file", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntryBeside("b.md");
    expect(workspace.focusedGroup().tabs.map((tab) => ("path" in tab ? tab.path : tab.kind))).toEqual(["a.md", "b.md"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
  });
});

// A folder shows as a gallery, in one tab however it is asked for.
describe("openFolder", () => {
  it("opens a gallery in place of the current tab, as a step Back returns from", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openEntry("a.md");
    log.length = 0;
    await tabs.openFolder("lib:footage/day 1");
    expect(workspace.focusedGroup().tabs).toMatchObject([{ kind: "gallery", path: "lib:footage/day 1" }]);
    expect(log).toEqual(["flush", "release a.md", "activate gallery", "strip", "mount gallery lib:footage/day 1"]);
    expect(tabs.canGo("back")).toBe(true);
  });

  it("opens beside the current tab when asked, leaving it as it was", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openFolder("notes", "tab");
    expect(workspace.focusedGroup().tabs).toMatchObject([
      { kind: "document", path: "a.md" },
      { kind: "gallery", path: "notes" },
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
    expect(deps.documents.release).not.toHaveBeenCalled();
  });

  it("focuses a tab already showing the folder, rather than opening another", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openFolder("notes");
    await tabs.openNew(GROUP);
    log.length = 0;
    await tabs.openFolder("notes", "tab");
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "notes" }, { kind: "empty" }]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
    expect(log).toEqual(["flush", "activate gallery", "strip", "mount gallery notes"]);
  });

  it("restores a saved corkboard tab as its folder's gallery", async () => {
    const { tabs, workspace } = await setup({
      layout: persisted([{ tabs: [{ kind: "corkboard", path: "scenes" }], activeTabIndex: 0 }]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "scenes" }]);
  });

  // The space's own root is the one folder whose path is empty.
  it("restores a gallery of the space's root", async () => {
    const { tabs, workspace } = await setup({
      layout: persisted([{ tabs: [{ kind: "gallery", path: "" }], activeTabIndex: 0 }]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "" }]);
  });
});

describe("openSpacePath", () => {
  it("reports a path the tree can't reveal and opens nothing", async () => {
    const { tabs, deps } = await setup({ revealInTree: vi.fn(() => false) });
    await tabs.openSpacePath("missing/x.md");
    expect(deps.notify).toHaveBeenCalledWith("File not found: missing/x.md");
    expect(deps.mount).not.toHaveBeenCalled();
  });

  it("skips the tree for a file under another root", async () => {
    const { tabs, deps } = await setup();
    await tabs.openSpacePath("lib:abc/x.md");
    expect(deps.revealInTree).not.toHaveBeenCalled();
    expect(deps.mount).toHaveBeenCalledTimes(1);
  });

  // A link writes a folder with its `/`, and opening one shows its gallery.
  it("opens a path ending in `/` as its folder's gallery, the root's and a library's included", async () => {
    const { tabs, workspace } = await setup();
    await launch(tabs);
    await tabs.openSpacePath("projects/a/");
    expect(workspace.focusedGroup().tabs.at(-1)).toMatchObject({ kind: "gallery", path: "projects/a" });
    await tabs.openSpacePath("lib:abc/stills/");
    expect(workspace.focusedGroup().tabs.at(-1)).toMatchObject({ kind: "gallery", path: "lib:abc/stills" });
    await tabs.openSpacePath("/");
    expect(workspace.focusedGroup().tabs.at(-1)).toMatchObject({ kind: "gallery", path: "" });
  });

  // A Pragma link opens its entry beside what the group shows, as Open in new
  // tab does, and a file it names that isn't there is reported the same way.
  it("opens beside the current tab when asked, a folder's gallery too", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openFolder("stills");
    await tabs.openSpacePath("notes.md", { place: "tab" });
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "gallery", path: "stills" },
      { kind: "document", documentType: "note", path: "notes.md" },
    ]);
    await tabs.switchTo(GROUP, 0);
    await tabs.openSpacePath("projects/a/", { place: "tab" });
    expect(workspace.focusedGroup().tabs.map((tab) => ("path" in tab ? tab.path : tab.kind))).toEqual([
      "stills",
      "projects/a",
      "notes.md",
    ]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
  });

  // While every type isn't shown, a file of no kind is in no tree.
  it("opens a file of no kind the tree doesn't draw where such a file goes", async () => {
    const { tabs, deps } = await setup({ revealInTree: vi.fn(() => false) });
    await tabs.openSpacePath("data/budget.csv");
    expect(deps.notify).not.toHaveBeenCalled();
    expect(deps.openElsewhere).toHaveBeenCalledWith("data/budget.csv", undefined);
  });
});

describe("a switch while a save is under way", () => {
  // A note, a second note, a photo and a Flow, all already opened once, and
  // saves that land only when `land` is called.
  async function saving() {
    let land: () => void = () => {};
    const saved = new Promise<void>((resolve) => (land = resolve));
    const { tabs, workspace, log } = await setup({ flush: vi.fn(() => saved) });
    const group = workspace.focusedGroup();
    group.tabs = [
      { kind: "document", path: "a.md", documentType: "note" },
      { kind: "document", path: "b.md", documentType: "note" },
      { kind: "image", path: "photo.png" },
      { kind: "flow", path: "f.flow.html" },
      { kind: "document", path: "later.md", documentType: "note", deferred: true },
    ];
    return { tabs, group, log, land };
  }

  it("shows a document already read, or a picture, without waiting for the save", async () => {
    const { tabs, group, log } = await saving();
    await tabs.switchTo(GROUP, 1);
    expect(log.at(-1)).toBe("mount document b.md");
    await tabs.switchTo(GROUP, 2);
    expect(log.at(-1)).toBe("mount image photo.png");
    expect(group.activeTabIndex).toBe(2);
  });

  it.each([
    ["a Flow", 3, "mount flow f.flow.html"],
    ["a document not read yet", 4, "mount document later.md"],
  ])("waits to open %s, which reads the server", async (_name, index, mounted) => {
    const { tabs, group, log, land } = await saving();
    const switching = tabs.switchTo(GROUP, index);
    await Promise.resolve();
    expect(group.activeTabIndex).toBe(0);
    expect(log).toEqual([]);
    land();
    await switching;
    expect(group.activeTabIndex).toBe(index);
    expect(log.at(-1)).toBe(mounted);
  });

  it("never lands a switch that waited over a later one that didn't", async () => {
    const { tabs, group, log, land } = await saving();
    const waiting = tabs.switchTo(GROUP, 3);
    await tabs.switchTo(GROUP, 1);
    land();
    await waiting;
    expect(group.activeTabIndex).toBe(1);
    expect(log.at(-1)).toBe("mount document b.md");
  });

  it("lands the latest of two switches that both waited", async () => {
    const { tabs, group, land } = await saving();
    const switches = [tabs.switchTo(GROUP, 3), tabs.switchTo(GROUP, 4)];
    land();
    await Promise.all(switches);
    expect(group.activeTabIndex).toBe(4);
  });
});

describe("close", () => {
  it("replaces the last tab with an empty one and mounts it", async () => {
    const { tabs, workspace, log } = await setup();
    await tabs.openEntry("a.md");
    log.length = 0;
    await tabs.close(GROUP, 0);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }]);
    expect(log).toEqual(["flush", "release a.md", "activate empty", "strip", "mount empty"]);
  });

  it("closing an inactive tab keeps the active pane and shifts the index", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "image", path: "a.png" },
      { kind: "image", path: "b.png" },
      { kind: "image", path: "c.png" },
    ];
    workspace.focusedGroup().activeTabIndex = 2;
    await tabs.close(GROUP, 0);
    expect(workspace.focusedGroup().tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.png", "c.png"]);
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
    expect(log).toEqual(["flush", "strip"]);
  });

  describe("the tab shown next", () => {
    // Three tabs brought back at launch, the first of them showing.
    async function launched(activeTabIndex = 0) {
      const paths = ["a.png", "b.png", "c.png"];
      const context = await setup({
        layout: persisted([{ tabs: paths.map((path) => ({ kind: "image", path })), activeTabIndex }]),
      });
      await launch(context.tabs);
      const group = context.workspace.focusedGroup();
      const showing = () => tabPath(context.workspace.activeTab());
      const closeShown = () => context.tabs.close(GROUP, group.activeTabIndex);
      return { ...context, group, showing, closeShown };
    }

    it("is the one a new tab was opened from, beside it or at the end", async () => {
      const { tabs, group, showing, closeShown } = await launched();
      await tabs.openEntryBeside("x.md");
      expect(group.activeTabIndex).toBe(1);
      await closeShown();
      expect(showing()).toBe("a.png");

      await tabs.openNew(GROUP);
      expect(group.activeTabIndex).toBe(3);
      await closeShown();
      expect(showing()).toBe("a.png");
    });

    it("goes back one tab at a time", async () => {
      const { tabs, showing, closeShown } = await launched();
      await tabs.switchTo(GROUP, 2);
      await tabs.openEntryBeside("x.md");
      await tabs.openEntryBeside("y.md");
      const shown: (string | undefined)[] = [];
      for (let closes = 0; closes < 3; closes++) {
        await closeShown();
        shown.push(showing());
      }
      expect(shown).toEqual(["x.md", "c.png", "a.png"]);
    });

    it("is the one that takes its place when no other has been shown since launch", async () => {
      const { showing, closeShown } = await launched(1);
      await closeShown();
      expect(showing()).toBe("c.png");
    });

    it("is the same tab after another file opened in it, or its file was renamed", async () => {
      const { tabs, showing, closeShown } = await launched();
      await tabs.openEntry("d.md");
      await tabs.switchTo(GROUP, 2);
      tabs.repath("d.md", "e.md");
      await closeShown();
      expect(showing()).toBe("e.md");
    });

    it("is the same tab after it was dragged, or a tab before it closed", async () => {
      const { tabs, group, showing, closeShown } = await launched();
      await tabs.switchTo(GROUP, 1);
      await tabs.switchTo(GROUP, 2);
      tabs.reorder(GROUP, 1, 0);
      expect(group.tabs.map(tabPath)).toEqual(["b.png", "a.png", "c.png"]);
      await closeShown();
      expect(showing()).toBe("b.png");

      await tabs.openNew(GROUP);
      await tabs.switchTo(GROUP, 1);
      await tabs.switchTo(GROUP, 2);
      await tabs.close(GROUP, 0);
      await closeShown();
      expect(showing()).toBe("a.png");
    });
  });
});

describe("dropGone", () => {
  it("empties every affected tab, releases documents, and re-renders only if the active one went", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "document", path: "a.md", documentType: "note" },
      { kind: "image", path: "keep.png" },
      { kind: "gallery", path: "dir" },
    ];
    workspace.focusedGroup().activeTabIndex = 1;
    tabs.dropGone(["a.md", "dir"]);
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "empty" },
      { kind: "image", path: "keep.png" },
      { kind: "empty" },
    ]);
    expect(log).toEqual(["release a.md", "strip"]);

    log.length = 0;
    tabs.dropGone(["keep.png"]);
    await Promise.resolve();
    expect(log).toEqual(["activate empty", "strip", "mount empty"]);
  });
});

describe("openCopies", () => {
  it("names every document's file, and only the active one of a pane that keeps its own copy", async () => {
    const { tabs, workspace } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "document", path: "a.md", documentType: "note" },
      { kind: "table", path: "background.table.html" },
      { kind: "image", path: "still.png" },
      { kind: "flow", path: "shown.flow.html" },
      { kind: "document", path: "a.md", documentType: "note" },
      { kind: "applet", path: "running.applet.html" },
    ];
    workspace.focusedGroup().activeTabIndex = 3;
    expect(tabs.openCopies()).toEqual(["a.md", "shown.flow.html"]);

    workspace.focusedGroup().activeTabIndex = 2;
    expect(tabs.openCopies()).toEqual(["a.md"]);

    workspace.focusedGroup().activeTabIndex = 5;
    expect(tabs.openCopies()).toEqual(["a.md", "running.applet.html"]);
  });
});

// A flow, table or applet saves to the path its pane was opened at, so
// after a rename that pane has to read the file again at the new one.
describe("followMove", () => {
  it("re-mounts a tab whose pane keeps its own copy of the file", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [{ kind: "flow", path: "renamed.flow.html" }];
    workspace.focusedGroup().activeTabIndex = 0;
    await tabs.followMove("renamed.flow.html");
    expect(log).toEqual(["activate flow", "strip", "mount flow renamed.flow.html"]);
  });

  it("leaves a document mounted, since its model was re-keyed in place", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [{ kind: "document", path: "renamed.md", documentType: "note" }];
    workspace.focusedGroup().activeTabIndex = 0;
    await tabs.followMove("renamed.md");
    expect(log).toEqual([]);
  });
});

describe("dropDeleted", () => {
  it("empties every tab under the entry, releases their documents, and lands the active one on the parent's gallery", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "document", path: "dir/a.md", documentType: "note" },
      { kind: "image", path: "keep.png" },
      { kind: "document", path: "dir/sub/b.md", documentType: "note" },
      // A sibling that merely shares the prefix is not inside the folder.
      { kind: "document", path: "dir2/c.md", documentType: "note" },
    ];
    workspace.focusedGroup().activeTabIndex = 0;
    tabs.dropDeleted("dir");

    await vi.waitFor(() =>
      expect(workspace.focusedGroup().tabs).toEqual([
        { kind: "gallery", path: "" },
        { kind: "image", path: "keep.png" },
        { kind: "empty" },
        { kind: "document", path: "dir2/c.md", documentType: "note" },
      ]),
    );
    expect(log).toContain("release dir/a.md");
    expect(log).toContain("release dir/sub/b.md");
    expect(log).not.toContain("release dir2/c.md");
  });

  it("lands on the parent folder's gallery", async () => {
    const { tabs, workspace } = await setup();
    workspace.focusedGroup().tabs = [{ kind: "table", path: "notes/one.table.html" }];
    workspace.focusedGroup().activeTabIndex = 0;
    tabs.dropDeleted("notes/one.table.html");
    await vi.waitFor(() => expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "notes" }]));
  });

  it("focuses a tab already showing the parent", async () => {
    const { tabs, workspace } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "gallery", path: "scenes" },
      { kind: "document", path: "scenes/a.md", documentType: "note" },
    ];
    workspace.focusedGroup().activeTabIndex = 1;
    tabs.dropDeleted("scenes/a.md");
    await vi.waitFor(() => expect(workspace.focusedGroup().activeTabIndex).toBe(0));
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "scenes" }, { kind: "empty" }]);
  });

  it("only re-lists when the active tab was not affected", async () => {
    const { tabs, workspace, log } = await setup();
    workspace.focusedGroup().tabs = [
      { kind: "image", path: "keep.png" },
      { kind: "document", path: "gone.md", documentType: "note" },
    ];
    workspace.focusedGroup().activeTabIndex = 0;
    tabs.dropDeleted("gone.md");
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "image", path: "keep.png" }, { kind: "empty" }]);
    expect(log).toEqual(["release gone.md", "strip"]);
  });

  it("lands under a library on the parent's gallery", async () => {
    const { tabs, workspace } = await setup();
    workspace.focusedGroup().tabs = [{ kind: "document", path: "lib:takes/batch/notes.md", documentType: "note" }];
    workspace.focusedGroup().activeTabIndex = 0;
    tabs.dropDeleted("lib:takes/batch");
    await vi.waitFor(() => expect(workspace.focusedGroup().tabs).toEqual([{ kind: "gallery", path: "lib:takes" }]));
  });
});

describe("a file that can't be read for now", () => {
  const unreachable = () => new TypeError("Failed to fetch"); // what the browser throws when nothing answers
  const failure = (name: string, message = "Pragma isn't answering.") => ({
    title: `Couldn't open “${name}”. Trying again…`,
    message,
  });
  const place = { line: 12, caret: { line: 14, column: 3 } };
  const left = persisted([
    {
      tabs: [
        { kind: "document", path: "a.md", place },
        { kind: "document", path: "b.md" },
        { kind: "pdf", path: "c.pdf" },
      ],
      activeTabIndex: 0,
    },
  ]);

  // Reads fail with what `failing` holds for the path, for as long as it does.
  async function setupFailing(
    failing: Record<string, () => Error | Promise<Error>>,
    overrides: Partial<TabsDeps> = {},
  ) {
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    const loadFile = vi.fn(async (path: string): Promise<FileResponse> => {
      const why = failing[path];
      if (why) throw await why();
      return servedFile(path);
    });
    const loadSkillFile = vi.fn(async (address: string) => {
      const why = failing[address];
      if (why) throw await why();
    });
    const context = await setup({ loadFile, loadSkillFile, layout: left, ...overrides });
    return { ...context, group: context.workspace.focusedGroup(), failing, loadFile, loadSkillFile };
  }

  it("keeps its tab at launch, with its place, and says why in the pane's place", async () => {
    const { tabs, deps, group, log } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    expect(group.tabs).toEqual([
      { kind: "document", path: "a.md", documentType: "note", deferred: true, place },
      { kind: "document", path: "b.md", documentType: "note", deferred: true },
      { kind: "pdf", path: "c.pdf" },
    ]);
    expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("a"));
    // The rest of the window follows the tab before its pane goes, as in an open.
    expect(log).toEqual(["strip", "strip", "activate document", "strip", "failed: Couldn't open “a”. Trying again…"]);
    expect(deps.notify).not.toHaveBeenCalled();
    expect(deps.mount).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(0);
    expect(deps.saveGroups).toHaveBeenLastCalledWith(
      [{ ...left.groups[0], readingView: false, sourceMode: false }],
      0,
      expect.any(Array),
    );
  });

  it("is read again, a little later each time, and shows where it was left once it comes", async () => {
    const { tabs, deps, group, failing, loadFile, log } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    const start = Date.now();
    const tries: number[] = [];
    loadFile.mockImplementation(async (path) => {
      tries.push(Date.now() - start);
      if (failing[path]) throw await failing[path]();
      return noteFile(path);
    });
    await vi.advanceTimersByTimeAsync(80_000);
    expect(tries).toEqual([1_000, 3_000, 8_000, 18_000, 48_000, 78_000]);
    expect(deps.mount).not.toHaveBeenCalled();

    delete failing["a.md"];
    log.length = 0;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(group.tabs[0]).toEqual({ kind: "document", path: "a.md", documentType: "note", place });
    // What follows the open document reads the model, so it hears of the tab again.
    expect(log).toEqual(["adopt a.md", "activate document", "strip", "mount document a.md"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tries).toHaveLength(7);
  });

  it("gives the server's own words, as they are at each try", async () => {
    const { tabs, deps, group, failing } = await setupFailing({
      "a.md": () => refusal("This library's folder can't be reached right now.", 503),
    });
    await launch(tabs);
    expect(deps.showReadFailure).toHaveBeenLastCalledWith(
      group,
      failure("a", "This library's folder can't be reached right now."),
    );
    failing["a.md"] = unreachable;
    await vi.advanceTimersByTimeAsync(1_000);
    expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("a"));
  });

  it("keeps the tab the user switched to, with no alert, and reads it at once on another click", async () => {
    const { tabs, deps, group, failing } = await setupFailing({ "b.md": unreachable });
    await launch(tabs);
    await tabs.switchTo(GROUP, 1);
    expect(group.activeTabIndex).toBe(1);
    expect(group.tabs[1]).toEqual({ kind: "document", path: "b.md", documentType: "note", deferred: true });
    expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("b"));
    expect(deps.notify).not.toHaveBeenCalled();

    delete failing["b.md"];
    await tabs.switchTo(GROUP, 1);
    expect(group.tabs[1]).toEqual({ kind: "document", path: "b.md", documentType: "note" });
    expect(deps.mount).toHaveBeenLastCalledWith(group, group.tabs[1], noteFile("b.md"));
    expect(vi.getTimerCount()).toBe(0);
  });

  it("empties the tab, with no alert, once a try finds the file gone", async () => {
    const { tabs, deps, group, failing } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    failing["a.md"] = () => refusal("Not found", 404);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(group.tabs[0]).toEqual({ kind: "empty" });
    expect(deps.mount).toHaveBeenCalledExactlyOnceWith(group, { kind: "empty" });
    expect(deps.notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is left alone once the group shows something else, and read again when shown again", async () => {
    const { tabs, deps, group, loadFile } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    await tabs.switchTo(GROUP, 2);
    loadFile.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(loadFile).not.toHaveBeenCalled();
    expect(group.tabs[0]).toMatchObject({ path: "a.md", deferred: true });

    await tabs.switchTo(GROUP, 0);
    expect(deps.showReadFailure).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(loadFile).toHaveBeenCalledTimes(2);
  });

  it("never cancels an open still loading, nor lands over it", async () => {
    const answers: (() => void)[] = [];
    const { tabs, group, loadFile, log } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    loadFile.mockImplementation((path) => new Promise((resolve) => answers.push(() => resolve(noteFile(path)))));
    const opening = tabs.openEntry("new.md");
    await vi.advanceTimersByTimeAsync(1_000); // a try starts while the open loads
    expect(loadFile.mock.calls).toEqual([["a.md"], ["new.md"], ["a.md"]]);
    const [open, again] = answers;
    open();
    await opening;
    again();
    await vi.advanceTimersByTimeAsync(0);
    expect(group.tabs[0]).toMatchObject({ kind: "document", path: "new.md" });
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount document new.md"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("never lands under another tab whose own file is still loading", async () => {
    let arrive = () => {};
    const { tabs, deps, group, loadFile } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    loadFile.mockImplementation(async (path) => {
      if (path === "b.md") await new Promise<void>((resolve) => (arrive = resolve));
      return noteFile(path);
    });
    const switching = tabs.switchTo(GROUP, 1);
    await vi.advanceTimersByTimeAsync(1_000); // a try finds a.md, with b.md the tab shown
    expect(loadFile.mock.calls).toEqual([["a.md"], ["b.md"], ["a.md"]]);
    expect(group.tabs[0]).toMatchObject({ path: "a.md", deferred: true });
    expect(deps.mount).not.toHaveBeenCalled();
    arrive();
    await switching;
    expect(deps.mount).toHaveBeenCalledExactlyOnceWith(group, group.tabs[1], noteFile("b.md"));
  });

  it("keeps to one run of tries when the tab is clicked while one is under way", async () => {
    let fail = () => {};
    const { tabs, group, failing, loadFile } = await setupFailing({ "a.md": unreachable });
    await launch(tabs);
    failing["a.md"] = () => new Promise((resolve) => (fail = () => resolve(unreachable())));
    await vi.advanceTimersByTimeAsync(1_000); // a try starts, and waits
    failing["a.md"] = unreachable;
    await tabs.switchTo(GROUP, 0);
    fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(loadFile).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(1);
    expect(group.tabs[0]).toMatchObject({ path: "a.md", deferred: true });
  });

  it("leaves the recent pages in the order the user opened them", async () => {
    const { tabs, failing } = await setupFailing(
      { "a.md": unreachable },
      {
        layout: persisted(
          [
            { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 },
            { tabs: [{ kind: "document", path: "b.md" }], activeTabIndex: 0 },
          ],
          1,
        ),
      },
    );
    await launch(tabs);
    await tabs.openEntry("c.md");
    delete failing["a.md"];
    await vi.advanceTimersByTimeAsync(1_000);
    expect(tabs.activeDocument(GROUP)).toBeUndefined(); // the fake service holds no model
    expect(recentPaths(tabs)).toEqual(["c.md", "b.md", "a.md"]);
  });

  it("stays on its side when moved to the other, which would mount it at once, and says why", async () => {
    const { tabs, deps, group, workspace } = await setupFailing({ "b.md": unreachable });
    await launch(tabs);
    await tabs.moveToOtherGroup(GROUP, 1);
    expect(workspace.groups()).toHaveLength(1);
    expect(group.tabs[1]).toMatchObject({ kind: "document", path: "b.md", deferred: true });
    expect(deps.notify).toHaveBeenCalledExactlyOnceWith("Couldn't open “b”. Pragma isn't answering.");
    expect(deps.showReadFailure).not.toHaveBeenCalled(); // a.md is what the group shows
  });

  it("stops being read when its side closes", async () => {
    const { tabs, workspace, loadFile } = await setupFailing(
      { "a.md": unreachable },
      {
        layout: persisted([
          { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 },
          { tabs: [{ kind: "document", path: "b.md" }], activeTabIndex: 0 },
        ]),
      },
    );
    await launch(tabs);
    await tabs.close(GROUP, 0);
    expect(workspace.groups()).toHaveLength(1);
    loadFile.mockClear();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(loadFile).not.toHaveBeenCalled();
  });

  // Every kind but a document's: the pane asks for the file itself.
  describe("behind a pane that reads its own", () => {
    const kinds = [
      { kind: "table", path: "shots.table.html" },
      { kind: "flow", path: "shots.flow.html" },
      { kind: "canvas", path: "shots.canvas.html" },
      { kind: "applet", path: "shots.applet.html" },
      { kind: "applet-source", path: "shots.applet.html" },
      { kind: "class", path: "shots.class.html" },
    ] as const;
    const [table, flow, canvas, , , classTab] = kinds;
    const note = { kind: "document", path: "a.md" } as const;
    const pdf = { kind: "pdf", path: "c.pdf" } as const;
    const oneSide = (tabs: LayoutTab[], activeTabIndex = 0) => persisted([{ tabs, activeTabIndex }]);

    // Panes that read as the real ones do. `beside` is asked for with each
    // file, as a Class asks for its rows, and `shown` is what came up where.
    async function setupPanes(
      layout: TabsDeps["layout"],
      failing: Parameters<typeof setupFailing>[0] = {},
      beside: (tab: Tab) => Promise<void> = async () => {},
    ) {
      const shown: string[] = [];
      const mount = vi.fn<TabsDeps["mount"]>(async (group, tab, prefetched) => {
        const path = tabCopyKey(tab);
        if (tab.kind === "skill") await context.loadSkillFile(tab.address);
        if (kinds.some(({ kind }) => kind === tab.kind) && path !== undefined) {
          const file =
            prefetched ??
            (await context.loadFile(path).catch((error: Error & { status?: number }) => {
              if (tab.kind === "flow" && error.status === 409) return undefined; // the pane says what it waits for
              throw error;
            }));
          await beside(tab);
          if (file && !tab.kind.startsWith(file.kind)) throw new Error(`${path} isn't a ${tab.kind}`);
        }
        shown.push(`${tab.kind} ${path ?? ""} in ${group.id}`.replace("  ", " "));
      });
      const context = await setupFailing(failing, { layout, mount });
      return { ...context, shown };
    }

    it.each(kinds)("keeps a $kind tab at launch, says why, and shows the file its next try reads", async (tab) => {
      const { tabs, deps, group, failing, loadFile, log, shown } = await setupPanes(oneSide([tab, note]), {
        [tab.path]: unreachable,
      });
      await launch(tabs);
      expect(group.tabs[0]).toEqual(tab);
      expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("shots"));
      expect(deps.notify).not.toHaveBeenCalled();
      expect(shown).toEqual([]);

      delete failing[tab.path];
      loadFile.mockClear();
      log.length = 0;
      await vi.advanceTimersByTimeAsync(1_000);
      expect(loadFile).toHaveBeenCalledExactlyOnceWith(tab.path); // the pane is handed the file
      expect(deps.mount).toHaveBeenLastCalledWith(group, tab, servedFile(tab.path));
      expect(shown).toEqual([`${tab.kind} ${tab.path} in ${GROUP}`]);
      // What follows the open tab hears of it before its pane is up again.
      expect(log).toEqual([`activate ${tab.kind}`, "strip"]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("says why on a switch too, and is read at once on another click, its tries starting over", async () => {
      const { tabs, deps, group, failing, loadFile, shown } = await setupPanes(oneSide([pdf, table]), {
        [table.path]: () => refusal("This library's folder can't be reached right now.", 503),
      });
      await launch(tabs);
      await tabs.switchTo(GROUP, 1);
      expect(group.tabs[1]).toEqual(table);
      expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(
        group,
        failure("shots", "This library's folder can't be reached right now."),
      );
      expect(loadFile).toHaveBeenCalledTimes(1); // the server has said why
      expect(deps.notify).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(3_000); // two tries, the next one five seconds on
      expect(loadFile).toHaveBeenCalledTimes(3);
      await tabs.switchTo(GROUP, 1);
      expect(loadFile).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(loadFile).toHaveBeenCalledTimes(5);

      delete failing[table.path];
      await tabs.switchTo(GROUP, 1);
      expect(shown).toEqual([`pdf c.pdf in ${GROUP}`, `table ${table.path} in ${GROUP}`]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("shows a file the second asking gets, with no word of the first", async () => {
      const { tabs, deps, loadFile, shown } = await setupPanes(oneSide([canvas]));
      loadFile.mockRejectedValueOnce(unreachable());
      await launch(tabs);
      expect(shown).toEqual([`canvas ${canvas.path} in ${GROUP}`]);
      expect(loadFile).toHaveBeenCalledTimes(2);
      expect(deps.showReadFailure).not.toHaveBeenCalled();
    });

    it("empties the tab of a file that has gone, with an alert only for a tab the user picked", async () => {
      const { tabs, deps, group } = await setupPanes(
        persisted([{ tabs: [canvas, { kind: "canvas", path: "b.canvas.html" }], activeTabIndex: 0 }]),
        { [canvas.path]: () => refusal("Not found", 404), "b.canvas.html": () => refusal("Not found", 404) },
      );
      await launch(tabs);
      expect(group.tabs[0]).toEqual({ kind: "empty" });
      expect(deps.notify).not.toHaveBeenCalled();
      await tabs.switchTo(GROUP, 1);
      expect(group.tabs[1]).toEqual({ kind: "empty" });
      expect(deps.notify).toHaveBeenCalledExactlyOnceWith(GONE);
      expect(deps.showReadFailure).not.toHaveBeenCalled();
    });

    it("empties a tab whose file turns out to be of another kind", async () => {
      const { tabs, deps, group } = await setupPanes(oneSide([{ kind: "table", path: "renamed.canvas.html" }]));
      await launch(tabs);
      expect(group.tabs).toEqual([{ kind: "empty" }]);
      expect(deps.notify).not.toHaveBeenCalled();
    });

    it.each([0, 1])("keeps neither the other side nor the launch waiting, with side %i in front", async (focused) => {
      const sides = [
        { tabs: [table], activeTabIndex: 0 },
        { tabs: [flow], activeTabIndex: 0 },
      ];
      for (const away of [table, flow]) {
        const { tabs, deps, workspace, shown } = await setupPanes(persisted(sides, focused), {
          [away.path]: unreachable,
        });
        await launch(tabs);
        const [left, right] = workspace.groups();
        const [out, up] = away === table ? [left, right] : [right, left];
        expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(out, failure("shots"));
        expect(shown).toEqual([`${up.tabs[0].kind} ${tabPath(up.tabs[0])} in ${up.id}`]);
      }
    });

    it("tells a fault of the pane's own apart, which stops neither the other side nor the launch", async () => {
      const report = vi.spyOn(console, "error").mockImplementation(() => {});
      onTestFinished(() => report.mockRestore());
      const fault = new TypeError("Cannot read properties of undefined");
      const { tabs, deps, group, shown } = await setupPanes(
        persisted([
          { tabs: [table, pdf], activeTabIndex: 0 },
          { tabs: [flow], activeTabIndex: 0 },
        ]),
        {},
        async (tab) => {
          if (tab.kind === "table") throw fault;
        },
      );
      await launch(tabs);
      expect(shown).toEqual(["flow shots.flow.html in group-2"]);
      expect(report).toHaveBeenCalledExactlyOnceWith("Couldn't show a restored tab", fault);

      await tabs.switchTo(GROUP, 1);
      await expect(tabs.switchTo(GROUP, 0)).rejects.toBe(fault);
      expect(group.tabs[0]).toEqual(table);
      expect(deps.showReadFailure).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);
    });

    it("waits for what the pane asks for beside its file, as a Class does its rows, as for the file", async () => {
      let why: Error | undefined;
      const { tabs, deps, group, failing, shown } = await setupPanes(oneSide([classTab]), {}, async () => {
        if (why) throw why;
      });
      why = await refusal("Failed to read the Class's notes: 500", 500);
      await launch(tabs);
      expect(deps.showReadFailure).toHaveBeenLastCalledWith(
        group,
        failure("shots", "Failed to read the Class's notes: 500"),
      );

      // The server goes away once the file is read, then for the file too.
      why = unreachable();
      vi.mocked(deps.mount).mockImplementationOnce(async () => {
        failing[classTab.path] = unreachable;
        throw why;
      });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("shots"));

      why = undefined;
      delete failing[classTab.path];
      await vi.advanceTimersByTimeAsync(2_000);
      expect(shown).toEqual([`class ${classTab.path} in ${GROUP}`]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("leaves a tab shown again alone when its first read fails late", async () => {
      let fail = () => {};
      const { tabs, deps, failing, loadFile, shown } = await setupPanes(oneSide([pdf, table]), {
        [table.path]: () => new Promise((resolve) => (fail = () => resolve(unreachable()))),
      });
      await launch(tabs);
      const first = tabs.switchTo(GROUP, 1);
      await vi.advanceTimersByTimeAsync(0);
      await tabs.switchTo(GROUP, 0);
      delete failing[table.path];
      await tabs.switchTo(GROUP, 1);
      expect(shown.at(-1)).toBe(`table ${table.path} in ${GROUP}`);
      fail();
      await first;
      expect(loadFile).toHaveBeenCalledTimes(2);
      expect(deps.showReadFailure).not.toHaveBeenCalled();
      expect(deps.mount).toHaveBeenCalledTimes(4);
    });

    it("says why on the side it is moved to, and is tried for there", async () => {
      const { tabs, deps, workspace, failing, shown } = await setupPanes(oneSide([pdf, table]), {
        [table.path]: unreachable,
      });
      await launch(tabs);
      await tabs.moveToOtherGroup(GROUP, 1);
      const [left, right] = workspace.groups();
      expect([left.tabs, right.tabs]).toEqual([[pdf], [table]]);
      expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(right, failure("shots"));
      delete failing[table.path];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(shown.at(-1)).toBe(`table ${table.path} in ${right.id}`);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("lets the tab in front of it move to the other side", async () => {
      const { tabs, deps, workspace } = await setupPanes(oneSide([table, pdf], 1), { [table.path]: unreachable });
      await launch(tabs);
      await tabs.moveToOtherGroup(GROUP, 1);
      const [left, right] = workspace.groups();
      expect([left.tabs, right.tabs]).toEqual([[table], [pdf]]);
      expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(left, failure("shots"));
    });

    it("is no open copy until it is read, and leaves a reload to its next try", async () => {
      const { tabs, deps, failing, loadFile } = await setupPanes(oneSide([table]), { [table.path]: unreachable });
      await launch(tabs);
      expect(tabs.openCopies()).toEqual([]);
      loadFile.mockClear();
      vi.mocked(deps.mount).mockClear();
      await tabs.reloadPath(table.path);
      expect(loadFile).not.toHaveBeenCalled();
      expect(deps.mount).not.toHaveBeenCalled();

      delete failing[table.path];
      await vi.advanceTimersByTimeAsync(1_000);
      expect(tabs.openCopies()).toEqual([table.path]);
      await tabs.reloadPath(table.path);
      expect(deps.mount).toHaveBeenCalledTimes(2);
    });

    it("leaves a Flow found waiting for review to its pane", async () => {
      const { tabs, deps, group, failing, shown } = await setupPanes(oneSide([flow]), { [flow.path]: unreachable });
      await launch(tabs);
      failing[flow.path] = () => refusal("Review this file before opening it for execution", 409);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(deps.mount).toHaveBeenLastCalledWith(group, flow, undefined);
      expect(shown).toEqual([`flow ${flow.path} in ${GROUP}`]);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("is asked for by its new name once renamed, in one run of tries", async () => {
      const { tabs, deps, group, loadFile } = await setupPanes(oneSide([table]), {
        [table.path]: unreachable,
        "scenes.table.html": unreachable,
      });
      await launch(tabs);
      expect(tabs.repath(table.path, "scenes.table.html")).toBe(true);
      await tabs.followMove("scenes.table.html");
      expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("scenes"));
      loadFile.mockClear();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(loadFile).toHaveBeenCalledExactlyOnceWith("scenes.table.html");
      expect(vi.getTimerCount()).toBe(1);
    });

    describe("opened by a click", () => {
      const away = "This library's folder can't be reached right now.";

      it.each([{ kind: "document", path: "shots.fountain" } as const, ...kinds])(
        "opens a $kind tab that says why, and shows the file its next try reads",
        async (tab) => {
          const { tabs, deps, group, failing, loadFile, shown } = await setupPanes(oneSide([pdf]), {
            [tab.path]: unreachable,
          });
          await launch(tabs);
          await tabs.openEntry(tab.path, tab.kind === "applet-source" ? { view: "code" } : {});
          expect(group.tabs).toMatchObject([tab]);
          expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("shots"));
          expect(deps.notify).not.toHaveBeenCalled();
          expect(shown).toEqual([`pdf c.pdf in ${GROUP}`]); // no pane comes up only to fail again

          delete failing[tab.path];
          loadFile.mockClear();
          await vi.advanceTimersByTimeAsync(1_000);
          expect(loadFile).toHaveBeenCalledExactlyOnceWith(tab.path);
          expect(shown.at(-1)).toBe(`${tab.kind} ${tab.path} in ${GROUP}`);
          expect(vi.getTimerCount()).toBe(0);
        },
      );

      it("says why wherever it lands: a new tab, the side, or a step back to where it was left", async () => {
        const { tabs, deps, workspace, group, failing, shown } = await setupPanes(oneSide([note]));
        await launch(tabs);
        const [left] = group.tabs;
        if (left.kind === "document") left.scrollTop = 120;
        await tabs.openEntry(flow.path);

        for (const path of [note.path, table.path, canvas.path]) failing[path] = () => refusal(away, 503);
        await tabs.go("back");
        expect(group.tabs).toMatchObject([{ ...note, scrollTop: 120 }]);
        expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("a", away));
        await tabs.openEntryBeside(table.path);
        expect(group.tabs).toMatchObject([note, table]);
        expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("shots", away));
        await tabs.openToSide(canvas.path);
        const right = workspace.focusedGroup();
        expect(right.tabs).toEqual([canvas]);
        expect(deps.showReadFailure).toHaveBeenLastCalledWith(right, failure("shots", away));

        for (const path of Object.keys(failing)) delete failing[path];
        await vi.advanceTimersByTimeAsync(1_000);
        expect(shown.slice(-2)).toEqual([`table ${table.path} in ${GROUP}`, `canvas ${canvas.path} in ${right.id}`]);
        await tabs.switchTo(GROUP, 0);
        expect(deps.mount).toHaveBeenLastCalledWith(
          group,
          expect.objectContaining({ ...note, scrollTop: 120 }),
          noteFile(note.path),
        );
        expect(deps.notify).not.toHaveBeenCalled();
      });

      it("leaves the page alone when the server refuses the file or has none, with its words", async () => {
        const skill = ".agents/skills/review/pic.png";
        const { tabs, deps, group, shown } = await setupPanes(oneSide([pdf]), {
          "a.md": () => refusal("Not found", 404),
          [table.path]: () => refusal("Review this file", 409),
          [skill]: () => refusal("Only a skill's Markdown files open in a tab", 400),
        });
        await launch(tabs);
        for (const path of ["a.md", table.path, skill]) await tabs.openEntry(path);
        expect(vi.mocked(deps.notify).mock.calls).toEqual([
          [GONE],
          ["Review this file"],
          ["Only a skill's Markdown files open in a tab"],
        ]);
        expect(group.tabs).toEqual([pdf]);
        expect(shown).toEqual([`pdf c.pdf in ${GROUP}`]);
        expect(deps.showReadFailure).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);
      });

      it("leaves a newer open alone, however its own read comes out", async () => {
        const { tabs, deps, group, loadFile } = await setupPanes(oneSide([pdf]));
        await launch(tabs);
        for (const late of [undefined, unreachable(), await refusal("Not found", 404)]) {
          let answer = () => {};
          loadFile.mockImplementationOnce(
            (path) =>
              new Promise((resolve, reject) => (answer = () => (late ? reject(late) : resolve(servedFile(path))))),
          );
          const first = tabs.openEntry(table.path);
          await vi.advanceTimersByTimeAsync(0);
          await tabs.openEntry("a.md");
          answer();
          await first;
          expect(group.tabs).toMatchObject([note]);
          await tabs.openEntry("c.pdf");
        }
        expect(deps.notify).not.toHaveBeenCalled();
        expect(deps.showReadFailure).not.toHaveBeenCalled();
      });

      it("fails a run's open instead, opening nothing, though not for what the pane asks for beside its file", async () => {
        let why: Error | undefined;
        const { tabs, deps, workspace, failing, shown } = await setupPanes(
          oneSide([note]),
          { [table.path]: () => refusal(away, 503) },
          async () => {
            if (why) throw why;
          },
        );
        await launch(tabs);
        await expect(tabs.openBeside(table.path, GROUP)).rejects.toThrow(away);
        failing[table.path] = unreachable;
        await expect(tabs.openBeside(table.path, GROUP)).rejects.toThrow("Failed to fetch");
        expect(workspace.groups()).toHaveLength(1);
        expect(deps.showReadFailure).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);

        delete failing[table.path];
        why = await refusal("Failed to read the rows: 500", 500);
        await tabs.openBeside(table.path, GROUP);
        const [, right] = workspace.groups();
        expect(right.tabs).toEqual([table]);
        expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(
          right,
          failure("shots", "Failed to read the rows: 500"),
        );
        why = undefined;
        await vi.advanceTimersByTimeAsync(1_000);
        expect(shown.at(-1)).toBe(`table ${table.path} in ${right.id}`);
        expect(deps.notify).not.toHaveBeenCalled();
      });

      it("leaves a running Applet up when its code can't be read, with an alert saying why", async () => {
        const [, , , applet] = kinds;
        const { tabs, deps, group, failing } = await setupPanes(oneSide([applet]));
        await launch(tabs);
        failing[applet.path] = unreachable;
        await tabs.openAppletCode(applet.path);
        expect(group.tabs).toEqual([applet]);
        expect(deps.mount).toHaveBeenCalledTimes(1);
        expect(deps.notify).toHaveBeenCalledExactlyOnceWith("Couldn't open “shots”. Pragma isn't answering.");
        expect(vi.getTimerCount()).toBe(0);
      });
    });

    // Its file comes by a route of its own, and its pane reads it again.
    describe("of a skill", () => {
      const SKILL = ".agents/skills/review/SKILL.md";
      const skill = { kind: "skill", address: SKILL } as const;
      const kept = { kind: "skill", path: SKILL } as const;

      it("keeps the tab at launch, names the skill, and shows the file once a try gets it", async () => {
        const { tabs, deps, group, failing, loadFile, loadSkillFile, log, shown } = await setupPanes(
          oneSide([kept, note]),
          { [SKILL]: unreachable },
        );
        await launch(tabs);
        expect(group.tabs[0]).toEqual(skill);
        expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("review"));
        expect(deps.notify).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(deps.mount).toHaveBeenCalledTimes(1); // no pane comes up only to fail again

        delete failing[SKILL];
        loadSkillFile.mockClear();
        log.length = 0;
        await vi.advanceTimersByTimeAsync(2_000);
        expect(loadSkillFile.mock.calls).toEqual([[SKILL], [SKILL]]); // the try, then the pane's own
        expect(shown).toEqual([`skill ${SKILL} in ${GROUP}`]);
        expect(log).toEqual(["activate skill", "strip"]);
        expect(loadFile).not.toHaveBeenCalled(); // that route refuses a hidden entry
        expect(vi.getTimerCount()).toBe(0);
      });

      it("says why in the tab a click opens, and is read at once on another click", async () => {
        const why = "This space's folder can't be reached right now.";
        const { tabs, deps, group, failing, loadSkillFile, shown } = await setupPanes(oneSide([pdf]), {
          [SKILL]: () => refusal(why, 503),
        });
        await launch(tabs);
        await tabs.openSkill(SKILL);
        expect(group.tabs).toMatchObject([skill]);
        expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(group, failure("review", why));
        expect(deps.notify).not.toHaveBeenCalled();
        expect(loadSkillFile).toHaveBeenCalledTimes(1); // the server has said why

        await vi.advanceTimersByTimeAsync(3_000); // two tries, the next one five seconds on
        await tabs.openSkill(SKILL);
        expect(loadSkillFile).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1_000); // the tries start over
        expect(loadSkillFile).toHaveBeenCalledTimes(5);

        await tabs.go("back");
        await tabs.go("forward");
        expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("review", why));
        delete failing[SKILL];
        await tabs.openEntry(SKILL);
        expect(shown).toEqual([`pdf c.pdf in ${GROUP}`, `pdf c.pdf in ${GROUP}`, `skill ${SKILL} in ${GROUP}`]);
        expect(vi.getTimerCount()).toBe(0);
      });

      it("empties the tab of one that has gone, and opens none for it, with an alert when the user picked it", async () => {
        const off = "user:.agents/skills/outline/SKILL.md";
        const { tabs, deps, group } = await setupPanes(oneSide([{ kind: "skill", path: off }, kept, pdf]), {
          [off]: () => refusal("User skills are off in Settings", 404),
          [SKILL]: () => refusal("Not found", 404),
        });
        await launch(tabs);
        expect(group.tabs).toEqual([{ kind: "empty" }, skill, pdf]);
        expect(deps.notify).not.toHaveBeenCalled();
        await tabs.switchTo(GROUP, 1);
        expect(group.tabs).toEqual([{ kind: "empty" }, { kind: "empty" }, pdf]);
        expect(deps.notify).toHaveBeenCalledExactlyOnceWith(GONE);

        await tabs.switchTo(GROUP, 2);
        await tabs.openSkill(SKILL);
        expect(group.tabs[2]).toEqual(pdf);
        await tabs.openEntryBeside(off);
        expect(group.tabs).toHaveLength(3);
        expect(vi.mocked(deps.notify).mock.calls.slice(1)).toEqual([[GONE], ["User skills are off in Settings"]]);
        expect(deps.showReadFailure).not.toHaveBeenCalled();
      });

      it("leaves a newer open alone, however its own read comes out", async () => {
        const { tabs, deps, group, loadSkillFile } = await setupPanes(oneSide([pdf]));
        await launch(tabs);
        for (const late of [undefined, unreachable(), await refusal("Not found", 404)]) {
          let answer = () => {};
          loadSkillFile.mockImplementationOnce(
            () => new Promise((resolve, reject) => (answer = () => (late ? reject(late) : resolve()))),
          );
          const first = tabs.openSkill(SKILL);
          await vi.advanceTimersByTimeAsync(0);
          await tabs.openEntry("a.md");
          answer();
          await first;
          expect(group.tabs).toMatchObject([note]);
          await tabs.openEntry("c.pdf");
        }
        expect(deps.notify).not.toHaveBeenCalled();
        expect(deps.showReadFailure).not.toHaveBeenCalled();
      });

      it("is asked for by its new address once renamed, in one run of tries", async () => {
        const renamed = ".agents/skills/critique/SKILL.md";
        const { tabs, deps, group, loadSkillFile } = await setupPanes(oneSide([kept]), {
          [SKILL]: unreachable,
          [renamed]: unreachable,
        });
        await launch(tabs);
        expect(tabs.repath(".agents/skills/review", ".agents/skills/critique")).toBe(true);
        await tabs.followMove(".agents/skills/critique");
        expect(deps.showReadFailure).toHaveBeenLastCalledWith(group, failure("critique"));
        loadSkillFile.mockClear();
        await vi.advanceTimersByTimeAsync(1_000);
        expect(loadSkillFile).toHaveBeenCalledExactlyOnceWith(renamed);
        expect(vi.getTimerCount()).toBe(1);
      });

      it("says why on the side it is moved to, any file but SKILL.md by its own name", async () => {
        const notes = ".agents/skills/review/notes.md";
        const { tabs, deps, workspace, failing, shown } = await setupPanes(
          oneSide([pdf, { kind: "skill", path: notes }]),
          { [notes]: unreachable },
        );
        await launch(tabs);
        await tabs.moveToOtherGroup(GROUP, 1);
        const [, right] = workspace.groups();
        expect(right.tabs).toEqual([{ kind: "skill", address: notes }]);
        expect(deps.showReadFailure).toHaveBeenCalledExactlyOnceWith(right, failure("notes"));
        delete failing[notes];
        await vi.advanceTimersByTimeAsync(1_000);
        expect(shown.at(-1)).toBe(`skill ${notes} in ${right.id}`);
        expect(vi.getTimerCount()).toBe(0);
      });
    });
  });
});

describe("listChanged", () => {
  it("persists the thin shape: a Source mode tab as Source mode, a version's tab as empty", async () => {
    const { tabs, workspace, deps } = await setup();
    tabs.restore();
    await new Promise((resolve) => setTimeout(resolve, 0));
    workspace.focusedGroup().tabs = [
      { kind: "applet-source", path: "tool.applet.html", state: {} as never },
      { kind: "version", path: "a.md", version: { id: "v", time: 1, source: "edit" } },
      { kind: "document", path: "a.md", documentType: "note" },
    ];
    workspace.focusedGroup().activeTabIndex = 2;
    tabs.listChanged();
    expect(deps.saveGroups).toHaveBeenCalledWith(
      [
        {
          tabs: [
            { kind: "applet-source", path: "tool.applet.html" },
            { kind: "empty" },
            { kind: "document", path: "a.md" },
          ],
          activeTabIndex: 2,
          readingView: false,
          sourceMode: false,
        },
      ],
      0,
      expect.any(Array),
    );
  });

  it("restores a Source mode tab as Source mode, with no fetch until it shows", async () => {
    const { tabs, workspace, deps } = await setup({
      layout: persisted([
        { tabs: [{ kind: "applet-source", path: "tool.applet.html" }, { kind: "empty" }], activeTabIndex: 1 },
      ]),
    });
    await launch(tabs);
    expect(workspace.focusedGroup().tabs).toEqual([
      { kind: "applet-source", path: "tool.applet.html" },
      { kind: "empty" },
    ]);
    expect(deps.loadFile).not.toHaveBeenCalled();
  });
});

describe.each([
  { name: "reading view", mode: "readingView", set: "setReadingView" },
  { name: "Source mode", mode: "sourceMode", set: "setSourceMode" },
] as const)("$name", ({ mode, set }) => {
  it("restores each group's own, off for a group saved without one", async () => {
    const { tabs, workspace } = await setup({
      layout: persisted([
        { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0, [mode]: true },
        { tabs: [{ kind: "document", path: "b.md" }], activeTabIndex: 0 },
      ]),
    });
    await launch(tabs);
    expect(workspace.groups().map((group) => group[mode])).toEqual([true, false]);
  });

  it("saves a change with the group's tabs, and nothing when it holds", async () => {
    const { tabs, workspace, deps } = await setup();
    await launch(tabs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    vi.mocked(deps.saveGroups).mockClear();
    tabs[set](GROUP, true);
    expect(workspace.focusedGroup()[mode]).toBe(true);
    expect(deps.saveGroups).toHaveBeenCalledWith(
      [{ tabs: [{ kind: "empty" }], activeTabIndex: 0, readingView: false, sourceMode: false, [mode]: true }],
      0,
      expect.any(Array),
    );
    tabs[set](GROUP, true);
    expect(deps.saveGroups).toHaveBeenCalledTimes(1);
  });
});

describe("reading view", () => {
  it("is saved off only once the save turning it on has landed, so on never lands last", async () => {
    const { tabs, deps } = await setup();
    await launch(tabs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    let land = () => {};
    vi.mocked(deps.saveGroups)
      .mockClear()
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            land = resolve;
          }),
      );
    const saved = (readingView: boolean) => [
      [{ tabs: [{ kind: "empty" }], activeTabIndex: 0, readingView, sourceMode: false }],
      0,
      [],
    ];
    tabs.setReadingView(GROUP, true);
    tabs.setReadingView(GROUP, false);
    expect(vi.mocked(deps.saveGroups).mock.calls).toEqual([saved(true)]);
    land();
    await vi.waitFor(() => expect(vi.mocked(deps.saveGroups).mock.calls).toEqual([saved(true), saved(false)]));
  });
});

// A table's pane keeps its own copy of the file, as an Applet's Source mode
// does; a document or a running Applet two groups may share.
function servedFile(path: string): FileResponse {
  if (path.endsWith(".table.html")) return { kind: "table", path, revision: "rev-1" } as unknown as FileResponse;
  if (path.endsWith(".flow.html")) return { kind: "flow", path, revision: "rev-1" } as unknown as FileResponse;
  if (path.endsWith(".applet.html")) return { kind: "applet", path, revision: "rev-1" } as unknown as FileResponse;
  if (path.endsWith(".canvas.html")) return { kind: "canvas", path, revision: "rev-1" } as unknown as FileResponse;
  if (path.endsWith(".class.html")) return { kind: "class", path, revision: "rev-1" } as unknown as FileResponse;
  return noteFile(path);
}

// What a run opens beside the document or Flow it came from: the group
// beside that one, focus left alone.
describe("openBeside", () => {
  async function withFocus(overrides: Partial<TabsDeps> = {}) {
    const context = await setup({ loadFile: vi.fn(async (path: string) => servedFile(path)), ...overrides });
    const focused: string[] = [];
    context.tabs.onFocus((tab) =>
      focused.push(
        tab.kind === "empty"
          ? "empty"
          : tab.kind === "skill"
            ? tab.address
            : tab.kind === "trash"
              ? tab.name
              : tab.path,
      ),
    );
    return { ...context, focused };
  }
  const paths = (tabs: Tab[]) => tabs.map((tab) => ("path" in tab ? tab.path : tab.kind));

  it("opens beside the given group, a new group the first time, and leaves focus where it is", async () => {
    const { tabs, workspace, focused } = await withFocus();
    await tabs.openEntry("a.md");
    focused.length = 0;
    await tabs.openBeside("b.md", GROUP);

    const [left, right] = workspace.groups();
    expect(paths(left.tabs)).toEqual(["a.md"]);
    expect(paths(right.tabs)).toEqual(["b.md"]);
    expect(workspace.focusedGroup()).toBe(left);
    expect(focused).toEqual([]);
  });

  it("opens into the group beside the given one wherever focus is, as a tab beside its current", async () => {
    const { tabs, workspace } = await withFocus();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const [left, right] = workspace.groups();

    // The user clicked into the other group while the run went on.
    await tabs.openBeside("c.md", left.id);
    expect(paths(right.tabs)).toEqual(["b.md", "c.md"]);
    expect(right.activeTabIndex).toBe(1);
    expect(workspace.focusedGroup()).toBe(right);

    await tabs.openBeside("d.md", right.id);
    expect(paths(left.tabs)).toEqual(["a.md", "d.md"]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("brings a file the other group shows to the front there, opening it once", async () => {
    const { tabs, workspace, deps } = await withFocus();
    await tabs.openEntry("a.md");
    await tabs.openBeside("b.md", GROUP);
    await tabs.openBeside("c.md", GROUP);
    vi.mocked(deps.loadFile).mockClear();

    await tabs.openBeside("b.md", GROUP);
    const [left, right] = workspace.groups();
    expect(paths(right.tabs)).toEqual(["b.md", "c.md"]);
    expect(right.activeTabIndex).toBe(0);
    expect(deps.loadFile).not.toHaveBeenCalled();
    expect(workspace.focusedGroup()).toBe(left);
  });

  it("moves a table open behind the given group's document across, that group still showing its document", async () => {
    const { tabs, workspace } = await withFocus();
    await tabs.openEntry("t.table.html");
    await tabs.openEntryBeside("a.md");

    await tabs.openBeside("t.table.html", GROUP);
    const [left, right] = workspace.groups();
    expect(paths(left.tabs)).toEqual(["a.md"]);
    expect(left.activeTabIndex).toBe(0);
    expect(paths(right.tabs)).toEqual(["t.table.html"]);
    expect(workspace.focusedGroup()).toBe(left);
  });

  it("tells its listeners where each open landed, and nothing when nothing opened", async () => {
    const { tabs, workspace } = await withFocus({
      loadFile: vi.fn(async (path: string) => {
        if (path === "gone.md") throw new Error('No file at "gone.md"');
        return servedFile(path);
      }),
    });
    const landed: string[] = [];
    tabs.onOpenedBeside((group) => landed.push(group.id));
    await tabs.openEntry("a.md");
    await tabs.openBeside("b.md", GROUP);
    await expect(tabs.openBeside("gone.md", GROUP)).rejects.toThrow();
    expect(landed).toEqual([workspace.groups()[1].id]);
  });

  it("leaves a Flow where it is when its own group shows it", async () => {
    const { tabs, workspace } = await withFocus();
    await tabs.openEntry("tool.flow.html");
    await tabs.openBeside("tool.flow.html", GROUP);
    expect(workspace.groups()).toHaveLength(1);
    expect(paths(workspace.groups()[0].tabs)).toEqual(["tool.flow.html"]);
  });

  it("rejects naming why when the file can't be read, and closes a group opened for it", async () => {
    const { tabs, workspace, deps } = await withFocus({
      loadFile: vi.fn(async (path: string) => {
        if (path === "gone.md") throw new Error('No file at "gone.md"');
        return servedFile(path);
      }),
    });
    await tabs.openEntry("a.md");

    await expect(tabs.openBeside("gone.md", GROUP)).rejects.toThrow('No file at "gone.md"');
    expect(workspace.groups()).toHaveLength(1);
    expect(deps.notify).not.toHaveBeenCalled();
  });
});

describe("two groups", () => {
  async function withGroups(overrides: Partial<TabsDeps> = {}) {
    const context = await setup({ loadFile: vi.fn(async (path: string) => servedFile(path)), ...overrides });
    const focused: string[] = [];
    context.tabs.onFocus((tab) =>
      focused.push(
        tab.kind === "empty"
          ? "empty"
          : tab.kind === "skill"
            ? tab.address
            : tab.kind === "trash"
              ? tab.name
              : tab.path,
      ),
    );
    return { ...context, focused };
  }

  it("split shows the focused document in a new group, in place of its blank tab, and focuses it", async () => {
    const { tabs, workspace, deps, focused } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.split();

    const [left, right] = workspace.groups();
    expect(workspace.groups()).toHaveLength(2);
    expect(workspace.focusedGroup()).toBe(right);
    expect(left.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(right.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(deps.documents.adopt).toHaveBeenCalledTimes(2); // one reference per tab
    expect(focused).toEqual(["a.md", "empty", "a.md"]);
  });

  it("split leaves a table in its group, and the new group starts blank", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("t.table.html");
    await tabs.split();

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "table", path: "t.table.html" }]);
    expect(right.tabs).toEqual([{ kind: "empty" }]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("opening a table the other group shows focuses it there instead of opening it twice", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("t.table.html");
    await tabs.split();
    vi.mocked(deps.loadFile).mockClear();

    await tabs.openEntry("t.table.html");
    const [left, right] = workspace.groups();
    expect(workspace.focusedGroup()).toBe(left);
    expect(right.tabs).toEqual([{ kind: "empty" }]);
    expect(deps.loadFile).not.toHaveBeenCalled();
  });

  it("opens a document the other group shows as a second view, leaving focus where it was", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.split();
    await tabs.openEntry("b.md");
    expect(deps.documents.release).toHaveBeenCalledWith("a.md"); // the right group's reference only

    await tabs.openEntry("a.md");
    const [left, right] = workspace.groups();
    expect(workspace.focusedGroup()).toBe(right);
    expect(left.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(right.tabs).toMatchObject([{ kind: "document", path: "a.md", documentType: "note" }]);
  });

  it("closing a group's last tab closes the group and hands focus to the other", async () => {
    const { tabs, workspace, focused, log, closed } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.split();
    const [left, right] = workspace.groups();
    log.length = 0;
    focused.length = 0;

    await tabs.close(right.id, 0);
    expect(workspace.groups()).toEqual([left]);
    expect(workspace.focusedGroup()).toBe(left);
    expect(closed).toHaveBeenCalledWith(right);
    expect(log).toEqual(["flush", "release a.md", "group closed", "strip"]);
    expect(focused).toEqual(["a.md"]);
  });

  it("opens a file to the side: a new group the first time, a new tab beside the current after", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([{ kind: "document", path: "b.md", documentType: "note" }]);
    expect(workspace.focusedGroup()).toBe(right);

    tabs.focusGroup(left.id);
    await tabs.openToSide("c.md");
    expect(right.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.md", "c.md"]);
    expect(right.activeTabIndex).toBe(1);
    expect(workspace.focusedGroup()).toBe(right);
  });

  // A click or key asking for the side lands every open there: a tree
  // row's, a link's and a folder's.
  it("opens where `place` asks, the side included", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md", { place: "side" });
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([{ kind: "document", path: "b.md", documentType: "note" }]);
    expect(workspace.focusedGroup()).toBe(right);

    await tabs.openEntry("c.md", { place: "tab" });
    expect(right.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.md", "c.md"]);
    await tabs.openSpacePath("notes.md", { place: "side" });
    expect(left.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["a.md", "notes.md"]);
    await tabs.openSpacePath("projects/a/", { place: "side" });
    expect(right.tabs.at(-1)).toEqual({ kind: "gallery", path: "projects/a" });
    await tabs.openFolder("stills", "side");
    expect(left.tabs.at(-1)).toEqual({ kind: "gallery", path: "stills" });
    expect(workspace.focusedGroup()).toBe(left);
  });

  it("opens to the side from the right group into the left one", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    await tabs.openToSide("c.md");
    const [left, right] = workspace.groups();
    expect(left.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["a.md", "c.md"]);
    expect(right.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.md"]);
    expect(workspace.focusedGroup()).toBe(left);
  });

  it("opens a folder to the side: a new group the first time, then beside that group's current tab", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openFolderToSide("notes");
    const [left, right] = workspace.groups();
    expect(left.tabs).toMatchObject([{ kind: "document", path: "a.md" }]);
    expect(right.tabs).toEqual([{ kind: "gallery", path: "notes" }]);
    expect(workspace.focusedGroup()).toBe(right);

    tabs.focusGroup(left.id);
    await tabs.openFolderToSide("lib:footage");
    expect(right.tabs).toEqual([
      { kind: "gallery", path: "notes" },
      { kind: "gallery", path: "lib:footage" },
    ]);
    expect(right.activeTabIndex).toBe(1);

    // One the side group already shows is focused there, not opened again.
    tabs.focusGroup(left.id);
    await tabs.openFolderToSide("notes");
    expect(right.tabs).toHaveLength(2);
    expect(right.activeTabIndex).toBe(0);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("opening to the side a table already open focuses it, and opens no group", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("t.table.html");
    await tabs.openNew(GROUP);
    await tabs.openToSide("t.table.html");
    expect(workspace.groups()).toHaveLength(1);
    expect(workspace.focusedGroup().activeTabIndex).toBe(0);
  });

  it("split runs an Applet in the new group too", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.split();

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("runs an Applet in one group while its code is open in the other", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    await tabs.split();
    await tabs.openEntry("tool.applet.html");

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
    expect(tabs.hasAppletSource("tool.applet.html")).toBe(true);
    expect(tabs.hasAppletSource("other.applet.html")).toBe(false);
  });

  it("invalidates cached Source before reloading the running Applet in another group", async () => {
    const { tabs, workspace, deps } = await withGroups();
    const path = "tool.applet.html";
    await tabs.openEntry(path);
    await tabs.split();
    const [left] = workspace.groups();
    const source: Tab = { kind: "applet-source", path, state: {} as never };
    left.tabs = [{ kind: "empty" }, source];
    expect(tabs.hasAppletSource(path)).toBe(true);
    vi.mocked(deps.mount).mockImplementation(async () => {
      expect(tabs.hasAppletSource(path)).toBe(false);
    });
    await tabs.reloadPath(path);
    expect(source.state).toBeUndefined();
  });

  it("opens an Applet to the side of its own code, running", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    await tabs.openToSide("tool.applet.html");

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("Source mode goes to the code open in the other group, leaving this tab running", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.split();
    await tabs.openAppletCode("tool.applet.html");
    const [left, right] = workspace.groups();
    tabs.focusGroup(left.id);
    vi.mocked(deps.mount).mockClear();

    await tabs.openAppletCode("tool.applet.html");
    expect(left.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
    expect(deps.mount).not.toHaveBeenCalled();
  });

  it("opens an Applet's code to the side, leaving it running here", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.openToSide("tool.applet.html", { view: "code" });

    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("switches the other group's running tab to its code, rather than opening a second", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.split();
    const [left, right] = workspace.groups();
    tabs.focusGroup(left.id);

    await tabs.openToSide("tool.applet.html", { view: "code" });
    expect(left.tabs).toEqual([{ kind: "applet", path: "tool.applet.html" }]);
    expect(right.tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("asked for an Applet's code to the side, focuses the code where it already is", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    await tabs.openToSide("tool.applet.html", { view: "code" });

    expect(workspace.groups()).toHaveLength(1);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html" }]);
  });

  // The group an open was loading into is gone by the time the file arrives.
  it("lands nothing in a group closed while an open into it was loading", async () => {
    let resolveSlow: (file: FileResponse) => void = () => {};
    const { tabs, workspace, deps } = await withGroups({
      loadFile: vi.fn((path: string) =>
        path === "slow.md"
          ? new Promise<FileResponse>((resolve) => (resolveSlow = resolve))
          : Promise.resolve(noteFile(path)),
      ),
    });
    await tabs.openEntry("a.md");
    const opening = tabs.openToSide("slow.md");
    await vi.waitFor(() => expect(workspace.groups()).toHaveLength(2));
    const right = workspace.groups()[1];
    await tabs.close(right.id, 0);
    vi.mocked(deps.mount).mockClear();
    resolveSlow(noteFile("slow.md"));
    await opening;

    expect(workspace.groups()).toHaveLength(1);
    expect(deps.mount).not.toHaveBeenCalled();
    expect(deps.documents.adopt).not.toHaveBeenCalledWith(noteFile("slow.md"));
  });

  it("moves, deletions and gone files reach every group", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("notes/a.md");
    await tabs.split();
    const [left, right] = workspace.groups();

    expect(tabs.repath("notes", "drafts")).toBe(true);
    expect([left.tabs, right.tabs]).toEqual([
      [{ kind: "document", path: "drafts/a.md", documentType: "note" }],
      [{ kind: "document", path: "drafts/a.md", documentType: "note" }],
    ]);

    tabs.dropDeleted("drafts/a.md");
    await vi.waitFor(() =>
      expect([left.tabs, right.tabs]).toEqual([
        [{ kind: "gallery", path: "drafts" }],
        [{ kind: "gallery", path: "drafts" }],
      ]),
    );
  });

  it("persists every group and which one has focus", async () => {
    const { tabs, deps } = await withGroups();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.split();
    expect(deps.saveGroups).toHaveBeenLastCalledWith(
      [
        { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0, readingView: false, sourceMode: false },
        { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0, readingView: false, sourceMode: false },
      ],
      1,
      expect.any(Array),
    );
  });

  it("restores both groups and the focus, rendering the focused group last", async () => {
    const { tabs, workspace, log } = await withGroups({
      layout: persisted(
        [
          { tabs: [{ kind: "document", path: "a.md" }], activeTabIndex: 0 },
          {
            tabs: [
              { kind: "image", path: "b.png" },
              { kind: "image", path: "c.png" },
            ],
            activeTabIndex: 1,
          },
        ],
        0,
      ),
    });
    await launch(tabs);
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([
      { kind: "image", path: "b.png" },
      { kind: "image", path: "c.png" },
    ]);
    expect(right.activeTabIndex).toBe(1);
    expect(workspace.focusedGroup()).toBe(left);
    expect(log.filter((entry) => entry.startsWith("mount"))).toEqual(["mount image c.png", "mount document a.md"]);
  });

  it("moves a tab to the other group, opening one, and back again, closing the group it empties", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");

    await tabs.moveToOtherGroup(GROUP, 0);
    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "document", path: "b.md", documentType: "note" }]);
    expect(right.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(workspace.focusedGroup()).toBe(right);
    expect(deps.documents.release).not.toHaveBeenCalled(); // the reference travels with the tab

    await tabs.moveToOtherGroup(right.id, 0);
    expect(workspace.groups()).toEqual([left]);
    expect(left.tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["b.md", "a.md"]);
    expect(left.activeTabIndex).toBe(1);
    expect(workspace.focusedGroup()).toBe(left);
  });

  it("goes back to the tab shown before the one moved away, each group keeping its own order", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("c.md");
    await tabs.switchTo(GROUP, 0);
    await tabs.openEntryBeside("d.md");
    const [left] = workspace.groups();

    await tabs.moveToOtherGroup(GROUP, 1);
    const [, right] = workspace.groups();
    expect(tabPath(workspace.activeTabOf(left))).toBe("a.md");
    expect(tabPath(workspace.activeTabOf(right))).toBe("d.md");

    await tabs.openEntryBeside("e.md");
    await tabs.switchTo(GROUP, 2);
    await tabs.close(right.id, right.activeTabIndex);
    expect(tabPath(workspace.activeTabOf(right))).toBe("d.md");
    await tabs.close(GROUP, 2);
    expect(tabPath(workspace.activeTabOf(left))).toBe("a.md");
  });

  it("a dropped tab lands where it was dropped among the other group's tabs", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    await tabs.openToSide("c.md");
    tabs.focusGroup(workspace.groups()[0].id);
    await tabs.openToSide("d.md");
    const [left, right] = workspace.groups();

    await tabs.moveToOtherGroup(left.id, 0, 1);
    const paths = (group: typeof left) => group.tabs.map((tab) => ("path" in tab ? tab.path : ""));
    expect(paths(right)).toEqual(["c.md", "a.md", "d.md"]);
    expect(right.activeTabIndex).toBe(1);
    expect(paths(left)).toEqual(["b.md"]);
    expect(workspace.focusedGroup()).toBe(right);
  });

  it("a tab dropped on a group showing only a blank takes the blank's place", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.split(); // from the blank tab, so the new group starts blank
    const [left, right] = workspace.groups();
    expect(right.tabs).toEqual([{ kind: "empty" }]);

    await tabs.moveToOtherGroup(left.id, 0, 3);
    expect(right.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
  });

  it("moves a blank tab as it does any other, closing the group it leaves empty", async () => {
    const { tabs, workspace, log } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.split(); // from the blank tab, so the new group starts blank
    const [left, right] = workspace.groups();
    const [, blank] = left.tabs;
    const [moved] = right.tabs;
    expect(moved).toEqual({ kind: "empty" });

    await tabs.moveToOtherGroup(right.id, 0, 0);
    expect(workspace.groups()).toEqual([left]);
    expect(left.tabs).toHaveLength(3);
    expect(left.tabs[0]).toBe(moved);
    expect(left.tabs[2]).toBe(blank);
    expect(left.activeTabIndex).toBe(0);
    expect(workspace.focusedGroup()).toBe(left);
    expect(log.at(-1)).toBe("mount empty");
  });

  it("reorders a tab along its own strip, the group still showing what it showed", async () => {
    const { tabs, workspace, log } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("c.md");
    const group = workspace.focusedGroup();
    const paths = () => group.tabs.map((tab) => ("path" in tab ? tab.path : ""));
    log.length = 0;

    tabs.reorder(GROUP, 2, 0);
    expect(paths()).toEqual(["c.md", "a.md", "b.md"]);
    expect(group.activeTabIndex).toBe(0);
    tabs.reorder(GROUP, 1, 3);
    expect(paths()).toEqual(["c.md", "b.md", "a.md"]);
    expect(group.activeTabIndex).toBe(0);
    expect(log).toEqual(["strip", "strip"]); // redrawn and saved, nothing activated or mounted
  });

  it("leaves the strip alone for a drop either side of the tab itself", async () => {
    const { tabs, workspace, deps } = await withGroups();
    tabs.restore();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    vi.mocked(deps.saveGroups).mockClear();

    tabs.reorder(GROUP, 1, 1);
    tabs.reorder(GROUP, 1, 2);
    expect(workspace.focusedGroup().tabs.map((tab) => ("path" in tab ? tab.path : ""))).toEqual(["a.md", "b.md"]);
    expect(deps.saveGroups).not.toHaveBeenCalled();
  });

  it("moving a table is how it reaches the other group: it is then open only there", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("t.table.html");
    await tabs.openNew(GROUP);
    await tabs.moveToOtherGroup(GROUP, 0);
    const [left, right] = workspace.groups();
    expect(left.tabs).toEqual([{ kind: "empty" }]);
    expect(right.tabs).toEqual([{ kind: "table", path: "t.table.html" }]);

    tabs.focusGroup(left.id);
    vi.mocked(deps.loadFile).mockClear();
    await tabs.openEntry("t.table.html");
    expect(workspace.focusedGroup()).toBe(right);
    expect(deps.loadFile).not.toHaveBeenCalled();
  });

  it("moving a document the other group already shows focuses that tab and drops this one's reference", async () => {
    const { tabs, workspace, deps } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.split();
    const [left, right] = workspace.groups();

    await tabs.moveToOtherGroup(left.id, 0);
    expect(workspace.groups()).toEqual([right]);
    expect(right.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(deps.documents.release).toHaveBeenCalledTimes(1);
  });

  // Its cached editor state is the old pane's, wired to that pane's saves.
  it("moving a Source mode tab leaves its view state behind, so the new pane reads the file again", async () => {
    const { tabs, workspace } = await withGroups();
    workspace.focusedGroup().tabs = [
      { kind: "applet-source", path: "tool.applet.html", state: {} as never },
      { kind: "empty" },
    ];
    await tabs.moveToOtherGroup(GROUP, 0);
    expect(workspace.groups()[1].tabs).toEqual([{ kind: "applet-source", path: "tool.applet.html", state: undefined }]);
  });

  it("closes every tab but one, releasing their documents and showing the one kept", async () => {
    const { tabs, workspace, deps, log } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    await tabs.openNew(GROUP);
    log.length = 0;

    await tabs.closeOthers(GROUP, 0);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
    expect(deps.documents.release).toHaveBeenCalledWith("b.md");
    expect(log).toContain("mount document a.md");
  });

  it("closes every tab at once, down to one empty tab when the group is the only one", async () => {
    const { tabs, workspace, deps, log } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");
    log.length = 0;

    await tabs.closeAll(GROUP);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "empty" }]);
    expect(deps.documents.release).toHaveBeenCalledWith("a.md");
    expect(deps.documents.release).toHaveBeenCalledWith("b.md");
    expect(log).not.toContain("mount document a.md");
  });

  it("closes the group itself when every tab in it closes beside another", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openToSide("b.md");
    const [left] = workspace.groups();

    await tabs.closeAll(left.id);
    expect(workspace.groups().map((group) => group.tabs)).toEqual([
      [{ kind: "document", path: "b.md", documentType: "note" }],
    ]);
  });

  it("splits from a pill: the tab right-clicked, not the active one", async () => {
    const { tabs, workspace } = await withGroups();
    await tabs.openEntry("a.md");
    await tabs.openNew(GROUP);
    await tabs.openEntry("b.md");

    await tabs.split({ groupId: GROUP, index: 0 });
    const [left, right] = workspace.groups();
    expect(left.tabs[left.activeTabIndex]).toEqual({ kind: "document", path: "b.md", documentType: "note" });
    expect(right.tabs).toEqual([{ kind: "document", path: "a.md", documentType: "note" }]);
  });

  it("drops a restored group none of whose tabs survive, focusing the one that does", async () => {
    const { tabs, workspace } = await withGroups({
      layout: persisted(
        [
          { tabs: [{ kind: "document", path: "data.zip" }], activeTabIndex: 0 },
          { tabs: [{ kind: "image", path: "b.png" }], activeTabIndex: 0 },
        ],
        0,
      ),
    });
    await launch(tabs);
    expect(workspace.groups()).toHaveLength(1);
    expect(workspace.focusedGroup().tabs).toEqual([{ kind: "image", path: "b.png" }]);
  });
});

describe("a pair that scrolls as one", () => {
  // Two groups on a.md, the right one focused, as a split leaves them. The
  // pair holds until `unpair`: the editor area's answer, which it reads off
  // the panes.
  async function pair() {
    let paired = true;
    const context = await setup({
      loadFile: vi.fn(async (path: string) => servedFile(path)),
      scrollPartner: (group) => (paired ? context.workspace.groups().find((other) => other !== group) : undefined),
    });
    await context.tabs.openEntry("a.md");
    await context.tabs.split();
    const shows = () =>
      context.workspace.groups().map((group) => {
        const tab = context.workspace.activeTabOf(group);
        return tabPath(tab) ?? tab.kind;
      });
    const unpair = () => {
      paired = false;
    };
    return { ...context, shows, unpair };
  }

  it("opens a note opened in place on either side on the other side too, focus staying put", async () => {
    const { tabs, workspace, shows } = await pair();
    const [left, right] = workspace.groups();
    await tabs.openEntry("b.md");
    expect(shows()).toEqual(["b.md", "b.md"]);
    expect(workspace.focusedGroup()).toBe(right);

    tabs.focusGroup(left.id);
    await tabs.openSpacePath("c.md");
    expect(shows()).toEqual(["c.md", "c.md"]);
    expect(workspace.focusedGroup()).toBe(left);
    expect([left.tabs.length, right.tabs.length]).toEqual([1, 1]);
  });

  it("takes the other side along on Back", async () => {
    const { tabs, shows } = await pair();
    await tabs.openEntry("b.md");
    await tabs.go("back");
    expect(shows()).toEqual(["a.md", "a.md"]);
  });

  it("brings the other side to its own tab of the note when it has one", async () => {
    const { tabs, workspace, shows } = await pair();
    const [left] = workspace.groups();
    left.tabs.push({ kind: "document", path: "c.md", documentType: "note" });
    await tabs.openEntry("c.md");
    expect(shows()).toEqual(["c.md", "c.md"]);
    expect(left.tabs.map((tab) => tabPath(tab) ?? false)).toEqual(["a.md", "c.md"]);
  });

  it("leaves the other side for a new tab, anything but a note, a note only ever read, and no pair", async () => {
    const { tabs, shows, unpair } = await pair();
    await tabs.openEntryBeside("b.md");
    expect(shows()).toEqual(["a.md", "b.md"]);
    await tabs.openEntry("t.table.html");
    expect(shows()).toEqual(["a.md", "t.table.html"]);
    await tabs.openSpacePath("lib:abc/x.md");
    expect(shows()).toEqual(["a.md", "lib:abc/x.md"]);
    unpair();
    await tabs.openEntry("d.md");
    expect(shows()).toEqual(["a.md", "d.md"]);
  });

  it("shows a note that can't be read on both sides, the pair holding until it comes", async () => {
    const { tabs, workspace, shows, deps } = await pair();
    vi.useFakeTimers();
    onTestFinished(() => void vi.useRealTimers());
    vi.mocked(deps.loadFile).mockRejectedValue(new TypeError("Failed to fetch"));
    await tabs.openEntry("b.md");
    expect(shows()).toEqual(["b.md", "b.md"]);
    expect(vi.mocked(deps.showReadFailure).mock.calls.map(([group]) => group)).toEqual(workspace.groups().toReversed());

    vi.mocked(deps.loadFile).mockImplementation(async (path) => servedFile(path));
    vi.mocked(deps.mount).mockClear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(vi.mocked(deps.mount).mock.calls.map(([, tab]) => tabPath(tab))).toEqual(["b.md", "b.md"]);
    expect(deps.notify).not.toHaveBeenCalled();
  });

  it("leaves the other side alone when it moved on while the open was loading", async () => {
    const { tabs, workspace, shows, deps } = await pair();
    const [left] = workspace.groups();
    let release = () => {};
    vi.mocked(deps.loadFile).mockImplementationOnce(async (path: string) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return servedFile(path);
    });
    const opening = tabs.openEntry("b.md");
    tabs.focusGroup(left.id);
    await tabs.openEntryBeside("c.md");
    release();
    await opening;
    expect(shows()).toEqual(["c.md", "b.md"]);
  });
});

describe("Back and Forward", () => {
  const paths = (workspace: { activeTab(): Tab }) => {
    const tab = workspace.activeTab();
    return tab.kind === "empty"
      ? "empty"
      : tab.kind === "skill"
        ? tab.address
        : tab.kind === "trash"
          ? tab.name
          : tab.path;
  };

  it("walks the places an open replaced in place, and a new open drops what lay ahead", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openEntry("c.md");
    expect([tabs.canGo("back"), tabs.canGo("forward")]).toEqual([true, false]);

    await tabs.go("back");
    await tabs.go("back");
    expect(paths(workspace)).toBe("a.md");
    expect([tabs.canGo("back"), tabs.canGo("forward")]).toEqual([false, true]);
    await tabs.go("forward");
    expect(paths(workspace)).toBe("b.md");

    await tabs.openEntry("d.md");
    expect(tabs.canGo("forward")).toBe(false);
    await tabs.go("back");
    expect(paths(workspace)).toBe("b.md");
    expect(workspace.focusedGroup().tabs).toHaveLength(1);
  });

  it("keeps one history per tab, and a new tab starts with none", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openNew(GROUP);
    expect(tabs.canGo("back")).toBe(false);
    await tabs.openEntry("c.md");
    expect(tabs.canGo("back")).toBe(false);
    await tabs.switchTo(GROUP, 0);
    expect(tabs.canGo("back")).toBe(true);
    expect(workspace.focusedGroup().tabs.map((tab) => tabPath(tab) ?? false)).toEqual(["b.md", "c.md"]);
  });

  it("takes another view of the same place for no step", async () => {
    const applet = { kind: "applet", path: "tool.applet.html", source: "", html: "" } as unknown as FileResponse;
    const { tabs } = await setup({ loadFile: vi.fn(async () => applet) });
    await tabs.openEntry("tool.applet.html");
    await tabs.openAppletCode("tool.applet.html");
    expect(tabs.canGo("back")).toBe(false);
  });

  it("lands a document where it was left", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    // What the pane writes back as the next tab mounts.
    const a = workspace.activeTab();
    await tabs.openEntry("b.md");
    if (a.kind === "document") {
      a.scrollTop = 420;
      a.readingScrollTop = 900;
    }
    await tabs.go("back");
    expect(workspace.activeTab()).toMatchObject({
      kind: "document",
      path: "a.md",
      scrollTop: 420,
      readingScrollTop: 900,
    });
  });

  it("focuses another tab already showing the place, leaving this one as it was", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openEntryBeside("a.md");
    await tabs.switchTo(GROUP, 0);
    await tabs.go("back");
    expect(workspace.focusedGroup().activeTabIndex).toBe(1);
    expect(workspace.focusedGroup().tabs[0]).toMatchObject({ path: "b.md" });
    await tabs.switchTo(GROUP, 0);
    expect(tabs.canGo("back")).toBe(true);
  });

  it("follows a move and forgets a delete", async () => {
    const { tabs, workspace, deps } = await setup();
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    await tabs.openEntry("c.md");
    tabs.repath("a.md", "moved/a.md");
    tabs.dropDeleted("b.md");
    await tabs.go("back");
    expect(paths(workspace)).toBe("moved/a.md");
    expect(deps.loadFile).toHaveBeenLastCalledWith("moved/a.md");
    expect(tabs.canGo("back")).toBe(false);
  });

  it("keeps the way back for a tab whose file was deleted", async () => {
    const { tabs, workspace } = await setup();
    await tabs.openEntry("notes/a.md");
    await tabs.openEntry("notes/b.md");
    tabs.dropDeleted("notes/b.md");
    await vi.waitFor(() => expect(workspace.activeTab()).toMatchObject({ kind: "gallery", path: "notes" }));
    await tabs.go("back");
    expect(paths(workspace)).toBe("notes/a.md");
  });

  it("tells its listeners when what a step would do may have changed", async () => {
    const { tabs } = await setup();
    const changed = vi.fn();
    tabs.onHistoryChange(changed);
    await tabs.openEntry("a.md");
    await tabs.openEntry("b.md");
    changed.mockClear();
    tabs.dropDeleted("a.md");
    expect(changed).toHaveBeenCalled();
    expect(tabs.canGo("back")).toBe(false);
  });
});
