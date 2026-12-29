// A document small, with a frame round the part of it on screen: dragging the
// frame pans the document, a press beside it goes there, and the wheel zooms.
// The caller draws the picture, which fills the map.
import { el } from "./dom.ts";

interface Point {
  x: number;
  y: number;
}

/** A rectangle in the document's own pixels. */
export interface MapArea extends Point {
  width: number;
  height: number;
}

/** What the map moves the document by. */
export interface MapStage {
  /** Pans so `point` lies in the middle. */
  centerOn(point: Point): void;
  /** Turns the wheel over `point`, wherever on screen or off it that is. */
  wheelAt(point: Point, turn: WheelEvent): void;
}

export interface Navigator {
  readonly element: HTMLElement;
  /** What the picture covers, whose shape the map takes; undefined while there
   * is no picture. */
  cover(area: MapArea | undefined): void;
  /** The part on screen, which may reach past the picture. */
  frame(shown: MapArea | undefined): void;
}

const within = (share: number) => Math.min(1, Math.max(0, share));

export function createNavigator(picture: Element, stage: () => MapStage | undefined): Navigator {
  const map = el("div", "navigator");
  const frame = el("div", "navigator-frame");
  frame.hidden = true;
  picture.classList.add("navigator-picture");
  map.append(picture, frame);
  let area: MapArea | undefined;
  let shown: MapArea | undefined;

  // Cut to the picture, which is all the map shows: panned right off it, the
  // frame lies along the edge it went over.
  function framed() {
    if (!shown || !area) return;
    return {
      left: within((shown.x - area.x) / area.width),
      top: within((shown.y - area.y) / area.height),
      right: within((shown.x + shown.width - area.x) / area.width),
      bottom: within((shown.y + shown.height - area.y) / area.height),
    };
  }

  function placeFrame(): void {
    const part = framed();
    frame.hidden = !part;
    if (!part) return;
    frame.style.inset = [part.top, 1 - part.right, 1 - part.bottom, part.left].map((at) => `${at * 100}%`).join(" ");
  }

  // A place on the map, as shares of it.
  function onMap({ clientX, clientY }: MouseEvent) {
    const box = map.getBoundingClientRect();
    return { x: (clientX - box.left) / box.width, y: (clientY - box.top) / box.height };
  }

  const inFrame = ({ x, y }: Point, part: NonNullable<ReturnType<typeof framed>>) =>
    x >= part.left && x <= part.right && y >= part.top && y <= part.bottom;

  // Zooms about the point under the pointer, as over the document itself. One
  // beside the frame comes to its middle first: zoomed out about a point off
  // the screen, the document would shrink away out of sight.
  map.addEventListener(
    "wheel",
    (event) => {
      const on = stage();
      const part = framed();
      if (!on || !part || !area) return;
      event.preventDefault();
      const at = onMap(event);
      const point = { x: area.x + at.x * area.width, y: area.y + at.y * area.height };
      if (!inFrame(at, part)) on.centerOn(point);
      on.wheelAt(point, event);
    },
    { passive: false },
  );

  // A press on the frame drags it from where it was taken; one beside it
  // brings its middle there first.
  map.addEventListener("pointerdown", (event) => {
    const on = stage();
    const part = framed();
    if (event.button !== 0 || !on || !part || !shown || !area) return;
    event.preventDefault();
    const held = area;
    const press = onMap(event);
    const inside = inFrame(press, part);
    const grip = {
      x: inside ? (shown.x + shown.width / 2 - held.x) / held.width - press.x : 0,
      y: inside ? (shown.y + shown.height / 2 - held.y) / held.height - press.y : 0,
    };
    const go = (to: PointerEvent) => {
      const { x, y } = onMap(to);
      on.centerOn({
        x: held.x + within(x + grip.x) * held.width,
        y: held.y + within(y + grip.y) * held.height,
      });
    };
    const stop = () => {
      map.removeEventListener("pointermove", go);
      map.removeEventListener("lostpointercapture", stop);
    };
    map.setPointerCapture(event.pointerId);
    map.addEventListener("pointermove", go);
    map.addEventListener("lostpointercapture", stop);
    if (!inside) go(event);
  });

  return {
    element: map,
    cover(next) {
      area = next;
      if (area) map.style.setProperty("--navigator-ratio", String(area.width / area.height));
      placeFrame();
    },
    frame(next) {
      shown = next;
      placeFrame();
    },
  };
}
