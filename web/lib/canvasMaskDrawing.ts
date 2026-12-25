// A layer's mask drawn for the eye, never for the file: its picture in black
// and white for the Layers list, and the tint over what it hides on the stage.
// Both name a mask of the stage's block, so each shows a stroke as it is
// painted.
import type { MarkBox } from "./canvasChangeMarks.ts";

const SVG = "http://www.w3.org/2000/svg";

interface Area {
  x?: number;
  y?: number;
  width: number;
  height: number;
}

export function svgShape(name: string, attributes: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

const sheetOf = ({ x = 0, y = 0, width, height }: Area, name: string) =>
  svgShape("svg", { class: name, viewBox: `${x} ${y} ${width} ${height}`, "aria-hidden": "true" });

/** The mask `id` over `area`, in canvas pixels: white over black. */
export function maskDrawing(id: string, area: Area): SVGElement {
  const drawing = sheetOf(area, "canvas-mask-drawing");
  const whole = { x: area.x ?? 0, y: area.y ?? 0, width: area.width, height: area.height };
  drawing.append(
    svgShape("rect", { ...whole, fill: "#000" }),
    svgShape("rect", { ...whole, fill: "#fff", mask: `url(#${id})` }),
  );
  return drawing;
}

export interface MaskTint {
  readonly element: HTMLElement;
  /** Tints what the mask `id` hides of `box`, in the part of the canvas that
   * shows; nothing without one. */
  show(tint?: { id: string; area: Area; box: MarkBox }): void;
}

export function createMaskTint(): MaskTint {
  const element = document.createElement("div");
  element.className = "canvas-mask-tint";
  element.setAttribute("aria-hidden", "true");
  let shown = "";
  return {
    element,
    show(tint) {
      const now = JSON.stringify(tint ?? null);
      if (now === shown) return;
      shown = now;
      if (!tint) {
        element.replaceChildren();
        return;
      }
      const { id, area, box } = tint;
      const { x = 0, y = 0, width, height } = area;
      const whole = { x, y, width, height };
      const hidden = svgShape("mask", { id: `${id}-hidden`, maskUnits: "userSpaceOnUse", ...whole });
      hidden.append(
        svgShape("rect", { ...whole, fill: "#fff" }),
        svgShape("rect", { ...whole, fill: "#000", mask: `url(#${id})` }),
      );
      const { rotation, ...rect } = box;
      const turn = `rotate(${rotation} ${rect.x + rect.width / 2} ${rect.y + rect.height / 2})`;
      const inked = svgShape("g", { mask: `url(#${id}-hidden)` });
      inked.append(svgShape("rect", { ...rect, ...(rotation && { transform: turn }) }));
      const sheet = sheetOf(area, "canvas-mask-tint-sheet");
      sheet.style.cssText = `left: ${x}px; top: ${y}px; width: ${width}px; height: ${height}px`;
      sheet.append(hidden, inked);
      element.replaceChildren(sheet);
    },
  };
}
