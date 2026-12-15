// The flow pane's DOM, built here rather than declared in index.html, so a
// second flow pane is one more call and no element is id-keyed. `root` is
// what the editor group mounts; the rest are the pieces createFlowView
// (xyflowAdapter.ts) wires, and `host` is where its scoped dialogs anchor.

const SVG_NS = "http://www.w3.org/2000/svg";

import { createZoomControls, type ZoomControls } from "../lib/zoomControls.ts";

// The slider's curated range, narrower than what scroll, pinch and Fit View
// reach (canvasZoom.ts).
const SLIDER_RANGE = { min: 0.25, max: 2 };

export interface FlowElements {
  root: HTMLDivElement;
  pane: HTMLDivElement;
  // The banner for a Flow this pane won't save: a locked file, or a save
  // refused for dropping nodes. Hidden otherwise.
  lockNotice: HTMLElement;
  viewport: HTMLDivElement;
  edgeGroup: SVGGElement;
  connectionPath: SVGPathElement;
  hud: HTMLDivElement;
  // The HUD's two lines: the frame stats, hidden unless Stats is on, over
  // the viewport's position.
  hudStats: HTMLSpanElement;
  hudPosition: HTMLSpanElement;
  appModePane: HTMLDivElement;
  // The bottom-right viewport controls, whose box is the canvas toolbar.
  zoom: ZoomControls;
  canvasToolbar: HTMLDivElement;
  // The pane element the view's dialogs anchor to (the confirmation to
  // remove a node, the capability prompt, the permissions panel).
  host: HTMLElement;
}

function div(className: string): HTMLDivElement {
  const node = document.createElement("div");
  node.className = className;
  return node;
}

export function createFlowElements(): FlowElements {
  const root = div("editor-flow");

  // The canvas: edges drawn in an SVG under the nodes' viewport, both
  // panned and zoomed as one.
  const pane = div("flow-pane dot-grid");
  const edges = document.createElementNS(SVG_NS, "svg");
  edges.setAttribute("class", "flow-edges");
  const edgeGroup = document.createElementNS(SVG_NS, "g");
  edgeGroup.setAttribute("class", "flow-edge-group");
  edges.append(edgeGroup);
  const viewport = div("flow-viewport");
  // The drag-in-progress connection line gets its own layer *over* the
  // viewport, not a slot in the edge SVG under it: settled edges belong
  // behind the cards they join, but a line being dragged has to stay
  // visible right up to its target pin, which sits on top of a card. React
  // Flow splits its edge and connection-line layers the same way.
  //
  // The layer stays outside the viewport's pan/zoom transform, so the line
  // is drawn in screen space.
  const connectionLayer = document.createElementNS(SVG_NS, "svg");
  connectionLayer.setAttribute("class", "flow-connection-layer");
  const connectionPath = document.createElementNS(SVG_NS, "path");
  connectionPath.setAttribute("class", "flow-connection-path");
  connectionLayer.append(connectionPath);
  pane.append(edges, viewport, connectionLayer);
  // Focusable, so a click on the canvas or a card takes the keyboard there:
  // the canvas's keys (flowKeys.ts) act only while it has focus.
  pane.tabIndex = -1;

  // The graph's alternate view (docs/protocol.md, App mode): a plain form
  // of only the exposed fields, built by the view, never static markup.
  const appModePane = div("flow-app-pane");
  appModePane.hidden = true;

  const hud = div("flow-hud canvas-stat");
  const hudStats = document.createElement("span");
  hudStats.hidden = true;
  const hudPosition = document.createElement("span");
  hud.append(hudStats, hudPosition);

  const zoom = createZoomControls(SLIDER_RANGE);
  const canvasToolbar = zoom.element;

  // Hidden, and empty until a flow is open, unless that flow is locked or a
  // save of it is refused; the view fills in the text. Built here with the
  // rest of the pane's furniture rather than constructed on demand.
  const lockNotice = document.createElement("div");
  lockNotice.className = "document-locked-notice flow-locked-notice inline-warning";
  lockNotice.hidden = true;

  root.append(pane, appModePane, hud, canvasToolbar, lockNotice);

  return {
    root,
    lockNotice,
    pane,
    viewport,
    edgeGroup,
    connectionPath,
    hud,
    hudStats,
    hudPosition,
    appModePane,
    zoom,
    canvasToolbar,
    host: root,
  };
}
