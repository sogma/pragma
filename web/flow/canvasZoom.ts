// The canvas's zoom: the toolbar's controls (zoomControls.ts) acting on it,
// Fit View, and double-clicking the canvas or a node.
//
// Programmatic zooms go through panZoom.setViewport/scaleTo, never a bare
// CSS viewport write: d3-zoom keeps its own transform, and a write that
// skips it makes the next drag/scroll jump from d3's stale one. onPanZoom
// still fires either way, so the HUD, zoom text, slider, and persisted
// viewport update exactly as for a manual gesture.
import {
  getInternalNodesBounds,
  getViewportForBounds,
  type InternalNodeBase,
  nodeToRect,
  type PanZoomInstance,
  type Transform,
  type Viewport,
  type XYPosition,
} from "@xyflow/system";
import { paneFlowPosition } from "./canvasDrop.ts";
import type { FlowElements } from "./flowElements.ts";

// Shared between the canvas's own scroll/pinch clamping (xyflowAdapter.ts)
// and Fit View's framing below — one pair of limits, not two that could
// silently drift apart.
export const FLOW_MIN_ZOOM = 0.2;
export const FLOW_MAX_ZOOM = 3;

// The room a node needs between it and the pane's edge for a double-click's
// 100% view to count as showing it whole.
const SPOT_MARGIN = 24;

// The centers, along one axis, of a window `size` long that holds the span
// [start, end] whole; for a span longer than the window, the centers that
// keep the window inside the span. `value` clamped to them.
function clampToSpan(value: number, start: number, end: number, size: number): number {
  const a = end - size / 2;
  const b = start + size / 2;
  return Math.min(Math.max(value, Math.min(a, b)), Math.max(a, b));
}

export interface CanvasZoomDeps {
  elements: FlowElements;
  panZoom: PanZoomInstance;
  nodeLookup: Map<string, InternalNodeBase>;
  transform(): Transform;
}

export interface CanvasZoom {
  // The popover is the pane's first transient for Escape.
  isOpen(): boolean;
  // Closes the popover and hands focus back to its button.
  dismiss(): void;
  // Centers a node at the zoom the canvas has, unless it already shows whole.
  reveal(nodeId: string): void;
}

