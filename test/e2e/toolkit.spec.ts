import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { serializeTableFile } from "../../src/protocol/tableHtml.ts";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

test("Active Row follows focus and inserts a chosen translation only into its original passage", async ({ page }) => {
  await page.goto("/");
  await openFolder(page, "projects");
  await openFolder(page, "projects/translation");
  await (await treeRow(page, "projects/translation/passages.table.html")).click();
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  const tools = page.locator("#inspector-tab-tools");
  if ((await tools.getAttribute("aria-selected")) !== "true") await tools.click();
  const rows = page.locator(".editor-table:visible .data-table tbody tr");
  const row = rows.nth(2);
  const tool = page.locator("#button-list .row-tool");
  await rows.first().getByRole("checkbox").check();
  await row
    .getByText(/Spring rates start/)
    .first()
    .click();
  await expect(tool).toContainText("Row 3");
  await tool.getByRole("button", { name: "Review access" }).click();
  const allow = page.getByRole("dialog").getByRole("button", { name: "Allow", exact: true });
  await allow.click();
  await expect(tool.getByRole("radio")).toHaveCount(2);
  await expect(tool).toContainText("88% match");
  await expect(tool).toContainText("65% match");
  const best = tool.locator(".item-choice-option").first();
  await expect(best.locator("strong")).toHaveText("88% match");
  await expect(best.locator("hr")).toBeVisible();
  await expect(best.locator("hr + p")).toContainText("Las tarifas de invierno comienzan en US$95");
  await expect(best.locator("del")).toHaveText(["Winter", "95", "6"]);
  await expect(best.locator("ins")).toHaveText(["Spring", "120", "7"]);
  await tool.getByRole("radio").last().check();
  await expect(row).not.toContainText("US$120");
  await rows
    .last()
    .getByText(/Take your time/)
    .first()
    .click();
  await expect(tool).toContainText("79% match");
  await expect(tool).not.toContainText("88% match");
  await tool.getByRole("button", { name: "Skip" }).click();
  await expect(rows.last()).toContainText("To translate");
  await rows
    .first()
    .getByText(/Spring comes early/)
    .first()
    .click();
  await expect(tool).toContainText("100% match");
  await expect(tool.locator("del, ins")).toHaveCount(0);
  await expect(tool).toContainText("La primavera llega temprano al valle");
  await tool.getByRole("button", { name: "Next row" }).click();
  await expect(tool).toContainText("95% match");
  await expect(tool.locator("del")).toHaveText("with a massage");
  await expect(tool.locator("ins")).toHaveText("in the spa");
  await expect(tool).toContainText("con un masaje");
  await row
    .getByText(/Spring rates start/)
    .first()
    .click();
  await tool.getByRole("radio").last().check();
  await tool.getByRole("button", { name: "Use selection" }).click();
  await allow.click();
  await expect(row).toContainText("US$120");
  await expect(row).toContainText("Las tarifas de primavera comienzan en US$120 por noche, con desayuno incluido.");
  await expect(row.locator("ins, del")).toHaveCount(0);
  await expect(row).toContainText("Drafted");
  await expect(rows.first()).toContainText("To translate");
  await expect(rows.first().getByRole("checkbox")).toBeChecked();
  await row.locator(".data-table-value").nth(1).click();
  await row.getByRole("textbox", { name: "Translation" }).fill("Una traducción revisada.");
  await page.keyboard.press("Control+Enter");
  await expect(tool).toContainText("79% match");
  await expect(row).toContainText("Una traducción revisada.");
  await expect(tool.getByRole("button", { name: "Next row" })).toBeDisabled();
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

test("Find matches shows one translation memory result per selected passage", async ({ page }) => {
  await page.goto("/");
  await openFolder(page, "projects");
  await openFolder(page, "projects/translation");
  await (await treeRow(page, "projects/translation/passages.table.html")).click();
  const rows = page.locator(".editor-table:visible").getByRole("checkbox", { name: "Select row", exact: true });
  await rows.nth(2).check();
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  await page.locator("#inspector-tab-tools").click();
  const find = page.locator("#button-list .run-button", { hasText: "Find matches" });
  await find.click();
  await page.getByRole("dialog", { name: "Flow permissions" }).getByRole("button", { name: "Allow" }).click();
  const results = page.locator("#action-results .action-result");
  await expect(results).toHaveCount(1);
  await expect(results).toContainText("Spring rates start at $120");
  await expect(results).toContainText("88% match");
  await expect(results).toContainText("Winter rates start at $95");
  await expect(results).toContainText("Las tarifas de invierno");

  await rows.nth(0).check();
  await rows.nth(3).check();
  await find.click();
  await expect(results).toHaveCount(3);
  await expect(results.nth(0)).toContainText("Spring comes early");
  await expect(results.nth(0)).toContainText("100% match");
  await expect(results.nth(0)).toContainText("La primavera llega temprano al valle");
  await expect(results.nth(1)).toContainText("88% match");
  await expect(results.nth(2)).toContainText("79% match");
  await expect(results.nth(2)).toContainText("El invierno no tiene prisa");
  await page.locator(".editor-tab.active .editor-tab-close").click();
});

// A toolkit button whose click ends in Open to the Side (docs/architecture.md's
// Files and views section): the file opens in the other group, and focus stays in the
// document the button was clicked in.
test("edits a toolkit button and uses it to open a file beside the focused document", async ({ page, request }) => {
  const stamp = Date.now();
  const tag = `opener${stamp}`;
  const create = async (name: string, content: string) => {
    const created = await request.post("/api/space/create", { data: { parentPath: "", name, type: "file", content } });
    expect(created.ok()).toBe(true);
  };
  await create(`guide-${stamp}.md`, "# Guide\n\nThe house style.\n");
  await create(`draft-${stamp}.md`, `---\ntags: [${tag}]\n---\n\n# Draft\n\nSome text.\n`);
  // The Button hands on only its document's path, so the click asks for
  // nothing: no grant prompt stands between it and the open.
  await create(
    `opener-${stamp}.flow.html`,
    serializeFlowFile({
      version: "1.0",
      name: "Opener",
      graph: {
        nodes: [
          { id: "button-1", type: "button", position: { x: 0, y: 0 }, config: {}, label: "Open reference file" },
          {
            id: "resolvePath-1",
            type: "resolvePath",
            position: { x: 300, y: 0 },
            config: { path: `guide-${stamp}.md` },
          },
          { id: "openToSide-1", type: "openToSide", position: { x: 600, y: 0 }, config: {} },
        ],
        edges: [
          { id: "e1", source: "button-1", sourcePort: "path", target: "resolvePath-1", targetPort: "base" },
          { id: "e2", source: "resolvePath-1", sourcePort: "path", target: "openToSide-1", targetPort: "path" },
        ],
      },
    }),
  );
  await create(
    `opener-${stamp}.class.html`,
    serializeClassFile({
      version: "1.0",
      filter: [{ property: "tags", test: "has", values: [tag] }],
      fields: [],
      views: [],
      links: [`opener-${stamp}.flow.html`],
    }),
  );

  await page.goto("/");
  const groups = page.locator("#editor-groups > .editor-group");
  const strips = page.locator("#header-tabs > .editor-group-tabs");
  await (await treeRow(page, `opener-${stamp}.flow.html`)).click();
  // By name: the Flow an earlier test left open has Buttons too, and a field
  // that matches several fails at once instead of waiting for this one's.
  const card = page
    .locator('.flow-node[data-node-type="button"]:visible')
    .filter({ has: page.locator(".flow-node-name", { hasText: "Open reference file" }) });
  const label = card.getByRole("textbox", { name: "Button label" });
  await expect(label).toHaveValue("Button");
  await label.fill("Open guide");
  await label.press("Enter");
  await expect(card.locator(".flow-node-name")).toHaveText("Open reference file");
  const choose = card.getByRole("button", { name: "Choose button icon" });
  await choose.click();
  const search = page.getByRole("searchbox", { name: "Search icons" });
  await search.fill("book");
  await page.getByRole("button", { name: "Book open", exact: true }).click();
  const icon = card.locator(".flow-button-icon .flow-node-dot");
  const mask = await icon.evaluate((el) => getComputedStyle(el).maskImage);
  expect(mask).not.toBe("none");
  await choose.click();
  await page.getByRole("button", { name: "Automatic", exact: true }).click();
  await expect(icon).not.toHaveCSS("mask-image", mask);
  await choose.click();
  await search.fill("book open");
  await search.press("Enter");
  await expect(icon).toHaveCSS("mask-image", mask);

  await (await treeRow(page, `draft-${stamp}.md`)).click();
  if (!(await page.locator("#right-sidebar").isVisible())) await page.locator("#header-right-sidebar-toggle").click();
  await page.locator("#inspector-tab-tools").click();
  const button = page.locator("#button-list .run-button", { hasText: "Open guide" });
  await expect(button.locator(".flow-node-dot")).toHaveCSS("mask-image", mask);
  await button.click();

  await expect(groups).toHaveCount(2);
  // Flashed for a moment, so the eye finds where it went.
  await expect(strips.nth(1).locator(".editor-tab.active")).toHaveClass(/flash/);
  await expect(strips.nth(1).locator(".editor-tab.active")).toContainText(`guide-${stamp}`);
  await expect(strips.nth(0).locator(".editor-tab.active")).toContainText(`draft-${stamp}`);
  await expect(strips.nth(0)).not.toHaveClass(/unfocused/);
  await expect(strips.nth(1)).toHaveClass(/unfocused/);

  const draft = groups.first();
  const column = draft.locator(".format-column");
  const toggle = async (name: string) => {
    await draft.locator('.editor-toolbar-box button[aria-label="More options"]').click();
    await page.getByRole("menuitemcheckbox", { name, exact: true }).click();
  };
  await toggle("Tools");
  const openGuide = column.getByRole("button", { name: "Open guide" });
  await expect(openGuide.locator(".toolbar-column-glyph")).toHaveCSS("mask-image", mask);
  await expect(groups.last().locator(".format-column")).toBeHidden();
  await toggle("Format");
  await expect(column.locator(".format-column-handle")).toHaveCount(1);
  await expect(column.getByRole("button", { name: "Bold", exact: true })).toBeVisible();
  // Pick a tool in the draft's column while the guide has focus.
  await groups.last().locator(".cm-line", { hasText: "house style" }).click();
  await column.getByRole("button", { name: "Tools and formatting" }).click();
  const first = page.locator(".context-menu button").first();
  await expect(first).toHaveText("Open guide");
  await expect(first).toHaveClass(/highlighted/);
  await expect(first.locator(".context-menu-icon")).toHaveCSS("mask-image", mask);
  await page.keyboard.press("Enter");
  await expect(strips.first()).not.toHaveClass(/unfocused/);
  await expect(strips.last().locator(".editor-tab.active")).toHaveClass(/flash/);
  await expect(strips.first().locator(".editor-tab.active")).toContainText(`draft-${stamp}`);

  await strips.last().locator(".editor-tab-close").click();
  await expect(groups).toHaveCount(1);
  await toggle("Format");
  await page.locator("#header-right-sidebar-toggle").click();
  await openGuide.click();
  await expect(page.locator("#inspector-tools")).toBeVisible();
  await expect(groups).toHaveCount(2);
  await expect(strips.last().locator(".editor-tab.active")).toContainText(`guide-${stamp}`);

  // Back to one group, as the tests after expect.
  await strips.nth(1).locator(".editor-tab-close").click();
  await expect(groups).toHaveCount(1);
});

test("a Table's Tools column runs its linked button on just the ticked rows", async ({ page, request }) => {
  const stamp = Date.now();
  const flow = `titles-${stamp}.flow.html`;
  const table = `shots-${stamp}.table.html`;
  const titles = serializeFlowFile({
    version: "1.0",
    name: "Shot titles",
    graph: {
      nodes: [
        {
          id: "go",
          type: "button",
          position: { x: 0, y: 0 },
          config: {},
          buttonLabel: "List titles",
          buttonIcon: "book-open",
        },
        { id: "each", type: "forEach", position: { x: 300, y: 0 }, config: {} },
        { id: "field", type: "getField", position: { x: 600, y: 0 }, config: { field1Key: "title" } },
        { id: "end", type: "forEachEnd", position: { x: 900, y: 0 }, config: { forEach: "each" } },
        { id: "join", type: "joinText", position: { x: 1200, y: 0 }, config: { separator: ", " }, exposed: ["text"] },
      ],
      edges: [
        { id: "e1", source: "go", sourcePort: "selected_rows", target: "each", targetPort: "list" },
        { id: "e2", source: "each", sourcePort: "item", target: "field", targetPort: "object" },
        { id: "e3", source: "field", sourcePort: "field_1", target: "end", targetPort: "value_1" },
        { id: "e4", source: "end", sourcePort: "list_1", target: "join", targetPort: "list" },
      ],
    },
  });
  const shots = serializeTableFile({
    version: "1.0",
    columns: [{ id: "title", label: "Title", type: "text" }],
    rows: ["Dawn", "Noon", "Dusk"].map((title) => ({ values: { title } })),
    links: [flow],
  });
  for (const [name, content] of [
    [flow, titles],
    [table, shots],
  ]) {
    const created = await request.post("/api/space/create", { data: { parentPath: "", name, type: "file", content } });
    expect(created.ok()).toBe(true);
  }

  await page.goto("/");
  await (await treeRow(page, table)).click();
  const group = page.locator(".editor-group").filter({ has: page.locator(".editor-table", { hasText: "Dawn" }) });
  const ticks = group.getByRole("checkbox", { name: "Select row", exact: true });
  await ticks.nth(0).check();
  await ticks.nth(2).check();
  if (await page.locator("#right-sidebar").isVisible()) await page.locator("#header-right-sidebar-toggle").click();
  await expect(page.locator("#inspector-tools")).toBeHidden();
  const more = group.locator('.editor-toolbar-box button[aria-label="More options"]');
  const tools = page.getByRole("menuitemcheckbox", { name: "Tools", exact: true });
  await more.click();
  await expect(tools).toBeVisible();
  await expect(page.getByRole("menuitemcheckbox", { name: "Format", exact: true })).toHaveCount(0);
  await tools.click();

  const column = group.getByRole("toolbar", { name: "Tools", exact: true });
  await expect(column).toBeVisible();
  await expect(column).not.toHaveClass(/is-opening/);
  const tool = column.locator(".format-column-tool:visible");
  await tool.hover();
  await expect(page.getByRole("tooltip")).toHaveText("List titles");
  const grid = group.locator(".editor-table table.data-table");
  const edge = await grid.evaluate((el) => el.getBoundingClientRect().right);
  expect(edge).toBeLessThan(await column.evaluate((el) => el.getBoundingClientRect().left));
  const mask = await tool.locator(".toolbar-column-glyph").evaluate((el) => getComputedStyle(el).maskImage);
  expect(mask).not.toBe("none");
  await tool.click();
  await page.getByRole("dialog", { name: "Flow permissions" }).getByRole("button", { name: "Allow" }).click();
  await expect(page.locator("#inspector-tools")).toBeVisible();
  const button = page.locator("#button-list .run-button", { hasText: "List titles" });
  await expect(button.locator(".flow-node-dot")).toHaveCSS("mask-image", mask);
  await expect(page.locator(".action-result")).toHaveText("Join Text · text: Dawn, Dusk");
  await expect(ticks.nth(0)).toBeChecked();
  await expect(ticks.nth(1)).not.toBeChecked();
  await expect(ticks.nth(2)).toBeChecked();

  // Revealing the Tools tab changed the width of the Table's group.
  const withTools = await grid.evaluate((el) => el.clientWidth);
  await more.click();
  await expect(tools).toBeChecked();
  await tools.click();
  await expect(tool).toBeHidden();
  await expect.poll(() => grid.evaluate((el) => el.clientWidth)).toBeGreaterThan(withTools);
});
