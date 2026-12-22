import type { Locator } from "@playwright/test";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowFile } from "../../src/protocol/types.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

// Which pin a drop lands on is the browser's hit-testing and the cards' real
// layout, which the unit suite's jsdom has neither of.
test("a wire dropped on Join Text's + adds a text there, and misses it for a nearer pin", async ({ page, request }) => {
  const flow = `wires-${Date.now()}.flow.html`;
  const created = await request.post("/api/space/create", {
    data: {
      parentPath: "",
      name: flow,
      type: "file",
      content: serializeFlowFile({
        version: "1.0",
        name: "Wires",
        graph: {
          nodes: [
            { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: "one" } },
            { id: "table", type: "loadTableRows", position: { x: 0, y: 300 }, config: {} },
            { id: "join", type: "joinText", position: { x: 380, y: 0 }, config: {} },
          ],
          edges: [],
          viewport: { x: 60, y: 90, zoom: 1 },
        },
      }),
    },
  });
  expect(created.ok()).toBe(true);
  const wires = async () => {
    const { graph }: FlowFile = await (await request.get(`/api/file?path=${flow}`)).json();
    return graph.edges.map((edge) => `${edge.source} > ${edge.targetPort}`);
  };
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  const card = (id: string) => page.locator(`.flow-node[data-node-id="${id}"]:visible`);
  const plus = card("join").locator(".flow-add-reference");
  const disc = plus.locator(".flow-add-reference-icon");
  const drag = async (from: Locator, to: Locator, below = 0) => {
    await from.hover();
    await page.mouse.down();
    const box = await to.boundingBox();
    if (!box) throw new Error("nothing to drop on");
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + below, { steps: 8 });
  };
  const text = card("words").locator('.handle.source[data-handleid="text"]');

  await drag(card("table").locator('.handle.source[data-handleid="rows"]'), disc);
  await expect(plus).not.toHaveClass(/drag-over/);
  await page.mouse.up();
  await expect(card("join").locator("[data-slot]")).toHaveCount(2);

  await drag(text, plus.locator(".flow-add-reference-label"));
  await expect(plus).toHaveClass(/drag-over/);
  await page.mouse.up();
  await expect(plus).not.toHaveClass(/drag-over/);
  await expect(card("join").locator("[data-slot]")).toHaveCount(3);
  await expect.poll(wires).toEqual(["words > text_3"]);

  await drag(text, card("join").locator('.handle.target[data-handleid="separator"]'), 4);
  await page.mouse.up();
  await expect.poll(wires).toEqual(["words > text_3", "words > separator"]);
  await expect(card("join").locator("[data-slot]")).toHaveCount(3);

  // Each press on the card leaves the focus on a control the Undo redraws or
  // the click removes, and the next key must still reach the canvas.
  const slots = card("join").locator("[data-slot]");
  await plus.click();
  await plus.click();
  await expect(slots).toHaveCount(5);
  await page.keyboard.press("Control+z");
  await expect(slots).toHaveCount(4);
  await page.keyboard.press("Control+z");
  await expect(slots).toHaveCount(3);
  await card("join").locator('[data-slot="3"] .flow-remove-variable-button').click();
  await expect(slots).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(slots).toHaveCount(3);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
