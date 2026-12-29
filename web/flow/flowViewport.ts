// Where the graph is panned to and how far it is zoomed: drawn onto the
// nodes' layer, the edges and the readouts, and reported once a gesture
// leaves it somewhere new. Never saved here: the file keeps only the Flow's
// default view, which a user sets on purpose (docs/protocol.md, Graph shape).
import type { PanZoomInstance, Transform, Viewport } from "@xyflow/system";
import { roundedViewport } from "../../src/protocol/flowHtml.ts";
import { moveDotGrid } from "../lib/dotGrid.ts";
import type { MapArea, MapStage } from "../lib/navigator.ts";
import { createPanZoom } from "../lib/panZoom.ts";
import type { FlowElements } from "./flowElements.ts";
import { FLOW_MAX_ZOOM, FLOW_MIN_ZOOM } from "./flowZoom.ts";

// Where a Flow with no viewport of its own opens.
const ORIGIN: Viewport = { x: 0, y: 0, zoom: 1 };

export interface FlowViewport extends MapStage {
  readonly panZoom: PanZoomInstance;
  // [x, y, zoom], as the graph is drawn.
  transform(): Transform;
  current(): Viewport;
  // Puts the graph at `viewport`, or the origin at 100%, as a render does:
  // nothing is reported for it.
  show(viewport: Viewport | undefined): void;
  differsFrom(viewport: Viewport | undefined): boolean;
  // The part of the graph on screen, now and as each step of a pan, a zoom or
  // a resize changes it.
  onView(listener: (shown: MapArea) => void): () => void;
}

export function createFlowViewport(elements: FlowElements, onMove: (viewport: Viewport) => void): FlowViewport {
  let transform: Transform = [0, 0, 1];
  // The viewport last reported or shown. d3-zoom also ends a gesture on a
  // plain click and on a show's own sync, and those must report nothing.
  let reported: Viewport = ORIGIN;
  const viewers = new Set<(shown: MapArea) => void>();

  function part(): MapArea {
    const [x, y, zoom] = transform;
    const { clientWidth: width, clientHeight: height } = elements.pane;
    return { x: -x / zoom, y: -y / zoom, width: width / zoom, height: height / zoom };
  }
  function tellViewers(): void {
    if (viewers.size === 0) return;
    const shown = part();
    for (const viewer of viewers) viewer(shown);
  }

  function apply(viewport: Viewport): void {
    transform = [viewport.x, viewport.y, viewport.zoom];
    elements.viewport.style.transform = `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.zoom})`;
    elements.edgeGroup.setAttribute("transform", `translate(${viewport.x} ${viewport.y}) scale(${viewport.zoom})`);
    moveDotGrid(elements.pane, viewport);
    // The toolbar shows the zoom, leaving the HUD for the position.
    elements.hudPosition.textContent = `x: ${viewport.x.toFixed(0)}  y: ${viewport.y.toFixed(0)}`;
    elements.zoom.show(viewport.zoom);
    tellViewers();
  }

  const panZoom = createPanZoom({
    domNode: elements.pane,
    minZoom: FLOW_MIN_ZOOM,
    maxZoom: FLOW_MAX_ZOOM,
    viewport: ORIGIN,
    onPanZoom: apply,
    // End, not onPanZoom: that one fires per mouse-move and wheel tick, and
    // each report saves the layout.
    onPanZoomEnd: (viewport) => {
      if (viewport.x === reported.x && viewport.y === reported.y && viewport.zoom === reported.zoom) return;
      reported = viewport;
      onMove(viewport);
    },
    onTransformChange: (t) => {
      transform = t;
    },
  });
  apply(ORIGIN);

  return {
    panZoom,
    transform: () => transform,
    current: () => ({ x: transform[0], y: transform[1], zoom: transform[2] }),
    show(viewport) {
      const shown = viewport ?? ORIGIN;
      reported = shown;
      apply(shown);
      // d3-zoom computes every gesture from its own stored transform, not the
      // CSS set above: without this the first gesture would jump to where the
      // previous flow left it, and report that jump as this one's place.
      panZoom.syncViewport(shown);
    },
    // At the precision a file keeps a view, or a view just made the default
    // would read as differing from it once saved.
    differsFrom(viewport) {
      const { x, y, zoom } = roundedViewport(viewport ?? ORIGIN);
      const shown = roundedViewport({ x: transform[0], y: transform[1], zoom: transform[2] });
      return shown.x !== x || shown.y !== y || shown.zoom !== zoom;
    },
    onView(listener) {
      const resized = new ResizeObserver(() => listener(part()));
      viewers.add(listener);
      resized.observe(elements.pane);
      listener(part());
      return () => {
        viewers.delete(listener);
        resized.disconnect();
      };
    },
    centerOn({ x, y }) {
      const { clientWidth: width, clientHeight: height } = elements.pane;
      const zoom = transform[2];
      void panZoom.setViewport({ x: width / 2 - x * zoom, y: height / 2 - y * zoom, zoom });
    },
    // Handed to the pane as a wheel of its own, so its speed, its pinch and
    // its limits are the graph's.
    wheelAt({ x, y }, { deltaX, deltaY, deltaMode, ctrlKey, shiftKey }) {
      const { left, top } = elements.pane.getBoundingClientRect();
      const [panX, panY, zoom] = transform;
      const place = { clientX: left + panX + x * zoom, clientY: top + panY + y * zoom };
      elements.pane.dispatchEvent(
        new WheelEvent("wheel", { deltaX, deltaY, deltaMode, ctrlKey, shiftKey, ...place, cancelable: true }),
      );
    },
  };
}
