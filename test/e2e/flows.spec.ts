import type { Locator } from "@playwright/test";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import type { FlowNodeInstance } from "../../src/protocol/types.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

// Where a card lies on the graph and which rows are in sight take a real
// layout, which the unit suite's jsdom has none of.
test("a node picked in the Flows view comes into view on the graph, and one picked there into sight in the list", async ({
  page,
  request,
}) => {
  const flow = `nodes-${Date.now()}.flow.html`;
  // Two Buttons, each the start of a row of cards far wider than the window.
  const steps = Array.from({ length: 20 }, (_, index) => index + 1);
  const branch = (name: string, y: number) => ({
    nodes: [
      { id: name, type: "button", position: { x: 0, y }, config: {}, buttonLabel: name },
      ...steps.map((step) => ({
        id: `${name}-${step}`,
        type: "text",
        position: { x: step * 400, y },
        config: { text: `Step ${step} of ${name}` },
        label: step === 7 ? "A name longer than the sidebar is wide" : undefined,
      })),
    ] as FlowNodeInstance[],
    edges: steps.map((step) => ({
      id: `${name}-e${step}`,
      source: step === 1 ? name : `${name}-${step - 1}`,
      sourcePort: step === 1 ? "selection" : "text",
      target: `${name}-${step}`,
      targetPort: "text",
    })),
  });
  const [first, second] = [branch("First", 0), branch("Second", 3000)];
  const created = await request.post("/api/space/create", {
    data: {
      parentPath: "",
      name: flow,
      type: "file",
      content: serializeFlowFile({
        version: "1.0",
        name: "Nodes",
        graph: {
          nodes: [...first.nodes, ...second.nodes],
          edges: [...first.edges, ...second.edges],
          viewport: { x: 60, y: 90, zoom: 1 },
        },
      }),
    },
  });
  expect(created.ok()).toBe(true);

  // Opening one leaves the tree up, to drag files onto it.
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  const card = (id: string) => page.locator(`.flow-node[data-node-id="${id}"]`);
  await expect(card("First")).toBeVisible();
  await expect(page.locator("#tree-nodes")).toBeVisible();

  await page.locator("#rail").getByRole("button", { name: "Flows", exact: true }).click();
  const view = page.locator(".flows-view");
  const list = view.getByRole("tree", { name: "Nodes" });
  const row = (id: string) => list.locator(`[data-node="${id}"]`);
  await expect(list.getByRole("treeitem")).toHaveCount(2);
  const within = (inner: Locator, outer: Locator) => async () => {
    const [a, b] = await Promise.all([inner.boundingBox(), outer.boundingBox()]);
    return !!a && !!b && a.x >= b.x && a.y >= b.y && a.x + a.width <= b.x + b.width && a.y + a.height <= b.y + b.height;
  };
  const pane = page.locator(".flow-pane:visible");
  await row("Second").locator(".disclosure").click();
  await row("Second-3").click();
  await expect(card("Second-3")).toHaveClass(/\bselected\b/);
  await expect(row("Second-3")).toHaveAttribute("aria-selected", "true");
  await expect.poll(within(card("Second-3"), pane)).toBe(true);

  // The Navigator marks it, frames it, and brings another card there.
  const blocks = view.locator(".navigator rect");
  const frame = view.locator(".navigator-frame");
  await expect(blocks).toHaveCount(42);
  await expect.poll(within(view.locator(".navigator rect.selected"), frame)).toBe(true);
  const lastOfFirst = blocks.nth(20);
  expect(await within(lastOfFirst, frame)()).toBe(false);
  await lastOfFirst.click({ force: true });
  await expect.poll(within(card("First-20"), pane)).toBe(true);

  await card("First-20").locator(".flow-node-title").click();
  await expect(row("First-20")).toHaveAttribute("aria-selected", "true");
  await expect.poll(within(row("First-20"), list)).toBe(true);
  // Twenty rows of the first branch over it, and as many of the second under.
  expect(await list.evaluate((rows) => rows.scrollTop)).toBeGreaterThan(0);

  await list.focus();
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(card("First-19")).toHaveClass(/\bselected\b/);

  // What a row was found by is in sight, however long its name.
  await view.getByRole("searchbox").fill("step 7 of first");
  await expect(list.getByRole("treeitem")).toHaveCount(2);
  await expect.poll(within(row("First-7").locator(".match-mark"), row("First-7"))).toBe(true);

  // Picked by hand, the view stays once the last Flow has closed.
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await expect(list).toBeHidden();
  await expect(view.getByRole("button", { name: "New Flow" })).toBeVisible();
  await expect(view.locator(`.recent-file[data-path="${flow}"] .flow-tile`)).toBeVisible();
});

test("the Flows view keeps the end of a recent Flow's folder as it narrows, and stays while New Flow asks for a name", async ({
  page,
  request,
}) => {
  const top = `deep-${Date.now()}`;
  const make = async (parentPath: string, name: string, content?: string) => {
    const data = { parentPath, name, type: content === undefined ? "directory" : "file", content };
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  };
  await make("", top);
  await make(top, "quantum");
  await make(`${top}/quantum`, "scratch");
  const folder = `${top}/quantum/scratch`;
  await make(
    folder,
    "test.flow.html",
    serializeFlowFile({ version: "1.0", name: "T", graph: { nodes: [], edges: [] } }),
  );

  await page.goto("/");
  await page.locator(".editor-group-new-tab").first().click();
  await page.locator("#rail").getByRole("button", { name: "Flows", exact: true }).click();
  const view = page.locator(".flows-view");
  const shown = view.locator(`.recent-file[data-path="${folder}/test.flow.html"] .recent-file-folder`);
  const widen = (width: string) =>
    page.evaluate((to) => document.documentElement.style.setProperty("--sidebar-width", to), width);
  await widen("600px");
  await expect(shown).toHaveText(folder);
  await widen("230px");
  await expect(shown).toHaveText("…/quantum/scratch");
  await widen("600px");
  await expect(shown).toHaveText(folder);

  const name = `rail-flow-${Date.now()}`;
  await view.getByRole("button", { name: "New Flow" }).click();
  const dialog = page.locator(".dialog-panel");
  await expect(dialog.locator(".dialog-title")).toHaveText("New Flow");
  await dialog.locator("input").fill(name);
  await dialog.locator("input").press("Enter");
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
  await expect(view.getByText("No nodes in this Flow yet.")).toBeVisible();
  expect((await request.get(`/api/file?path=${name}.flow.html`)).ok()).toBe(true);
  // Later tests restore this layout, so the tab opened here goes again.
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
