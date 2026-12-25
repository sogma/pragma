import type { AreaPoint } from "../../src/protocol/canvasArea.ts";
import type { CanvasAreaDeps } from "./canvasArea.ts";
import { svgShape } from "./canvasMaskDrawing.ts";

export interface AreaStroke {
  trail: AreaPoint[];
  size: number;
  mode: "add" | "subtract";
}

let count = 0;

/** The stroke and the selection share one opacity. Crossing a stroke must
 * not darken it, and subtracting must show the picture through it. */
export function createBrushOverlay(view: Pick<CanvasAreaDeps, "toStage" | "zoom" | "bounds">) {
  const id = `selection-brush-${++count}`;
  const element = svgShape("g", { class: "canvas-area-overlay" });
  const area = svgShape("path", { fill: "currentColor" });
  const mask = svgShape("mask", { id, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: "100%", height: "100%" });
  mask.append(svgShape("rect", { width: "100%", height: "100%", fill: "white" }));
  const line = svgShape("path", { fill: "none", "stroke-linecap": "round", "stroke-linejoin": "round" });
  element.append(mask, area);

  let trail = "";

  return {
    element,
    extend({ x, y }: AreaPoint) {
      trail += ` L${x} ${y}`;
      line.setAttribute("d", trail);
    },
    show(path: string, opacity: number | undefined, drawing: AreaStroke | undefined) {
      const visible = opacity !== undefined && (path || drawing);
      element.style.display = visible ? "" : "none";
      if (!drawing && trail) {
        line.remove();
        line.removeAttribute("d");
        trail = "";
      }
      if (!path) area.removeAttribute("d");
      if (!visible) return;
      element.style.opacity = String(opacity / 100);
      const { x, y } = view.toStage({ x: 0, y: 0 });
      const zoom = view.zoom();
      const bounds = view.bounds();
      // The clip lives on the stage. The group's own box moves with the stroke.
      element.style.clipPath = bounds
        ? `path("M${x} ${y} h${bounds.width * zoom} v${bounds.height * zoom} H${x} Z") view-box`
        : "";
      if (path) area.setAttribute("d", path);
      const subtract = drawing?.mode === "subtract";
      if (subtract) area.setAttribute("mask", `url(#${id})`);
      else area.removeAttribute("mask");
      if (!drawing) return;
      (subtract ? mask : element).append(line);
      line.setAttribute("stroke", subtract ? "black" : "currentColor");
      line.setAttribute("stroke-width", String(drawing.size));
      line.setAttribute("transform", `translate(${x} ${y}) scale(${zoom})`);
      // The zero-length segment gives a tap its round caps.
      trail = `M${drawing.trail.map(({ x, y }) => `${x} ${y}`).join(" L")}`;
      line.setAttribute("d", `${trail} l0 0`);
    },
  };
}
