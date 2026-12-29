import type { LayerExtrusion } from "../../src/protocol/canvasExtrusion.ts";

/** What makes a text or an image layer 3D, with a snapshot the canvas beside
 * it owns. */
export const EXTRUSION: LayerExtrusion = {
  depth: 60,
  bevel: 4,
  edge: "round",
  shine: 40,
  view: { turn: -32, tilt: 14, lens: 50 },
  groundShadow: { amount: 45, softness: 40 },
  snapshot: "poster.canvas/one.png",
  mark: "9a41c7d20b5e6f18",
  box: { left: -35, top: -20, width: 670, height: 280 },
};
