import {
  type Connection,
  ConnectionMode,
  type ConnectionState,
  type HandleBounds,
  type InternalNodeBase,
  infiniteExtent,
  initialConnection,
  type Viewport,
  XYDrag,
  type XYDragInstance,
  XYHandle,
  type HandleType as XYHandleType,
} from "@xyflow/system";
import type { GenerationSpend } from "../../src/protocol/flowExecutors.ts";
import { newNodeId, nextIdSuffix, wireId } from "../../src/protocol/flowIds.ts";
import { FLOW_NODE_REGISTRY, nodePorts } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance, FlowPortType } from "../../src/protocol/types.ts";
import { type FlowFileResponse, fetchFile, requestFlowGrant, requestFlowRevoke } from "../core/apiClient.ts";
import { findDirectoryChildren } from "../core/spaceTree.ts";
import { lockMessage } from "../lib/dom.ts";
import { injectAppletNodeRuntime } from "../services/appletPage.ts";
import type { DialogService } from "../services/dialog.ts";
import type { FileWork } from "../services/fileWork.ts";
import type { ModelConsole } from "../services/modelConsole.ts";
import { createPermissions } from "../services/permissions.ts";
import type { SaveSource } from "../services/saveQueue.ts";
import { type AppMode, createAppMode } from "./appMode.ts";
import { editorReads } from "./browserEnvironment.ts";
import { createCardMeasures } from "./cardMeasures.ts";
import { dragConsents, type NodeConfig, wireFlowDrop } from "./flowDrop.ts";
import type { FlowElements } from "./flowElements.ts";
import { createFlowFocus } from "./flowFocus.ts";
import { createFlowHistory, planRestore, type RecordedGraph } from "./flowHistory.ts";
import { createFlowMenus } from "./flowMenus.ts";
import { flowTreePath } from "./flowPaths.ts";
import { flowCapabilityAsks, flowPermissionSubject } from "./flowPermissions.ts";
import { createFlowRun, type FlowRunHost, type FlowRunInfo } from "./flowRun.ts";
import { createFlowSaves, type FlowSaves, type FlowSavesDeps } from "./flowSaves.ts";
import { createFlowViewport } from "./flowViewport.ts";
import { createFlowZoom } from "./flowZoom.ts";
import { createModelFields, type ModelFieldsDeps } from "./modelOptions.ts";
import { freshNode, placeInputCard, unmeasuredNode } from "./newNodes.ts";
import { createNodeCards, markLeftOut, type NodeCardDeps } from "./nodeCard.ts";
import { wireNodeClipboard } from "./nodeClipboard.ts";
import { createNodeSelection } from "./nodeSelection.ts";
import { createWireDrop } from "./wireDrop.ts";
import { createWires } from "./wires.ts";
import { createZones, pairOf, withEnd } from "./zones.ts";

export type FlowEdit = "undo" | "redo" | "remove" | "disable" | "unusedPins" | "clone";

export interface FlowViewDeps extends ModelFieldsDeps {
  dialog: DialogService;
  scheduleSave: (path: string, content: string, onWritten?: () => void, source?: SaveSource) => void;
  // Writes now and resolves whether the content is on disk. Same queue as
  // scheduleSave, so the write names its base like every other save.
  saveNow: (path: string, content: string) => Promise<boolean>;
  // Writes what that queue still holds for the path, if anything, and
  // resolves whether the file on disk is up to date.
  flushSave: (path: string) => Promise<boolean>;
  // A document a run changed on disk, by space path, for its view to reload.
  documentWritten: (path: string) => void;
  // Called after every (re-)render, once the flow's name (if any) is in
  // hand, so the group re-places its title bar, same as the table pane.
  onRendered: () => void;
  // Where a pan or zoom left the graph, and the App mode switch: your view,
  // reported for this install to keep, never saved to the file.
  onViewportChange: (viewport: Viewport) => void;
  onAppModeChange: (appMode: boolean) => void;
  // What selectedNode() gives may have changed: the selection moved, App
  // mode switched, or the graph changed under it.
  onSelectedNodeChange: () => void;
  // The node menu's Show info, once its node is selected.
  showNodeInfo: () => void;
  // The pane's problem report: the live graph after every change, locked or not, and cards' missing files.
  problems: Pick<FlowSavesDeps, "onGraphChange"> & Pick<NodeCardDeps, "fileMissing">;
  // The Console entry each text generation gets, as every Flow's does.
  modelConsole: Pick<ModelConsole, "logLlmCall">;
  // The status bar's spinner, while a run or a refresh goes.
  fileWork: Pick<FileWork, "start">;
  // A run's paid generation, with the path of the Flow that ran it: the
  // Console records each, while the card shows only the last run's.
  spent: (flowPath: string, spend: GenerationSpend) => void;
  // Every Flow's runs going, as each changes, and App mode's count showing them.
  onRunsChange: (runs: readonly FlowRunInfo[]) => void;
  showRuns: () => void;
  previewResult: NodeCardDeps["previewResult"];
  // The context the Flow's tab is seen in, whose folder a result clip's
  // Save frame offers.
  viewContext: () => string;
}