export function createCanvasZoom({ elements, panZoom, nodeLookup, transform }: CanvasZoomDeps): CanvasZoom {
  elements.zoom.connect({
    // No { duration }, unlike every other panZoom call here: the slider's
    // drag is already the smooth motion, and animating each tick on top of
    // it would lag a half-step behind the thumb.
    zoom: (scale) => void panZoom.scaleTo(scale),
    // scaleTo, not setViewport: d3-zoom's own zoom keeps the view's center
    // in place, where setViewport({x:0, y:0, zoom:1}) would recenter on the
    // graph's origin.
    reset: () => void panZoom.scaleTo(1, { duration: 200 }),
    fit: fitView,
    fitted: () => isFitted(fitViewport()),
  });

  function fitViewport(): Viewport | undefined {
    if (nodeLookup.size === 0) return undefined;
    const bounds = getInternalNodesBounds(nodeLookup);
    const paneRect = elements.pane.getBoundingClientRect();
    return getViewportForBounds(bounds, paneRect.width, paneRect.height, FLOW_MIN_ZOOM, FLOW_MAX_ZOOM, 0.1);
  }
  function fitView(): void {
    const viewport = fitViewport();
    if (viewport) void panZoom.setViewport(viewport, { duration: 200 });
  }
  function isFitted(fit: Viewport | undefined): boolean {
    const [x, y, zoom] = transform();
    return (
      fit !== undefined && Math.abs(fit.zoom - zoom) < 0.001 && Math.abs(fit.x - x) < 0.5 && Math.abs(fit.y - y) < 0.5
    );
  }
  // The center of a 100% view of a node: its middle along an axis where it
  // fits the pane, else `spot` moved only as far as keeps the node filling
  // the pane, rather than a middle that shows none of its edges. `travel`
  // is how far `spot` is from a center whose view shows the node whole or
  // is filled by it: 0 when it already does.
  function nodeView(node: InternalNodeBase, spot: XYPosition, width: number, height: number) {
    const rect = nodeToRect(node);
    const x = clampToSpan(spot.x, rect.x - SPOT_MARGIN, rect.x + rect.width + SPOT_MARGIN, width);
    const y = clampToSpan(spot.y, rect.y - SPOT_MARGIN, rect.y + rect.height + SPOT_MARGIN, height);
    const center = {
      x: rect.width + 2 * SPOT_MARGIN > width ? x : rect.x + rect.width / 2,
      y: rect.height + 2 * SPOT_MARGIN > height ? y : rect.y + rect.height / 2,
    };
    return { center, travel: Math.hypot(x - spot.x, y - spot.y) };
  }
  // A spot whose 100% view already shows a node whole, or is filled by one,
  // stays put. Out in empty canvas the spot holds nothing to keep, so the
  // view centers the node it would travel least to show: moving only that
  // far would leave the node at the pane's edge with blank canvas beyond.
  function doubleClickCenter(spot: XYPosition, width: number, height: number): XYPosition {
    let best = spot;
    let bestTravel = Infinity;
    for (const node of nodeLookup.values()) {
      const { center, travel } = nodeView(node, spot, width, height);
      if (travel === 0) return spot;
      if (travel < bestTravel) {
        best = center;
        bestTravel = travel;
      }
    }
    return best;
  }
  function centerAt100(center: XYPosition, width: number, height: number): void {
    void panZoom.setViewport({ x: width / 2 - center.x, y: height / 2 - center.y, zoom: 1 }, { duration: 200 });
  }
  // Double-clicking a node centers it at 100%; when the view is at 100% and
  // already shows it, the double-click goes back out to a Fit View.
  function goToNode(node: InternalNodeBase, spot: XYPosition, width: number, height: number): void {
    const [x, y, zoom] = transform();
    const fit = fitViewport();
    const viewCenter = { x: (width / 2 - x) / zoom, y: (height / 2 - y) / zoom };
    if (fit && Math.abs(zoom - 1) < 0.001 && nodeView(node, viewCenter, width, height).travel < 0.5) {
      void panZoom.setViewport(fit, { duration: 200 });
      return;
    }
    centerAt100(nodeView(node, spot, width, height).center, width, height);
  }
  // Double-clicking empty canvas is a round trip: out to everything, in on a
  // spot. At or above 100% it does a Fit View; below 100%, or when the view
  // is already fitted, it centers the clicked spot at 100%.
  //
  // The "already fitted" test is for a small graph, whose Fit View lands
  // above 100%: without it, every double-click there would refit in place.
  //
  // On a node, only where a press drags it counts: its controls (`nodrag`,
  // the same line the node's drag draws) keep double-click for their own
  // use, such as resetting a value or selecting a word.
  elements.pane.addEventListener("dblclick", (event) => {
    const target = event.target as HTMLElement;
    const paneRect = elements.pane.getBoundingClientRect();
    const spot = paneFlowPosition(elements.pane, transform(), event);
    const card = target.closest<HTMLElement>(".flow-node");
    if (card) {
      const node = nodeLookup.get(card.dataset.nodeId ?? "");
      if (node && !card.contains(target.closest(".nodrag"))) goToNode(node, spot, paneRect.width, paneRect.height);
      return;
    }
    const fit = fitViewport();
    if (fit && transform()[2] > 1 - 0.001 && !isFitted(fit)) {
      void panZoom.setViewport(fit, { duration: 200 });
      return;
    }
    centerAt100(doubleClickCenter(spot, paneRect.width, paneRect.height), paneRect.width, paneRect.height);
  });

  return {
    isOpen: () => elements.zoom.isOpen(),
    dismiss: () => elements.zoom.dismiss(),
    reveal(nodeId) {
      const node = nodeLookup.get(nodeId);
      if (!node) return;
      const [x, y, zoom] = transform();
      const rect = nodeToRect(node);
      const pane = elements.pane.getBoundingClientRect();
      const [left, top] = [x + rect.x * zoom, y + rect.y * zoom];
      const right = left + rect.width * zoom;
      const bottom = top + rect.height * zoom;
      const margin = SPOT_MARGIN;
      if (left >= margin && top >= margin && right <= pane.width - margin && bottom <= pane.height - margin) return;
      const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      const viewport = { x: pane.width / 2 - center.x * zoom, y: pane.height / 2 - center.y * zoom, zoom };
      void panZoom.setViewport(viewport, { duration: 200 });
    },
  };
}
