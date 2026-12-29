// The whole graph small, for the Navigator (web/lib/navigator.ts): a block per
// card in its node's color, the selected one in the accent. No wires: at this
// size they would hide the blocks.
import { getBoundsOfRects } from "@xyflow/system";
import type { MapArea } from "../lib/navigator.ts";
import { applyNodeColor, nodeColor } from "./controls.ts";
import type { FlowReader } from "./flowReader.ts";

const SVG = "http://www.w3.org/2000/svg";

// The picture's size as drawn, whatever the graph's own shape, so the panel
// under it stays put while a card is dragged out.
const WIDTH = 263;
const HEIGHT = 172;
const MARGIN = 8;
// A block's least width and height, in the picture's own pixels.
const LEAST = 1.5;

export interface FlowMap {
  readonly element: SVGSVGElement;
  /** Draws the graph as it is now, and says what the picture covers;
   * undefined with no card to draw. */
  draw(reader: FlowReader): MapArea | undefined;
}

export function createFlowMap(): FlowMap {
  const element = document.createElementNS(SVG, "svg");
  element.classList.add("flow-map");
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", "The whole Flow, small");
  return {
    element,
    draw(reader) {
      const cards = (reader.graph()?.nodes ?? []).map((node) => ({ node, place: reader.placeOf(node) }));
      if (cards.length === 0) {
        element.replaceChildren();
        return undefined;
      }
      const bounds = cards.map(({ place }) => place).reduce(getBoundsOfRects);
      const scale = Math.min((WIDTH - 2 * MARGIN) / bounds.width, (HEIGHT - 2 * MARGIN) / bounds.height);
      const [width, height] = [WIDTH / scale, HEIGHT / scale];
      const area = {
        x: bounds.x + bounds.width / 2 - width / 2,
        y: bounds.y + bounds.height / 2 - height / 2,
        width,
        height,
      };
      element.setAttribute("viewBox", `${area.x} ${area.y} ${width} ${height}`);
      const selected = reader.selected();
      element.replaceChildren(
        ...cards.map(({ node, place }) => {
          const block = document.createElementNS(SVG, "rect");
          block.setAttribute("x", String(place.x));
          block.setAttribute("y", String(place.y));
          block.setAttribute("width", String(Math.max(place.width, LEAST / scale)));
          block.setAttribute("height", String(Math.max(place.height, LEAST / scale)));
          applyNodeColor(block, nodeColor(node));
          block.classList.toggle("disabled", node.mode === "disabled");
          block.classList.toggle("selected", node.id === selected);
          return block;
        }),
      );
      return area;
    },
  };
}