export interface FlowView {
  // `local` is your view of the file, where its tab left the graph and the
  // App mode this install keeps, each shown over the file's own.
  render(file: FlowFileResponse, local?: { viewport?: Viewport; appMode?: boolean }): void;
  clear(): void;
  isActive(): boolean;
  getFileName(): string | undefined;
  // Renames the Flow's `<title>`, the name its tab, title bar and heading
  // show, never its file (the tree's Rename). An awaited save, so the caller
  // shows the outcome inline: false on a failure or with no Flow open.
  setDisplayName(name: string): Promise<boolean>;
  // Replaces the metadata block, description included, through the autosave.
  setMetadata: FlowSaves["setMetadata"];
  run(): Promise<void>;
  setRunCount(count: number): void;
  showPermissionsPanel(): void;
  // App mode: the fields marked Expose as a form (docs/protocol.md's App mode
  // section). Design mode arranges it, and leaving App mode ends that.
  toggleAppMode(): void;
  isAppModeActive(): boolean;
  appModeDesign: Pick<AppMode, "isDesigning" | "setDesigning">;
  // The view shown against the Flow's default view, its file's `viewport`
  // and `appModeActive`: whether they differ where the file takes a write,
  // and making the shown one the default with an awaited save.
  defaultViewDiffers(): boolean;
  setDefaultView(): Promise<boolean>;
  // Escape clears the node selection.
  hasTransient(): boolean;
  dismissTransient(): void;
  // The node selected in the graph, which the assistant is told of and the
  // Info tab shows. None while App mode hides the graph.
  selectedNode(): FlowNodeInstance | undefined;
  // The graph's keys (flowKeys.ts): Undo, Redo, and removing or disabling the
  // selected node. Each applies only while focus is on the graph, not a field.
  canEdit(edit: FlowEdit): boolean;
  edit(edit: FlowEdit): void;
  // A change from outside the view, as one Undo step whose save names `source`:
  // `change` maps the live graph to the one to show. Gives the graph left, or none on a locked Flow.
  applyChange(change: (live: FlowGraph) => RecordedGraph | undefined, source?: SaveSource): FlowGraph | undefined;
  // A change shown for review in place of the live graph: the view takes no
  // edit and saves nothing until a call with no change brings the live graph
  // back. Gives the live graph, or none on a locked Flow.
  review(change?: (live: FlowGraph) => FlowGraph | undefined): FlowGraph | undefined;
  // Pans the graph to center a node, at the zoom it has.
  reveal(nodeId: string): void;
}

