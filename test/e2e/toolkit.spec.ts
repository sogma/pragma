import { serializeClassFile } from "../../src/protocol/classHtml.ts";
import { serializeFlowFile } from "../../src/protocol/flowHtml.ts";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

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
  const card = page.locator('.flow-node[data-node-type="button"]:visible');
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
  if (!(await page.locator("#assistant").isVisible())) await page.locator("#header-assistant-toggle").click();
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
  await page.locator("#header-assistant-toggle").click();
  await openGuide.click();
  await expect(page.locator("#inspector-tools")).toBeVisible();
  await expect(groups).toHaveCount(2);
  await expect(strips.last().locator(".editor-tab.active")).toContainText(`guide-${stamp}`);

  // Back to one group, as the tests after expect.
  await strips.nth(1).locator(".editor-tab-close").click();
  await expect(groups).toHaveCount(1);
});
