import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

test("names the space in the header over every sidebar view, and lists the spaces from there", async ({
  page,
  request,
}) => {
  const { name } = await (await request.get("/api/space/info")).json();
  await page.goto("/");
  const space = page.locator("#header-space-name");
  // As drawn, so capitals the styles put in would show.
  await expect(space).toHaveText(name, { useInnerText: true });
  await expect(page.locator("#tree").getByRole("heading", { name: "Space", exact: true })).toBeVisible();

  await page.locator("#rail").getByRole("button", { name: "Search", exact: true }).click();
  await expect(page.locator("#tree")).toBeHidden();
  await expect(space).toBeVisible();

  await space.click();
  const list = page.getByRole("menu", { name: "Spaces", exact: true });
  await expect(list.getByText(name, { exact: true })).toBeVisible();
  const header = await page.locator("#app-header").boundingBox();
  expect((await list.boundingBox())?.y).toBeGreaterThan(header?.height ?? Number.POSITIVE_INFINITY);
  await page.keyboard.press("Escape");
  await expect(list).toBeHidden();
  await expect(space).toBeFocused();
});

// One pixel of the page. Two show the same color when their pictures match.
const pixel = (page: Page, x: number, y: number) => page.screenshot({ clip: { x, y, width: 1, height: 1 } });

test("closing the sidebar takes the space's name along, and the first tab keeps the line on its left", async ({
  page,
}) => {
  await page.goto("/");
  const tabs = page.locator("#header-tabs");
  await expect(tabs.locator(".editor-tab").first()).toBeVisible();
  const space = page.locator("#header-space-name");
  const sidebar = page.locator("#sidebar");
  const rail = page.locator("#rail");

  // The border of the column beside the first tab, going on up past the tab.
  const expectLineFrom = async (column: Locator) => {
    const edge = await column.evaluate((el) => el.getBoundingClientRect().right);
    await expect.poll(() => tabs.evaluate((el) => el.getBoundingClientRect().left)).toBe(edge);
    const line = await pixel(page, edge - 1, 20);
    expect(line.equals(await pixel(page, edge - 1, 400))).toBe(true);
    expect(line.equals(await pixel(page, edge - 3, 20))).toBe(false);
  };
  await expect(space).toBeVisible();
  await expectLineFrom(sidebar);

  const toggle = page.locator("#header-sidebar-toggle");
  await toggle.click();
  await expect(sidebar).toBeHidden();
  await expect(space).toBeHidden();
  await expectLineFrom(rail);
  await toggle.focus();
  await page.keyboard.press("Tab");
  await expect(tabs.locator(":focus")).toHaveCount(1);

  await page.reload();
  await expect(tabs.locator(".editor-tab").first()).toBeVisible();
  await expect(space).toBeHidden();
  await expectLineFrom(rail);
});

test("draws the space's name in its own font, until an interface font is picked", async ({ page }) => {
  // The name is all that uses the font, so it loads only when the name is drawn in it.
  const font = () =>
    page.evaluate(() => [...document.fonts].find((face) => face.family.includes("pragma-archivo"))?.status);
  const name = page.locator("#header-space-name-label");
  await page.goto("/");
  await expect(name).toHaveText(/\S/);
  await expect.poll(font).toBe("loaded");

  await page.evaluate(() => localStorage.setItem("pragma:interface-font", "monospace"));
  await page.reload();
  await expect(name).toHaveText(/\S/);
  await page.evaluate(() => document.fonts.ready);
  expect(await font()).toBe("unloaded");
});