// Owns the open Flow's live graph, the pane drawing it and the grant
// prompts Run depends on, as tablePane.ts does for a Table. Every change
// schedules the debounced save a Table edit uses: there is no Save.
export function createFlowView(elements: FlowElements, deps: FlowViewDeps & FlowRunHost): FlowView {
  let graph: FlowGraph = { nodes: [], edges: [] };
  let activeFlow: { file: FlowFileResponse; grantedCapabilities: Set<string> } | undefined;
  const flowPath = (): string => activeFlow?.file.path ?? "";
  // The live graph while a change shows for review in its place.
  let held: FlowGraph | undefined;
  // A file lock lasts for the card's lifetime. Review temporarily
  // blocks edits to the drawing while saves can still write the live graph.
  const fileLocked = (): boolean => activeFlow?.file.locked !== undefined;
  const locked = (): boolean => fileLocked() || held !== undefined;

  const flowNodeById = new Map<string, FlowNodeInstance>();
  const nodeLookup = new Map<string, InternalNodeBase>();
  const nodeEls = new Map<string, HTMLDivElement>();
  const selection = createNodeSelection(elements.pane, (nodeId) => nodeEls.get(nodeId), deps.onSelectedNodeChange);
  const keys = createFlowFocus(elements.pane, () => !appMode.isActive());
  const dragInstances = new Map<string, XYDragInstance>();
  // loadImage's picked bytes plus the File's own name — ephemeral, never
  // persisted (see flowExecutors.ts's NodeExecutionContext).
  const pickedImages = new Map<string, { mediaType: string; data: string; name: string }>();
  const history = createFlowHistory(elements.root);

  let connectionState: ConnectionState = initialConnection;
  let fromHandle: HandleBounds | null = null;
  let nextNodeSuffix = 1;
  // The Flow's consent prompt, permissions panel and dialogs
  // (permissions.ts), on the view's host. A second first-use prompt
  // queues behind the one showing, and an open dialog closes with its Flow.
  const permissions = createPermissions({
    ...deps,
    grant: (...asked) => requestFlowGrant(...asked).then(() => flowRun.refresh.retry()),
    revoke: requestFlowRevoke,
  });
  const asks = flowCapabilityAsks(permissions, () => activeFlow?.file.path);

  // Every save goes through the check against dropped nodes (flowSaves.ts).
  // Under review a save writes the live graph, never the drawing, so the
  // user's rename or metadata edit still lands.
  const saves = createFlowSaves({
    graph: () => held ?? graph,
    file: () => activeFlow?.file,
    locked: fileLocked,
    scheduleSave: (path, content, source) => deps.scheduleSave(path, content, undefined, source),
    saveNow: deps.saveNow,
    onGraphChange: deps.problems.onGraphChange,
    notice: elements.lockNotice,
  });
  // Every change also goes to the Flow's undo history (flowHistory.ts).
  // Picking another Applet changes what the inspector shows of its node.
  const persistGraph = (source?: SaveSource): void => {
    if (!held) saves.persist(source);
    if (!locked()) history.changed(graph);
    flowRun.refresh.changed();
    deps.onSelectedNodeChange();
  };
  const saveGraphNow = saves.saveNow;

  function portTypeOf(nodeId: string, handleId: string | null, handleType: XYHandleType): FlowPortType | null {
    const node = flowNodeById.get(nodeId);
    if (!node || !handleId) return null;
    const ports = handleType === "target" ? nodePorts(node).inputs : nodePorts(node).outputs;
    return ports.find((p) => p.id === handleId)?.type ?? null;
  }

  function getStoreItems() {
    return {
      nodes: Array.from(nodeLookup.values()),
      nodeLookup,
      edges: graph.edges,
      nodeExtent: infiniteExtent,
      snapGrid: [1, 1] as [number, number],
      snapToGrid: false,
      nodeOrigin: [0, 0] as [number, number],
      multiSelectionActive: false,
      domNode: elements.pane,
      transform: viewport.transform(),
      autoPanOnNodeDrag: false,
      nodesDraggable: !locked(),
      selectNodesOnDrag: false,
      nodeDragThreshold: 1,
      panBy: async () => false,
      unselectNodesAndEdges: () => {},
      updateNodePositions: (
        dragItems: Map<
          string,
          { position: { x: number; y: number }; internals: { positionAbsolute: { x: number; y: number } } }
        >,
      ) => {
        for (const [id, item] of dragItems) {
          const internal = nodeLookup.get(id);
          if (!internal) continue;
          internal.position = item.position;
          internal.internals.positionAbsolute = item.internals.positionAbsolute;
          const flowNode = flowNodeById.get(id);
          if (flowNode) flowNode.position = item.position;
          renderNodePosition(id);
        }
        renderEdges();
        persistGraph();
      },
    };
  }

  const viewport = createFlowViewport(elements, (moved) => deps.onViewportChange(moved));
  const zoom = createFlowZoom({ elements, panZoom: viewport.panZoom, nodeLookup, transform: viewport.transform });
  wireFlowDrop(elements.pane, { transform: viewport.transform, flowPath, createNode });

  function renderNodePosition(id: string): void {
    const internal = nodeLookup.get(id);
    const el = nodeEls.get(id);
    if (!internal || !el) return;
    el.style.transform = `translate(${internal.position.x}px, ${internal.position.y}px)`;
  }

  const measures = createCardMeasures({
    nodeLookup,
    nodeEls,
    scale: () => viewport.transform()[2],
    collapsed: (id) => !!flowNodeById.get(id)?.collapsed,
  });

  // The drawn wires (wires.ts): a loose end for each naming a missing node,
  // and the line a connection drag draws.
  const wires = createWires({
    edgeGroup: elements.edgeGroup,
    viewport: elements.viewport,
    graph: () => graph,
    nodeLookup,
    findHandle: measures.handle,
    portTypeOf,
    startConnection,
    openPinMenu: (...args) => menus.openPinMenu(...args),
    connectionPath: elements.connectionPath,
    locked,
  });
  const zones = createZones({ viewport: elements.viewport, graph: () => graph, nodeLookup, flowPath });
  const renderEdges = (): void => {
    if (measures.placing()) return;
    cards.syncButtonIcons();
    for (const id of cards.showProblems()) measures.measure(id);
    markLeftOut(nodeEls, wires.render());
    zones.render();
  };
  const wireDrop = createWireDrop({ graph: () => graph, portTypeOf, addPin: (...args) => cards.addPin(...args) });
  const renderConnectionLine = (): void => {
    wires.drawConnection(connectionState, viewport.transform());
    wireDrop.light(connectionState);
    elements.pane.classList.toggle("connecting", connectionState.inProgress);
  };

  function addEdge(connection: Connection): void {
    if (!connection.sourceHandle || !connection.targetHandle) return;
    // xyflow calls a pin a handle; the saved graph keeps Pragma's own names (protocol.md, Storage).
    const { source, sourceHandle: sourcePort, target, targetHandle: targetPort } = connection;
    const ends = { source, sourcePort, target, targetPort };
    const edge: FlowEdgeInstance = { id: wireId(ends), ...ends };
    if (graph.edges.some((e) => e.id === edge.id)) return;
    // An input takes one wire: a new one replaces the wire there, as a drop
    // on a filled field overwrites it. The replaced wire's source may have
    // lost its last wire, so it is kept for the fix a Disconnect makes.
    const replaced = graph.edges.filter(
      (e) => e.target === connection.target && e.targetPort === connection.targetHandle,
    );
    graph.edges = graph.edges.filter((e) => e.target !== connection.target || e.targetPort !== connection.targetHandle);
    graph.edges.push(edge);
    renderEdges();
    persistGraph();
    cards.updateInputWidgetVisibility(edge.target, edge.targetPort);
    cards.updateSourceDependents(edge.target);
    cards.updateOutputHandleVisibility(edge.source, edge.sourcePort);
    for (const old of replaced) cards.updateOutputHandleVisibility(old.source, old.sourcePort);
  }

  function startConnection(
    event: MouseEvent,
    nodeId: string,
    handleId: string,
    type: XYHandleType,
    handleEl: Element,
    loose?: FlowEdgeInstance,
  ): void {
    if (locked()) return;
    fromHandle = measures.handle(nodeId, handleId, type);
    XYHandle.onPointerDown(event, {
      autoPanOnConnect: false,
      connectionMode: ConnectionMode.Strict,
      connectionRadius: 20,
      domNode: elements.pane,
      handleId,
      nodeId,
      isTarget: type === "target",
      nodeLookup,
      lib: "system",
      flowId: null,
      handleDomNode: handleEl,
      updateConnection: (state) => {
        connectionState = state;
        renderConnectionLine();
      },
      panBy: async () => false,
      cancelConnection: () => {
        connectionState = initialConnection;
        renderConnectionLine();
        wires.lift(undefined);
      },
      onConnectStart: () => wires.lift(loose),
      // A loose end's wire moves to the pin it's dropped on, so the one
      // naming the missing node goes, persisted even if addEdge finds the
      // new wire already there.
      onConnect: (connection) =>
        wireDrop.land(connection, (made) => {
          if (loose) {
            graph.edges = graph.edges.filter((edge) => edge !== loose);
            persistGraph();
          }
          addEdge(made);
        }),
      onConnectEnd: () => {
        connectionState = initialConnection;
        renderConnectionLine();
      },
      isValidConnection: ({ source, sourceHandle = null, target, targetHandle = null }) =>
        wireDrop.takes({ source, sourceHandle, target, targetHandle }),
      getTransform: viewport.transform,
      getFromHandle: () => fromHandle,
    });
  }

  const reads = editorReads(() => activeFlow?.file.path);
  // Copy, Cut, Paste and Clone (nodeClipboard.ts).
  const clipboard = wireNodeClipboard({
    pane: elements.pane,
    transform: viewport.transform,
    graph: () => graph,
    flowPath,
    selection,
    focused: keys.focused,
    locked,
    newId: (type) => newNodeId(type, nextNodeSuffix++),
    add(nodes, edges) {
      graph.nodes.push(...nodes);
      graph.edges.push(...edges);
      for (const node of nodes) flowNodeById.set(node.id, node);
      remountNodes(nodes.map((node) => node.id));
      persistGraph();
    },
    remove: removeNode,
  });
  // The graph's right-click menus (flowMenus.ts), over this view's graph,
  // node map and persistence. `cards` is a getter because the node cards,
  // created below, take these menus as their own deps.
  const menus = createFlowMenus({
    contextMenu: deps.contextMenu,
    pane: elements.pane,
    transform: viewport.transform,
    locked,
    graph: () => graph,
    cards: () => cards,
    flowNodeById,
    renderEdges,
    persistGraph,
    createNode,
    createTextInput,
    cloneNode: clipboard.clone,
    removeNode,
    select: selection.select,
    showNodeInfo: deps.showNodeInfo,
  });

  // What the node cards and App mode both work through: this view's
  // persistence and reads, and the open Flow's path, which every path a node
  // stores is read from.
  const nodeDeps = {
    fileLocked,
    graph: () => graph,
    persistGraph,
    saveGraphNow,
    ensureCapability: asks.ensure,
    ensureCapabilities: asks.ensureAll,
    ...reads,
    pickedImages,
    imagePicked: () => flowRun.refresh.changed(),
    directoryChildren: findDirectoryChildren,
    flowPath,
    modelFields: createModelFields(deps),
    contextMenu: deps.contextMenu,
    generate: (nodeId: string) => void flowRun.generate(nodeId),
    loadFile: (stored: string) => fetchFile(flowTreePath(flowPath(), stored)),
    injectAppletRuntime: injectAppletNodeRuntime,
    previewResult: deps.previewResult,
    viewContext: deps.viewContext,
  };

  // The node cards (nodeCard.ts), over those and the graph and its menus;
  // this view places and connects what they build.
  const cards = createNodeCards({
    ...nodeDeps,
    zoom: () => viewport.transform()[2],
    startConnection,
    onLayoutChange: (nodeId) => {
      measures.measure(nodeId);
      renderEdges();
    },
    resultBoxAdded: (nodeId) => flowRun.refresh.drawn(nodeId),
    menus,
    locked,
    remount: (nodeId) => remountNodes([nodeId]),
    fileMissing: deps.problems.fileMissing,
  });

  // The published-form counterpart to the graph (appMode.ts), over the
  // same, plus the graph run, a card remount and the chips' menu.
  const appMode = createAppMode({
    ...nodeDeps,
    elements,
    run: () => flowRun.run(),
    showRuns: deps.showRuns,
    remountNodes,
    openChipMenu: menus.openChipMenu,
  });

  // Run (flowRun.ts), over the open Flow, its cards and form, and its saves.
  const flowRun = createFlowRun({
    ...deps,
    flow: () => activeFlow,
    locked,
    graph: () => graph,
    node: (nodeId) => flowNodeById.get(nodeId),
    nodeEls,
    cards,
    appMode,
    saves,
    history,
    remountNodes,
    pickedImages,
    ensureCapability: (capability) => asks.ensure(capability),
    ensureCapabilities: asks.ensureAll,
    zones,
  });

  function remountNodes(nodeIds: readonly string[]): void {
    measures.together(() => {
      for (const nodeId of nodeIds) {
        const flowNode = flowNodeById.get(nodeId);
        keys.remove(nodeEls.get(nodeId));
        dragInstances.get(nodeId)?.destroy();
        if (!flowNode) continue;
        mountNode(flowNode);
        cards.syncWiring(flowNode);
      }
    });
    renderEdges();
  }

  // Mounts a FlowNodeInstance, fresh or loaded from disk: places the card nodeCard.ts builds,
  // records it for xyflow, measures it, and wires XYDrag.
  function mountNode(flowNode: FlowNodeInstance): InternalNodeBase {
    flowNodeById.set(flowNode.id, flowNode);

    const internal = unmeasuredNode(flowNode);
    nodeLookup.set(flowNode.id, internal);

    const el = cards.build(flowNode);
    el.style.transform = `translate(${flowNode.position.x}px, ${flowNode.position.y}px)`;
    elements.viewport.appendChild(el);
    nodeEls.set(flowNode.id, el);
    flowRun.restyle(flowNode.id);
    flowRun.refresh.drawn(flowNode.id);
    measures.measure(flowNode.id);

    const dragInstance = XYDrag({ getStoreItems });
    dragInstance.update({ domNode: el, nodeId: flowNode.id, isSelectable: true, noDragClassName: "nodrag" });
    dragInstances.set(flowNode.id, dragInstance);
    return internal;
  }

  async function createNode(type: string, x: number, y: number, seed?: NodeConfig): Promise<void> {
    const definition = FLOW_NODE_REGISTRY[type];
    if (!definition || locked()) return;
    const flowNode = freshNode(definition, newNodeId(type, nextNodeSuffix++), { x, y }, seed);
    const added = withEnd(flowNode, () => newNodeId("forEachEnd", nextNodeSuffix++));
    graph.nodes.push(...added);
    // A seeded path is a file the user just dragged in. The grant and the
    // picker's first read are both checked against the graph on disk, so the
    // file must name this node first; the drag is the consent (protocol.md).
    // Once another Flow, or this one afresh, replaces the graph, the node gets no card and no consent.
    const stillHere = () => graph.nodes.includes(flowNode);
    const dragged = seed !== undefined && (await saveGraphNow()) ? dragConsents(flowNode) : [];
    for (const capability of dragged) if (stillHere()) await asks.ensure(capability, true);
    if (!stillHere()) return;
    for (const node of added) mountNode(node);
    renderEdges();
    persistGraph();
  }

  function createTextInput(target: FlowNodeInstance, port: string, text: string): void {
    if (locked() || flowNodeById.get(target.id) !== target) return;
    if (graph.edges.some((e) => e.target === target.id && e.targetPort === port)) return;
    const node = freshNode(
      FLOW_NODE_REGISTRY.text,
      newNodeId("text", nextNodeSuffix++),
      { ...target.position },
      { text },
    );
    graph.nodes.push(node);
    placeInputCard(mountNode(node), nodeLookup.values());
    renderNodePosition(node.id);
    // Adding the wire saves both changes in a single Undo step.
    addEdge({ source: node.id, sourceHandle: "text", target: target.id, targetHandle: port });
    zoom.reveal(node.id);
  }

  function clearGraph(): void {
    flowRun.refresh.stop();
    held = undefined;
    elements.lockNotice.hidden = true;
    selection.select(null);
    for (const el of nodeEls.values()) keys.remove(el);
    for (const instance of dragInstances.values()) instance.destroy();
    nodeLookup.clear();
    nodeEls.clear();
    dragInstances.clear();
    flowNodeById.clear();
    cards.clear();
    pickedImages.clear();
    graph = { nodes: [], edges: [] };
    renderEdges();
    // Resets to the graph as a neutral baseline for closing the flow. A file
    // load clears first too but then restores that file's remembered mode,
    // so this reset is never the last word for an actual open.
    appMode.setActive(false);
  }

  // Takes a node's card off the graph with every per-node map entry (the
  // nodeId:portId-keyed ones need a prefix scan, not a single delete), and
  // tells the save check the node is gone.
  function unmountNode(nodeId: string): void {
    selection.forget(nodeId);
    keys.remove(nodeEls.get(nodeId));
    nodeEls.delete(nodeId);
    dragInstances.get(nodeId)?.destroy();
    dragInstances.delete(nodeId);
    nodeLookup.delete(nodeId);
    flowNodeById.delete(nodeId);
    cards.forget(nodeId);
    pickedImages.delete(nodeId);
    saves.removed(nodeId);
  }

  // Takes a node out with its For Each or End and every wire touching them.
  // A surviving node whose input lost its only wire gets its field back, as
  // a Disconnect gives it (flowMenus.ts).
  function removeNode(nodeId: string): void {
    const ids = pairOf(graph, nodeId);
    for (const id of ids) unmountNode(id);
    graph.nodes = graph.nodes.filter((n) => !ids.has(n.id));
    const removedEdges = graph.edges.filter((e) => ids.has(e.source) || ids.has(e.target));
    graph.edges = graph.edges.filter((e) => !ids.has(e.source) && !ids.has(e.target));
    renderEdges();
    persistGraph();
    for (const edge of removedEdges) {
      if (ids.has(edge.target)) {
        // The removed node was this edge's target — its own port entries are
        // already gone above, but the edge's *source* is a surviving node
        // whose output pin may have just lost its last connection.
        cards.updateOutputHandleVisibility(edge.source, edge.sourcePort);
        continue;
      }
      cards.updateInputWidgetVisibility(edge.target, edge.targetPort);
      cards.updateSourceDependents(edge.target);
    }
  }

  // Undo, Redo and an outside change: the view at a recorded graph, rebuilding changed cards only (flowHistory.ts).
  function restore(target: RecordedGraph | undefined, source?: SaveSource): void {
    if (!target) return;
    const plan = planRestore(graph, target);
    const selected = selection.id;
    for (const id of plan.removed) unmountNode(id);
    graph = { ...target, nodes: plan.nodes, viewport: graph.viewport, appModeActive: graph.appModeActive };
    for (const { id, position } of plan.moved) {
      const [flowNode, internal] = [flowNodeById.get(id), nodeLookup.get(id)];
      if (!flowNode || !internal) continue;
      flowNode.position = position;
      internal.position = position;
      internal.internals.positionAbsolute = { ...position };
      renderNodePosition(id);
    }
    for (const node of plan.nodes) if (plan.rebuilt.includes(node.id)) flowNodeById.set(node.id, node);
    remountNodes(plan.rebuilt);
    for (const id of plan.rewired) {
      const flowNode = flowNodeById.get(id);
      if (flowNode) cards.syncWiring(flowNode);
    }
    selection.select(null);
    if (selected && flowNodeById.has(selected)) selection.select(selected);
    appMode.rebuild();
    persistGraph(source);
  }

  const graphHasKeys = (): boolean => !locked() && keys.focused();

  // ---- Capabilities ----
  const subjectFor = (flow: NonNullable<typeof activeFlow>) => flowPermissionSubject(flow, () => graph);

  return {
    render(file: FlowFileResponse, local?: { viewport?: Viewport; appMode?: boolean }): void {
      clearGraph();
      activeFlow = { file, grantedCapabilities: new Set(file.grantedCapabilities) };
      elements.lockNotice.textContent = file.locked ? lockMessage(file.locked, file.version) : "";
      elements.lockNotice.hidden = !locked();
      permissions.mount(subjectFor(activeFlow), elements.host);
      // Every graph-level field the file has, never a list of them: one left
      // off a list shows all session and is dropped by the next save.
      //
      // And every node and wire before any card is built: a card draws a pin
      // for a wire naming a port its node lacks, and a card may save while
      // it's built, so a graph filled in as cards mount would save only the
      // nodes before it.
      graph = { ...file.graph, nodes: [...file.graph.nodes], edges: [...file.graph.edges] };
      saves.opened(graph);
      history.opened(file.path, graph);
      measures.together(() => {
        for (const node of file.graph.nodes) mountNode(node);
        for (const node of file.graph.nodes) cards.syncWiring(node);
      });
      viewport.show(local?.viewport ?? file.graph.viewport);
      nextNodeSuffix = Math.max(nextNodeSuffix, nextIdSuffix(file.graph.nodes));
      renderEdges();
      // After every node has mounted and the edges are drawn: building the
      // App mode form reads the live graph's nodes and edges, not file.graph.
      appMode.setActive(local?.appMode ?? file.graph.appModeActive === true);
      deps.onRendered();
    },
    clear(): void {
      clearGraph();
      activeFlow = undefined;
      permissions.unmount();
      history.closed();
    },
    isActive: () => activeFlow !== undefined,
    getFileName: () => activeFlow?.file.name,
    setDisplayName: (name) => saves.rename(name),
    setMetadata: (metadata) => saves.setMetadata(metadata),
    run: () => flowRun.run(),
    setRunCount: (count) => appMode.setRunCount(count),
    showPermissionsPanel: () => permissions.showPanel(),
    hasTransient: () => selection.id !== null,
    dismissTransient: () => selection.select(null),
    selectedNode: () => (appMode.isActive() || selection.id === null ? undefined : flowNodeById.get(selection.id)),
    canEdit(edit) {
      if (!graphHasKeys()) return false;
      if (edit !== "undo" && edit !== "redo") return selection.id !== null;
      return edit === "undo" ? history.canUndo() : history.canRedo();
    },
    applyChange(change, source) {
      const target = activeFlow && !locked() ? change(graph) : undefined;
      if (target) history.landing();
      restore(target, source);
      nextNodeSuffix = Math.max(nextNodeSuffix, nextIdSuffix(graph.nodes));
      return target && graph;
    },
    review(change) {
      if (!activeFlow || activeFlow.file.locked) return undefined;
      const live = held ?? structuredClone(graph);
      const shown = change?.(live);
      if (!shown && !held) return live;
      held = shown && live;
      restore(shown ? structuredClone(shown) : live);
      return live;
    },
    reveal: (nodeId) => zoom.reveal(nodeId),
    edit(edit) {
      if (edit === "undo" || edit === "redo") restore(edit === "undo" ? history.undo() : history.redo());
      else if (selection.id)
        ({
          remove: removeNode,
          disable: menus.toggleDisabled,
          unusedPins: menus.toggleUnusedPins,
          clone: clipboard.clone,
        })[edit](selection.id);
    },
    toggleAppMode(): void {
      if (!activeFlow) return;
      appMode.setActive(!appMode.isActive());
      flowRun.refresh.retry();
      deps.onAppModeChange(appMode.isActive());
      deps.onSelectedNodeChange();
    },
    isAppModeActive: () => appMode.isActive(),
    appModeDesign: appMode,
    defaultViewDiffers: () =>
      activeFlow !== undefined &&
      !locked() &&
      (viewport.differsFrom(graph.viewport) || appMode.isActive() !== (graph.appModeActive === true)),
    setDefaultView() {
      if (!activeFlow || locked()) return Promise.resolve(false);
      if (viewport.differsFrom(graph.viewport)) graph.viewport = viewport.current();
      // Only a change of meaning is written: an absent flag already means the graph.
      if (appMode.isActive() !== (graph.appModeActive === true)) {
        if (appMode.isActive()) graph.appModeActive = true;
        else delete graph.appModeActive;
      }
      return saveGraphNow();
    },
  };
}
