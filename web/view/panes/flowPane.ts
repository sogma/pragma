// The Flow pane: a `.flow.html` graph drawn through xyflow, with App mode
// as its alternate view. Adapts createFlowView to the EditorPane contract;
// the pane builds its own DOM (flow/flowElements.ts), so any number can
// exist.

import { spendEntry } from "../../../src/protocol/flowExecutors.ts";
import { basenameOf } from "../../../src/protocol/rootedPath.ts";
import type { FlowGraph } from "../../../src/protocol/types.ts";
import { ApiError, type FileResponse, type FlowFileResponse, postFlowAppMode, type Tab } from "../../core/apiClient.ts";
import { readFlowHtml } from "../../core/htmlFiles.ts";
import { scopeOfTab } from "../../core/tabContext.ts";
import {
  createPanePreview,
  createSelectedSection,
  type FilePreviewDeps,
  type PreviewFile,
  type PreviewSources,
  previewedFile,
  type SelectedReads,
  type SelectedSection,
  servedPreviewSources,
} from "../../filePreview.ts";
import { type MediaResult, mediaDrawing } from "../../flow/cardMedia.ts";
import { createFlowElements } from "../../flow/flowElements.ts";
import { createFlowJobs } from "../../flow/flowJobs.ts";
import { createFlowProblemReport } from "../../flow/flowProblemReport.ts";
import { createFlowProposals, type FlowProposals } from "../../flow/flowProposals.ts";
import type { FlowRunHost } from "../../flow/flowRun.ts";
import type { FlowPicture } from "../../flow/pickers.ts";
import { createSelectedNodeSection } from "../../flow/selectedNodeSection.ts";
import { createTryOn } from "../../flow/tryOn.ts";
import { createFlowView, type FlowView, type FlowViewDeps } from "../../flow/xyflowAdapter.ts";
import { flash } from "../../lib/flash.ts";
import { bindFrameStats } from "../../lib/frameStats.ts";
import type { OpenPlace } from "../../lib/openPlace.ts";
import type { EditorPane, EditorPaneDescriptor } from "../../services/editorPanes.ts";
import type { FileNotices } from "../../services/fileNotices.ts";
import type { FormatRegistry } from "../../services/formats.ts";
import type { ConsoleEntry, ConsoleEntryLevel } from "../../services/modelConsole.ts";
import type { SaveQueue } from "../../services/saveQueue.ts";
import { showStats } from "../../services/settings.ts";
import type { Tabs } from "../../services/tabs.ts";
import type { ThreadReviews } from "../../services/threadReviews.ts";
import type { MetadataProperties } from "../metadataProperties.ts";

export interface FlowPaneDeps
  extends Omit<
      FlowViewDeps,
      | "problems"
      | "spent"
      | "previewResult"
      | "viewContext"
      | "onRunsChange"
      | "onViewportChange"
      | "onAppModeChange"
      | "onSelectedNodeChange"
      | "showNodeInfo"
    >,
    FlowRunHost {
  // How many runs and jobs of the shown Flow are going, for the toolbar.
  onRunCount: (count: number) => void;
  // The pane wrote where the graph was left onto its tab, once a pan or
  // zoom ended.
  onPlaceChange: () => void;
  // The view shown changed: a pan, a zoom or an App mode switch.
  onViewChange: () => void;
  // Keeps whether the Flow at `path` shows App mode on this install.
  saveAppMode: (path: string, appMode: boolean) => Promise<void>;
  // The inspector's Info tab, shown.
  showInfo: () => void;
  // What a change from outside the pane did, on the group's status bar.
  announce: (text: string) => void;
  reportReadout: (text: string) => void;
  loadFile: (path: string) => Promise<FileResponse>;
  reviews: Pick<ThreadReviews, "owner" | "subscribe">;
  // The base the pane's next save names (see services/saveQueue.ts).
  noteRevision: (path: string, revision: string) => void;
  /** What is queued or held for `path` and not yet on disk. */
  pendingContent: (path: string) => string | undefined;
  // What's wrong with the flow (services/fileNotices.ts), as it opens, after
  // every change, and as its cards find a file gone.
  reportProblems: (path: string, problems: readonly string[]) => void;
  metadataProperties: () => MetadataProperties;
  // A Console entry. Each generation a run pays for gets one, notes and all.
  logEntry: (level: ConsoleEntryLevel, kind: string, label: string, content: string) => ConsoleEntry;
  // What the group's status bar counts of a run's notices.
  notices: Pick<FileNotices, "begin" | "add">;
  // What a result's preview and the Info section it fills read, and where
  // a link on a previewed page opens a file.
  previewSources: PreviewSources & SelectedReads;
  formats: Pick<FormatRegistry, "get">;
  openPath: (path: string, place?: OpenPlace) => void;
}

