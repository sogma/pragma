// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { FlowNodeInstance } from "../../../src/protocol/types.ts";
import { createFlowMap } from "../../../web/flow/flowMap.ts";
import type { FlowReader } from "../../../web/flow/flowReader.ts";

type Card = Partial<FlowNodeInstance> & { id: string; at: [x: number, y: number, width: number, height: number] };

function readerOf(cards: readonly Card[], selected?: string): FlowReader {
  const places = new Map(cards.map(({ id, at: [x, y, width, height] }) => [id, { x, y, width, height }]));
  const nodes = cards.map(({ at, ...node }) => ({
    type: "text",
    config: {},
    position: { x: at[0], y: at[1] },
    ...node,
  }));
  return {
    graph: () => ({ nodes, edges: [] }),
    placeOf: ({ id }: FlowNodeInstance) => places.get(id),
    selected: () => selected,
  } as unknown as FlowReader;
}

const area = (cards: readonly Card[]) => {
  const drawn = createFlowMap().draw(readerOf(cards));
  if (!drawn) throw new Error("nothing drawn");
  return drawn;
};

describe("the whole Flow, small", () => {
  it("covers every card in one shape, wide or tall, centered on them", () => {
    const wide = area([
      { id: "a", at: [-3000, 0, 300, 200] },
      { id: "b", at: [3000, 100, 300, 200] },
    ]);
    const tall = area([
      { id: "a", at: [0, 0, 300, 200] },
      { id: "b", at: [0, 8000, 300, 200] },
    ]);
    expect(wide.width / wide.height).toBeCloseTo(tall.width / tall.height);
    expect(wide.x).toBeLessThan(-3000);
    expect(wide.x + wide.width).toBeGreaterThan(3300);
    expect(wide.y + wide.height / 2).toBeCloseTo(150);
    expect(tall.y).toBeLessThan(0);
    expect(tall.y + tall.height).toBeGreaterThan(8200);
  });

  it("draws each card as a block in its node's color, the selected and disabled ones marked", () => {
    const map = createFlowMap();
    const drawn = map.draw(
      readerOf(
        [
          { id: "plain", at: [0, 0, 300, 200] },
          { id: "own", at: [400, 0, 300, 200], color: "#a8462d", mode: "disabled" },
          { id: "ai", at: [800, 0, 300, 200], type: "generateText" },
          // A sliver at this size, and still there to see.
          { id: "far", at: [90000, 0, 300, 20] },
        ],
        "ai",
      ),
    );
    const [plain, own, ai, far] = map.element.querySelectorAll("rect");
    expect(plain.classList.contains("tinted")).toBe(false);
    expect(own.style.getPropertyValue("--node-color")).toBe("#a8462d");
    expect(own.classList.contains("disabled")).toBe(true);
    expect(ai.style.getPropertyValue("--node-color")).toBe("var(--type-prompt)");
    expect([...map.element.querySelectorAll(".selected")]).toEqual([ai]);
    expect(Number(far.getAttribute("height")) / (drawn?.height ?? 0)).toBeGreaterThan(1 / 172);
  });

  it("covers nothing with no graph to draw, and clears what it drew", () => {
    const map = createFlowMap();
    map.draw(readerOf([{ id: "a", at: [0, 0, 300, 200] }]));
    expect(map.draw(readerOf([]))).toBeUndefined();
    expect(map.element.childElementCount).toBe(0);
    expect(map.draw({ graph: () => undefined } as FlowReader)).toBeUndefined();
  });
});
