// The areas being filled, on the stage: each a steady line round it, with a
// glow outside the line that pulses as a running Flow node's does. Nothing is
// drawn inside, which shows what is about to change.
//
// The pulse fades a layer of its own (web/styles/canvas-fill.css) that holds
// the blurred shape, cut to the outside: animating the blur or the cut would
// paint the stage again at every frame.
import { el } from "./dom.ts";

export interface FillMark {
  id: number;
  /** The area's outline, as an SVG path in the stage's own pixels. */
  path: string;
}

export interface CanvasFillMarks {
  readonly element: HTMLElement;
  /** Draws exactly these. One drawn already moves and keeps its beat. */
  show(marks: readonly FillMark[]): void;
}

const SVG = "http://www.w3.org/2000/svg";
// Past any stage, so the cut's outer edge never shows.
const AROUND = "M-10000 -10000 H20000 V20000 H-10000 Z";

function outline(className: string): { svg: SVGSVGElement; path: SVGPathElement } {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", className);
  const path = document.createElementNS(SVG, "path");
  svg.append(path);
  return { svg, path };
}

export function createCanvasFillMarks(): CanvasFillMarks {
  const element = el("div", "canvas-fill-marks");
  element.setAttribute("aria-hidden", "true");
  const drawn = new Map<number, { mark: HTMLElement; move(path: string): void }>();

  function draw() {
    const mark = el("div", "canvas-fill-mark");
    const glow = outline("canvas-fill-glow");
    const line = outline("canvas-fill-line");
    mark.append(glow.svg, line.svg);
    return {
      mark,
      move(path: string) {
        glow.svg.style.clipPath = `path(evenodd, "${AROUND} ${path}")`;
        glow.path.setAttribute("d", path);
        line.path.setAttribute("d", path);
      },
    };
  }

  return {
    element,
    show(marks) {
      for (const [id, { mark }] of drawn) {
        if (marks.some((each) => each.id === id)) continue;
        mark.remove();
        drawn.delete(id);
      }
      for (const { id, path } of marks) {
        const each = drawn.get(id) ?? draw();
        if (!drawn.has(id)) element.append(each.mark);
        drawn.set(id, each);
        each.move(path);
      }
    },
  };
}
