import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

// The pages opened before, on the status bar: that they outlast the page, and
// stand on the bar with their paths in line with its own, which only a real
// layout can say.
test("lists the pages opened before a reload over the bar's path, and opens one in the tab's place", async ({
  page,
  request,
}) => {
  const stamp = Date.now();
  const [first, second] = [`recent-one-${stamp}.md`, `recent-two-${stamp}.md`];
  for (const name of [first, second]) {
    const created = await request.post("/api/space/create", {
      data: { parentPath: "", name, type: "file", content: "# Page\n" },
    });
    expect(created.ok()).toBe(true);
  }
  await page.goto("/");
  const group = page.locator("#editor-groups > .editor-group").first();
  const path = group.locator(".editor-statusbar-path");
  for (const name of [first, second]) {
    await (await treeRow(page, name)).click();
    await expect(path).toHaveText(name);
  }
  await expect
    .poll(async () => {
      const { recent } = await (await request.get("/api/space/layout")).json();
      return recent.slice(0, 2).map((entry: { path: string }) => entry.path);
    })
    .toEqual([second, first]);

  await page.reload();
  await expect(path).toHaveText(second);
  await group.getByRole("button", { name: "Recently opened" }).click();
  const row = page.locator(".recent-row").first();
  await expect(row.locator(".recent-row-path")).toHaveText(first);
  const [rowPath, barPath, list, bar] = await Promise.all(
    [row.locator(".recent-row-path"), path, page.locator(".recent-list"), group.locator(".editor-statusbar")].map(
      (part) => part.evaluate((element) => element.getBoundingClientRect().toJSON() as DOMRect),
    ),
  );
  expect(Math.abs(rowPath.left - barPath.left)).toBeLessThan(0.5);
  // Over the bar's top border, so nothing is drawn between the two.
  expect(Math.abs(list.bottom - bar.top - 1)).toBeLessThan(0.5);

  await row.click();
  await expect(path).toHaveText(first);
  await expect(page.locator(".recent-list")).toHaveCount(0);
  await group.getByRole("button", { name: "Back", exact: true }).click();
  await expect(path).toHaveText(second);
});

// A fade that stayed, or room kept for it, shows as a gap over a short list.
test("fades the list's top edge only while older pages lie above it", async ({ page, request }) => {
  const names = Array.from({ length: 16 }, (_, index) => `recent-fade-${Date.now()}-${index}.md`);
  for (const name of names) {
    const created = await request.post("/api/space/create", {
      data: { parentPath: "", name, type: "file", content: "# Page\n" },
    });
    expect(created.ok()).toBe(true);
  }
  const { groups, focusedGroup } = await (await request.get("/api/space/layout")).json();
  const openWith = async (count: number) => {
    const recent = names.slice(0, count).map((path, index) => ({ path, type: "file", openedAt: Date.now() - index }));
    const saved = await request.post("/api/space/layout", { data: { groups, focusedGroup, recent } });
    expect(saved.ok()).toBe(true);
    await page.goto("/");
    await page.getByRole("button", { name: "Recently opened" }).first().click();
    await expect(page.locator(".recent-row").first()).toBeVisible();
  };
  const fade = () =>
    page.locator(".recent-list-rows").evaluate((rows) => Number(getComputedStyle(rows, "::after").opacity));
  const gapOverOldest = () =>
    page.locator(".recent-list").evaluate((list) => {
      const oldest = list.querySelector(".recent-row:last-child");
      return (oldest?.getBoundingClientRect().top ?? 0) - list.getBoundingClientRect().top;
    });

  await openWith(3);
  expect(await fade()).toBe(0);
  expect(await gapOverOldest()).toBeLessThan(6);

  await openWith(names.length);
  await expect.poll(fade).toBe(1);
  await page.locator(".recent-row").last().focus();
  await expect.poll(fade).toBe(0);
  expect(await gapOverOldest()).toBeLessThan(6);
});
