import type { APIRequestContext, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { treeRow } from "./tree.ts";

// The History section under the tree, opened whatever state an earlier test
// left it in, and one file's versions there. The Canvas view has a History
// section too, hidden while the tree shows.
async function versionsOf(page: Page, name: string) {
  const toggle = page.locator(".section-header:visible", { hasText: "History" }).locator(".section-toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  const file = page.locator(".history-file").filter({ has: page.locator(".node-name", { hasText: name }) });
  await file.locator(":scope > .node-label").click();
  return file.locator(".history-version > .node-label");
}

// The suite shares one layout, and the tests after these expect a group of
// one tab: every tab but the active one closes.
async function closeOthers(page: Page) {
  await page.locator(".editor-tab.active").click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Close others" }).click();
  await expect(page.locator(".editor-tab")).toHaveCount(1);
}

// A note whose one save kept its first text as a version.
async function noteWithOneVersion(request: APIRequestContext, name: string) {
  const created = await request.post("/api/space/create", {
    data: { parentPath: "", name: `${name}.md`, type: "file", content: "# Plan\n\nfirst draft\n" },
  });
  expect(created.ok()).toBe(true);
  const saved = await request.put(`/api/file?path=${name}.md`, { data: { content: "# Plan\n\nsecond draft\n" } });
  expect(saved.ok()).toBe(true);
}

test("compares a version with the file, and restores it as an edit Undo takes back", async ({ page, request }) => {
  const name = `history-${Date.now()}`;
  await noteWithOneVersion(request, name);

  await page.goto("/");
  await (await treeRow(page, `${name}.md`)).click();
  const editor = page.locator(".editor-cm");
  await expect(editor).toContainText("second draft");

  const version = (await versionsOf(page, name)).first();
  await expect(version.locator(".history-source")).toHaveText("You");
  await version.click();

  // Beside the file's own tab, the version's lines taken out and the file's put in.
  const labels = page.locator(".editor-tab .editor-tab-label");
  await expect(labels.filter({ hasText: new RegExp(`^${name}( \\(.+\\))?$`) })).toHaveCount(2);
  const pane = page.locator(".editor-version");
  await expect(pane.locator(".diff-line-remove .diff-text")).toHaveText(["first draft"]);
  await expect(pane.locator(".diff-line-add .diff-text")).toHaveText(["second draft"]);

  await page.locator(".version-restore-button").click();
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
  await expect(editor).toContainText("first draft");
  // The text the restore replaced is a version of its own, under its name.
  await expect(async () => {
    const { versions } = await (await request.get(`/api/history/file?path=${name}.md`)).json();
    expect(versions.map((each: { source: string }) => each.source)).toEqual(["restored", "edit"]);
  }).toPass();

  await editor.locator(".cm-content").click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(editor).toContainText("second draft");
  await closeOthers(page);
});

test("opens a file's history from its tab, its changes shown and its row flashed", async ({ page, request }) => {
  const name = `history-tab-${Date.now()}`;
  await noteWithOneVersion(request, name);

  await page.goto("/");
  await (await treeRow(page, `${name}.md`)).click();
  // The previous note can also say "second draft". Switching tabs closes its menu.
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
  await expect(page.locator(".editor-cm")).toContainText("second draft");
  await page.locator(".editor-tab.active").click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Open history" }).click();

  const file = page.locator(".history-file").filter({ has: page.locator(".node-name", { hasText: name }) });
  await expect(file.locator(":scope > .node-label")).toHaveClass(/\bflash\b/);
  await expect(file.locator(".history-version .history-source")).toHaveText(["You"]);
  if ((await page.locator(".editor-tab").count()) > 1) await closeOthers(page);
});

test("brings back a deleted file from its version", async ({ page, request }) => {
  const name = `history-gone-${Date.now()}`;
  await noteWithOneVersion(request, name);
  expect((await request.post("/api/space/delete", { data: { path: `${name}.md` } })).ok()).toBe(true);

  await page.goto("/");
  await (await versionsOf(page, name)).first().click();
  await expect(page.locator(".editor-version .version-note")).toHaveText(
    "The file has been deleted since. Restore brings it back with this text.",
  );

  await page.locator(".version-restore-button").click();
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
  await expect(page.locator(".editor-cm")).toContainText("first draft");
  const restored = await (await request.get(`/api/file?path=${name}.md`)).json();
  expect(restored.content).toBe("# Plan\n\nfirst draft\n");
  await closeOthers(page);
});

// A skill's file keeps its versions as a space file does, opened from its
// tab and put back through the skills' own route.
test("opens a skill file's history from its tab, and restores a version of it", async ({ page, request }) => {
  const name = `history-skill-${Date.now()}`;
  const made = await request.post("/api/space/skills", { data: { name, description: "Checks History." } });
  expect(made.ok()).toBe(true);
  const fileUrl = `/api/space/skills/file?address=${encodeURIComponent(`.agents/skills/${name}/SKILL.md`)}`;
  const first: string = (await (await request.get(fileUrl)).json()).content;
  expect((await request.put(fileUrl, { data: { content: `${first}second draft\n` } })).ok()).toBe(true);
  const versionsUrl = `/api/history/file?path=${encodeURIComponent(`.agents/skills/${name}/SKILL.md`)}`;

  try {
    await page.goto("/");
    const toggle = page.locator(".section-header", { hasText: "Skills" }).locator(".section-toggle");
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    await page.locator(".skill-row > .node-label", { hasText: name }).click();
    await page.locator(".skill-file > .node-label", { hasText: "SKILL.md" }).click();
    const editor = page.locator(".editor-cm");
    await expect(editor).toContainText("second draft");

    await page.locator(".editor-tab.active").click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Open history" }).click();
    const file = page.locator(".history-file").filter({ has: page.locator(".node-name", { hasText: name }) });
    await expect(file.locator(":scope > .node-label")).toHaveClass(/\bflash\b/);
    await file.locator(".history-version > .node-label").first().click();

    await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(new RegExp(`^${name} \\(.+\\)$`));
    await expect(page.locator(".editor-version .diff-line-add .diff-text")).toHaveText(["second draft"]);
    await page.locator(".version-restore-button").click();
    await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
    await expect(editor).not.toContainText("second draft");
    await expect(async () => {
      const { versions } = await (await request.get(versionsUrl)).json();
      expect(versions.map((each: { source: string }) => each.source)).toEqual(["restored", "edit"]);
    }).toPass();
    // A skill's tab menu has no Close others, so the version's tab closes itself.
    const versionTab = page.locator(".editor-tab").filter({ hasText: `${name} (` });
    await versionTab.hover();
    await versionTab.getByRole("button", { name: "Close" }).click();
    await expect(page.locator(".editor-tab")).toHaveCount(1);
  } finally {
    await request.post("/api/space/skills/delete", { data: { folder: name, trash: false } });
  }
});
