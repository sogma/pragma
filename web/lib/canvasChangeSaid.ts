// What a change set of the layer picked, as it was and as it is, on the stage
// under where the layer lies. At screen size and level whatever the zoom or
// the layer's turn, and kept in view: over the layer where its lower edge is
// off the stage.
import type { Point } from "./canvasArea.ts";
import type { SaidChange } from "./canvasChangeText.ts";
import { el } from "./dom.ts";

/** Screen pixels between it and the layer, and it and the stage's edges. */
const GAP = 6;
const EDGE = 8;

export interface CanvasChangeSaid {
  readonly element: HTMLElement;
  /** Shows `said` under `box`, in canvas pixels; nothing to say hides it. */
  show(said: readonly SaidChange[], box: DOMRect): void;
  /** Places it again, after a pan, a zoom or a resize. */
  redraw(): void;
}

/** `corner` holds the controls over the stage's lower right corner, which it
 * stays above. */
export function createCanvasChangeSaid(toStage: (point: Point) => Point, corner: HTMLElement): CanvasChangeSaid {
  const element = el("div", "canvas-change-said");
  // Hidden from a screen reader: the layer's row in the list says the same.
  element.setAttribute("aria-hidden", "true");
  element.hidden = true;
  let under: Point = { x: 0, y: 0 };

  function redraw(): void {
    const stage = element.parentElement;
    if (element.hidden || !stage) return;
    const { x, y } = toStage(under);
    const within = (at: number, room: number) => Math.round(Math.max(EDGE, Math.min(at, room - EDGE)));
    const left = within(x, stage.clientWidth - element.offsetWidth);
    const meets = corner.offsetWidth > 0 && left + element.offsetWidth + EDGE > corner.offsetLeft;
    const top = within(y + GAP, (meets ? corner.offsetTop : stage.clientHeight) - element.offsetHeight);
    // By `left`, it would wrap narrower the nearer it is to the far edge.
    element.style.transform = `translate(${left}px, ${top}px)`;
  }

  return {
    element,
    show(said, box) {
      element.hidden = said.length === 0;
      element.replaceChildren(
        ...said.flatMap(({ label, from, to }) => {
          const value = el("span");
          if (from !== undefined) value.append(el("span", "canvas-change-from", `${from} → `));
          value.append(to);
          return [el("span", "canvas-change-from", label), value];
        }),
      );
      under = { x: box.left, y: box.bottom };
      redraw();
    },
    redraw,
  };
}