export interface FlowPane extends EditorPane {
  readonly kind: "flow";
  readonly flowView: FlowView;
  // The Flow shown, or the one held for review in its place.
  path(): string | undefined;
  // An assistant change to the Flow shown, reaching its graph.
  propose: FlowProposals["propose"];
  decideProposal: FlowProposals["decideProposal"];
  showProposalLine: FlowProposals["showLine"];
}

export function isFlowPane(pane: EditorPane | undefined): pane is FlowPane {
  return pane?.kind === "flow";
}

// What a descriptor is wired with: everything but the hooks a pane takes
// from the group it is created in, the routes its previews read, and the
// opens it makes through the tabs.
export type FlowPaneWiring = Omit<
  FlowPaneDeps,
  | "onRendered"
  | "onRunCount"
  | "onPlaceChange"
  | "onViewChange"
  | "showRuns"
  | "showInfo"
  | "announce"
  | "reportReadout"
  | "notices"
  | "fileWork"
  | "previewSources"
  | "openPath"
  | "openToSide"
  | "besideDocument"
  | "onBesideChange"
  | "saveAppMode"
  | "saveNow"
  | "flushSave"
> & { tabs: () => Pick<Tabs, "openSpacePath">; saveQueue: Pick<SaveQueue, "saveNow" | "flush"> };

export function flowPane({ tabs, saveQueue, ...deps }: FlowPaneWiring): EditorPaneDescriptor {
  return {
    kind: "flow",
    chrome: {
      toolbar: true,
      readingView: false,
      statusbar: true,
      actions: ["flow-run", "flow-app-mode", "flow-rename", "flow-permissions", "data-design"],
    },
    create: (group) =>
      createFlowPane({
        ...deps,
        saveNow: saveQueue.saveNow,
        flushSave: saveQueue.flush,
        previewSources: servedPreviewSources(),
        openPath: (path, place) => void tabs().openSpacePath(path, { place }),
        onRendered: () => group.rendered(),
        onRunCount: (count) => group.setFlowRuns(count),
        onPlaceChange: () => group.placeChanged(),
        onViewChange: () => group.viewChanged(),
        saveAppMode: postFlowAppMode,
        showRuns: () => group.showRuns(),
        showInfo: () => group.showInfo(),
        announce: (text) => void group.announce(text),
        reportReadout: (text) => group.reportReadout(text),
        notices: group.notices,
        fileWork: group.fileWork,
        openToSide: group.openToSide,
        besideDocument: group.besideDocument,
        onBesideChange: group.onBesideChange,
      }),
  };
}

type ResultPreviewDeps = Omit<FilePreviewDeps, "host" | "refocus" | "count" | "fileAt" | "openInPlace" | "shown">;

