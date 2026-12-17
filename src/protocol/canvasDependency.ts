import { canvasSizeProblem } from "./canvasCompile.ts";
import { type CanvasFile, everyLayer } from "./canvasFile.ts";
import { canvasPinId, canvasPinLayers, loadCanvasConfig } from "./loadCanvasNode.ts";
import type { FlowNodeInstance } from "./types.ts";

/** The graph checks its saved pins. Only wired replacements depend on a
 * matching layer in the live canvas. An unwired layer uses its saved content. */
export function canvasDependencyProblem(
  node: FlowNodeInstance,
  wired: ReadonlySet<string>,
  canvas: CanvasFile,
): string | undefined {
  const problem = canvasSizeProblem(canvas);
  if (problem || !wired.size) return problem;

  const live = new Set(canvasPinLayers(canvas.layers).map(canvasPinId));
  for (const layer of loadCanvasConfig(node.config).layers) {
    const pin = canvasPinId(layer);
    if (layer.gone || !wired.has(pin) || live.has(pin)) continue;
    const named = `"${layer.name}" (${pin})`;
    const matches = everyLayer(canvas.layers).filter((each) => each.id === layer.id);
    if (!matches.length) return `The canvas has no layer for the wired pin ${named}.`;
    if (matches.length > 1) return `Multiple canvas layers share the id of the wired pin ${named}.`;
    return `The wired pin ${named} expects ${layer.kind === "image" ? "an image" : "a text"} layer.`;
  }
  return undefined;
}
