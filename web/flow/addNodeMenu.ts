// The graph's right-click add-node palette: a pure mapping from
// FLOW_NODE_REGISTRY to menu rows that reads no state of it, mutates
// nothing, and reaches the graph only through the callback it's handed.
//
// A leaf keys the same per-type icon rule a placed node's title-bar dot
// uses (`[data-node-type="X"] .context-menu-icon`, web/styles/flow/nodes.css),
// so each type has one shared glyph.
import { FLOW_NODE_CATEGORIES, FLOW_NODE_REGISTRY } from "../../src/protocol/flowNodes.ts";
import type { ContextMenuService, MenuItem } from "../services/menus.ts";

const OFFERED = Object.values(FLOW_NODE_REGISTRY).filter((definition) => !definition.unlisted);

// Where the picked node lands — the click position, not a fixed cascade.
export interface AddNodeMenuPosition {
  clientX: number;
  clientY: number;
  flowX: number;
  flowY: number;
}

function nodeLeaf(type: string, at: AddNodeMenuPosition, createNode: (type: string, x: number, y: number) => void) {
  return {
    label: FLOW_NODE_REGISTRY[type].label,
    tooltip: FLOW_NODE_REGISTRY[type].description,
    icon: true,
    data: { nodeType: type },
    run: () => {
      createNode(type, at.flowX, at.flowY);
    },
  } satisfies MenuItem;
}

// A search box first (typing filters to a flat, keyword-matched list), then
// categories as the first browsing level and a hover flyout of that
// category's node types as the second.
export function openAddNodeMenu(
  contextMenu: ContextMenuService,
  at: AddNodeMenuPosition,
  createNode: (type: string, x: number, y: number) => void,
): void {
  contextMenu.open({
    at: { x: at.clientX, y: at.clientY },
    ariaLabel: "Add node",
    items: FLOW_NODE_CATEGORIES.flatMap((category) => {
      const submenu = OFFERED.filter((definition) => definition.category === category).map(({ type }) =>
        nodeLeaf(type, at, createNode),
      );
      return submenu.length > 0 ? [{ label: category, submenu }] : [];
    }),
    search: {
      placeholder: "Search nodes…",
      filter: (query) => {
        const needle = query.toLowerCase();
        return OFFERED.filter(({ label, type, keywords = [] }) =>
          [label, type, ...keywords].join(" ").toLowerCase().includes(needle),
        ).map(({ type }) => nodeLeaf(type, at, createNode));
      },
    },
  });
}