// The pane holds focus for a result preview's keys, off the graph, whose
// own keys would act on the node behind it.
function createResultPreview(host: HTMLElement, deps: ResultPreviewDeps) {
  let files: readonly PreviewFile[] = [];
  // Where focus was as the preview opened, given back as it closes.
  let opener: HTMLElement | undefined;
  const preview = createPanePreview({
    ...deps,
    host,
    count: () => files.length,
    fileAt: (index) => files[index],
    refocus: () => {
      files = [];
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    },
  });
  return {
    show(results: readonly (string | FlowPicture | MediaResult)[], index: number) {
      const focused = document.activeElement;
      opener = focused instanceof HTMLElement && focused !== host ? focused : undefined;
      files = results.map((result) => {
        if (typeof result === "string") return { path: result, name: basenameOf(result) };
        if ("media" in result) {
          const { width, height } = result.media;
          return { path: "", name: result.name, width, height, drawing: mediaDrawing(result.media) };
        }
        return { path: result.name, name: result.name, pictureUrl: result.url, original: result.original };
      });
      preview.show(index);
      host.focus({ preventScroll: true });
    },
    isOpen: () => preview.shownIndex() !== undefined,
    shownPath: () => {
      const index = preview.shownIndex();
      const file = index === undefined ? undefined : files[index];
      return file?.pictureUrl || file?.drawing ? undefined : file?.path;
    },
    close(refocus?: boolean) {
      preview.close(refocus);
      files = [];
    },
    dispose: preview.dispose,
  };
}

