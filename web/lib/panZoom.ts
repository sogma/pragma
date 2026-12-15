// Pan and zoom for a view drawn under one CSS transform: a Flow's graph and a
// canvas take their gestures from here, so wheel, pinch and drag behave alike
// in both. Each view brings its own zoom limits and draws the viewport it is
// handed.
import {
  infiniteExtent,
  PanOnScrollMode,
  type PanZoomInstance,
  type Transform,
  type Viewport,
  XYPanZoom,
} from "@xyflow/system";

export interface PanZoomSetup {
  domNode: HTMLElement;
  minZoom: number;
  maxZoom: number;
  viewport: Viewport;
  /** Every step of a gesture, and every programmatic move. */
  onPanZoom(viewport: Viewport): void;
  /** A gesture's end, a plain click's included. */
  onPanZoomEnd?(viewport: Viewport): void;
  onTransformChange?(transform: Transform): void;
}

export function createPanZoom(setup: PanZoomSetup): PanZoomInstance {
  const panZoom = XYPanZoom({
    domNode: setup.domNode,
    minZoom: setup.minZoom,
    maxZoom: setup.maxZoom,
    viewport: setup.viewport,
    translateExtent: infiniteExtent,
    onDraggingChange: () => {},
    onPanZoom: (_event, viewport) => setup.onPanZoom(viewport),
    onPanZoomEnd: (_event, viewport) => setup.onPanZoomEnd?.(viewport),
  });
  panZoom.update({
    noWheelClassName: "nowheel",
    noPanClassName: "nopan",
    preventScrolling: true,
    panOnScroll: false,
    panOnDrag: true,
    panOnScrollMode: PanOnScrollMode.Free,
    panOnScrollSpeed: 0.5,
    userSelectionActive: false,
    zoomOnPinch: true,
    zoomOnScroll: true,
    // Off: d3-zoom's own double-click zooms in on the click point, compounding
    // on repeats. Each view gives a double-click its own meaning.
    zoomOnDoubleClick: false,
    panActivationKeyPressed: false,
    zoomActivationKeyPressed: false,
    lib: "system",
    onTransformChange: (transform) => setup.onTransformChange?.(transform),
    connectionInProgress: false,
    paneDragThreshold: 0,
  });
  return panZoom;
}
