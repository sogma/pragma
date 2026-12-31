import type { Locator } from "@playwright/test";
import { expect, test } from "./fixtures.ts";
import { dragRow, foldFolder, openFolder, treeRow } from "./tree.ts";

test("loads a space, opens a markdown document, and edits it", async ({ page }) => {
  await page.goto("/");

  await expect(page.locator("#header-space-name-label")).not.toBeEmpty();
  // Where the space is, then what it holds.
  await expect(page.locator("#header-space-name")).toHaveAttribute(
    "data-tooltip",
    /^.+\n[\d,]+ files?, [\d,]+ folders?$/,
  );
  const readme = page.locator('.node-label[data-path="README.md"]');
  await expect(readme).toBeVisible();

  await readme.click();
  const editor = page.locator(".editor-cm");
  await expect(editor).toBeVisible();
  await expect(editor).toContainText("This is a Pragma space");

  // CodeMirror 6 mounts a contenteditable `.cm-content` inside .editor-cm —
  // click into it to focus before typing, rather than assuming the click
  // that opened the tab also placed keyboard focus in the editor.
  await editor.locator(".cm-content").click();
  await page.keyboard.type(" — edited by the smoke test");
  await expect(editor).toContainText("edited by the smoke test");
});

test("applies preferences at startup and builds each Settings page on its first visit", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("pragma:show-console", "true"));
  await page.goto("/");
  await expect(page.locator(".editor-tab").first()).toBeVisible();
  await expect(page.locator("#console")).toBeVisible();
  const pages = page.locator("#settings-body > .settings-category");
  await expect(pages).toHaveCount(0);

  await page.locator("#rail-settings").click();
  const nav = page.locator("#settings-nav");
  const items = await nav.locator(".settings-nav-item").all();
  for (const [index, item] of items.entries()) {
    const category = await item.getAttribute("data-settings-category");
    await item.click();
    await expect(pages).toHaveCount(index + 1);
    await expect(page.locator("#settings-body > section:visible")).toHaveAttribute(
      "data-settings-category",
      category ?? "",
    );
  }

  await nav.getByRole("button", { name: "Advanced" }).click();
  await expect(page.locator("#setting-console")).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(nav).toBeHidden();
  await page.keyboard.press("ControlOrMeta+,");
  await expect(pages).toHaveCount(items.length);
  await page.locator("#setting-console").click();
  await expect(page.locator("#console")).toBeHidden();
});

test("Midnight Dark keeps selected controls blue and highlighted text light", async ({ page }) => {
  await page.addLocatorHandler(page.getByRole("button", { name: "Don't trust" }), (button) => button.click());
  await page.addInitScript(() => localStorage.setItem("pragma:color-theme", "midnight"));
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  const entry = await treeRow(page, "README.md");
  await entry.click();
  const blue = "rgb(0, 132, 255)";
  await expect(entry.locator(".node-name")).toHaveCSS("color", blue);
  await expect(entry.locator(".node-icon")).toHaveCSS("background-color", blue);
  await expect(page.locator(".editor-tab.active .editor-tab-icon").first()).toHaveCSS("background-color", blue);

  await page.locator(".editor-cm .cm-content").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await expect(page.locator(".cm-selected-text").first()).toHaveCSS("color", "rgb(241, 243, 255)");

  const threads = page.locator("#rail").getByRole("button", { name: "Threads", exact: true });
  await threads.click();
  await expect(threads).toHaveCSS("color", blue);
  await page.emulateMedia({ colorScheme: "light" });
  await expect(threads).not.toHaveCSS("color", blue);
});

test("opens a .table.html document as a table pane", async ({ page }) => {
  await page.goto("/");

  await openFolder(page, "projects/getting-started");
  const tableEntry = page.locator('.node-label[data-path="projects/getting-started/writing-prompts.table.html"]');
  await expect(tableEntry).toBeVisible();

  await tableEntry.click();
  const tablePane = page.locator(".editor-table");
  await expect(tablePane).toBeVisible();
  await expect(tablePane).toContainText("Prompt"); // column header, plain text
  // Edit draws each value as text, and a click lays its editor over it.
  const value = tablePane.locator(".data-table tbody .is-settable").first();
  await expect(value).toHaveText("A locked door with no key");
  await value.click();
  await expect(value.locator(".data-table-value-editor")).toHaveValue("A locked door with no key");
});

