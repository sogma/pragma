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
  // the click removes, and the next key must still reach the graph.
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

test("a Select Item's template fills a card made larger, its pin on the first line until a wire hides the box", async ({
  page,
  request,
}) => {
  const flow = `template-${Date.now()}.flow.html`;
  const created = await request.post("/api/space/create", {
    data: {
      parentPath: "",
      name: flow,
      type: "file",
      content: serializeFlowFile({
        version: "1.0",
        name: "Template",
        graph: {
          nodes: [
            { id: "words", type: "text", position: { x: 0, y: 0 }, config: { text: "one" } },
            { id: "pick", type: "selectItem", position: { x: 20, y: 190 }, config: { template: "{{item}}" } },
          ],
          edges: [{ id: "compare", source: "words", sourcePort: "text", target: "pick", targetPort: "compare_to" }],
          viewport: { x: 60, y: 60, zoom: 1 },
        },
      }),
    },
  });
  expect(created.ok()).toBe(true);
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  const card = page.locator('.flow-node[data-node-id="pick"]:visible');
  const template = card.locator("textarea");
  const name = card.getByText("template", { exact: true });
  const pin = (port: string) => card.locator(`.handle.target[data-handleid="${port}"]`);
  const box = async (of: Locator) => {
    const bounds = await of.boundingBox();
    if (!bounds) throw new Error("not on the page");
    return bounds;
  };
  const middle = async (of: Locator) => {
    const { y, height } = await box(of);
    return y + height / 2;
  };
  // How far below the top of its box the template's pin sits: on a line of
  // 12px text, past the box's border and padding.
  const pinInBox = async () => (await middle(pin("template"))) - (await box(template)).y;
  const wireEnd = () =>
    page.locator('.edge-path[data-edge-id="compare"]').evaluate((path: SVGPathElement) => {
      const end = path.getPointAtLength(path.getTotalLength());
      return end.matrixTransform(path.getScreenCTM() ?? undefined).y;
    });

  await expect(template).toBeVisible();
  await expect(name).toBeHidden();
  expect(Math.abs((await pinInBox()) - 12)).toBeLessThan(3);

  const before = await box(template);
  const grip = await box(card.locator(".flow-node-resize-handle"));
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
  await page.mouse.down();
  await page.mouse.move(grip.x + grip.width / 2 + 90, grip.y + grip.height / 2 + 70, { steps: 6 });
  await page.mouse.up();
  const after = await box(template);
  expect(after.width - before.width).toBeCloseTo(90, 0);
  expect(after.height - before.height).toBeCloseTo(70, 0);
  expect(Math.abs((await pinInBox()) - 12)).toBeLessThan(3);
  expect(Math.abs((await wireEnd()) - (await middle(pin("compare_to"))))).toBeLessThan(2);

  await page.locator('.flow-node[data-node-id="words"] .handle.source:visible').hover();
  await page.mouse.down();
  const target = await box(pin("template"));
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(template).toBeHidden();
  await expect(name).toBeVisible();
  expect(Math.abs((await middle(name)) - (await middle(pin("template"))))).toBeLessThan(2);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
