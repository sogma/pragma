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
  /** The middle button's own pan, from its press to its release. */
  onMiddlePan?(active: boolean): void;
}

// Text being edited keeps the middle button: on Linux a middle click there
// pastes.
const isEditable = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select") !== null);

export interface PanZoom extends PanZoomInstance {
  /** Lets the drag start on "nopan" too, for a view's own pan tool. */
  panAnywhere(on: boolean): void;
}

export function createPanZoom(setup: PanZoomSetup): PanZoom {
  // Each step of a middle-button pan is a programmatic move, which the
  // library reports as a gesture's end, and a view saves its layout there:
  // the view hears one end, at the release.
  let middlePanning = false;
  const panZoom = XYPanZoom({
    domNode: setup.domNode,
    minZoom: setup.minZoom,
    maxZoom: setup.maxZoom,
    viewport: setup.viewport,
    translateExtent: infiniteExtent,
    onDraggingChange: () => {},
    onPanZoom: (_event, viewport) => setup.onPanZoom(viewport),
    onPanZoomEnd: (_event, viewport) => {
      if (!middlePanning) setup.onPanZoomEnd?.(viewport);
    },
  });
  const options = {
    noWheelClassName: "nowheel",
    noPanClassName: "nopan",
    preventScrolling: true,
    panOnScroll: false,
    // The library's drag takes the left button; the middle one is below.
    panOnDrag: [0],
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
    onTransformChange: (transform: Transform) => setup.onTransformChange?.(transform),
    connectionInProgress: false,
    paneDragThreshold: 0,
  };
  panZoom.update(options);

  // A middle-button drag pans from anywhere in the view, a node, a layer or
  // a handle included, which keep every other press ("nopan"). It does
  // nothing else: the press never reaches what lies under it. The capture
  // also holds the grabbing cursor over whatever sets its own.
  function middlePan(event: PointerEvent): void {
    if (event.button !== 1 || middlePanning || isEditable(event.target)) return;
    event.stopPropagation();
    middlePanning = true;
    const from = panZoom.getViewport();
    const start = { x: event.clientX, y: event.clientY };
    const node = setup.domNode;
    node.setPointerCapture(event.pointerId);
    node.style.cursor = "grabbing";
    window.addEventListener("mouseup", middleRelease, true);
    setup.onMiddlePan?.(true);
    // With another button still down, letting the middle one go sends no
    // pointerup, only a move without it.
    const move = (moveEvent: PointerEvent) => {
      if (!(moveEvent.buttons & 4)) {
        stop();
        return;
      }
      void panZoom.setViewport({
        ...from,
        x: from.x + moveEvent.clientX - start.x,
        y: from.y + moveEvent.clientY - start.y,
      });
    };
    const stop = () => {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", stop);
      node.removeEventListener("lostpointercapture", stop);
      if (node.hasPointerCapture(event.pointerId)) node.releasePointerCapture(event.pointerId);
      node.style.removeProperty("cursor");
      setup.onMiddlePan?.(false);
      // The last step's end report waits on a timer: it runs first.
      window.setTimeout(() => {
        middlePanning = false;
        window.removeEventListener("mouseup", middleRelease, true);
        setup.onPanZoomEnd?.(panZoom.getViewport());
      });
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", stop);
    node.addEventListener("lostpointercapture", stop);
  }
  // On Linux the browser pastes at the caret as the middle button goes up,
  // wherever the pointer is, so a pan would paste into a field in use. On the
  // window: the capture ends first, and the release may land outside.
  function middleRelease(event: MouseEvent): void {
    if (event.button === 1) event.preventDefault();
  }
  // The browser's own middle press starts autoscroll on Windows.
  function middlePress(event: MouseEvent): void {
    if (event.button !== 1 || isEditable(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
  }
  setup.domNode.addEventListener("pointerdown", middlePan, true);
  setup.domNode.addEventListener("mousedown", middlePress, true);

  return {
    ...panZoom,
    // An empty class name is one no element wears.
    panAnywhere: (on) => panZoom.update(on ? { ...options, noPanClassName: "" } : options),
    destroy() {
      setup.domNode.removeEventListener("pointerdown", middlePan, true);
      setup.domNode.removeEventListener("mousedown", middlePress, true);
      panZoom.destroy();
    },
  };
}
