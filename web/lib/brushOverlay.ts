import type { AreaCoverage, AreaPoint } from "../../src/protocol/canvasArea.ts";
import type { CanvasAreaDeps } from "./canvasArea.ts";
import { svgShape } from "./canvasMaskDrawing.ts";
import { coverageCanvas } from "./paintedCanvas.ts";

export interface AreaStroke {
  trail: AreaPoint[];
  size: number;
  hardness: number;
  mode: "add" | "subtract";
}

let count = 0;

/** The stroke and the selection share one opacity. Crossing a stroke must
 * not darken it, and subtracting must show the picture through it. */
export function createBrushOverlay(view: Pick<CanvasAreaDeps, "toStage" | "zoom" | "bounds">) {
  const id = `selection-brush-${++count}`;
  const element = svgShape("g", { class: "canvas-area-overlay" });
  const area = svgShape("path", { fill: "currentColor" });
  const tint = svgShape("foreignObject", {});
  const selected = svgShape("g", {});
  selected.append(area, tint);
  const mask = svgShape("mask", { id, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: "100%", height: "100%" });
  mask.append(svgShape("rect", { width: "100%", height: "100%", fill: "white" }));
  const line = svgShape("path", {
    id: `${id}-line`,
    fill: "none",
    "stroke-linecap": "round",
    "stroke-linejoin": "round",
  });
  const stroke = svgShape("g", {});
  element.append(mask, selected);

  let trail = "";
  let shown: AreaCoverage | undefined;

  // Nested strokes approximate the falloff as the pointer moves. Each
  // width follows one path so crossing a segment never compounds its tint.
  function start({ hardness, size, mode }: AreaStroke) {
    const subtract = mode === "subtract";
    (subtract ? mask : element).append(stroke);
    const color = subtract ? "black" : "currentColor";
    if (hardness === 100) {
      line.setAttribute("stroke", color);
      line.setAttribute("stroke-width", String(size));
      stroke.append(line);
      return;
    }
    line.removeAttribute("stroke");
    line.removeAttribute("stroke-width");
    const defs = svgShape("defs", {});
    defs.append(line);
    stroke.append(defs);
    const fade = 1 - hardness / 100;
    const steps = Math.min(48, Math.ceil((size * fade * view.zoom()) / 2) || 1);
    let opacity = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const next = t * t * (3 - 2 * t);
      stroke.append(
        svgShape("use", {
          href: `#${id}-line`,
          stroke: color,
          "stroke-width": size * (1 - ((i - 0.5) / steps) * fade),
          "stroke-opacity": (next - opacity) / (1 - opacity),
        }),
      );
      opacity = next;
    }
  }

  return {
    element,
    extend({ x, y }: AreaPoint) {
      trail += ` L${x} ${y}`;
      line.setAttribute("d", trail);
    },
    show(path: string | AreaCoverage, opacity: number | undefined, drawing: AreaStroke | undefined) {
      const visible = opacity !== undefined && (path || drawing);
      element.style.display = visible ? "" : "none";
      if (!drawing && trail) {
        stroke.remove();
        stroke.replaceChildren();
        line.removeAttribute("d");
        trail = "";
      }
      const coverage = typeof path === "string" ? undefined : path;
      if (shown !== coverage) {
        shown = coverage;
        tint.replaceChildren();
        if (coverage) tint.append(coverageCanvas(coverage, getComputedStyle(element).color));
      }
      if (typeof path === "string" && path) area.setAttribute("d", path);
      else area.removeAttribute("d");
      if (!visible) return;
      element.style.opacity = String(opacity / 100);
      const { x, y } = view.toStage({ x: 0, y: 0 });
      const zoom = view.zoom();
      const bounds = view.bounds();
      // The clip lives on the stage. The group's own box moves with the stroke.
      element.style.clipPath = bounds
        ? `path("M${x} ${y} h${bounds.width * zoom} v${bounds.height * zoom} H${x} Z") view-box`
        : "";
      if (coverage) {
        const { box, width, height } = coverage;
        tint.setAttribute("width", String(width));
        tint.setAttribute("height", String(height));
        tint.setAttribute(
          "transform",
          `translate(${x + box.x * zoom} ${y + box.y * zoom}) scale(${(box.width * zoom) / width} ${(box.height * zoom) / height})`,
        );
      }
      if (drawing?.mode === "subtract") selected.setAttribute("mask", `url(#${id})`);
      else selected.removeAttribute("mask");
      if (!drawing) return;
      if (!trail) start(drawing);
      stroke.setAttribute("transform", `translate(${x} ${y}) scale(${zoom})`);
      // The zero-length segment gives a tap its round caps.
      trail = `M${drawing.trail.map(({ x, y }) => `${x} ${y}`).join(" L")}`;
      line.setAttribute("d", `${trail} l0 0`);
    },
  };
}
