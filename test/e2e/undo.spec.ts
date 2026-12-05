import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { openFolder, treeRow } from "./tree.ts";

// Everything a test here drags lives in one folder of its own, a few rows
// apart: a drag whose rows don't share the tree's view scrolls between the
// press and the drag's start, and the browser then drags whatever row lies
// under the press. The folder goes when the test ends.
async function arranged(request: APIRequestContext): Promise<string> {
  const top = `undo-${Date.now()}`;
  const make = async (parentPath: string, name: string, type: "file" | "directory", content?: string) => {
    const made = await request.post("/api/space/create", { data: { parentPath, name, type, content } });
    expect(made.ok()).toBe(true);
  };
  await make("", top, "directory");
  await make(top, "dst", "directory");
  await make(top, "src", "directory");
  for (const name of ["a.md", "b.md", "c.md"]) await make(`${top}/src`, name, "file", "# Note\n");
  await make(top, "refs.md", "file", "# Refs\n\nSee [a](./src/a.md).\n");
  const ordered = await request.post("/api/space/order", {
    data: { dir: `${top}/src`, order: ["c.md", "a.md", "b.md"] },
  });
  expect(ordered.ok()).toBe(true);
  return top;
}

const contentOf = async (request: APIRequestContext, path: string) =>
  ((await (await request.get(`/api/file?path=${encodeURIComponent(path)}`)).json()) as { content: string }).content;

const namesIn = (page: Page, folder: string) =>
  page
    .locator(`#tree-nodes .node-label[data-path^="${folder}/"]`)
    .evaluateAll((labels) => labels.map((label) => (label as HTMLElement).dataset.path?.split("/").pop()));

test("takes a drag into a folder back with Ctrl+Z, and forward again with Ctrl+Shift+Z", async ({ page, request }) => {
  const top = await arranged(request);
  try {
    await page.goto("/");
    await (await treeRow(page, `${top}/refs.md`)).click();
    await openFolder(page, `${top}/src`);
    await openFolder(page, `${top}/dst`);
    const announced = page.locator(".editor-group .editor-statusbar-wordcount").first();

    await (await treeRow(page, `${top}/src/a.md`)).dragTo(await treeRow(page, `${top}/dst`));
    await expect(await treeRow(page, `${top}/dst/a.md`)).toBeVisible();
    await expect(announced).toHaveText("Moved a.md to dst.");
    expect(await contentOf(request, `${top}/refs.md`)).toBe("# Refs\n\nSee [a](dst/a.md).\n");

    // The press on the row put focus in the tree, where Ctrl+Z is the tree's.
    await page.keyboard.press("Control+z");
    await expect(await treeRow(page, `${top}/src/a.md`)).toBeVisible();
    await expect(announced).toHaveText("Moved a.md back to src.");
    // Back in the place its folder's order gave it, every link as written.
    await expect.poll(() => namesIn(page, `${top}/src`)).toEqual(["c.md", "a.md", "b.md"]);
    expect(await contentOf(request, `${top}/refs.md`)).toBe("# Refs\n\nSee [a](./src/a.md).\n");

    await page.keyboard.press("Control+Shift+z");
    await expect(await treeRow(page, `${top}/dst/a.md`)).toBeVisible();
    await expect(announced).toHaveText("Moved a.md to dst.");

    // The same step from the menu, where nothing has focus to take a key.
    await (await treeRow(page, `${top}/dst`)).click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Undo Move" }).click();
    await expect(await treeRow(page, `${top}/src/a.md`)).toBeVisible();
  } finally {
    await request.post("/api/space/delete", { data: { path: top, trash: false } });
  }
});

test("takes renames back from the tree's keys, a name field's own Ctrl+Z left to the field", async ({
  page,
  request,
}) => {
  const top = await arranged(request);
  const rename = async (path: string, name: string, typing?: () => Promise<void>) => {
    await (await treeRow(page, path)).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename…", exact: true }).click();
    const field = page.locator("#tree-nodes .node-label.editing input");
    await field.fill(name);
    await typing?.();
    await field.press("Enter");
  };
  try {
    await page.goto("/");
    await openFolder(page, `${top}/src`);
    await rename(`${top}/src/c.md`, "first");
    await expect(await treeRow(page, `${top}/src/first.md`)).toBeVisible();

    // Undo inside the field is the field's: the rename before stays.
    await rename(`${top}/src/b.md`, "renamed", async () => {
      await page.keyboard.press("Control+z");
      await page.locator("#tree-nodes .node-label.editing input").fill("renamed");
    });
    await expect(await treeRow(page, `${top}/src/renamed.md`)).toBeVisible();
    await expect(await treeRow(page, `${top}/src/first.md`)).toBeVisible();

    // Enter closed the field, and the tree took focus back from it.
    await page.keyboard.press("Control+z");
    await expect(await treeRow(page, `${top}/src/b.md`)).toBeVisible();
    await expect(await treeRow(page, `${top}/src/first.md`)).toBeVisible();
    await page.keyboard.press("Control+z");
    await expect(await treeRow(page, `${top}/src/c.md`)).toBeVisible();
  } finally {
    await request.post("/api/space/delete", { data: { path: top, trash: false } });
  }
});
