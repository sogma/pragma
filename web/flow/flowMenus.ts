// The Flow graph's right-click menus: empty pane (add a node), a pin, an
// exposable field, a node's title bar, and a Load node's chip.
//
// The view (xyflowAdapter.ts) owns the graph and the node DOM; this owns
// what a right-click offers over them and calls back. services/menus.ts
// draws the rows and owns placement, dismissal and Escape.
import type { Transform } from "@xyflow/system";
import { FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import type { FlowEdgeInstance, FlowGraph, FlowNodeInstance, FlowPortType } from "../../src/protocol/types.ts";
import { type ChipTarget, openChipMenu as openFileChipMenu } from "../lib/fileChip.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";
import { openAddNodeMenu } from "./addNodeMenu.ts";
import { type NodeConfig, paneFlowPosition } from "./flowDrop.ts";

// The visibility corrections a disconnect leaves behind — the subset of
// nodeCard.ts's surface these menus need. A getter rather than the object,
// because the cards are built with the menus and so don't exist yet when
// this is constructed.
export interface FlowMenuCards {
  updateInputWidgetVisibility(nodeId: string, handleId: string): void;
  updateOutputHandleVisibility(nodeId: string, handleId: string): void;
  updateSourceDependents(nodeId: string): void;
  syncUnusedPins(nodeId: string): void;
}

export interface FlowMenuDeps {
  contextMenu: ContextMenuService;
  // The graph's pane, whose empty right-click opens Add Node where it lands.
  pane: HTMLElement;
  transform: () => Transform;
  // A flow whose format this build can't write: every menu that would start
  // an edit refuses. Expose stays open — it only toggles a field's own flag
  // through a callback the caller has already gated.
  locked: () => boolean;
  graph: () => FlowGraph;
  cards: () => FlowMenuCards;
  flowNodeById: Map<string, FlowNodeInstance>;
  renderEdges: () => void;
  persistGraph: () => void;
  createNode: (type: string, x: number, y: number, seed?: NodeConfig) => Promise<void>;
  createTextInput: (node: FlowNodeInstance, port: string, text: string) => void;
  cloneNode: (nodeId: string) => void;
  removeNode: (nodeId: string) => void;
  // The node menu's Show info: its node is selected, then shown in the
  // inspector's Info tab.
  select: (nodeId: string) => void;
  showNodeInfo: () => void;
}

/** What a pin's menu offers, from its dot, its name or a wire on it, and a
 * field's with no pin. */
export interface PinMenu {
  // A pin whose type isn't known, one its node lacks with nothing typed at
  // the wire's other end, gets no type row rather than a guessed one.
  portType: FlowPortType | null;
  // The wires one Disconnect removes; absent for a field with no pin.
  edges?: FlowEdgeInstance[];
  template?: { node: FlowNodeInstance; port: string; text: string };
  // A field App mode can show. Without `onToggle` it can't be exposed and
  // the menu offers no Expose; `actions` are what the field itself offers.
  field?: { exposed: boolean; onToggle?: () => void; actions?: MenuItem[] };
}

export interface FlowMenus {
  openContextMenu(clientX: number, clientY: number, flowX: number, flowY: number): void;
  openPinMenu(clientX: number, clientY: number, pin: PinMenu): void;
  openNodeMenu(
    clientX: number,
    clientY: number,
    nodeId: string,
    onRename: () => void,
    onColor: () => void,
    onComment: () => void,
  ): void;
  openChipMenu(clientX: number, clientY: number, target: ChipTarget): void;
  // The node menu's Disable or Enable, which Mod+M gives the selected node.
  toggleDisabled(nodeId: string): void;
  // The node menu's Hide or Show unused pins, which Ctrl+H gives the selected
  // node and the card's count of hidden pins gives its own.
  toggleUnusedPins(nodeId: string): void;
}

export function createFlowMenus(deps: FlowMenuDeps): FlowMenus {
  // A read-only row naming a pin's type, colored by the type-<port type>
  // class the pin itself carries in the graph (web/styles/value-types.css),
  // so the label and the pin always agree.
  function pinTypeRow(portType: FlowPortType): MenuItem {
    return { label: portType.toUpperCase(), className: `pin-type-label type-${portType}` };
  }

  function openContextMenu(clientX: number, clientY: number, flowX: number, flowY: number): void {
    if (deps.locked()) return;
    openAddNodeMenu(deps.contextMenu, { clientX, clientY, flowX, flowY }, deps.createNode);
  }

  deps.pane.addEventListener("contextmenu", (event) => {
    // Text that selects, a config field's or a Prompt/Note box's, is left to
    // the text menu (lib/textMenu.ts) rather than suppressed below.
    if ((event.target as HTMLElement).closest("input, textarea, .cm-content, .flow-prompt-received")) return;
    // Suppress the browser's own menu everywhere else in the pane, node
    // cards included — a native menu over a card reads as a bug.
    event.preventDefault();
    // The title bar and pins have their own menus and the rest of a card
    // has none; this pane-level listener only ever handles empty pane.
    if ((event.target as HTMLElement).closest(".flow-node")) return;
    const position = paneFlowPosition(deps.pane, deps.transform(), event);
    openContextMenu(event.clientX, event.clientY, position.x, position.y);
  });

  // A pin's right-click, on its dot, its name or a wire, and a field's: its
  // type, Expose or Unexpose, named for the way the toggle is about to go,
  // what the field offers, then one Disconnect for every wire on the pin.
  //
  // Locked, Disconnect goes, so a pin with no field opens nothing.
  function openPinMenu(clientX: number, clientY: number, { portType, edges, field, template }: PinMenu): void {
    const locked = deps.locked();
    if (locked && !field) return;
    const wires = locked ? [] : (edges ?? []);
    const disconnect = (): void => {
      const graph = deps.graph();
      const cards = deps.cards();
      const edgeIds = new Set(wires.map((e) => e.id));
      graph.edges = graph.edges.filter((e) => !edgeIds.has(e.id));
      deps.renderEdges();
      deps.persistGraph();
      for (const edge of wires) {
        cards.updateInputWidgetVisibility(edge.target, edge.targetPort);
        cards.updateSourceDependents(edge.target);
        cards.updateOutputHandleVisibility(edge.source, edge.sourcePort);
      }
    };
    // App mode's glyph: an exposed field is what App mode's form shows.
    const toggle = field?.onToggle
      ? [{ label: field.exposed ? "Unexpose" : "Expose", glyph: "var(--icon-tiles)", run: field.onToggle }]
      : [];
    const create =
      template && !locked && wires.length === 0
        ? [
            {
              label: "Create Text with default template",
              glyph: "var(--icon-plus)",
              run: () => deps.createTextInput(template.node, template.port, template.text),
            },
          ]
        : [];
    deps.contextMenu.open({
      at: { x: clientX, y: clientY },
      ariaLabel: edges ? "Pin" : "Field",
      items: [
        ...(portType ? [pinTypeRow(portType)] : []),
        ...toggle,
        ...create,
        ...(field?.actions ?? []),
        ...(wires.length > 0 ? [{ label: "Disconnect", glyph: "var(--icon-unlink)", run: disconnect }] : []),
      ],
    });
  }

  // A node title's right-click. The header always names the type, never the
  // custom label (a renamed Toggle still reads TOGGLE).
  //
  // The node's facts are the inspector's Info tab's, which Show info brings
  // up; the menu lists none of its own.
  function openNodeMenu(
    clientX: number,
    clientY: number,
    nodeId: string,
    onRename: () => void,
    onColor: () => void,
    onComment: () => void,
  ): void {
    if (deps.locked()) return;
    const flowNode = deps.flowNodeById.get(nodeId);
    const definition = flowNode ? FLOW_NODE_REGISTRY[flowNode.type] : undefined;
    // A stand-in for a type this version doesn't have offers only what
    // leaves the node as it was read: a run around it, or its removal.
    const styling: MenuItem[] = definition
      ? [
          {
            label: definition.label.toUpperCase(),
            className: "node-name-label",
            icon: true,
            data: flowNode ? { nodeType: flowNode.type } : undefined,
            style: flowNode?.color ? { color: flowNode.color } : undefined,
          },
          { label: "Color…", glyph: "var(--icon-droplet)", run: onColor },
          { label: "Rename…", glyph: "var(--icon-text-cursor)", run: onRename },
          { label: "Comment…", glyph: "var(--icon-comment)", run: onComment },
          {
            label: flowNode?.unusedPinsHidden ? "Show unused pins" : "Hide unused pins",
            glyph: flowNode?.unusedPinsHidden ? "var(--icon-eye)" : "var(--icon-eye-off)",
            run: () => toggleUnusedPins(nodeId),
          },
        ]
      : [];
    const clone: MenuItem[] = definition
      ? [{ label: "Clone", group: "graph", glyph: "var(--icon-copy-plus)", run: () => deps.cloneNode(nodeId) }]
      : [];
    deps.contextMenu.open({
      at: { x: clientX, y: clientY },
      ariaLabel: "Node",
      items: [
        ...styling,
        {
          label: "Show info",
          group: "info",
          glyph: "var(--icon-info)",
          run: () => {
            deps.select(nodeId);
            deps.showNodeInfo();
          },
        },
        // Named for where it goes, as Expose and Unexpose are.
        {
          label: flowNode?.mode === "disabled" ? "Enable" : "Disable",
          group: "graph",
          glyph: flowNode?.mode === "disabled" ? "var(--icon-circle-check)" : "var(--icon-ban)",
          run: () => toggleDisabled(nodeId),
        },
        ...clone,
        {
          label: "Remove",
          group: "graph",
          danger: true,
          glyph: "var(--icon-trash)",
          run: () => deps.removeNode(nodeId),
        },
      ],
    });
  }

  // A run leaves a disabled node out, and every node it feeds, which the
  // wires' redraw marks on the cards (docs/protocol.md, Execution).
  function toggleDisabled(nodeId: string): void {
    const flowNode = deps.flowNodeById.get(nodeId);
    if (!flowNode || deps.locked()) return;
    if (flowNode.mode === "disabled") delete flowNode.mode;
    else flowNode.mode = "disabled";
    deps.renderEdges();
    deps.persistGraph();
  }

  // Display only: the card hides or shows the pins nothing flows through
  // (nodeCard.ts), and the run is the same either way.
  function toggleUnusedPins(nodeId: string): void {
    const flowNode = deps.flowNodeById.get(nodeId);
    if (!flowNode || !FLOW_NODE_REGISTRY[flowNode.type] || deps.locked()) return;
    if (flowNode.unusedPinsHidden) delete flowNode.unusedPinsHidden;
    else flowNode.unusedPinsHidden = true;
    deps.cards().syncUnusedPins(nodeId);
    deps.persistGraph();
  }

  // Opening or copying edits nothing in the Flow, so a locked one still
  // offers them; Clear and Remove edit it, so a locked one leaves them out.
  // What a node forgets with its path differs by node, so the chip hands
  // over its own.
  function openChipMenu(clientX: number, clientY: number, target: ChipTarget): void {
    const entry = "file" in target ? { file: target.file } : { folder: target.folder };
    openFileChipMenu(deps.contextMenu, { x: clientX, y: clientY }, deps.locked() ? entry : target);
  }

  return {
    openContextMenu,
    openPinMenu,
    openNodeMenu,
    openChipMenu,
    toggleDisabled,
    toggleUnusedPins,
  };
}
