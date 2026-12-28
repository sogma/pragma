// A <canvas> that draws an element it holds, in the browsers that have one.

export interface ElementDrawing extends CanvasRenderingContext2D {
  drawElementImage(element: Element, x: number, y: number, width: number, height: number): void;
}

export interface PaintedCanvas extends HTMLCanvasElement {
  requestPaint(): void;
}

export function drawsHtml(): boolean {
  return (
    typeof CanvasRenderingContext2D === "function" &&
    "drawElementImage" in CanvasRenderingContext2D.prototype &&
    "requestPaint" in HTMLCanvasElement.prototype
  );
}

let serial = 0;

// A copy draws only the SVG masks and gradients and, behind a backdrop filter,
// the filters inside it, and an id the page holds twice names the first: each
// copy's take ids of their own, and what names them follows. A style set
// through the DOM is written back by the browser in double quotes, so either
// quote, or none, names one.
function ownIds(root: Element): void {
  const renamed = new Map<string, string>();
  for (const each of root.querySelectorAll("filter[id], mask[id], linearGradient[id], radialGradient[id]")) {
    const id = `${each.id}-${++serial}`;
    renamed.set(each.id, id);
    each.id = id;
  }
  if (!renamed.size) return;
  for (const name of ["style", "filter", "fill", "mask"]) {
    for (const element of root.querySelectorAll(`[${name}*='url(']`)) {
      const value = element.getAttribute(name) ?? "";
      element.setAttribute(
        name,
        value.replace(/url\((['"]?)#([^'")]+)\1\)/g, (whole, _quote: string, id: string) => {
          const next = renamed.get(id);
          return next ? `url('#${next}')` : whole;
        }),
      );
    }
  }
}

/** One that asks for its "paint" once what it holds can be drawn. */
export function elementCanvas(): PaintedCanvas {
  const canvas = document.createElement("canvas") as PaintedCanvas;
  canvas.setAttribute("aria-hidden", "true");
  // The attribute that lets a canvas draw its HTML has had each name.
  canvas.setAttribute("content", "drawable");
  canvas.setAttribute("layoutsubtree", "");
  return canvas;
}

/** Has `canvas` hold `root`, a copy of a part of the page, and ask for it. */
export function holdElement(canvas: PaintedCanvas, root: HTMLElement): void {
  root.setAttribute("drawable", "");
  root.inert = true;
  // Hidden with the element the canvas is in, it would be drawn as nothing.
  root.style.visibility = "visible";
  ownIds(root);
  canvas.replaceChildren(root);
  canvas.requestPaint();
}
