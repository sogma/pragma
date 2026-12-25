// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { flowTile } from "../../../web/flow/flowTile.ts";

describe("Flow gallery tile", () => {
  it("fits every card with a margin, including a resized card across the origin", () => {
    const tile = flowTile({
      nodes: [
        { x: 400, y: -200, width: 600, height: 240 },
        { x: -500, y: 440, width: 300, height: 200 },
      ],
      edges: [{ source: 1, target: 0 }],
    });
    const { x, y, width, height } = tile.viewBox.baseVal;
    expect(x).toBeLessThan(-500);
    expect(y).toBeLessThan(-200);
    expect(x + width).toBeGreaterThan(1000);
    expect(y + height).toBeGreaterThan(640);
    expect(tile.querySelectorAll("rect")).toHaveLength(2);
    const wires = tile.querySelector("path");
    expect(wires).toBe(tile.firstElementChild);
    expect(wires?.getAttribute("d")).toMatch(/^M-200,540 C.* 400,-80$/);
  });

  it("uses the editor's default colors and shares each gradient only within its own tile", () => {
    const nodes = ["generateText", "generateImage", "loadRow", "text"].map((type, i) => ({ type, x: i * 300, y: 0 }));
    const tile = flowTile({ nodes, edges: [] });
    const [ai, image, table, plain] = tile.querySelectorAll("rect");
    expect(ai.style.getPropertyValue("--node-color")).toBe("var(--type-prompt)");
    expect(table.style.getPropertyValue("--node-color")).toBe("var(--kind-table)");
    expect(plain.classList.contains("tinted")).toBe(false);
    expect(ai.getAttribute("fill")).toBe(image.getAttribute("fill"));
    const gradients = tile.querySelectorAll("linearGradient");
    expect(gradients).toHaveLength(3);
    expect(ai.getAttribute("fill")).toBe(`url(#${gradients[0].id})`);
    expect(gradients[0].style.getPropertyValue("--node-color")).toBe("var(--type-prompt)");
    expect([...gradients[0].querySelectorAll("stop")].map((stop) => stop.getAttribute("stop-color"))).toEqual([
      "var(--node-edge)",
      "var(--node-top)",
      "var(--node-bottom)",
    ]);
    const other = flowTile({ nodes, edges: [] });
    expect(other.querySelector("rect")?.getAttribute("fill")).not.toBe(ai.getAttribute("fill"));
  });

  it("shows a collapsed card's color and disabled state without its open height or any content", () => {
    const tile = flowTile({
      nodes: [{ x: 50, y: 10, height: 600, collapsed: true, disabled: true, color: "#a8462d" }],
      edges: [],
    });
    const [card] = tile.querySelectorAll("rect");
    expect(card.style.getPropertyValue("--node-color")).toBe("#a8462d");
    expect(card.classList.contains("disabled")).toBe(true);
    expect(
      tile.querySelector<SVGLinearGradientElement>("linearGradient.disabled")?.style.getPropertyValue("--node-color"),
    ).toBe("#a8462d");
    expect(Number(card.getAttribute("height"))).toBeLessThan(100);
    expect(Number(card.getAttribute("width"))).toBeGreaterThan(0);
    expect(tile.querySelector("path")).toBeNull();
    expect(tile.getAttribute("aria-hidden")).toBe("true");
    expect(tile.textContent).toBe("");
  });
});
