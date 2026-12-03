import { expect, test } from "@playwright/test";
import { treeRow } from "./tree.ts";

// The Space tree zoomed into a folder, end to end: the folder menu's Zoom In,
// the line of folders over the tree, and the ways back out. The zoom is
// saved with the layout the suite shares, so every test ends on the whole
// space, whatever happened in it.
test.afterEach(async ({ request }) => {
  await request.post("/api/space/layout", { data: { zoomedFolder: "" } });
});

test("zooms the tree into a folder from its menu, keeps it on reload, and zooms back out", async ({ page }) => {
  await page.goto("/");
  const line = page.locator(".tree-zoom");
  const shown = line.locator(".folder-crumb-current");
  const zoomIn = page.locator(".context-menu button", { hasText: "Zoom In" });
  const translation = await treeRow(page, "projects/translation");
  // A menu opened while the app is still starting up can lose its focus to
  // the restored document and close, so it is opened until it stays.
  await expect(async () => {
    await translation.click({ button: "right" });
    await expect(zoomIn).toBeVisible({ timeout: 1000 });
  }).toPass();
  await zoomIn.click();

  await expect(line).toBeVisible();
  await expect(line.locator(".folder-crumb")).toHaveText(["projects"]);
  await expect(shown).toHaveText("translation");
  const brochure = page.locator('#tree-nodes .node-label[data-path="projects/translation/brochure.md"]');
  await expect(brochure).toBeVisible();
  await expect(brochure.locator("..")).toHaveCSS("--depth", "0");
  const listed = await page
    .locator("#tree-nodes .node-label")
    .evaluateAll((labels) => labels.map((label) => (label as HTMLElement).dataset.path ?? ""));
  expect(listed.filter((path) => !path.startsWith("projects/translation/"))).toEqual([]);

  await page.reload();
  await expect(shown).toHaveText("translation");

  await line.locator(".folder-crumb", { hasText: "projects" }).click();
  await expect(shown).toHaveText("projects");
  await expect(line.locator(".folder-crumb")).toHaveCount(0);
  await expect(page.locator('#tree-nodes .node-label[data-path="projects/translation"]')).toBeVisible();

  await line.locator(".tree-zoom-close").click();
  await expect(line).toBeHidden();
  await treeRow(page, "README.md");
});

test("zooms with Alt+click and Alt+↓ in the tree, out with Alt+↑, and from the palette on the open file", async ({
  page,
}) => {
  await page.goto("/");
  const line = page.locator(".tree-zoom");
  const shown = line.locator(".folder-crumb-current");
  await (await treeRow(page, "projects/translation")).click({ modifiers: ["Alt"] });
  await expect(shown).toHaveText("translation");

  // Out of a folder, its row holds the cursor, so ↓ goes back into it.
  await page.locator("#tree-nodes > ul").focus();
  await page.keyboard.press("Alt+ArrowUp");
  await expect(shown).toHaveText("projects");
  await page.keyboard.press("Alt+ArrowDown");
  await expect(shown).toHaveText("translation");
  await page.keyboard.press("Alt+ArrowUp");
  await page.keyboard.press("Alt+ArrowUp");
  await expect(line).toBeHidden();

  await page.keyboard.press("Control+p");
  await page.keyboard.type("brochure");
  await page.keyboard.press("Enter");
  await expect(page.locator('.editor-tab[aria-selected="true"] .editor-tab-label')).toHaveText("brochure");
  await page.keyboard.press("F1");
  await page.keyboard.type("Zoom In on Folder");
  await page.keyboard.press("Enter");
  await expect(shown).toHaveText("translation");
});

test("zooms into a bookmarked folder from the Bookmarks view's menu and on Alt+click", async ({ page, request }) => {
  const folder = "projects/translation";
  await request.post("/api/space/bookmarks", { data: { add: folder } });
  try {
    await page.goto("/");
    const line = page.locator(".tree-zoom");
    const shown = line.locator(".folder-crumb-current");
    const rail = page.locator('#rail .rail-icon[data-view="bookmarks"]');
    const row = page.locator(`.bookmark-row .node-label[data-path="${folder}"]`);
    const tree = page.locator("#tree-nodes");
    await rail.click();
    await row.click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Zoom In" }).click();
    await expect(shown).toHaveText("translation");
    await expect(tree).toBeVisible();

    // The zoomed folder's bookmark still zooms: it brings the Space view back.
    await rail.click();
    await expect(tree).toBeHidden();
    await row.click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Zoom In" }).click();
    await expect(tree).toBeVisible();
    await expect(shown).toHaveText("translation");

    await line.locator(".tree-zoom-close").click();
    await expect(line).toBeHidden();
    await rail.click();
    await row.click({ modifiers: ["Alt"] });
    await expect(shown).toHaveText("translation");
    await rail.click();
    await row.click({ modifiers: ["Alt"] });
    await expect(tree).toBeVisible();
    await expect(shown).toHaveText("translation");
  } finally {
    await request.post("/api/space/bookmarks", { data: { remove: folder } });
  }
});
