import { getBezierPath, getBoundsOfRects, Position, type Rect } from "@xyflow/system";
import type { FlowTileGraph } from "../../src/protocol/api.ts";
import { applyNodeColor, defaultNodeColor } from "./controls.ts";
import { NODE_WIDTH } from "./newNodes.ts";

const SVG = "http://www.w3.org/2000/svg";
let gradientCount = 0;

// SVG paint servers share the document's ids. Keep each tile's gradients
// local to its lifetime so scrolling another tile away can't break its fills.
function cardGradient(defs: SVGDefsElement, color: string | undefined, disabled: boolean): string {
  const gradient = document.createElementNS(SVG, "linearGradient");
  gradient.id = `flow-tile-fill-${++gradientCount}`;
  gradient.setAttribute("x2", "0");
  gradient.setAttribute("y2", "1");
  applyNodeColor(gradient, color);
  gradient.classList.toggle("disabled", disabled);
  // Equal offsets put a sharp edge above the fade even on a tiny card.
  for (const [offset, paint] of [
    ["14%", "--node-edge"],
    ["14%", "--node-top"],
    ["100%", "--node-bottom"],
  ]) {
    const stop = document.createElementNS(SVG, "stop");
    stop.setAttribute("offset", offset);
    stop.setAttribute("stop-color", `var(${paint})`);
    gradient.append(stop);
  }
  defs.append(gradient);
  return `url(#${gradient.id})`;
}

// Pin positions and open card heights depend on the editor's live controls.
// Use a single pin per side and the graph's estimate for an unmeasured card.
function wire(from: Rect, to: Rect): string {
  return getBezierPath({
    sourceX: from.x + from.width,
    sourceY: from.y + from.height / 2,
    sourcePosition: Position.Right,
    targetX: to.x,
    targetY: to.y + to.height / 2,
    targetPosition: Position.Left,
  })[0];
}

export function flowTile({ nodes, edges }: FlowTileGraph): SVGSVGElement {
  const cards: Rect[] = nodes.map(({ x, y, width, height, collapsed }) => ({
    x,
    y,
    width: width ?? NODE_WIDTH,
    height: collapsed ? 48 : (height ?? 160),
  }));
  const { x, y, width, height } = cards.reduce(getBoundsOfRects);
  const pad = Math.max(NODE_WIDTH / 2, Math.max(width, height) * 0.08);
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("flow-tile", "dot-grid");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", `${x - pad} ${y - pad} ${width + 2 * pad} ${height + 2 * pad}`);

  if (edges.length) {
    const wires = document.createElementNS(SVG, "path");
    wires.setAttribute("d", edges.map(({ source, target }) => wire(cards[source], cards[target])).join(" "));
    svg.append(wires);
  }
  const defs = document.createElementNS(SVG, "defs");
  const fills = new Map<string, string>();
  svg.append(defs);
  cards.forEach(({ x, y, width, height }, i) => {
    const rect = document.createElementNS(SVG, "rect");
    rect.setAttribute("x", String(x));
    rect.setAttribute("y", String(y));
    rect.setAttribute("width", String(width));
    rect.setAttribute("height", String(height));
    rect.setAttribute("rx", String(Math.min(width, height) * 0.16));
    const node = nodes[i];
    const color = node.color ?? (node.type && defaultNodeColor(node.type));
    const key = `${color ?? ""}${node.disabled ? "-disabled" : ""}`;
    let fill = fills.get(key);
    if (!fill) {
      fill = cardGradient(defs, color, !!node.disabled);
      fills.set(key, fill);
    }
    rect.setAttribute("fill", fill);
    applyNodeColor(rect, color);
    if (node.disabled) rect.classList.add("disabled");
    svg.append(rect);
  });
  return svg;
}
