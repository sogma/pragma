import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

test("a missing Table blocks an independent write until the next run finds it", async ({ page, request }) => {
  const stamp = Date.now();
  const note = `result-${stamp}.md`;
  const flow = `publish-${stamp}.flow.html`;
  const table = `shots-${stamp}.table.html`;
  const create = async (name: string, content: string) => {
    const created = await request.post("/api/space/create", { data: { parentPath: "", name, type: "file", content } });
    expect(created.ok()).toBe(true);
  };
  const contents = async () => (await (await request.get(`/api/file?path=${note}`)).json()).content;
  await create(note, "draft");
  await create(
    flow,
    serializeFlowFile({
      version: "1.0",
      name: "Publish",
      graph: {
        nodes: [
          { id: "text", type: "text", position: { x: 0, y: 0 }, config: { text: "published" } },
          { id: "write", type: "writeNote", position: { x: 340, y: 0 }, config: { notePath: note } },
          { id: "shots", type: "loadTableRows", position: { x: 0, y: 300 }, config: { tablePath: table } },
        ],
        edges: [{ id: "write-text", source: "text", sourcePort: "text", target: "write", targetPort: "text" }],
      },
    }),
  );
  await page.goto("/");
  await (await treeRow(page, flow)).click();
  // The Table preview asks on open. The writer asks only at Run.
  const allow = page.getByRole("dialog", { name: "Flow permissions" }).getByRole("button", { name: "Allow" });
  await allow.click();
  const run = page.locator(".flow-run-button:visible").first();
  await run.click();
  await allow.click();
  const failure = page.locator(".flow-node-error").filter({ hasText: table });
  await expect(failure).toContainText("No table at");
  expect(await contents()).toBe("draft");

  await create(
    table,
    serializeTableFile({ version: "1.0", columns: [{ id: "title", label: "Title", type: "text" }], rows: [] }),
  );
  await run.click();
  await expect.poll(contents).toBe("published");
  await expect(failure).toHaveCount(0);
  await page.locator(".editor-tab.active .editor-tab-close").click();
});