test("renames a note from its tab's menu, the name typed in a dialog", async ({ page, request }) => {
  const name = `tab-rename-${Date.now()}`;
  const created = await request.post("/api/space/create", {
    data: { parentPath: "", name: `${name}.md`, type: "file", content: "# Tab rename\n\nText.\n" },
  });
  expect(created.ok()).toBe(true);

  await page.goto("/");
  await (await treeRow(page, `${name}.md`)).click();
  const label = page.locator(".editor-tab.active .editor-tab-label");
  await expect(label).toHaveText(name);

  await page.locator(".editor-tab.active").click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Rename…" }).click();
  const dialog = page.locator(".dialog-panel");
  await expect(dialog.locator(".dialog-title")).toHaveText("Rename file");
  const field = dialog.locator("input");
  await expect(field).toHaveValue(name);
  await field.fill(`${name}-renamed`);
  await field.press("Enter");

  await expect(label).toHaveText(`${name}-renamed`);
  expect((await request.get(`/api/file?path=${name}-renamed.md`)).ok()).toBe(true);
  // The right-click focused the pill; the key that closed the dialog leaves
  // the text holding focus, not a ringed pill.
  await expect(page.locator(".editor-tab.active")).not.toBeFocused();
  await expect(page.locator(".cm-content")).toBeFocused();
});

// The row comes back however the tree lost it: another view showing, and its
// folder folded since the tab opened.
test("reveals a tab's file in the space from its tab's menu", async ({ page }) => {
  const path = "projects/getting-started/sample-scene.md";
  await page.goto("/");
  await openFolder(page, "projects/getting-started");
  await (await treeRow(page, path)).click();
  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText("sample-scene");

  const row = page.locator(`#tree-nodes .node-label[data-path="${path}"]`);
  await foldFolder(page, "projects/getting-started");
  await expect(row).toHaveCount(0);
  await page.locator('#rail .rail-icon[data-view="bookmarks"]').click();
  await expect(page.locator("#tree-nodes")).toBeHidden();

  await page.locator(".editor-tab.active").click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Reveal in space" }).click();
  await expect(row).toBeVisible();
  await expect(row).toHaveClass(/\bflash\b/);
});

test("makes a note from an empty tab's New Note, at the space's top, in the tab's place", async ({ page, request }) => {
  const name = `empty-tab-note-${Date.now()}`;
  await page.goto("/");
  const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
  await expect(pills.first()).toBeVisible();
  const before = await pills.count();
  await page.locator(".editor-group-new-tab").first().click();
  await expect(pills).toHaveCount(before + 1);

  await page.locator(".editor-empty").getByRole("button", { name: "New Note" }).click();
  const dialog = page.locator(".dialog-panel");
  await expect(dialog.locator(".dialog-title")).toHaveText("New Note");
  const field = dialog.locator("input");
  await expect(field).toHaveAttribute("placeholder", "Note name");
  await field.fill(name);
  await field.press("Enter");

  await expect(page.locator(".editor-tab.active .editor-tab-label")).toHaveText(name);
  await expect(pills).toHaveCount(before + 1);
  await expect(await treeRow(page, `${name}.md`)).toBeVisible();
  expect((await request.get(`/api/file?path=${name}.md`)).ok()).toBe(true);
  // Later tests restore this layout, so the tab "+" opened goes again.
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await expect(pills).toHaveCount(before);
});

test("opens a note made from the tree in a new tab after the one it was made from", async ({ page, request }) => {
  const made = `new-tab-note-${Date.now()}`;
  await page.goto("/");
  await (await treeRow(page, "README.md")).click();
  const label = page.locator(".editor-tab.active .editor-tab-label");
  await expect(label).toHaveText("README");
  const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
  const before = await pills.count();

  await page.locator("#tree-new-file").click();
  const field = page.locator("#tree-nodes .node-label.editing input");
  await field.fill(made);
  await field.press("Enter");

  await expect(label).toHaveText(made);
  await expect(pills).toHaveCount(before + 1);
  const active = await pills.evaluateAll((all) => all.findIndex((pill) => pill.classList.contains("active")));
  await expect(pills.nth(active - 1).locator(".editor-tab-label")).toHaveText("README");
  // Later tests restore this layout and drag rows across the space's top,
  // so the new tab and the note both go again.
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await expect(pills).toHaveCount(before);
  const deleted = await request.post("/api/space/delete", { data: { path: `${made}.md`, trash: false } });
  expect(deleted.ok()).toBe(true);
});

