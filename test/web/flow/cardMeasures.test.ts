// @vitest-environment jsdom
import type { InternalNodeBase } from "@xyflow/system";
import { describe, expect, it, vi } from "vitest";
import { createCardMeasures } from "../../../web/flow/cardMeasures.ts";

// A card is measured from its rect, and cards placed together only once the
// last of them is in, since each read between writes lays the canvas out.

function setup(ids: string[]) {
  const nodeLookup = new Map<string, InternalNodeBase>();
  const nodeEls = new Map<string, HTMLDivElement>();
  for (const id of ids) {
    nodeLookup.set(id, { id, position: { x: 0, y: 0 }, data: {}, measured: {}, internals: {} } as InternalNodeBase);
    nodeEls.set(id, document.createElement("div"));
  }
  const reads: string[] = [];
  for (const [id, el] of nodeEls) {
    el.getBoundingClientRect = vi.fn(() => {
      reads.push(id);
      return new DOMRect(0, 0, 240, 120);
    });
  }
  const measures = createCardMeasures({ nodeLookup, nodeEls, scale: () => 2, collapsed: () => false });
  return { measures, nodeLookup, reads };
}

describe("cardMeasures", () => {
  it("measures a card at once, at the canvas's scale", () => {
    const { measures, nodeLookup, reads } = setup(["a"]);
    measures.measure("a");
    expect(reads).toEqual(["a"]);
    expect(nodeLookup.get("a")?.measured).toEqual({ width: 120, height: 60 });
  });

  it("measures cards placed together once each, after the last is placed", () => {
    const { measures, reads } = setup(["a", "b"]);
    measures.together(() => {
      measures.measure("a");
      measures.measure("b");
      measures.measure("a");
      expect(measures.placing()).toBe(true);
      expect(reads).toEqual([]);
    });
    expect(reads).toEqual(["a", "b"]);
    expect(measures.placing()).toBe(false);
  });

  it("measures inside a nested placing once the outer one ends", () => {
    const { measures, reads } = setup(["a", "b"]);
    measures.together(() => {
      measures.measure("a");
      measures.together(() => measures.measure("b"));
      expect(reads).toEqual([]);
    });
    expect(reads).toEqual(["a", "b"]);
  });

  it("measures again at once after a placing that threw", () => {
    const { measures, reads } = setup(["a", "b"]);
    expect(() =>
      measures.together(() => {
        measures.measure("a");
        throw new Error("a card failed to build");
      }),
    ).toThrow("a card failed to build");
    expect(reads).toEqual(["a"]);
    measures.measure("b");
    expect(reads).toEqual(["a", "b"]);
  });

  it("finds a wire's pin by its id, and a collapsed card's stand-in for any id", () => {
    const { measures, nodeLookup } = setup(["a"]);
    const pin = { id: "prompt", nodeId: "a", type: "target", position: "left", x: 0, y: 8, width: 8, height: 8 };
    const standIn = { ...pin, id: null };
    const internals = nodeLookup.get("a")?.internals as InternalNodeBase["internals"];
    internals.handleBounds = { target: [pin], source: [] } as unknown as typeof internals.handleBounds;
    expect(measures.handle("a", "prompt", "target")).toBe(pin);
    expect(measures.handle("a", "image_1", "target")).toBeNull();
    internals.handleBounds = { target: [pin, standIn], source: [] } as unknown as typeof internals.handleBounds;
    expect(measures.handle("a", "image_1", "target")).toBe(standIn);
    expect(measures.handle("missing", "prompt", "target")).toBeNull();
  });
});
