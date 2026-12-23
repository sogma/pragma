// What a change did, drawn over a canvas's stage: a box and a name around
// each layer it touched, and where the picked one was before it. Drawn in
// canvas pixels, its lines and names at screen size whatever the zoom
// (web/styles/canvas-changes.css). It takes no press: the layers under it do.
import type { PendingKind } from "../services/threadReviews.ts";
import { el } from "./dom.ts";

/** A box on the canvas, turned about its center. */
export interface MarkBox {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
}

export interface StageMark {
  box: MarkBox;
  name: string;
  kind: PendingKind;
  /** Its line is drawn heavier, and it lies over the others. */
  picked: boolean;
}

export interface CanvasChangeMarks {
  readonly element: HTMLElement;
  /** `before` is where the picked layer was, where it lay elsewhere. */
  show(marks: readonly StageMark[], before?: MarkBox): void;
}

function place(element: HTMLElement, { x, y, width, height, rotation }: MarkBox): void {
  Object.assign(element.style, {
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    transform: rotation ? `rotate(${rotation}deg)` : "",
  });
}

function label(text: string): HTMLElement {
  const element = el("div", "overlay-label canvas-change-label");
  element.append(el("span", "canvas-change-label-name", text));
  return element;
}

export function createCanvasChangeMarks(): CanvasChangeMarks {
  const element = el("div", "canvas-change-marks");
  // Hidden from a screen reader: the Layers list says the same.
  element.setAttribute("aria-hidden", "true");
  return {
    element,
    show(marks, before) {
      const drawn = marks
        .toSorted((a, b) => Number(a.picked) - Number(b.picked))
        .map(({ box, name, kind, picked }) => {
          const mark = el("div", "canvas-change-mark");
          mark.dataset.pending = kind;
          mark.classList.toggle("picked", picked);
          place(mark, box);
          const named = label(name);
          named.append(el("span", "canvas-change-label-glyph"));
          mark.append(named);
          return mark;
        });
      if (before) {
        const was = el("div", "canvas-change-before");
        place(was, before);
        was.append(label("Before"));
        drawn.unshift(was);
      }
      element.replaceChildren(...drawn);
    },
  };
}
