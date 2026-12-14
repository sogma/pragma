// Each card's size and pin bounds, read from its rendered rect: xyflow and
// the wires place a wire's ends off these, never off the live DOM.
//
// Cards placed together are measured together, after the last one is in. A
// read between two DOM writes lays the whole canvas out again, so measuring
// each card as it lands costs one layout of the canvas per card.
import type { HandleBounds, InternalNodeBase, HandleType as XYHandleType } from "@xyflow/system";
import { measureCard } from "./joinedPins.ts";

export interface CardMeasuresDeps {
  nodeLookup: ReadonlyMap<string, InternalNodeBase>;
  nodeEls: ReadonlyMap<string, HTMLDivElement>;
  scale: () => number;
  collapsed: (nodeId: string) => boolean;
}

export interface CardMeasures {
  /** Measures the card now, or, while cards are being placed, once they all are. */
  measure(nodeId: string): void;
  /** Runs `place`, then measures each card it asked to, once. */
  together(place: () => void): void;
  /** Whether cards are being placed: a wire drawn now would miss their measures. */
  placing(): boolean;
  /** The pin a wire ends at, as the card's last measure found it. */
  handle(nodeId: string, handleId: string | null, type: XYHandleType): HandleBounds | null;
}

export function createCardMeasures(deps: CardMeasuresDeps): CardMeasures {
  let held: Set<string> | undefined;

  function measureNow(nodeId: string): void {
    const [internal, el] = [deps.nodeLookup.get(nodeId), deps.nodeEls.get(nodeId)];
    if (internal && el) measureCard(el, internal, deps.scale(), deps.collapsed(nodeId));
  }

  return {
    measure(nodeId) {
      if (held) held.add(nodeId);
      else measureNow(nodeId);
    },
    together(place) {
      if (held) return place();
      held = new Set();
      try {
        place();
      } finally {
        const placed = held;
        held = undefined;
        for (const nodeId of placed) measureNow(nodeId);
      }
    },
    placing: () => held !== undefined,
    handle(nodeId, handleId, type) {
      const bounds = deps.nodeLookup.get(nodeId)?.internals.handleBounds?.[type];
      // Only a collapsed node's id-less stand-in takes any id: on an open card
      // a wire naming a missing port would land on the wrong pin.
      return bounds?.find((h) => h.id === handleId) ?? bounds?.find((h) => h.id === null) ?? null;
    },
  };
}
