// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { serializeFlowFile } from "../../../../src/protocol/flowHtml.ts";
import type { FlowNodeInstance } from "../../../../src/protocol/types.ts";
import { ApiError, type FlowFileResponse, type Tab } from "../../../../web/core/apiClient.ts";
import type { FlowViewDeps } from "../../../../web/flow/xyflowAdapter.ts";
import { createDialogService } from "../../../../web/services/dialog.ts";
import { createOutsideEdits } from "../../../../web/services/outsideEdits.ts";
import { createSaveQueue } from "../../../../web/services/saveQueue.ts";
import { createSpaceChanges } from "../../../../web/services/spaceChanges.ts";
import { createThreadReviews } from "../../../../web/services/threadReviews.ts";
import { MEDIA_MENU } from "../../../../web/services/videoMenu.ts";
import { createFlowPane } from "../../../../web/view/panes/flowPane.ts";
import { emptyModelLists } from "../../support/emptyModelLists.ts";
import { testMetadataProperties } from "../../support/metadataProperties.ts";
import { testPreviewSources } from "../../support/previewSources.ts";

type PaneHooks = Pick<
  FlowViewDeps,
  | "problems"
  | "spent"
  | "onRunsChange"
  | "previewResult"
  | "onViewportChange"
  | "onAppModeChange"
  | "onSelectedNodeChange"
  | "showNodeInfo"
>;

// The graph is xyflow's, and not what this pane adds; a stand-in keeps the
// test to the pane's own contract, and to the hooks the pane hands it.
const canvas = vi.hoisted(() => ({
  deps: undefined as undefined | PaneHooks,
  setMetadata: undefined as undefined | ((metadata: unknown) => void),
  render: undefined as undefined | ((file: unknown, local?: unknown) => void),
  differs: false,
  setDefaultView: undefined as undefined | (() => Promise<boolean>),
  selected: undefined as undefined | FlowNodeInstance,
  appMode: false,
  readerChanged: vi.fn(),
}));
vi.mock("../../../../web/flow/xyflowAdapter.ts", () => ({
  createFlowView: (_elements: unknown, deps: PaneHooks) => {
    canvas.deps = deps;
    canvas.setMetadata = vi.fn();
    canvas.render = vi.fn();
    canvas.setDefaultView = vi.fn(async () => true);
    return {
      render: canvas.render,
      defaultViewDiffers: () => canvas.differs,
      setDefaultView: canvas.setDefaultView,
      clear: vi.fn(),
      getFileName: () => undefined,
      isAppModeActive: () => canvas.appMode,
      selectedNode: () => canvas.selected,
      hasTransient: () => false,
      dismissTransient: vi.fn(),
      setMetadata: canvas.setMetadata,
      setRunCount: vi.fn(),
      review: vi.fn(),
      reveal: vi.fn(),
      reader: { changed: canvas.readerChanged },
    };
  },
}));

function file(overrides: Partial<FlowFileResponse> = {}): FlowFileResponse {
  return {
    kind: "flow",
    path: "flows/update.flow.html",
    revision: "rev-1",
    version: "1.0",
    graph: { nodes: [], edges: [] },
    capabilities: [],
    grantedCapabilities: [],
    runsUnattended: false,
    ...overrides,
  };
}

function setup(reportProblems = vi.fn(), hooks: Record<string, unknown> = {}) {
  return createFlowPane({
    loadFile: vi.fn(),
    reviews: createThreadReviews(vi.fn()),
    noteRevision: vi.fn(),
    pendingContent: () => undefined,
    reportProblems,
    modelLists: emptyModelLists(),
    metadataProperties: testMetadataProperties(),
    previewSources: testPreviewSources(),
    contextMenu: { open: vi.fn(), close: vi.fn(), isOpen: () => false },
    dialog: createDialogService(),
    openPath: vi.fn(),
    onRendered: vi.fn(),
    onViewChange: vi.fn(),
    besideDocument: () => undefined,
    onBesideChange: () => () => {},
    ...hooks,
  } as never);
}

type FlowTab = Extract<Tab, { kind: "flow" }>;

const current = { isCurrent: () => true };
const DESCRIPTION = { key: "description", values: ["Updates settings"] };
const tab = { kind: "flow" as const, path: "flows/update.flow.html" };

function descriptionField(pane: { properties?: HTMLElement }): HTMLTextAreaElement | null {
  return pane.properties?.querySelector('[data-key="description"] textarea') ?? null;
}