export function createFlowPane(deps: FlowPaneDeps): FlowPane {
  const {
    loadFile,
    reviews,
    reportProblems,
    metadataProperties,
    logEntry,
    notices,
    previewSources,
    formats,
    openPath,
    onRunCount,
    onPlaceChange,
    onViewChange,
    saveAppMode,
    showInfo,
    announce,
    reportReadout,
    ...viewDeps
  } = deps;
  const elements = createFlowElements();
  // The context the Flow's tab is seen in: its previews' guides and look,
  // and the folder Save frame offers for its clips.
  let context = "";
  // Info shows one at a time: a result's preview shows its file, and closing
  // it brings back the node selected under it.
  const selected = createSelectedSection(previewSources);
  const selectedNode = createSelectedNodeSection(previewSources, () => shown ?? "");
  const inspector = document.createElement("div");
  inspector.append(selectedNode.section, selected.section);
  let previewing = false;
  const showSelectedNode = (): void => {
    selectedNode.show(previewing ? undefined : flowView.selectedNode());
    inspector.hidden = selectedNode.section.hidden && selected.section.hidden;
  };
  const details: SelectedSection = {
    section: selected.section,
    show(entry) {
      previewing = entry !== undefined;
      selected.show(entry);
      showSelectedNode();
    },
  };
  inspector.hidden = true;
  const results = createResultPreview(elements.root, {
    ...previewSources,
    details,
    context: () => context,
    loadFile,
    formats,
    contextMenu: deps.contextMenu,
    dialog: deps.dialog,
    openPath,
  });
  const problems = createFlowProblemReport((path, lines) => {
    reportProblems(path, lines);
    flowView.reader.changed();
  });
  const tryOn = createTryOn({ ...viewDeps, announce });
  // The Flow shown, kept while App mode holds the chip back: its form has
  // no cards whose Run would try a Button.
  let tried: { path: string; graph: FlowGraph } | undefined;
  function showTryOn(flow: typeof tried): void {
    tried = flow;
    tryOn.show(flow && !flowView.isAppModeActive() ? flow : undefined);
  }
  const jobs = createFlowJobs({
    notices,
    openPath,
    preview: results.show,
    dialog: deps.dialog,
    modelLists: deps.modelLists,
    onCount: (count) => {
      onRunCount(count);
      flowView.setRunCount(count);
    },
  });
  // The Flow shown. A generation names the Flow it came from instead: the
  // pane may show another by the time it settles.
  let shown: string | undefined;
  // Its tab, which keeps where the graph was left: the pane reads the file
  // again on every switch back, outside edit and rename, and the file's
  // viewport is only where it was at the last save.
  let shownTab: Extract<Tab, { kind: "flow" }> | undefined;
  let heldPath: string | undefined;
  // The App mode switched to this session, by Flow path, over what the file
  // read brought: a switch back can read the file before the switch's own
  // save has landed.
  const appModes = new Map<string, boolean>();
  // The Flows with runs going: a run starting where none was starts the
  // status bar's count of run notices over there.
  let going = new Set<string>();
  const flowView = createFlowView(elements, {
    ...viewDeps,
    previewResult: (result) => results.show([result], 0),
    viewContext: () => context,
    problems: {
      ...problems,
      onGraphChange: (path, graph) => {
        problems.onGraphChange(path, graph);
        showTryOn({ path, graph });
      },
    },
    onRunsChange: (runs) => {
      const now = new Set(runs.map((run) => run.flowPath));
      for (const path of now) if (!going.has(path)) notices.begin(path, "run");
      going = now;
      jobs.setRuns(runs);
      flowView.reader.changed();
    },
    // A generation whose provider said nothing is a plain Console entry.
    spent: (flowPath, spend) => {
      const [kind, label, content] = spendEntry(spend);
      const count = spend.notes?.length ?? 0;
      if (count > 0) notices.add(flowPath, "run", { level: "info", kind, label, content, count });
      else logEntry("info", kind, label, content);
    },
    onViewportChange: (viewport) => {
      if (!shownTab) return;
      shownTab.viewport = viewport;
      onPlaceChange();
      onViewChange();
    },
    // Best-effort: a failed save costs only the switch, the next time the
    // Flow opens after a restart.
    onAppModeChange: (appMode) => {
      showTryOn(tried);
      if (shown === undefined) return;
      appModes.set(shown, appMode);
      void saveAppMode(shown, appMode).catch(() => undefined);
      onViewChange();
    },
    onSelectedNodeChange: () => {
      showSelectedNode();
      flowView.reader.changed();
    },
    // The node's facts were asked for where the user may not be looking.
    showNodeInfo: () => {
      showInfo();
      flash(selectedNode.section);
    },
  });
  const stats = bindFrameStats(elements.hudStats, showStats);
  const proposals = createFlowProposals({ view: flowView, shown: () => shown, elements, announce, reportReadout });
  // Before Run in the group's toolbar. Hidden, it takes the toolbar's whole
  // box with it (flow/review.css): a Flow held for review offers nothing.
  const toolbar = document.createElement("div");
  toolbar.className = "editor-flow-toolbar";
  toolbar.append(tryOn.element);
  const properties = metadataProperties();

  function clearInput() {
    shownTab = heldPath = undefined;
    results.close(false);
    flowView.clear();
    showTryOn(undefined);
    proposals.shownChanged();
    properties.clear();
    jobs.clear();
  }

  function reviewing(pending: boolean) {
    elements.pane.inert = pending;
    elements.viewportToolbar.hidden = pending;
    elements.hud.hidden = pending;
    toolbar.hidden = pending;
  }

  function holdForReview(path: string) {
    shown = undefined;
    clearInput();
    heldPath = path;
    reviewing(true);
    elements.lockNotice.textContent = "Keep or discard the assistant’s changes before editing or running this Flow.";
    elements.lockNotice.hidden = false;
    deps.onRendered();
    // No graph is mounted. A distinct revision makes the next settled
    // poll reopen the kept copy even when Discard leaves its bytes unchanged.
    if (deps.pendingContent(path) === undefined) deps.noteRevision(path, "pending-review");
  }

  const stopReviews = reviews.subscribe(() => {
    if (shownTab && reviews.owner(shownTab.path)) holdForReview(shownTab.path);
  });

  // An edit still queued, or held by a failed save or a conflict, is newer
  // than the disk: opening on the disk's copy and taking its revision would
  // build the next save on it and overwrite that edit. Grants and property
  // types stay from the server's read; capabilities follow the graph.
  function withQueued(file: FlowFileResponse): FlowFileResponse {
    const queued = deps.pendingContent(file.path);
    const flow = queued === undefined ? undefined : readFlowHtml(queued);
    if (queued === undefined) deps.noteRevision(file.path, file.revision);
    if (!flow) return file;
    const { version, name, metadata, graph } = flow;
    return { ...file, version, name, metadata, graph };
  }

  return {
    kind: "flow",
    element: elements.root,
    // Design mode arranges App mode's form; the graph is where the Flow
    // itself is built, so there it is not offered.
    design: {
      isActive: () => flowView.isAppModeActive() && flowView.appModeDesign.isDesigning(),
      toggle: () => flowView.appModeDesign.setDesigning(!flowView.appModeDesign.isDesigning()),
      available: () => flowView.isAppModeActive(),
    },
    inspector,
    toolbar,
    toolbarChange: proposals.controls,
    properties: properties.section,
    tools: jobs.element,
    flowView,
    path: () => shownTab?.path ?? heldPath,
    propose: proposals.propose,
    decideProposal: proposals.decideProposal,
    showProposalLine: proposals.showLine,
    async setInput(tab, ctx, prefetched) {
      if (tab.kind !== "flow") throw new Error(`the flow pane can't show a "${tab.kind}" tab`);
      if (!ctx.isCurrent()) return;
      if (reviews.owner(tab.path)) return holdForReview(tab.path);
      let loaded: FileResponse;
      try {
        loaded = prefetched ?? (await loadFile(tab.path));
      } catch (error) {
        // A restored tab can reach the server before the first review poll.
        if (!(error instanceof ApiError && error.status === 409)) throw error;
        if (ctx.isCurrent()) holdForReview(tab.path);
        return;
      }
      if (!ctx.isCurrent()) return;
      if (reviews.owner(tab.path)) return holdForReview(tab.path);
      context = scopeOfTab(tab) ?? "";
      if (loaded.kind !== "flow") throw new Error(`${tab.path} is not a flow`);
      const file = withQueued(loaded);
      reviewing(false);
      // Before the cards are built, not after: one may save while it's built,
      // and that report would list the last Flow's missing files under this one.
      problems.opened(file.path, file.graph);
      if (shown !== file.path) results.close(false);
      shown = file.path;
      shownTab = tab;
      heldPath = undefined;
      jobs.show(file.path);
      flowView.render(file, { viewport: tab.viewport, appMode: appModes.get(file.path) ?? file.localAppMode });
      showTryOn({ path: file.path, graph: file.graph });
      proposals.shownChanged();
      // Once per open: the view keeps this file, and each edit saves through it.
      properties.show(file.path, file.metadata, {
        onChange: file.locked === undefined ? (metadata) => flowView.setMetadata(metadata) : undefined,
        types: { fields: file.propertyTypes, context: file.context, typedIn: file.typedIn },
      });
    },
    clearInput,
    defaultView: {
      tooltip: "Saves this position, zoom and App mode into the Flow, for every device and app.",
      differs: () => flowView.defaultViewDiffers(),
      async set() {
        const path = shown;
        if (!(await flowView.setDefaultView())) return false;
        // The App mode kept for this install now matches the file's, and
        // posting it again lets the host drop it.
        const appMode = path === undefined ? undefined : appModes.get(path);
        if (path !== undefined && appMode !== undefined) await saveAppMode(path, appMode).catch(() => undefined);
        return true;
      },
    },
    title: () => flowView.getFileName(),
    // The graph has no scroll of its own (it pans and zooms), so the title
    // is a fixed banner over it. App mode is a plain scrolling form, so
    // there the title scrolls away with the cards like every other pane's.
    titleHost: () => (flowView.isAppModeActive() ? elements.appModePane : elements.root),
    hasTransient: () => results.isOpen() || flowView.hasTransient(),
    dismissTransient: () => (results.isOpen() ? results.close() : flowView.dismissTransient()),
    selectedFile: () => previewedFile(results.shownPath()),
    dispose() {
      stopReviews();
      jobs.dispose();
      tryOn.dispose();
      results.dispose();
      stats.dispose();
      flowView.clear();
      elements.root.remove();
    },
  };
}