// The open file's row is marked only while the focused tab shows that file.
test("unmarks the open file's row while a folder's gallery or a blank tab has focus", async ({ page, request }) => {
  const stamp = Date.now();
  const [folder, note] = [`folder-${stamp}`, `note-${stamp}`];
  for (const data of [
    { parentPath: "", name: folder, type: "directory" },
    { parentPath: folder, name: "inside.md", type: "file", content: "# Inside\n" },
    { parentPath: "", name: `${note}.md`, type: "file", content: "# Marked\n" },
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }

  await page.goto("/");
  const marked = page.locator("#tree-nodes .node-label.active");
  const row = await treeRow(page, `${note}.md`);
  await row.click();
  await expect(row).toHaveClass(/\bactive\b/);
  const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
  const before = await pills.count();

  await (await treeRow(page, folder)).click({ button: "right" });
  await page.locator(".context-menu button", { hasText: "Open in new tab" }).click();
  await expect(page.locator(".editor-gallery")).toBeVisible();
  await expect(marked).toHaveCount(0);

  await pills.filter({ hasText: note }).click();
  await expect(row).toHaveClass(/\bactive\b/);

  await page.locator(".editor-group-new-tab").first().click();
  await expect(page.locator(".editor-empty .btn").first()).toBeVisible();
  await expect(marked).toHaveCount(0);

  // Later tests restore this layout, so the tabs opened here go again.
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await pills.filter({ hasText: folder }).click();
  await page.locator(".editor-tab.active .editor-tab-close").click();
  await expect(pills).toHaveCount(before);
});

// The space around a gallery's tiles stands for the folder shown, so what its
// menu makes lands there, named on a tile.
test("creates a folder and a note from a right-click on a gallery's empty space", async ({ page, request }) => {
  const folder = `gallery-${Date.now()}`;
  const data = { parentPath: "", name: folder, type: "directory" };
  expect((await request.post("/api/space/create", { data })).ok()).toBe(true);

  // Opening the note unfolds its folder in the tree, and a fold stays for
  // later tests, so the folder goes again: rows they look for stay drawn.
  try {
    await page.goto("/");
    const pills = page.locator(".editor-group-tabs").first().locator(".editor-tab");
    await (await treeRow(page, folder)).click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Open in new tab" }).click();
    const gallery = page.locator(".editor-gallery");
    await expect(gallery).toContainText("Nothing in this folder to show.");

    // Bottom right: clear of the tiles, which fill from the top left.
    const scroller = gallery.locator(".gallery-scroll");
    const rightClickEmpty = async () => {
      const box = await scroller.boundingBox();
      if (!box) throw new Error("the gallery has no box");
      await scroller.click({ button: "right", position: { x: box.width - 30, y: box.height - 30 } });
    };
    await rightClickEmpty();
    await page.locator(".context-menu button", { hasText: "New Folder" }).click();
    const field = gallery.locator(".gallery-tile-field");
    await expect(field).toBeFocused();
    await field.fill("Shots");
    await field.press("Enter");
    await expect(gallery.locator(".gallery-tile-name", { hasText: "Shots" })).toBeVisible();

    await rightClickEmpty();
    await page.locator(".context-menu button", { hasText: "New Note" }).click();
    await expect(field).toBeFocused();
    await field.fill("Ideas");
    await field.press("Enter");
    await expect(pills.filter({ hasText: "Ideas" })).toHaveClass(/\bactive\b/);
    expect((await request.get(`/api/file?path=${encodeURIComponent(`${folder}/Ideas.md`)}`)).ok()).toBe(true);

    // Later tests restore this layout, so the tabs opened here go again.
    for (const name of ["Ideas", folder]) {
      await pills.filter({ hasText: name }).click();
      await page.locator(".editor-tab.active .editor-tab-close").click();
      await expect(pills.filter({ hasText: name })).toHaveCount(0);
    }
  } finally {
    await request.post("/api/space/delete", { data: { path: folder, trash: false } });
  }
});

// A trashed note opens from its Trash row to be read, the row marked while it
// shows, and its tab follows it back into the space, where it edits again.
test("previews a trashed note from its Trash row, then follows it out of the trash", async ({ page, request }) => {
  const name = `trashed-${Date.now()}`;
  const folder = `${name}-back`;
  for (const data of [
    { parentPath: "", name: folder, type: "directory" },
    { parentPath: "", name: `${name}.md`, type: "file", content: "# Trashed\n\nStill readable.\n" },
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }
  expect((await request.post("/api/space/delete", { data: { path: `${name}.md` } })).ok()).toBe(true);

  try {
    await page.goto("/");
    const toggle = page.locator(".section-toggle", { hasText: "Trash" });
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
    const row = page.locator(".trash-list .node-label", { hasText: name });
    await row.click();
    const preview = page.locator(".editor-trash .note-page");
    await expect(preview).toContainText("Still readable.");
    await expect(preview.locator(".editor-title-input")).toHaveJSProperty("readOnly", true);
    await expect(page.locator(".editor-tab.active")).toContainText(name);
    await expect(row).toHaveClass(/\bactive\b/);

    // The tree draws rows a little past its view, and scrolls apart from
    // the Trash list, so the folder is brought into view on its own.
    const target = await treeRow(page, folder);
    await target.scrollIntoViewIfNeeded();
    await dragRow(row, target);
    const editor = page.locator(".editor-cm");
    await expect(editor).toContainText("Still readable.");
    await expect(page.locator(".editor-trash")).toHaveCount(0);
    await expect(await treeRow(page, `${folder}/${name}.md`)).toBeVisible();
  } finally {
    await request.post("/api/space/delete", { data: { path: folder, trash: false } });
  }
});

// Rows Shift selects move together, and go to the Trash on one confirmation.
// The rows and their target share a folder of their own, so they sit
// together in the tree whatever earlier tests left at the space's top.
test("drags a Shift-selected run of rows into a folder, then trashes them from their menu", async ({
  page,
  request,
}) => {
  const top = `selection-${Date.now()}`;
  const folder = `${top}/into`;
  const names = ["a.md", "b.md", "c.md"];
  for (const data of [
    { parentPath: "", name: top, type: "directory" },
    { parentPath: top, name: "into", type: "directory" },
    ...names.map((name) => ({ parentPath: top, name, type: "file", content: "# Note\n" })),
  ]) {
    expect((await request.post("/api/space/create", { data })).ok()).toBe(true);
  }

  try {
    await page.goto("/");
    await openFolder(page, top);
    await (await treeRow(page, `${top}/${names[0]}`)).click();
    await (await treeRow(page, `${top}/${names[2]}`)).click({ modifiers: ["Shift"] });
    await expect(page.locator("#tree-nodes .node-label.selected")).toHaveCount(3);

    await dragRow(await treeRow(page, `${top}/${names[1]}`), await treeRow(page, folder));
    const moved: Locator[] = [];
    for (const name of names) moved.push(await treeRow(page, `${folder}/${name}`));
    for (const entry of moved) await expect(entry).toBeVisible();
    for (const name of names) await expect(page.locator(`.node-label[data-path="${top}/${name}"]`)).toHaveCount(0);

    await moved[0].click();
    await moved[2].click({ modifiers: ["Shift"] });
    await moved[1].click({ button: "right" });
    await page.locator(".context-menu button", { hasText: "Move 3 Items to trash" }).click();
    const dialog = page.locator(".dialog-panel");
    await expect(dialog.locator(".dialog-title")).toHaveText("Move 3 Items to trash");
    await dialog.locator("button.dialog-primary").click();
    for (const entry of moved) await expect(entry).toHaveCount(0);
  } finally {
    await request.post("/api/space/delete", { data: { path: top, trash: false } });
  }
});