describe("flowPane", () => {
  it.each(["Keep", "Discard"])("takes a pending graph off the graph until %s", async (decision) => {
    const queue = createSaveQueue({ putFile: vi.fn() });
    const revision = decision === "Keep" ? "rev-2" : "rev-1";
    const pending = {
      id: "thread",
      setId: "set",
      version: 1,
      changes: [{ path: tab.path, kind: "edit" as const }],
      jobs: 0,
      recoveries: 0,
    };
    let waiting = true;
    const changes = createSpaceChanges({
      treeChanges: () => "stable",
      fetch: async () => ({
        space: "stable",
        reviews: waiting ? [pending] : [],
        files: { [tab.path]: waiting ? "draft" : revision },
      }),
    });
    const loadFile = vi.fn(async () => file({ revision }));
    const pane = setup(vi.fn(), {
      reviews: changes.reviews,
      noteRevision: queue.noteRevision,
      pendingContent: queue.pendingContent,
      loadFile,
    });
    const reloadPath = vi.fn(async () => pane.setInput(tab, current));
    const stop = changes.followFiles(
      createOutsideEdits({ queue, tabs: { openCopies: () => [tab.path], reloadPath, dropGone: vi.fn() } }),
    );
    try {
      await pane.setInput(tab, current, file({ metadata: [DESCRIPTION] }));
      const graph = pane.element.querySelector<HTMLElement>(".flow-pane");
      changes.reviews.refresh();
      await vi.waitFor(() => expect(graph?.inert).toBe(true));
      expect(pane.toolbar?.hidden).toBe(true);
      expect(pane.flowView.clear).toHaveBeenCalledOnce();
      // On screen still, with no graph to read.
      expect(pane.path()).toBe(tab.path);
      expect(descriptionField(pane)).toBeNull();
      expect(pane.element.querySelector(".flow-locked-notice")?.textContent).toContain("Keep or discard");
      await pane.setInput(tab, current, file({ revision: "stale" }));
      changes.reviews.refresh();
      await Promise.resolve();
      expect(loadFile).not.toHaveBeenCalled();
      expect(reloadPath).not.toHaveBeenCalled();
      expect(canvas.render).toHaveBeenCalledOnce();
      waiting = false;
      changes.reviews.refresh();
      await vi.waitFor(() => expect(graph?.inert).toBe(false));
      expect(pane.toolbar?.hidden).toBe(false);
      expect(reloadPath).toHaveBeenCalledExactlyOnceWith(tab.path);
      expect(canvas.render).toHaveBeenLastCalledWith(file({ revision }), expect.anything());
      expect(queue.settledRevision(tab.path)).toBe(revision);
    } finally {
      stop();
      pane.dispose();
    }
  });

  it("holds a restored Flow refused before the first review poll without adopting a base over queued edits", async () => {
    const noteRevision = vi.fn();
    const pane = setup(vi.fn(), {
      loadFile: vi.fn().mockRejectedValue(new ApiError("Review first", 409)),
      pendingContent: () => "queued",
      noteRevision,
    });
    expect(pane.path()).toBeUndefined();
    await pane.setInput(tab, current);
    expect(pane.path()).toBe(tab.path);
    expect(pane.element.querySelector<HTMLElement>(".flow-pane")?.inert).toBe(true);
    expect(canvas.render).not.toHaveBeenCalled();
    expect(noteRevision).not.toHaveBeenCalled();
    pane.dispose();
  });

  it("counts a generation's notes as notices on the Flow that ran it, and logs one with none plainly", async () => {
    const logEntry = vi.fn();
    const notices = { begin: vi.fn(), add: vi.fn() };
    const onRunCount = vi.fn();
    const pane = setup(vi.fn(), { logEntry, notices, onRunCount });
    await pane.setInput(tab, current, file());

    // Runs going side by side start the bar's count over once, as the first does.
    const run = {
      id: 1,
      number: 1,
      flowPath: "flows/update.flow.html",
      startedAt: Date.now(),
      jobs: [],
      starts: [],
      startingJob: false,
      nodes: [],
      cancel: vi.fn(),
    };
    canvas.deps?.onRunsChange([run]);
    canvas.deps?.onRunsChange([run, { ...run, id: 2, number: 2 }]);
    expect(notices.begin).toHaveBeenCalledTimes(1);
    expect(notices.begin).toHaveBeenCalledWith("flows/update.flow.html", "run");
    expect(onRunCount).toHaveBeenLastCalledWith(2);

    // The run names its Flow: the pane may show another by the time it settles.
    const notes = ["mode: used omni_reference (a frame came)"];
    const clip = { media: "video" as const, model: "h/seedance_2_5", path: "clips/a.mp4", reused: false };
    canvas.deps?.spent("flows/other.flow.html", { ...clip, cost: { amount: 15, unit: "credits" }, notes });
    expect(notices.add).toHaveBeenCalledWith("flows/other.flow.html", "run", {
      level: "info",
      kind: "VIDEO",
      label: "Generate Video · h/seedance_2_5",
      content: "Quoted 15 credits · clips/a.mp4\nmode: used omni_reference (a frame came)",
      count: 1,
    });
    expect(logEntry).not.toHaveBeenCalled();

    canvas.deps?.spent("flows/other.flow.html", { ...clip, reused: true });
    expect(logEntry).toHaveBeenCalledWith(
      "info",
      "VIDEO",
      "Generate Video · h/seedance_2_5",
      "Reused, nothing spent · clips/a.mp4",
    );
    expect(notices.add).toHaveBeenCalledTimes(1);
  });

  it("previews a result's file over the pane, holding its keys off the graph and pointing the assistant and the Info tab at it until it closes", async () => {
    const openPath = vi.fn();
    const contextMenu = { open: vi.fn(), close: vi.fn(), isOpen: () => false };
    const pane = setup(vi.fn(), { openPath, contextMenu });
    document.body.append(pane.element);
    await pane.setInput(tab, current, file());
    const canvasPane = pane.element.querySelector(".flow-pane") as HTMLElement;
    canvasPane.focus();

    expect(pane.selectedFile?.()).toBeUndefined();
    canvas.deps?.previewResult("art/a-0123456789ab.png");
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    expect(preview.hidden).toBe(false);
    expect(preview.querySelector("img")?.getAttribute("src")).toBe("/raw?path=art/a-0123456789ab.png");
    expect(document.activeElement).toBe(pane.element);
    expect(pane.hasTransient?.()).toBe(true);
    expect(pane.selectedFile?.()).toEqual({ path: "art/a-0123456789ab.png", previewing: true });
    expect([pane.inspector?.hidden, pane.inspector?.querySelector(".meta-value")?.textContent]).toEqual([
      false,
      "a-0123456789ab.png",
    ]);

    // One file: no arrows, and nothing opens in place, only from its ⋮.
    const enter = new KeyboardEvent("keydown", { key: "Enter", cancelable: true });
    pane.element.dispatchEvent(enter);
    preview.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    expect([enter.defaultPrevented, openPath.mock.calls.length]).toEqual([false, 0]);
    expect(preview.querySelectorAll('.file-preview-nav:not([aria-disabled="true"])')).toHaveLength(0);
    (preview.querySelector(".media-hud-more") as HTMLButtonElement).click();
    expect(contextMenu.open).toHaveBeenCalledWith(
      expect.objectContaining({
        menu: MEDIA_MENU,
        arg: { file: "art/a-0123456789ab.png", bookmark: "art/a-0123456789ab.png", context: "" },
      }),
    );

    pane.dismissTransient?.();
    expect(preview.hidden).toBe(true);
    expect(document.activeElement).toBe(canvasPane);
    expect(pane.hasTransient?.()).toBe(false);
    expect(pane.selectedFile?.()).toBeUndefined();
    expect(pane.inspector?.hidden).toBe(true);

    // A tab that leaves the Flow takes the preview with it.
    canvas.deps?.previewResult("art/a-0123456789ab.png");
    pane.clearInput();
    expect(preview.hidden).toBe(true);
    pane.element.remove();
  });

  it("previews the rendered canvas result without selecting a file or offering its menu", async () => {
    const contextMenu = { open: vi.fn(), close: vi.fn(), isOpen: () => false };
    const pane = setup(vi.fn(), { contextMenu });
    document.body.append(pane.element);
    await pane.setInput(tab, current, file());

    const result = { name: "poster.png", url: "data:image/png;base64,AAAA" };
    canvas.deps?.previewResult(result);
    const preview = pane.element.querySelector(".file-preview") as HTMLElement;
    const image = preview.querySelector("img") as HTMLImageElement;
    expect(preview.hidden).toBe(false);
    expect(image.getAttribute("src")).toBe(result.url);
    expect(pane.selectedFile?.()).toBeUndefined();
    expect(preview.querySelector(".media-hud-more")).toBeNull();
    image.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
    expect(contextMenu.open).not.toHaveBeenCalled();

    pane.dismissTransient?.();
    expect(preview.hidden).toBe(true);
    expect(pane.hasTransient?.()).toBe(false);
    pane.element.remove();
  });

  it("shows the selected node's facts in Info, gives way to a result's preview, and comes back as it closes", async () => {
    const pane = setup();
    document.body.append(pane.element);
    await pane.setInput(tab, current, file());
    const select = (node: FlowNodeInstance | undefined) => {
      canvas.selected = node;
      canvas.deps?.onSelectedNodeChange();
    };
    const shownInInfo = () =>
      [...(pane.inspector?.querySelectorAll<HTMLElement>(".inspector-section:not([hidden])") ?? [])].map((section) => [
        section.querySelector(".inspector-section-title")?.textContent,
        ...[...section.querySelectorAll(".meta-row")].map(
          (row) => `${row.querySelector(".meta-key")?.textContent}: ${row.querySelector(".meta-value")?.textContent}`,
        ),
      ]);
    const joinFacts = [
      "Selected Node",
      "Type: Text / Join Text",
      "About: Texts, joined by a separator.",
      "Id: joinText-1",
      "Current version: 1.0",
      "Saved version: 0.9",
    ];

    select({
      id: "joinText-1",
      type: "joinText",
      typeVersion: "0.9",
      position: { x: 0, y: 0 },
      config: { separator: ", " },
    });
    expect([pane.inspector?.hidden, shownInInfo()]).toEqual([false, [joinFacts]]);

    canvas.deps?.previewResult("art/a-0123456789ab.png");
    expect(shownInInfo().map(([title]) => title)).toEqual(["Selected Image"]);
    pane.dismissTransient?.();
    expect(shownInInfo()).toEqual([joinFacts]);

    // An Applet's Path is the folder holding it on disk, as every Path in
    // Info, its stored path read from the Flow's folder.
    select({
      id: "applet-1",
      type: "applet",
      position: { x: 0, y: 0 },
      config: { appletPath: "tools/count.applet.html" },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(shownInInfo()[0]?.at(-1)).toBe("Path: /home/me/space/flows/tools");

    select(undefined);
    expect([pane.inspector?.hidden, shownInInfo()]).toEqual([true, []]);
    pane.element.remove();
  });

  it("lists what Pragma doesn't use of the selected node under its facts, following each change", async () => {
    const pane = setup();
    await pane.setInput(tab, current, file());
    const shown = (node: object) => {
      canvas.selected = { id: "text-1", type: "text", position: { x: 0, y: 0 }, config: {}, ...node };
      canvas.deps?.onSelectedNodeChange();
      const group = pane.inspector?.querySelector(".meta-rows > .meta-row ~ .meta-unused:last-child");
      return group && [...group.querySelectorAll(".caption, .meta-key, .meta-value")].map((each) => each.textContent);
    };

    expect(shown({ config: { text: "Hi" } })).toBeNull();
    const held = { later: "For the intro.", pins: [{ a: 1 }], config: { text: "Hi", take: "4", reuse: "" } };
    expect(shown(held)).toEqual([
      "Not used by Pragma",
      ...["later", "For the intro."],
      ...["pins", '[{"a":1}]'],
      ...["take", "4"],
      ...["reuse", "blank"],
    ]);
    expect(shown({ ...held, later: "For the outro." })?.slice(1, 3)).toEqual(["later", "For the outro."]);
    expect(shown({})).toBeNull();

    // No type to say what its settings are for: each is one nothing uses.
    expect(shown({ type: "laterType", config: { scale: 2 } })?.slice(1)).toEqual(["scale", "2"]);
    const [, long] = shown({ later: "x".repeat(5000) })?.slice(1) ?? [];
    expect([long?.length, long?.at(-1)]).toEqual([1000, "…"]);
    canvas.selected = undefined;
  });

  it("shows the Info tab on the node menu's Show info, marking the node's section there", async () => {
    const showInfo = vi.fn();
    const pane = setup(vi.fn(), { showInfo });
    await pane.setInput(tab, current, file());
    canvas.selected = { id: "joinText-1", type: "joinText", position: { x: 0, y: 0 }, config: {} };
    canvas.deps?.onSelectedNodeChange();

    canvas.deps?.showNodeInfo();
    const section = pane.inspector?.querySelector<HTMLElement>(".inspector-section:not([hidden])");
    expect([showInfo.mock.calls.length, section?.textContent?.startsWith("Selected Node")]).toEqual([1, true]);
    expect(section?.querySelector(".flash-heading.flash + .flash-body")?.textContent).toContain("joinText-1");
    expect(section?.classList.contains("flash")).toBe(false);
    canvas.selected = undefined;
  });

  it("shows the flow's description to edit in its Properties-tab section, and nothing of it in Info", async () => {
    const pane = setup();
    expect(pane.inspector?.hidden).toBe(true);
    expect(pane.properties?.hidden).toBe(true);

    await pane.setInput(tab, current, file());
    expect(pane.properties?.hidden).toBe(false);
    expect(pane.properties?.hasAttribute("data-empty")).toBe(true);

    await pane.setInput(tab, current, file({ metadata: [DESCRIPTION] }));
    expect(descriptionField(pane)?.value).toBe("Updates settings");
  });

  it("saves an edited description through the graph, keeping the other keys", async () => {
    const pane = setup();
    const tags = { key: "tags", values: ["settings"] };
    await pane.setInput(tab, current, file({ metadata: [DESCRIPTION, tags] }));
    const field = descriptionField(pane);
    if (!field) throw new Error("no description field");
    field.value = "Updates every setting.";
    field.dispatchEvent(new Event("input"));
    expect(canvas.setMetadata).toHaveBeenLastCalledWith([
      { key: "description", values: ["Updates every setting."] },
      tags,
    ]);
  });

  it("shows any other key as a property, saved through the graph, and only shows a locked flow's", async () => {
    const pane = setup();
    await pane.setInput(tab, current, file({ metadata: [DESCRIPTION, { key: "status", values: ["draft"] }] }));
    const field = pane.properties?.querySelector<HTMLTextAreaElement>('[data-key="status"] textarea');
    if (!field) throw new Error("no status field");
    field.value = "done";
    field.dispatchEvent(new Event("input"));
    expect(canvas.setMetadata).toHaveBeenLastCalledWith([DESCRIPTION, { key: "status", values: ["done"] }]);

    await pane.setInput(
      tab,
      current,
      file({ metadata: [{ key: "status", values: ["draft"] }], locked: "newer-format" }),
    );
    expect(pane.properties?.querySelector("textarea")).toBeNull();
    expect(pane.properties?.textContent).toContain("draft");
  });

  it("opens on the copy still queued for it, not the fetch, keeping what only the server reads", async () => {
    const noteRevision = vi.fn();
    const node = { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} };
    const queued = serializeFlowFile({
      version: "1.0",
      name: "Queued",
      metadata: [{ key: "description", values: ["Queued"] }],
      graph: { nodes: [node], edges: [] },
    });
    const pane = setup(vi.fn(), {
      noteRevision,
      pendingContent: (path: string) => (path === tab.path ? queued : undefined),
    });
    await pane.setInput(tab, current, file({ metadata: [DESCRIPTION], grantedCapabilities: ["fs:read"] }));

    expect(noteRevision).not.toHaveBeenCalled();
    expect(canvas.render).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Queued",
        metadata: [{ key: "description", values: ["Queued"] }],
        graph: { nodes: [node], edges: [] },
        grantedCapabilities: ["fs:read"],
      }),
      expect.anything(),
    );
    expect(descriptionField(pane)?.value).toBe("Queued");
  });

  it("takes the fetch's revision when nothing is queued for it", async () => {
    const noteRevision = vi.fn();
    const pane = setup(vi.fn(), { noteRevision });
    await pane.setInput(tab, current, file());
    expect(noteRevision).toHaveBeenCalledWith(tab.path, "rev-1");
  });

  it("clearInput hides the section", async () => {
    const pane = setup();
    await pane.setInput(tab, current, file({ metadata: [DESCRIPTION] }));
    pane.clearInput();

    expect(pane.properties?.hidden).toBe(true);
    expect(descriptionField(pane)).toBeNull();
    expect(pane.path()).toBeUndefined();
  });

  it("reports the flow's problems as it opens and after every change", async () => {
    const reportProblems = vi.fn();
    const pane = setup(reportProblems);
    const node = { id: "show-1", type: "showText", position: { x: 0, y: 0 }, config: {} };
    const next = { ...node, id: "show-2" };
    const wire = { id: "e", source: "show-1", sourcePort: "reply", target: "show-2", targetPort: "text" };
    await pane.setInput(tab, current, file({ graph: { nodes: [node, next], edges: [wire] } }));
    expect(reportProblems).toHaveBeenCalledWith("flows/update.flow.html", [
      'Show Text "show-1": a wire comes out of "reply", a pin it doesn\'t have.',
    ]);

    canvas.deps?.problems.onGraphChange("flows/update.flow.html", { nodes: [node, next], edges: [] });
    expect(reportProblems).toHaveBeenLastCalledWith("flows/update.flow.html", []);
  });

  it("offers Try on in the toolbar only while the graph shows a Button, naming the document beside", async () => {
    let beside: { path: string } | undefined;
    const listeners = new Set<() => void>();
    const pane = setup(vi.fn(), {
      saveAppMode: vi.fn(async () => undefined),
      besideDocument: () => beside,
      onBesideChange: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    const tryOn = pane.toolbar?.querySelector<HTMLElement>(".flow-try-on");
    const button = { id: "btn", type: "button", position: { x: 0, y: 0 }, config: {} };
    await pane.setInput(tab, current, file());
    expect(tryOn?.hidden).toBe(true);

    canvas.deps?.problems.onGraphChange("flows/update.flow.html", { nodes: [button], edges: [] });
    expect([tryOn?.hidden, tryOn?.textContent]).toEqual([false, "Try on…"]);
    expect(pane.element.querySelector(".flow-try-on")).toBeNull();
    beside = { path: "notes/sample-scene.md" };
    for (const listener of listeners) listener();
    expect(tryOn?.textContent).toBe("Try on sample-scene");

    // App mode's form has no cards to run.
    canvas.appMode = true;
    canvas.deps?.onAppModeChange(true);
    expect(tryOn?.hidden).toBe(true);
    canvas.deps?.problems.onGraphChange("flows/update.flow.html", { nodes: [button], edges: [] });
    expect(tryOn?.hidden).toBe(true);
    canvas.appMode = false;
    canvas.deps?.onAppModeChange(false);
    expect(tryOn?.hidden).toBe(false);

    pane.clearInput();
    expect(tryOn?.hidden).toBe(true);
    await pane.setInput(tab, current, file({ graph: { nodes: [button], edges: [] } }));
    expect(tryOn?.hidden).toBe(false);
    pane.dispose();
    expect(listeners.size).toBe(0);
  });

  it("tells what reads the graph beside it of another selection, problem or run", async () => {
    const pane = setup();
    await pane.setInput(tab, current, file());
    for (const change of [
      () => canvas.deps?.onSelectedNodeChange(),
      () => canvas.deps?.problems.fileMissing("load-1", 'No file at "a.md"'),
      () => canvas.deps?.onRunsChange([]),
    ]) {
      canvas.readerChanged.mockClear();
      change();
      expect(canvas.readerChanged).toHaveBeenCalledOnce();
    }
    pane.dispose();
  });

  it("counts a file a card found gone with the flow's problems, until it's found again or the flow reopens", async () => {
    const reportProblems = vi.fn();
    const pane = setup(reportProblems);
    const node = { id: "load-1", type: "loadNote", position: { x: 0, y: 0 }, config: { notePath: "gone.md" } };
    const opened = file({ graph: { nodes: [node], edges: [] } });
    await pane.setInput(tab, current, opened);
    expect(reportProblems).toHaveBeenLastCalledWith("flows/update.flow.html", []);

    canvas.deps?.problems.fileMissing("load-1", 'No file at "flows/gone.md"');
    expect(reportProblems).toHaveBeenLastCalledWith("flows/update.flow.html", [
      'Load Note "load-1": No file at "flows/gone.md"',
    ]);
    canvas.deps?.problems.fileMissing("load-1", undefined);
    expect(reportProblems).toHaveBeenLastCalledWith("flows/update.flow.html", []);

    // A reload builds the cards afresh, and they check again.
    canvas.deps?.problems.fileMissing("load-1", 'No file at "flows/gone.md"');
    await pane.setInput(tab, current, opened);
    expect(reportProblems).toHaveBeenLastCalledWith("flows/update.flow.html", []);
  });

  it("keeps where the graph was left on the shown tab, and shows each tab's over its file's", async () => {
    const onPlaceChange = vi.fn();
    const onViewChange = vi.fn();
    const pane = setup(vi.fn(), { onPlaceChange, onViewChange });
    const first: FlowTab = { kind: "flow", path: "flows/update.flow.html" };
    const second: FlowTab = { kind: "flow", path: "flows/other.flow.html", viewport: { x: 5, y: 6, zoom: 0.5 } };
    const saved = { x: 0, y: 0, zoom: 1 };
    await pane.setInput(first, current, file({ graph: { nodes: [], edges: [], viewport: saved } }));
    expect(canvas.render).toHaveBeenLastCalledWith(expect.objectContaining({ path: first.path }), {
      viewport: undefined,
      appMode: undefined,
    });

    canvas.deps?.onViewportChange({ x: 40, y: -20, zoom: 2 });
    expect(first.viewport).toEqual({ x: 40, y: -20, zoom: 2 });
    expect(onPlaceChange).toHaveBeenCalledTimes(1);

    await pane.setInput(second, current, file({ path: second.path }));
    expect(canvas.render).toHaveBeenLastCalledWith(expect.objectContaining({ path: second.path }), {
      viewport: second.viewport,
      appMode: undefined,
    });
    canvas.deps?.onViewportChange({ x: 1, y: 2, zoom: 1 });
    expect([first.viewport, second.viewport]).toEqual([
      { x: 40, y: -20, zoom: 2 },
      { x: 1, y: 2, zoom: 1 },
    ]);

    // Back on the first tab, its file read again: the tab's view, not the file's.
    await pane.setInput(first, current, file({ graph: { nodes: [], edges: [], viewport: saved } }));
    expect(canvas.render).toHaveBeenLastCalledWith(expect.objectContaining({ path: first.path }), {
      viewport: { x: 40, y: -20, zoom: 2 },
      appMode: undefined,
    });

    pane.clearInput();
    canvas.deps?.onViewportChange({ x: 9, y: 9, zoom: 1 });
    expect(first.viewport).toEqual({ x: 40, y: -20, zoom: 2 });
    expect(onPlaceChange).toHaveBeenCalledTimes(2);
    expect(onViewChange).toHaveBeenCalledTimes(2);
  });

  it("keeps App mode per Flow on this install, over what a file read brings", async () => {
    const saveAppMode = vi.fn(async () => undefined);
    const onViewChange = vi.fn();
    const pane = setup(vi.fn(), { saveAppMode, onViewChange });
    const other: FlowTab = { kind: "flow", path: "flows/other.flow.html" };
    await pane.setInput(tab, current, file());
    canvas.deps?.onAppModeChange(true);
    expect(saveAppMode).toHaveBeenCalledExactlyOnceWith(tab.path, true);
    expect(onViewChange).toHaveBeenCalledTimes(1);

    await pane.setInput(other, current, file({ path: other.path, localAppMode: true }));
    expect(canvas.render).toHaveBeenLastCalledWith(expect.objectContaining({ path: other.path }), {
      viewport: undefined,
      appMode: true,
    });
    // A read made before the switch's own save landed.
    await pane.setInput(tab, current, file());
    expect(canvas.render).toHaveBeenLastCalledWith(expect.objectContaining({ path: tab.path }), {
      viewport: undefined,
      appMode: true,
    });
  });

  it("sets the default view the graph offers, then lets this install's App mode go", async () => {
    const saveAppMode = vi.fn(async () => undefined);
    const pane = setup(vi.fn(), { saveAppMode });
    await pane.setInput(tab, current, file());
    expect(pane.defaultView?.tooltip).toBe(
      "Saves this position, zoom and App mode into the Flow, for every device and app.",
    );
    canvas.differs = true;
    expect(pane.defaultView?.differs()).toBe(true);

    canvas.deps?.onAppModeChange(true);
    expect(await pane.defaultView?.set()).toBe(true);
    expect(canvas.setDefaultView).toHaveBeenCalledTimes(1);
    expect(saveAppMode.mock.calls).toEqual([
      [tab.path, true],
      [tab.path, true],
    ]);

    vi.mocked(canvas.setDefaultView as () => Promise<boolean>).mockResolvedValueOnce(false);
    expect(await pane.defaultView?.set()).toBe(false);
    expect(saveAppMode).toHaveBeenCalledTimes(2);
    canvas.differs = false;
  });
});
