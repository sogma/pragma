// What gives a canvas's text or image its depth, in the Controls tab: how deep
// it is and how its edges are cut, each with a color of its own or none, and
// how much it shines.
import { EXTRUSION_LIMITS, type ExtrusionEdge, type LayerExtrusion } from "../../src/protocol/canvasExtrusion.ts";
import { NEW_GROUND_SHADOW, NEW_VIEW, sliderLine } from "./canvasObjectFields.ts";
import { createOptionalSwatch } from "./canvasSwatch.ts";
import { el } from "./dom.ts";
import { createSegmented, type SegmentedOption } from "./segmented.ts";
import { createSliderRow } from "./sliderRow.ts";

/** What of an extrusion these fields set. */
export type ExtrusionForm = Pick<LayerExtrusion, "depth" | "bevel" | "edge" | "shine" | "depthColor" | "bevelColor">;

// Depth and bevel start as a share of the layer's smaller side, within these
// ends in pixels.
const START = {
  depth: { share: 0.25, min: 8, max: 240 },
  bevel: { share: 0.02, min: 1, max: 12 },
} as const;

/** The extrusion a layer drawn flat at this size starts with. It has no
 * snapshot so far, and nothing is saved before it has one. */
export function newExtrusion({ width, height }: { width: number; height: number }): LayerExtrusion {
  const startOf = ({ share, min, max }: (typeof START)[keyof typeof START]) =>
    Math.min(max, Math.max(min, Math.round(Math.min(width, height) * share)));
  return {
    depth: startOf(START.depth),
    bevel: startOf(START.bevel),
    edge: "round",
    shine: 40,
    view: { ...NEW_VIEW },
    groundShadow: { ...NEW_GROUND_SHADOW },
    snapshot: "",
    box: { left: 0, top: 0, width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) },
  };
}

const EDGES: SegmentedOption<ExtrusionEdge>[] = [
  { value: "round", label: "Round", className: "canvas-bevel-round" },
  { value: "flat", label: "Flat", className: "canvas-bevel-flat" },
];

export interface ExtrusionFieldsOptions {
  /** What a double click on a slider goes back to: what the layer would start
   * with. */
  start(): ExtrusionForm;
  /** Draws a change and keeps nothing. */
  preview(change: Partial<ExtrusionForm>): void;
  change(change: Partial<ExtrusionForm>): void;
  cancel(): void;
}

export function createExtrusionFields({ start, preview, change, cancel }: ExtrusionFieldsOptions) {
  const element = el("div", "canvas-extrusion");
  const slider = (label: string, key: "depth" | "bevel" | "shine", unit: string) =>
    createSliderRow({
      label,
      filled: true,
      ...EXTRUSION_LIMITS[key],
      unit,
      reset: () => start()[key],
      preview: (value) => preview({ [key]: value }),
      change: (value) => change({ [key]: value }),
      cancel,
    });
  const swatch = (label: string, key: "depthColor" | "bevelColor") =>
    createOptionalSwatch({
      label,
      preview: (color) => preview({ [key]: color }),
      change: (color) => change({ [key]: color }),
      cancel,
    });
  const depth = slider("Depth", "depth", " px");
  const depthColor = swatch("Depth color", "depthColor");
  const bevel = slider("Bevel", "bevel", " px");
  const edge = createSegmented("Bevel's shape", EDGES, (value) => change({ edge: value }));
  edge.setCompact(true);
  const bevelColor = swatch("Bevel color", "bevelColor");
  const shine = slider("Shine", "shine", "%");
  element.append(
    sliderLine(depth.element, depthColor.element),
    sliderLine(bevel.element, edge.element, bevelColor.element),
    shine.element,
  );
  return {
    element,
    show(form: ExtrusionForm, editable: boolean): void {
      depth.show(form.depth);
      bevel.show(form.bevel);
      shine.show(form.shine);
      for (const row of [depth, bevel, shine]) row.setDisabled(!editable);
      edge.select(form.edge);
      for (const button of element.querySelectorAll<HTMLButtonElement>(".segmented-option")) {
        button.disabled = !editable;
      }
      depthColor.show(form.depthColor, editable);
      bevelColor.show(form.bevelColor, editable);
    },
  };
}
